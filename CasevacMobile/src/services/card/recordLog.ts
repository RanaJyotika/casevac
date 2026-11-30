/**
 * The card's record log (NFC_CARD_FORMAT.md §5): append-only envelopes, one
 * per "Write to card", each holding the signed sync events that tablet
 * created since the card last saw it.
 *
 * Envelope bytes (starts on a record boundary, zero-padded to whole records):
 *
 *   header (clear, authenticated)
 *     "CW" · version 1 · flags · seq (u16) · body length (u16)
 *     · keyId length (u8) · keyId (ASCII) · check = SHA-256(header)[0..4]
 *   body
 *     nonce (24) · XChaCha20-Poly1305(unit key, nonce, AAD = header ‖ card UID)
 *
 *   plaintext (deflated when flags bit 0 is set)
 *     writer public key (32) · writtenAt ms (u48) · event count (varint)
 *     · per event: compact length (varint) · compact event (no signature)
 *       · Ed25519 signature (64)
 *
 * Every event keeps the signature its tablet made for sync, so a tablet that
 * reads it from a card can later pass it to the server unchanged.
 *
 * A write can be torn between records (each DESFire record commits on its
 * own). Readers therefore scan record by record: a header that does not check
 * out or a body that does not decrypt marks that record as unreadable, and the
 * scan moves on to the next record, where the retried envelope begins.
 */
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { deflateSync, inflateSync } from 'fflate';
import type { TransferKey } from '../identity/provisioningStore';
import { decodeBase64Url, encodeBase64Url } from '../qr/base64url';
import {
  eventSigningBytes,
  type SyncEvent,
  type UnsignedEvent,
} from '../sync/protocol';
import { randomBytes } from '../transfer/random';
import { MAX_RECORDS, RECORD_SIZE } from './cardLayout';
import { decodeCompact, encodeCompact } from './compactCodec';

const MAGIC_0 = 0x43; // "C"
const MAGIC_1 = 0x57; // "W"
export const ENVELOPE_VERSION = 1;
const FLAG_DEFLATE = 0x01;
const NONCE = 24;
const TAG = 16;
const SIGNATURE = 64;
const PUBLIC_KEY = 32;
const CHECK = 4;
const MAX_KEY_ID = 32;

export type CardLogErrorCode =
  | 'CARD_FULL'
  | 'NOT_SIGNED_BY_WRITER'
  | 'NO_EVENTS'
  | 'BAD_KEY_ID'
  | 'BAD_CARD_UID';

export class CardLogError extends Error {
  constructor(public readonly code: CardLogErrorCode, message: string) {
    super(message);
    this.name = 'CardLogError';
  }
}

export interface Writer {
  secretKey: Uint8Array;
  publicKey: Uint8Array;
}

export interface BuildEnvelopeInput {
  /** Signed events, all made by `writer` (its sync device key). */
  events: readonly SyncEvent[];
  writer: Writer;
  unitKey: TransferKey;
  /** The card's real 7-byte UID (read after authentication). */
  cardUid: Uint8Array;
  /** How many readable envelopes the card already holds. */
  seq: number;
  writtenAt: number;
  /** Tests only: a fixed nonce for reproducible bytes. */
  nonce?: Uint8Array;
}

/* ------------------------------- Helpers ------------------------------- */

function varint(n: number): number[] {
  const out: number[] = [];
  let v = n;
  while (v >= 0x80) {
    // eslint-disable-next-line no-bitwise
    out.push(v % 0x80 | 0x80);
    v = Math.floor(v / 0x80);
  }
  out.push(v);
  return out;
}

function readVarint(b: Uint8Array, pos: number): [number, number] {
  let result = 0;
  let scale = 1;
  for (let i = 0; i < 4 && pos + i < b.length; i++) {
    const byte = b[pos + i];
    // eslint-disable-next-line no-bitwise
    result += (byte & 0x7f) * scale;
    // eslint-disable-next-line no-bitwise
    if ((byte & 0x80) === 0) {
      return [result, pos + i + 1];
    }
    scale *= 0x80;
  }
  throw new Error('bad varint');
}

function concat(parts: readonly (Uint8Array | number[])[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function u16(n: number): number[] {
  return [Math.floor(n / 256), n % 256];
}

function u48(n: number): number[] {
  const out: number[] = [];
  for (let i = 5; i >= 0; i--) {
    out.push(Math.floor(n / 2 ** (8 * i)) % 256);
  }
  return out;
}

function readU48(b: Uint8Array, pos: number): number {
  let n = 0;
  for (let i = 0; i < 6; i++) {
    n = n * 256 + b[pos + i];
  }
  return n;
}

function asciiBytes(s: string): number[] {
  return Array.from(s, c => c.charCodeAt(0));
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

function checkUid(uid: Uint8Array) {
  if (uid.length !== 7) {
    throw new CardLogError('BAD_CARD_UID', 'A DESFire card UID is 7 bytes.');
  }
}

function headerBytes(
  flags: number,
  seq: number,
  bodyLength: number,
  keyId: string,
): Uint8Array {
  const head = concat([
    [MAGIC_0, MAGIC_1, ENVELOPE_VERSION, flags],
    u16(seq),
    u16(bodyLength),
    [keyId.length],
    asciiBytes(keyId),
  ]);
  return concat([head, sha256(head).subarray(0, CHECK)]);
}

/* -------------------------------- Build -------------------------------- */

/** Records an envelope of `bytes` occupies on the card. */
export function recordsNeeded(bytes: number): number {
  return Math.ceil(bytes / RECORD_SIZE);
}

/**
 * Seals the writer's new events into one envelope. Throws CardLogError when
 * an event is not signed by this writer (only a tablet's own events go on the
 * card under its key) or the result would not fit `freeRecords`.
 */
export async function buildEnvelope(
  input: BuildEnvelopeInput,
  freeRecords: number = MAX_RECORDS,
): Promise<Uint8Array> {
  const { events, writer, unitKey, cardUid, seq, writtenAt } = input;
  checkUid(cardUid);
  if (events.length === 0) {
    throw new CardLogError('NO_EVENTS', 'Nothing new to write to the card.');
  }
  if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(unitKey.keyId)) {
    throw new CardLogError('BAD_KEY_ID', 'Unit key ID cannot go on a card.');
  }
  const entries: (Uint8Array | number[])[] = [];
  for (const event of events) {
    const { signature, ...unsigned } = event;
    const sig = decodeBase64Url(signature);
    if (
      !sig ||
      sig.length !== SIGNATURE ||
      !ed25519.verify(sig, eventSigningBytes(unsigned), writer.publicKey)
    ) {
      throw new CardLogError(
        'NOT_SIGNED_BY_WRITER',
        'An event on this tablet is not signed by this tablet; it cannot go on the card.',
      );
    }
    const compact = encodeCompact(unsigned);
    entries.push(varint(compact.length), compact, sig);
  }
  const plain = concat([
    writer.publicKey,
    u48(writtenAt),
    varint(events.length),
    ...entries,
  ]);
  const deflated = deflateSync(plain, { level: 9 });
  const useDeflate = deflated.length < plain.length;
  const body = useDeflate ? deflated : plain;
  const flags = useDeflate ? FLAG_DEFLATE : 0;

  const bodyLength = NONCE + body.length + TAG;
  if (bodyLength > 0xffff) {
    throw new CardLogError(
      'CARD_FULL',
      'This record is too large for the card.',
    );
  }
  const header = headerBytes(flags, seq, bodyLength, unitKey.keyId);
  const nonce = input.nonce ?? (await randomBytes(NONCE));
  const sealed = xchacha20poly1305(
    unitKey.key,
    nonce,
    concat([header, cardUid]),
  ).encrypt(body);
  const envelope = concat([header, nonce, sealed]);
  if (recordsNeeded(envelope.length) > freeRecords) {
    throw new CardLogError(
      'CARD_FULL',
      `The card is full: this write needs ${recordsNeeded(
        envelope.length,
      )} records and ${freeRecords} are free.`,
    );
  }
  return envelope;
}

/** Cuts an envelope into whole, zero-padded card records. */
export function toRecords(envelope: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (let at = 0; at < envelope.length; at += RECORD_SIZE) {
    const record = new Uint8Array(RECORD_SIZE);
    record.set(envelope.subarray(at, at + RECORD_SIZE));
    out.push(record);
  }
  return out;
}

/* -------------------------------- Read -------------------------------- */

export interface CardEnvelope {
  /** Position among the readable envelopes on this card (0 = first write). */
  index: number;
  /** The seq the writer saw; differs from index when writes went missing. */
  seq: number;
  writerPublicKey: Uint8Array;
  writtenAt: string;
  events: SyncEvent[];
  /** Records this envelope occupies, first to last. */
  records: [number, number];
}

export type CardLogProblem =
  | { kind: 'UNREADABLE_RECORD'; record: number }
  | { kind: 'UNKNOWN_KEY'; record: number; keyId: string }
  | { kind: 'BAD_SIGNATURE'; record: number }
  | { kind: 'OUT_OF_ORDER'; record: number; expected: number; found: number };

export interface CardLog {
  envelopes: CardEnvelope[];
  problems: CardLogProblem[];
  usedRecords: number;
  freeRecords: number;
}

interface ParsedHeader {
  flags: number;
  seq: number;
  bodyLength: number;
  keyId: string;
  length: number;
}

function parseHeader(b: Uint8Array): ParsedHeader | null {
  if (b.length < 9 || b[0] !== MAGIC_0 || b[1] !== MAGIC_1) {
    return null;
  }
  if (b[2] !== ENVELOPE_VERSION) {
    return null;
  }
  const keyLen = b[8];
  const length = 9 + keyLen + CHECK;
  if (keyLen === 0 || keyLen > MAX_KEY_ID || b.length < length) {
    return null;
  }
  const head = b.subarray(0, 9 + keyLen);
  if (
    !sameBytes(sha256(head).subarray(0, CHECK), b.subarray(9 + keyLen, length))
  ) {
    return null;
  }
  return {
    flags: b[3],
    seq: b[4] * 256 + b[5],
    bodyLength: b[6] * 256 + b[7],
    keyId: String.fromCharCode(...b.subarray(9, 9 + keyLen)),
    length,
  };
}

function isEmptyRecord(r: Uint8Array): boolean {
  return r.every(b => b === 0);
}

function openBody(
  plain: Uint8Array,
): Omit<CardEnvelope, 'index' | 'seq' | 'records'> | 'BAD_SIGNATURE' | null {
  try {
    const writerPublicKey = plain.slice(0, PUBLIC_KEY);
    const writtenAt = new Date(readU48(plain, PUBLIC_KEY)).toISOString();
    let [count, pos] = readVarint(plain, PUBLIC_KEY + 6);
    const events: SyncEvent[] = [];
    while (count-- > 0) {
      const [len, at] = readVarint(plain, pos);
      if (at + len + SIGNATURE > plain.length) {
        return null;
      }
      const unsigned = decodeCompact(plain.subarray(at, at + len));
      const sig = plain.subarray(at + len, at + len + SIGNATURE);
      pos = at + len + SIGNATURE;
      if (
        !unsigned ||
        typeof unsigned !== 'object' ||
        Array.isArray(unsigned)
      ) {
        return null;
      }
      if (
        !ed25519.verify(
          sig,
          eventSigningBytes(unsigned as UnsignedEvent),
          writerPublicKey,
        )
      ) {
        return 'BAD_SIGNATURE';
      }
      events.push({
        ...(unsigned as UnsignedEvent),
        signature: encodeBase64Url(sig),
      });
    }
    if (pos !== plain.length) {
      return null;
    }
    return { writerPublicKey, writtenAt, events };
  } catch {
    return null;
  }
}

/**
 * Reads every record of the log. `keys` = the unit keys this tablet holds
 * (more than one during a key change). Never throws for card content: what
 * cannot be read is reported in `problems` and skipped.
 */
export function readRecordLog(
  records: readonly Uint8Array[],
  cardUid: Uint8Array,
  keys: readonly TransferKey[],
): CardLog {
  checkUid(cardUid);
  const envelopes: CardEnvelope[] = [];
  const problems: CardLogProblem[] = [];
  let used = records.length;
  // Trailing all-zero records were never written (a reader may pass the
  // file's full capacity).
  while (used > 0 && isEmptyRecord(records[used - 1])) {
    used--;
  }
  let i = 0;
  while (i < used) {
    const header = parseHeader(records[i]);
    if (!header) {
      problems.push({ kind: 'UNREADABLE_RECORD', record: i });
      i++;
      continue;
    }
    const total = header.length + header.bodyLength;
    const span = recordsNeeded(total);
    if (i + span > used) {
      problems.push({ kind: 'UNREADABLE_RECORD', record: i });
      i++;
      continue;
    }
    const key = keys.find(k => k.keyId === header.keyId);
    if (!key) {
      problems.push({ kind: 'UNKNOWN_KEY', record: i, keyId: header.keyId });
      i += span;
      continue;
    }
    const bytes = concat(records.slice(i, i + span)).subarray(0, total);
    const head = bytes.subarray(0, header.length);
    const nonce = bytes.subarray(header.length, header.length + NONCE);
    let body: Uint8Array;
    try {
      body = xchacha20poly1305(key.key, nonce, concat([head, cardUid])).decrypt(
        bytes.subarray(header.length + NONCE),
      );
    } catch {
      // Torn write, another card's envelope, or tampering.
      problems.push({ kind: 'UNREADABLE_RECORD', record: i });
      i++;
      continue;
    }
    let plain: Uint8Array;
    try {
      // eslint-disable-next-line no-bitwise
      plain = header.flags & FLAG_DEFLATE ? inflateSync(body) : body;
    } catch {
      problems.push({ kind: 'UNREADABLE_RECORD', record: i });
      i += span;
      continue;
    }
    const opened = openBody(plain);
    if (opened === 'BAD_SIGNATURE') {
      problems.push({ kind: 'BAD_SIGNATURE', record: i });
      i += span;
      continue;
    }
    if (!opened) {
      problems.push({ kind: 'UNREADABLE_RECORD', record: i });
      i += span;
      continue;
    }
    const index = envelopes.length;
    if (header.seq !== index) {
      problems.push({
        kind: 'OUT_OF_ORDER',
        record: i,
        expected: index,
        found: header.seq,
      });
    }
    envelopes.push({
      ...opened,
      index,
      seq: header.seq,
      records: [i, i + span - 1],
    });
    i += span;
  }
  return {
    envelopes,
    problems,
    usedRecords: used,
    freeRecords: MAX_RECORDS - used,
  };
}
