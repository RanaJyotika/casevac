/**
 * Sync rules for tablets (protocol: ./protocol.ts).
 *
 * - A tablet registers its device ID and Ed25519 public key at an online
 *   sign-in (password-authenticated); after that, every push and pull is
 *   signed by that key — no password or token travels with sync.
 * - Every event's own signature is checked against the tablet that wrote it,
 *   so an ADS tablet can relay events a RAP tablet recorded.
 * - Pushes are safe to repeat: an event already stored comes back DUPLICATE
 *   with its original serverSeq.
 * - Sync needs the PostgreSQL backend (CASEVAC_DATA_SOURCE=backend).
 */
import { createPublicKey, verify } from "node:crypto";
import {
  eventSigningBytes,
  MAX_CLOCK_SKEW_MS,
  MAX_PULL_LIMIT,
  requestSigningBytes,
  UUID,
  validateEvent,
  type PulledEvent,
  type SyncEvent,
} from "./protocol";
import { SyncStore, type AppendResult, type DeviceRecord, type DeviceRegistration } from "./sync-store";

/* ------------------------------- Store ------------------------------- */

let storeOverride: SyncStore | null | undefined;

/** Test helper: inject a store (or null for "sync unavailable"); undefined restores the default. */
export function setSyncStoreForTesting(store: SyncStore | null | undefined): void {
  storeOverride = store;
}

/** The sync store, or null when the dashboard runs on the JSON demo file. */
export function getSyncStore(): SyncStore | null {
  if (storeOverride !== undefined) return storeOverride;
  if ((process.env.CASEVAC_DATA_SOURCE ?? "demo-file") !== "backend") return null;
  const url = process.env.DATABASE_URL;
  return url ? SyncStore.connect(url) : null;
}

/* ------------------------------ Signatures ------------------------------ */

export function verifyEd25519(rawPublicKey: Buffer, message: Buffer, signatureB64: string): boolean {
  try {
    const signature = Buffer.from(signatureB64, "base64url");
    if (signature.length !== 64 || rawPublicKey.length !== 32) return false;
    const key = createPublicKey({
      key: { kty: "OKP", crv: "Ed25519", x: rawPublicKey.toString("base64url") },
      format: "jwk",
    });
    return verify(null, message, key, signature);
  } catch {
    return false;
  }
}

/* ------------------------- Registration at sign-in ------------------------- */

export type DeviceStatus = DeviceRegistration | "INVALID" | "SYNC_UNAVAILABLE";

export interface DeviceClaim {
  deviceId?: unknown;
  devicePublicKey?: unknown;
}

/**
 * Registers (or refreshes) the tablet a medic just signed in on. Returns null
 * when the tablet sent no device details (older app versions).
 */
export async function registerDeviceAtSignIn(
  claim: DeviceClaim,
  signer: { userId: string; unit: string },
  label: string | null,
): Promise<{ deviceId: string; status: DeviceStatus } | null> {
  if (claim.deviceId === undefined && claim.devicePublicKey === undefined) return null;
  const deviceId = typeof claim.deviceId === "string" ? claim.deviceId : "";
  const keyText = typeof claim.devicePublicKey === "string" ? claim.devicePublicKey : "";
  const publicKey = /^[A-Za-z0-9_-]{43}$/.test(keyText) ? Buffer.from(keyText, "base64url") : null;
  if (!UUID.test(deviceId) || !publicKey || publicKey.length !== 32) {
    return { deviceId, status: "INVALID" };
  }
  const store = getSyncStore();
  if (!store) return { deviceId, status: "SYNC_UNAVAILABLE" };
  const status = await store.registerDevice({ deviceId, publicKey, unit: signer.unit, label, userId: signer.userId });
  return { deviceId, status };
}

/* --------------------------- Request authentication --------------------------- */

export type SyncError =
  | "SYNC_UNAVAILABLE"
  | "MISSING_SIGNATURE"
  | "UNKNOWN_DEVICE"
  | "DEVICE_REVOKED"
  | "CLOCK_SKEW"
  | "BAD_SIGNATURE"
  | "BAD_REQUEST"
  | "TOO_LARGE";

export interface SyncFailure {
  status: number;
  error: SyncError;
  message: string;
}

export type DeviceAuth = { ok: true; device: DeviceRecord } | { ok: false; failure: SyncFailure };

/** Checks the X-Casevac-* headers of a push or pull against the registered device key. */
export async function authenticateDevice(
  store: SyncStore,
  request: Request,
  body: string,
  now = Date.now(),
): Promise<DeviceAuth> {
  const deviceId = request.headers.get("x-casevac-device") ?? "";
  const time = request.headers.get("x-casevac-time") ?? "";
  const signature = request.headers.get("x-casevac-signature") ?? "";
  if (!UUID.test(deviceId) || !time || !signature) {
    return { ok: false, failure: { status: 401, error: "MISSING_SIGNATURE", message: "Signed request headers are missing." } };
  }
  const at = Date.parse(time);
  if (Number.isNaN(at) || Math.abs(now - at) > MAX_CLOCK_SKEW_MS) {
    return {
      ok: false,
      failure: {
        status: 401,
        error: "CLOCK_SKEW",
        message: "The tablet clock differs from the server. Correct it with serverTime and retry.",
      },
    };
  }
  const device = await store.getDevice(deviceId);
  if (!device) {
    return {
      ok: false,
      failure: { status: 401, error: "UNKNOWN_DEVICE", message: "This tablet is not registered. Sign in online once." },
    };
  }
  if (device.revokedAt) {
    return { ok: false, failure: { status: 403, error: "DEVICE_REVOKED", message: "This tablet has been revoked." } };
  }
  const url = new URL(request.url);
  const message = requestSigningBytes(request.method, url.pathname + url.search, time, body);
  if (!verifyEd25519(device.publicKey, message, signature)) {
    return { ok: false, failure: { status: 401, error: "BAD_SIGNATURE", message: "Request signature is not valid." } };
  }
  await store.touchDevice(device.deviceId);
  return { ok: true, device };
}

/* ---------------------------------- Push ---------------------------------- */

export type PushResult =
  | AppendResult
  | {
      eventId: string | null;
      status: "REJECTED";
      error: "INVALID_EVENT" | "UNKNOWN_DEVICE" | "BAD_SIGNATURE" | "REVOKED_DEVICE";
      message: string;
    };

/**
 * Checks and stores pushed events. Results come back in the order sent; a
 * rejected event never blocks the others.
 */
export async function pushEvents(store: SyncStore, via: DeviceRecord, rawEvents: unknown[]): Promise<PushResult[]> {
  const results: (PushResult | null)[] = new Array(rawEvents.length).fill(null);
  const valid: { index: number; event: SyncEvent }[] = [];
  rawEvents.forEach((raw, index) => {
    const check = validateEvent(raw);
    if (check.ok) {
      valid.push({ index, event: check.event });
    } else {
      const id = (raw as { eventId?: unknown } | null)?.eventId;
      results[index] = {
        eventId: typeof id === "string" ? id : null,
        status: "REJECTED",
        error: "INVALID_EVENT",
        message: check.message,
      };
    }
  });

  const authors = await store.getDevices([...new Set(valid.map(v => v.event.deviceId))]);
  const accepted: { index: number; event: SyncEvent }[] = [];
  for (const item of valid) {
    const e = item.event;
    const author = authors.get(e.deviceId);
    if (!author) {
      results[item.index] = {
        eventId: e.eventId,
        status: "REJECTED",
        error: "UNKNOWN_DEVICE",
        message: "The tablet that wrote this event is not registered yet.",
      };
    } else if (author.revokedAt && e.recordedAt >= author.revokedAt) {
      results[item.index] = {
        eventId: e.eventId,
        status: "REJECTED",
        error: "REVOKED_DEVICE",
        message: "Recorded on a tablet after it was revoked.",
      };
    } else if (!verifyEd25519(author.publicKey, eventSigningBytes(e), e.signature)) {
      results[item.index] = {
        eventId: e.eventId,
        status: "REJECTED",
        error: "BAD_SIGNATURE",
        message: "The event's signature does not match its content.",
      };
    } else {
      accepted.push(item);
    }
  }

  const stored = await store.appendEvents(accepted.map(a => a.event), via.deviceId);
  stored.forEach((result, i) => {
    results[accepted[i].index] = result;
  });
  return results as PushResult[];
}

/* ---------------------------------- Pull ---------------------------------- */

export interface PullPage {
  events: PulledEvent[];
  /** Cursor for the next pull: the last serverSeq returned, or `after` when none. */
  next: number;
  more: boolean;
}

export const DEFAULT_PULL_LIMIT = 200;

export async function pullEvents(
  store: SyncStore,
  device: DeviceRecord,
  afterRaw: string | null,
  limitRaw: string | null,
): Promise<PullPage | SyncFailure> {
  const after = afterRaw === null || afterRaw === "" ? 0 : Number(afterRaw);
  const limit = limitRaw === null || limitRaw === "" ? DEFAULT_PULL_LIMIT : Number(limitRaw);
  if (!Number.isSafeInteger(after) || after < 0 || !Number.isInteger(limit) || limit < 1) {
    return { status: 400, error: "BAD_REQUEST", message: "after must be a cursor (0 or more) and limit a positive integer." };
  }
  const size = Math.min(limit, MAX_PULL_LIMIT);
  const rows = await store.pullEvents(device.unit, after, size + 1);
  const events = rows.slice(0, size);
  return { events, next: events.at(-1)?.serverSeq ?? after, more: rows.length > size };
}
