/**
 * HTTP client for the dashboard's sync endpoints
 * (admin-dashboard/src/app/api/mobile/sync). Every request is signed with
 * this tablet's device key. The tablet clock is corrected with the server
 * time each answer carries; a request refused for clock skew is retried once
 * with the corrected time.
 */
import { getServerUrl } from '../connectivity/serverAddress';
import type { RawProvisioning } from '../identity/provisioningStore';
import type { DeviceIdentity } from '../transfer/deviceKey';
import { signRequest, type PulledEvent, type SyncEvent } from './protocol';

export const SYNC_TIMEOUT_MS = 20_000;

export type TransportFailure =
  | { kind: 'offline' }
  | { kind: 'refused'; status: number; error: string; message: string };

export interface PushResultItem {
  eventId: string | null;
  status: 'STORED' | 'DUPLICATE' | 'REJECTED';
  serverSeq?: number;
  error?: string;
  message?: string;
}

export type PushAnswer =
  | { kind: 'ok'; results: PushResultItem[] }
  | TransportFailure;

export type PullAnswer =
  | { kind: 'ok'; events: PulledEvent[]; next: number; more: boolean }
  | TransportFailure;

export type ProvisioningAnswer =
  | { kind: 'ok'; version: string; provisioning: RawProvisioning | null }
  | TransportFailure;

export interface SyncTransport {
  push(events: SyncEvent[]): Promise<PushAnswer>;
  pull(after: number, limit: number): Promise<PullAnswer>;
  /**
   * Fresh identity directory (photos included) and keys. `have` = version
   * this tablet holds; provisioning is null when nothing changed.
   */
  provisioning?(have: string | null): Promise<ProvisioningAnswer>;
}

export interface TransportOptions {
  identity: DeviceIdentity;
  /** Server time minus tablet time (ms); updated from every answer. */
  clock: { offsetMs: number };
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

type Answer = { kind: 'ok'; body: Record<string, unknown> } | TransportFailure;

export function createSyncTransport({
  identity,
  clock,
  baseUrl,
  timeoutMs = SYNC_TIMEOUT_MS,
  fetchImpl = (...args) => fetch(...args),
}: TransportOptions): SyncTransport {
  const send = async (
    method: 'GET' | 'POST',
    path: string,
    body: string,
    retried = false,
  ): Promise<Answer> => {
    const time = new Date(Date.now() + clock.offsetMs).toISOString();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res: Response;
    try {
      res = await fetchImpl(`${baseUrl ?? getServerUrl()}${path}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          'X-Casevac-Device': identity.deviceId,
          'X-Casevac-Time': time,
          'X-Casevac-Signature': signRequest(
            method,
            path,
            time,
            body,
            identity.secretKey,
          ),
        },
        body: method === 'POST' ? body : undefined,
        signal: controller.signal,
      });
    } catch {
      return { kind: 'offline' };
    } finally {
      clearTimeout(timer);
    }
    let json: Record<string, unknown>;
    try {
      json = (await res.json()) as Record<string, unknown>;
    } catch {
      // A proxy or captive portal answered instead of the dashboard.
      return { kind: 'offline' };
    }
    const serverTime =
      typeof json.serverTime === 'string' ? Date.parse(json.serverTime) : NaN;
    if (!Number.isNaN(serverTime)) {
      clock.offsetMs = serverTime - Date.now();
    }
    if (res.ok && json.ok === true) {
      return { kind: 'ok', body: json };
    }
    const error = typeof json.error === 'string' ? json.error : 'UNKNOWN';
    if (error === 'CLOCK_SKEW' && !retried && !Number.isNaN(serverTime)) {
      return send(method, path, body, true);
    }
    return {
      kind: 'refused',
      status: res.status,
      error,
      message:
        typeof json.message === 'string'
          ? json.message
          : 'The server refused the request.',
    };
  };

  return {
    async push(events) {
      const answer = await send(
        'POST',
        '/api/mobile/sync/push',
        JSON.stringify({ events }),
      );
      if (answer.kind !== 'ok') {
        return answer;
      }
      const results = answer.body.results;
      return Array.isArray(results) && results.length === events.length
        ? { kind: 'ok', results: results as PushResultItem[] }
        : { kind: 'offline' };
    },

    async pull(after, limit) {
      const answer = await send(
        'GET',
        `/api/mobile/sync/pull?after=${after}&limit=${limit}`,
        '',
      );
      if (answer.kind !== 'ok') {
        return answer;
      }
      const { events, next, more } = answer.body;
      return Array.isArray(events) && typeof next === 'number'
        ? {
            kind: 'ok',
            events: events as PulledEvent[],
            next,
            more: more === true,
          }
        : { kind: 'offline' };
    },

    async provisioning(have) {
      const answer = await send(
        'GET',
        have
          ? `/api/mobile/provisioning?have=${encodeURIComponent(have)}`
          : '/api/mobile/provisioning',
        '',
      );
      if (answer.kind !== 'ok') {
        return answer;
      }
      const { version, unchanged, provisioning } = answer.body;
      if (typeof version !== 'string') {
        return { kind: 'offline' };
      }
      return {
        kind: 'ok',
        version,
        provisioning:
          unchanged === true ||
          !provisioning ||
          typeof provisioning !== 'object'
            ? null
            : (provisioning as RawProvisioning),
      };
    },
  };
}
