/**
 * HTTP client for the dashboard's mobile endpoints (admin-dashboard/src/app/api/mobile/).
 * Every call has a timeout; "unreachable" means the tablet should work offline.
 */
import { Platform } from 'react-native';
import { SERVER_TIMEOUT_MS } from '../../config';
import { getServerUrl } from '../connectivity/serverAddress';
import type { RawProvisioning } from '../identity/provisioningStore';
import type { LoginStation } from './station';
import type { MobileProfile, ServerSignInError } from './types';

export type ServerSignInResult =
  | {
      kind: 'ok';
      profile: MobileProfile;
      firstLogin: boolean;
      /** Patient directory + trusted QR key for offline scanning. */
      provisioning?: RawProvisioning;
      /** This tablet's sync registration (servers that support sync). */
      device?: { deviceId: string; status: string };
      /** Server clock, to correct the tablet's for signed sync requests. */
      serverTime?: string;
    }
  | { kind: 'rejected'; error: ServerSignInError; message: string }
  | { kind: 'unreachable' };

/** Sent at online sign-in so the server registers this tablet for sync. */
export interface DeviceClaim {
  deviceId: string;
  /** Raw Ed25519 public key, base64url. */
  devicePublicKey: string;
}

export interface OfflineLoginReport {
  accountId: string;
  count: number;
  lastAt: string | null;
}

export interface SyncItem {
  accountId: string;
  userId: string;
  offlineLogins?: { count: number; lastAt: string | null };
}

export type ChangePasswordError =
  | 'INVALID_CREDENTIALS'
  | 'ACCOUNT_DISABLED'
  | 'WEAK_PASSWORD'
  | 'RATE_LIMITED'
  | 'BAD_REQUEST';

export type ServerChangePasswordResult =
  | { kind: 'ok' }
  | { kind: 'rejected'; error: ChangePasswordError; message: string }
  | { kind: 'unreachable' };

export interface ServerClient {
  isReachable(): Promise<boolean>;
  /** The medic sets their own password (optional: test doubles may omit it). */
  changePassword?(
    userId: string,
    currentPassword: string,
    newPassword: string,
  ): Promise<ServerChangePasswordResult>;
  signIn(
    userId: string,
    password: string,
    offlineLogins: OfflineLoginReport[],
    /** Login station picked on the login screen (checked by the server). */
    station?: LoginStation | null,
    /** This tablet's sync identity, registered by the server. */
    device?: DeviceClaim | null,
  ): Promise<ServerSignInResult>;
  /** Returns null when the server cannot be reached. */
  sync(
    items: SyncItem[],
  ): Promise<{ accountId: string; status: 'VALID' | 'REVOKED' }[] | null>;
}

function deviceLabel(): string {
  const c = (Platform.constants ?? {}) as { Brand?: string; Model?: string };
  const model = [c.Brand, c.Model].filter(Boolean).join(' ');
  return `${model || 'Tablet'} (${Platform.OS} ${String(Platform.Version)})`;
}

async function request(
  path: string,
  init: RequestInit,
  baseUrl: string,
  timeoutMs: number,
): Promise<Response | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(`${baseUrl}${path}`, {
      ...init,
      signal: controller.signal,
    });
  } catch {
    return null; // offline, DNS failure, refused, timed out …
  } finally {
    clearTimeout(timer);
  }
}

const KNOWN_ERRORS: ServerSignInError[] = [
  'INVALID_CREDENTIALS',
  'ACCOUNT_DISABLED',
  'WRONG_STATION',
  'RATE_LIMITED',
  'BAD_REQUEST',
];

function readDevice(
  value: unknown,
): { deviceId: string; status: string } | undefined {
  const d = value as { deviceId?: unknown; status?: unknown } | null;
  return d && typeof d.deviceId === 'string' && typeof d.status === 'string'
    ? { deviceId: d.deviceId, status: d.status }
    : undefined;
}

export function createServerClient(
  /** Fixed address (tests), or read at send time (default: the saved setting). */
  baseUrl: string | (() => string) = getServerUrl,
  timeoutMs = SERVER_TIMEOUT_MS,
): ServerClient {
  const base = () => (typeof baseUrl === 'function' ? baseUrl() : baseUrl);
  const json = (body: unknown): RequestInit => ({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  return {
    async isReachable() {
      const res = await request(
        '/api/mobile/health',
        { method: 'GET' },
        base(),
        timeoutMs,
      );
      return !!res && res.ok;
    },

    async changePassword(userId, currentPassword, newPassword) {
      const res = await request(
        '/api/mobile/auth/change-password',
        json({ userId, currentPassword, newPassword }),
        base(),
        timeoutMs,
      );
      if (!res) {
        return { kind: 'unreachable' };
      }
      let body: Record<string, unknown> = {};
      try {
        body = await res.json();
      } catch {
        return { kind: 'unreachable' };
      }
      if (res.ok && body.ok === true) {
        return { kind: 'ok' };
      }
      const known: ChangePasswordError[] = [
        'INVALID_CREDENTIALS',
        'ACCOUNT_DISABLED',
        'WEAK_PASSWORD',
        'RATE_LIMITED',
        'BAD_REQUEST',
      ];
      const error = body.error as ChangePasswordError;
      if (!known.includes(error)) {
        return { kind: 'unreachable' };
      }
      return {
        kind: 'rejected',
        error,
        message:
          typeof body.message === 'string'
            ? body.message
            : 'The server refused the new password.',
      };
    },

    async signIn(userId, password, offlineLogins, station, device) {
      const res = await request(
        '/api/mobile/auth/login',
        json({
          userId,
          password,
          ...(station ? { station } : {}),
          device: deviceLabel(),
          offlineLogins,
          ...(device ?? {}),
        }),
        base(),
        timeoutMs,
      );
      if (!res) {
        return { kind: 'unreachable' };
      }
      let body: Record<string, unknown> = {};
      try {
        body = await res.json();
      } catch {
        // A proxy or captive portal answered instead of the dashboard.
        return { kind: 'unreachable' };
      }
      if (res.ok && body.ok === true && body.profile) {
        return {
          kind: 'ok',
          profile: body.profile as MobileProfile,
          firstLogin: body.firstLogin === true,
          provisioning:
            body.provisioning && typeof body.provisioning === 'object'
              ? (body.provisioning as RawProvisioning)
              : undefined,
          device: readDevice(body.device),
          serverTime:
            typeof body.serverTime === 'string' ? body.serverTime : undefined,
        };
      }
      const error = body.error as ServerSignInError;
      if (!KNOWN_ERRORS.includes(error)) {
        return { kind: 'unreachable' };
      }
      return {
        kind: 'rejected',
        error,
        message:
          typeof body.message === 'string'
            ? body.message
            : 'Sign-in was refused by the server.',
      };
    },

    async sync(items) {
      const res = await request(
        '/api/mobile/auth/sync',
        json({ device: deviceLabel(), accounts: items }),
        base(),
        timeoutMs,
      );
      if (!res || !res.ok) {
        return null;
      }
      try {
        const body = (await res.json()) as {
          accounts?: { accountId: string; status: 'VALID' | 'REVOKED' }[];
        };
        return Array.isArray(body.accounts) ? body.accounts : null;
      } catch {
        return null;
      }
    },
  };
}
