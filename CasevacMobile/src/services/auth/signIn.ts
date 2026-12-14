/**
 * Medic sign-in: online first, offline from the tablet's saved copy.
 *
 *  1. Demo account (fictional, for demonstrations) — checked locally.
 *  2. Server reachable → the server decides. Success saves/refreshes the
 *     offline copy and the patient directory used to resolve wristband QR
 *     scans. A rejection deletes a saved copy holding the same password (it
 *     was reset or revoked).
 *  3. Server unreachable → the saved copy decides. A medic who has never
 *     signed in online on this tablet cannot sign in offline.
 *
 * Emergency access (no sign-in) is separate: see startEmergencySession.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { FIRST_SIGN_IN_TIMEOUT_MS, SIGN_IN_TIMEOUT_MS } from '../../config';
import { DEMO_ACCOUNTS } from '../../data/mockData';
import { loadSampleCasualties } from '../demo/sampleCasualties';
import { EMERGENCY_USER_ID } from '../evacuation/audit';
import type { Clinician } from '../../types';
import {
  getProvisioningStore,
  type ProvisioningStore,
} from '../identity/provisioningStore';
import { encodeBase64Url } from '../qr/base64url';
import { getSyncStateStore, type SyncStateStore } from '../sync/syncState';
import { getDeviceIdentity } from '../transfer/deviceKey';
import { OfflineCredentialStore } from './offlineCredentialStore';
import {
  createServerClient,
  type DeviceClaim,
  type ServerClient,
} from './serverClient';
import {
  isLoginStation,
  wrongStationMessage,
  type LoginStation,
} from './station';
import type { MobileProfile } from './types';

export interface AuthDeps {
  server: ServerClient;
  store: OfflineCredentialStore;
  /** Patient directory + trusted keys for scanning (defaults to the app's). */
  provisioning?: ProvisioningStore;
  /** This tablet's sync identity, sent at online sign-in (defaults to the device key). */
  device?: () => Promise<DeviceClaim | null>;
  /** Where the server's answer about this tablet is kept (defaults to the app's). */
  syncState?: Pick<SyncStateStore, 'saveRegistration'>;
}

/** The device ID and public key this tablet signs sync events with. */
export async function defaultDeviceClaim(): Promise<DeviceClaim | null> {
  try {
    const identity = await getDeviceIdentity();
    return {
      deviceId: identity.deviceId,
      devicePublicKey: encodeBase64Url(identity.publicKey),
    };
  } catch {
    return null; // no secure random source: sign in without sync
  }
}

let defaultDeps: AuthDeps | null = null;
export function getDefaultAuthDeps(): AuthDeps {
  defaultDeps ??= {
    server: createServerClient(),
    store: new OfflineCredentialStore(),
  };
  return defaultDeps;
}

export type SignInResult =
  | { ok: true; clinician: Clinician; firstLogin: boolean }
  | { ok: false; message: string };

export const MESSAGES = {
  invalid: 'User ID or password not recognised.',
  firstLoginNeedsNetwork:
    'Cannot reach the base server, and this user ID has not signed in on this tablet before. The first sign-in with new credentials must be done online at base camp.',
};

export function clinicianFromProfile(
  profile: MobileProfile,
  signInMode: 'online' | 'offline',
  station: LoginStation | null = null,
): Clinician {
  const team = profile.teams[0];
  return {
    id: profile.userId,
    rank: profile.rank,
    displayName: profile.fullName,
    team: team ? team.name || team.teamCode : profile.unit,
    isDemo: false,
    signInMode,
    roleLabel: profile.roleLabel,
    unit: profile.unit,
    personId: profile.personId,
    station: station ?? profile.station ?? undefined,
  };
}

/** The station the credentials belong to, when it is not the one picked. */
function stationMismatch(
  profile: MobileProfile,
  station: LoginStation | null,
): LoginStation | null {
  const issued = profile.station;
  return station && isLoginStation(issued) && issued !== station
    ? issued
    : null;
}

function demoMatch(userId: string, password: string) {
  const id = userId.trim().toUpperCase();
  return (
    DEMO_ACCOUNTS.find(a => a.clinician.id === id && a.password === password) ??
    null
  );
}

/**
 * @param station Login station picked on the login screen (RAP / ADS). It
 *   must match the station the credentials were issued for on the dashboard;
 *   null skips the check.
 */
export async function signIn(
  userIdRaw: string,
  password: string,
  deps: AuthDeps = getDefaultAuthDeps(),
  station: LoginStation | null = null,
): Promise<SignInResult> {
  const userId = userIdRaw.trim().toUpperCase();

  const demo = demoMatch(userId, password);
  const provisioning = deps.provisioning ?? getProvisioningStore();

  if (demo) {
    await provisioning.loadSaved();
    // Demo accounts work at either station.
    const clinician: Clinician = {
      ...demo.clinician,
      signInMode: 'demo',
      ...(station ? { station } : {}),
    };
    if (demo.loadsSampleCasualties) {
      try {
        await loadSampleCasualties(clinician.id);
      } catch {
        // Demo convenience only: sign-in still succeeds without samples.
      }
    }
    return { ok: true, clinician, firstLogin: false };
  }

  const cached = await deps.store.get(userId);
  const reports = cached?.pendingOfflineLogins.count
    ? [{ accountId: cached.profile.accountId, ...cached.pendingOfflineLogins }]
    : [];

  const claim = await (deps.device ?? defaultDeviceClaim)();
  const online = await deps.server.signIn(
    userId,
    password,
    reports,
    station,
    claim,
    cached ? SIGN_IN_TIMEOUT_MS : FIRST_SIGN_IN_TIMEOUT_MS,
  );

  if (online.kind === 'ok') {
    await deps.store.saveFromOnlineSignIn(online.profile, password);
    try {
      await (deps.syncState ?? getSyncStateStore()).saveRegistration(
        online.device,
        online.serverTime,
      );
    } catch {
      // Sync can be set up at the next online sign-in; never block sign-in.
    }
    if (!(await provisioning.saveFromServer(online.provisioning))) {
      // Server sent nothing usable: keep scanning with the last download.
      await provisioning.loadSaved();
    }
    // A server that predates stations does not check them: check here.
    const issued = stationMismatch(online.profile, station);
    if (issued) {
      return { ok: false, message: wrongStationMessage(issued) };
    }
    return {
      ok: true,
      clinician: clinicianFromProfile(online.profile, 'online', station),
      firstLogin: online.firstLogin,
    };
  }

  if (online.kind === 'rejected') {
    const wasValidCredential =
      (online.error === 'INVALID_CREDENTIALS' ||
        online.error === 'ACCOUNT_DISABLED') &&
      cached &&
      (await deps.store.passwordMatches(cached, password));
    if (wasValidCredential) {
      // The server no longer accepts what this tablet saved: drop the copy.
      await deps.store.remove(userId);
    }
    return { ok: false, message: online.message };
  }

  // Unreachable → offline sign-in.
  if (!cached) {
    return { ok: false, message: MESSAGES.firstLoginNeedsNetwork };
  }
  if (!(await deps.store.passwordMatches(cached, password))) {
    return { ok: false, message: MESSAGES.invalid };
  }
  const issued = stationMismatch(cached.profile, station);
  if (issued) {
    return { ok: false, message: wrongStationMessage(issued) };
  }
  await deps.store.recordOfflineLogin(userId);
  await provisioning.loadSaved();
  return {
    ok: true,
    clinician: clinicianFromProfile(cached.profile, 'offline', station),
    firstLogin: false,
  };
}

/**
 * When the server is reachable: report offline sign-ins and delete saved
 * copies the server has revoked. Safe to call any time; never throws.
 */
export async function syncSavedSignIns(
  deps: AuthDeps = getDefaultAuthDeps(),
): Promise<{ removed: string[] } | null> {
  try {
    const saved = await deps.store.list();
    if (saved.length === 0) {
      return { removed: [] };
    }
    const result = await deps.server.sync(
      saved.map(entry => ({
        accountId: entry.profile.accountId,
        userId: entry.profile.userId,
        offlineLogins: entry.pendingOfflineLogins.count
          ? entry.pendingOfflineLogins
          : undefined,
      })),
    );
    if (!result) {
      return null;
    }
    const revoked = result
      .filter(r => r.status === 'REVOKED')
      .map(r => r.accountId);
    const valid = result
      .filter(r => r.status === 'VALID')
      .map(r => r.accountId);
    await deps.store.removeAccounts(revoked);
    await deps.store.markReported(valid);
    return {
      removed: saved
        .filter(e => revoked.includes(e.profile.accountId))
        .map(e => e.profile.userId),
    };
  } catch {
    return null;
  }
}

/* ----------------------------- Emergency ----------------------------- */

const EMERGENCY_LOG_KEY = 'casevac.emergencyAccessLog.v1';

/**
 * Break-glass access when the medic cannot sign in (forgotten password, no
 * network for a first sign-in). The session is clearly marked as unverified
 * and each use is logged on the tablet for later review.
 */
export async function startEmergencySession(
  storage: Pick<typeof AsyncStorage, 'getItem' | 'setItem'> = AsyncStorage,
  station: LoginStation | null = null,
): Promise<Clinician> {
  const startedAt = new Date().toISOString();
  try {
    const raw = await storage.getItem(EMERGENCY_LOG_KEY);
    const log: string[] = raw ? JSON.parse(raw) : [];
    log.push(startedAt);
    await storage.setItem(EMERGENCY_LOG_KEY, JSON.stringify(log.slice(-500)));
  } catch {
    // Logging must never block emergency care.
  }
  return {
    id: EMERGENCY_USER_ID,
    rank: '',
    displayName: 'Emergency access',
    team: 'Not signed in',
    isDemo: false,
    signInMode: 'emergency',
    ...(station ? { station } : {}),
  };
}
