/**
 * CASEVAC sync protocol v1 — the contract between tablets and this server.
 * The tablet (CasevacMobile) must produce byte-identical signing input.
 *
 * EVENT
 *   Wire form (JSON, camelCase):
 *     { eventId, casualtyId, episodeId|null, type, schemaV, payload, supersedes[],
 *       authorId, facility, deviceId, deviceSeq, recordedAt, signature }
 *   Signed bytes: UTF-8 of "casevac-event-v1\n" + canonicalJson(event without `signature`)
 *   Signature: Ed25519 by the key registered for `deviceId`, base64url (86 chars).
 *   UUIDs are lower-case; recordedAt is exactly Date.prototype.toISOString()
 *   format (UTC, milliseconds, "Z"), so it round-trips through the database
 *   unchanged and other tablets can re-check the signature after a pull.
 *
 * REQUEST (push and pull)
 *   Headers: X-Casevac-Device: <deviceId>
 *            X-Casevac-Time: <ISO time, tablet clock corrected by serverTime>
 *            X-Casevac-Signature: base64url Ed25519 over the UTF-8 of
 *              "casevac-request-v1\n" + METHOD + "\n" + path?query + "\n" + time + "\n"
 *              + base64url(SHA-256(body bytes))          (empty body → hash of "")
 *
 * canonicalJson: object keys sorted (JavaScript default string order), no
 * whitespace, `undefined` members dropped, numbers as JSON.stringify writes
 * them; non-finite numbers are not allowed.
 */
import { createHash } from "node:crypto";

export const EVENT_SIGNING_PREFIX = "casevac-event-v1\n";
export const REQUEST_SIGNING_PREFIX = "casevac-request-v1\n";

export const FACILITIES = ["RAP", "ADS", "FSC"] as const;
export type Facility = (typeof FACILITIES)[number];

/** Limits that keep one request small enough for a field link. */
export const MAX_EVENTS_PER_PUSH = 200;
export const MAX_PUSH_BODY_BYTES = 2 * 1024 * 1024;
export const MAX_PAYLOAD_BYTES = 64 * 1024;
export const MAX_PULL_LIMIT = 500;
/** Allowed difference between the tablet's corrected clock and the server's. */
export const MAX_CLOCK_SKEW_MS = 10 * 60 * 1000;

export interface SyncEvent {
  eventId: string;
  casualtyId: string;
  episodeId: string | null;
  type: string;
  schemaV: number;
  payload: Record<string, unknown>;
  supersedes: string[];
  authorId: string;
  facility: Facility;
  deviceId: string;
  deviceSeq: number;
  recordedAt: string;
  signature: string;
}

/** An event as returned by a pull: plus the server's cursor position. */
export interface PulledEvent extends SyncEvent {
  serverSeq: number;
}

export function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "string":
    case "boolean":
      return JSON.stringify(value);
    case "number":
      if (!Number.isFinite(value)) throw new Error("canonicalJson: non-finite number");
      return JSON.stringify(value);
    case "object": {
      if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
      const record = value as Record<string, unknown>;
      const keys = Object.keys(record)
        .filter(k => record[k] !== undefined)
        .sort();
      return `{${keys.map(k => `${JSON.stringify(k)}:${canonicalJson(record[k])}`).join(",")}}`;
    }
    default:
      throw new Error(`canonicalJson: unsupported ${typeof value}`);
  }
}

export function eventSigningBytes(event: Omit<SyncEvent, "signature"> & { signature?: string }): Buffer {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { signature, ...unsigned } = event;
  return Buffer.from(EVENT_SIGNING_PREFIX + canonicalJson(unsigned), "utf8");
}

export function bodyHash(body: string | Buffer): string {
  return createHash("sha256").update(body).digest("base64url");
}

export function requestSigningBytes(method: string, pathWithQuery: string, time: string, body: string | Buffer): Buffer {
  return Buffer.from(
    `${REQUEST_SIGNING_PREFIX}${method.toUpperCase()}\n${pathWithQuery}\n${time}\n${bodyHash(body)}`,
    "utf8",
  );
}

/* ------------------------------ Validation ------------------------------ */

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const EVENT_TYPE = /^[a-z][a-z_]*\.[a-z][a-z_]*$/;
const ISO_UTC_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const BASE64URL_SIG = /^[A-Za-z0-9_-]{86}$/;
const AUTHOR_ID = /^[A-Za-z0-9-]{1,40}$/;

export type EventCheck = { ok: true; event: SyncEvent } | { ok: false; message: string };

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Checks shape only; the signature is verified separately. */
export function validateEvent(raw: unknown): EventCheck {
  if (!isRecord(raw)) return { ok: false, message: "Event must be an object." };
  const e = raw;
  const allowed = new Set([
    "eventId", "casualtyId", "episodeId", "type", "schemaV", "payload", "supersedes",
    "authorId", "facility", "deviceId", "deviceSeq", "recordedAt", "signature",
  ]);
  const extra = Object.keys(e).filter(k => !allowed.has(k));
  if (extra.length > 0) return { ok: false, message: `Unknown field(s): ${extra.join(", ")}.` };

  if (typeof e.eventId !== "string" || !UUID.test(e.eventId)) return { ok: false, message: "eventId must be a lower-case UUID." };
  if (typeof e.casualtyId !== "string" || !UUID.test(e.casualtyId)) return { ok: false, message: "casualtyId must be a lower-case UUID." };
  if (e.episodeId !== null && (typeof e.episodeId !== "string" || !UUID.test(e.episodeId))) {
    return { ok: false, message: "episodeId must be a lower-case UUID or null." };
  }
  if (typeof e.type !== "string" || !EVENT_TYPE.test(e.type) || e.type.length > 64) {
    return { ok: false, message: "type must look like 'assessment.recorded'." };
  }
  if (!Number.isInteger(e.schemaV) || (e.schemaV as number) < 1 || (e.schemaV as number) > 1000) {
    return { ok: false, message: "schemaV must be an integer from 1 to 1000." };
  }
  if (!isRecord(e.payload)) return { ok: false, message: "payload must be an object." };
  let payloadJson: string;
  try {
    payloadJson = canonicalJson(e.payload);
  } catch (error) {
    return { ok: false, message: `payload: ${(error as Error).message}.` };
  }
  if (Buffer.byteLength(payloadJson, "utf8") > MAX_PAYLOAD_BYTES) return { ok: false, message: "payload is too large." };
  if (!Array.isArray(e.supersedes) || e.supersedes.length > 20 || !e.supersedes.every(s => typeof s === "string" && UUID.test(s))) {
    return { ok: false, message: "supersedes must be a list of at most 20 lower-case UUIDs." };
  }
  if (typeof e.authorId !== "string" || !AUTHOR_ID.test(e.authorId)) return { ok: false, message: "authorId is not valid." };
  if (typeof e.facility !== "string" || !(FACILITIES as readonly string[]).includes(e.facility)) {
    return { ok: false, message: "facility must be RAP, ADS or FSC." };
  }
  if (typeof e.deviceId !== "string" || !UUID.test(e.deviceId)) return { ok: false, message: "deviceId must be a lower-case UUID." };
  if (!Number.isSafeInteger(e.deviceSeq) || (e.deviceSeq as number) < 1) {
    return { ok: false, message: "deviceSeq must be a positive integer." };
  }
  if (
    typeof e.recordedAt !== "string" ||
    !ISO_UTC_MS.test(e.recordedAt) ||
    new Date(e.recordedAt).toISOString() !== e.recordedAt
  ) {
    return { ok: false, message: "recordedAt must be a UTC time like 2026-11-25T10:02:03.409Z." };
  }
  if (typeof e.signature !== "string" || !BASE64URL_SIG.test(e.signature)) {
    return { ok: false, message: "signature must be 64 bytes, base64url." };
  }
  return { ok: true, event: e as unknown as SyncEvent };
}
