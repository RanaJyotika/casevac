/**
 * CASEVAC sync protocol v1 — tablet side. Must produce byte-identical signing
 * input to the dashboard (admin-dashboard/src/lib/sync/protocol.ts); a shared
 * test vector in __tests__/syncProtocol.test.ts checks this.
 *
 *   Event signed bytes:   "casevac-event-v1\n" + canonicalJson(event without signature)
 *   Request signed bytes: "casevac-request-v1\n" + METHOD + "\n" + path?query + "\n"
 *                         + time + "\n" + base64url(SHA-256(body))
 * Signatures: Ed25519 with this tablet's device key, base64url.
 */
import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { strToU8 } from 'fflate';
import { encodeBase64Url } from '../qr/base64url';

export const EVENT_SIGNING_PREFIX = 'casevac-event-v1\n';
export const REQUEST_SIGNING_PREFIX = 'casevac-request-v1\n';
export const MAX_EVENTS_PER_PUSH = 200;

export type Facility = 'RAP' | 'ADS' | 'FSC';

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

export type UnsignedEvent = Omit<SyncEvent, 'signature'>;

export interface PulledEvent extends SyncEvent {
  serverSeq: number;
}

export function canonicalJson(value: unknown): string {
  if (value === null) {
    return 'null';
  }
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return JSON.stringify(value);
    case 'number':
      if (!Number.isFinite(value)) {
        throw new Error('canonicalJson: non-finite number');
      }
      return JSON.stringify(value);
    case 'object': {
      if (Array.isArray(value)) {
        return `[${value.map(canonicalJson).join(',')}]`;
      }
      const record = value as Record<string, unknown>;
      const keys = Object.keys(record)
        .filter(k => record[k] !== undefined)
        .sort();
      return `{${keys
        .map(k => `${JSON.stringify(k)}:${canonicalJson(record[k])}`)
        .join(',')}}`;
    }
    default:
      throw new Error(`canonicalJson: unsupported ${typeof value}`);
  }
}

export function eventSigningBytes(event: UnsignedEvent): Uint8Array {
  const unsigned: Record<string, unknown> = { ...event };
  delete unsigned.signature;
  return strToU8(EVENT_SIGNING_PREFIX + canonicalJson(unsigned));
}

export function bodyHash(body: string): string {
  return encodeBase64Url(sha256(strToU8(body)));
}

export function requestSigningBytes(
  method: string,
  pathWithQuery: string,
  time: string,
  body: string,
): Uint8Array {
  return strToU8(
    `${REQUEST_SIGNING_PREFIX}${method.toUpperCase()}\n${pathWithQuery}\n${time}\n${bodyHash(
      body,
    )}`,
  );
}

export function signEvent(
  event: UnsignedEvent,
  secretKey: Uint8Array,
): SyncEvent {
  const signature = encodeBase64Url(
    ed25519.sign(eventSigningBytes(event), secretKey),
  );
  return { ...event, signature };
}

export function signRequest(
  method: string,
  pathWithQuery: string,
  time: string,
  body: string,
  secretKey: Uint8Array,
): string {
  return encodeBase64Url(
    ed25519.sign(
      requestSigningBytes(method, pathWithQuery, time, body),
      secretKey,
    ),
  );
}

/**
 * A stable UUID derived from a name (version 8, SHA-256 based). Record IDs
 * like "ASM-…" are not UUIDs; every tablet derives the same episode and
 * casualty IDs from them, so records of one evacuation line up on the server.
 */
export function uuidFromName(kind: string, name: string): string {
  const b = sha256(strToU8(`casevac:${kind}:${name}`)).slice(0, 16);
  // eslint-disable-next-line no-bitwise
  b[6] = (b[6] & 0x0f) | 0x80;
  // eslint-disable-next-line no-bitwise
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(
    12,
    16,
  )}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Short fingerprint of a record's content, to notice edits. */
export function contentHash(value: unknown): string {
  return encodeBase64Url(sha256(strToU8(canonicalJson(value))));
}
