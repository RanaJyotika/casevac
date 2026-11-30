/* eslint-disable no-bitwise */
/**
 * CASEVAC compact codec v1 — a lossless binary form of JSON values, made for
 * the few kilobytes of an NFC patient card (NFC_CARD_FORMAT.md §4).
 *
 * decode(encode(x)) gives back a value whose canonicalJson is byte-for-byte
 * that of x, so an event's Ed25519 signature still verifies after the trip
 * through the card. Nothing is lost or rounded: a string that does not match
 * a packed shape exactly is simply stored as text.
 *
 * Savings come from:
 *   - field names and fixed choices ("payload", "YELLOW", "HELICOPTER") as
 *     1–2 byte dictionary codes;
 *   - lower-case UUIDs as 16 bytes, ISO timestamps as 6, dates and HH:MM as 2;
 *   - integers as variable-length bytes instead of digits.
 *
 * The dictionary is part of the format: entries are only ever APPENDED in a
 * new version, never reordered or removed, or old cards would decode wrongly.
 */
import { strFromU8, strToU8 } from 'fflate';

export const COMPACT_CODEC_VERSION = 1;

/* --------------------------------- Tags --------------------------------- */

const T_NULL = 0x00;
const T_FALSE = 0x01;
const T_TRUE = 0x02;
const T_EMPTY = 0x03;
const T_UINT = 0x04;
const T_NEGINT = 0x05;
const T_FLOAT = 0x06;
const T_TEXT = 0x07;
/** Dictionary entry 128 and above: tag + varint(index − 128). */
const T_DICT_EXT = 0x08;
const T_UUID = 0x09;
const T_TIMESTAMP = 0x0a;
const T_DATE = 0x0b;
const T_CLOCK = 0x0c;
const T_ARRAY = 0x0d;
const T_OBJECT = 0x0e;
/** Dictionary entries 0–127: one byte, 0x80 + index. */
const T_DICT_SHORT = 0x80;

/* ------------------------------ Dictionary ------------------------------ */

/**
 * Version 1. Index = position. The first 128 entries cost one byte each, so
 * they hold the most frequent words: every event field and record field name,
 * event types, facilities, triage colours and common choices.
 */
export const DICTIONARY_V1: readonly string[] = [
  // Sync event envelope (0–11)
  'eventId',
  'casualtyId',
  'episodeId',
  'type',
  'schemaV',
  'payload',
  'supersedes',
  'authorId',
  'facility',
  'deviceId',
  'deviceSeq',
  'recordedAt',
  // Event types (12–16)
  'casualty.registered',
  'assessment.recorded',
  'interventions.recorded',
  'handover.recorded',
  'evacuation.recorded',
  // Shared record fields (17–22)
  'id',
  'patientKeys',
  'patientLabel',
  'recordedBy',
  'assessmentId',
  'remarks',
  // Assessment (23–48)
  'conscious',
  'incident',
  'occurredAt',
  'injuryTime',
  'mechanisms',
  'unknownDetails',
  'injuryCount',
  'status',
  'march',
  'checked',
  'additionalInjury',
  'vitals',
  'hr',
  'rr',
  'bpSys',
  'bpDia',
  'spo2',
  'tempC',
  'tempF',
  'tempUnit',
  'systemicExam',
  'rs',
  'cvs',
  'pa',
  'cns',
  'additionalInfo',
  // Interventions & triage (49–68)
  'interventions',
  'bleedingControl',
  'bleedingMethods',
  'tourniquetTimes',
  'tourniquetTime',
  'airway',
  'breathing',
  'splinting',
  'oxygen',
  'medicationGiven',
  'medications',
  'name',
  'dose',
  'times',
  'time',
  'triage',
  'initialStatus',
  'category',
  'provisionalDiagnosis',
  'injuryLocations',
  // Handover (69–84)
  'interventionsId',
  'place',
  'initiatedAt',
  'officer',
  'source',
  'staffId',
  'displayId',
  'fullName',
  'rank',
  'unit',
  'roleLabel',
  'designation',
  'dateOfBirth',
  'contactPhone',
  'nextAction',
  'nextActionOther',
  // Prepare evacuation (85–94)
  'handoverId',
  'procedure',
  'hospital',
  'destinationNote',
  'evacuatedAt',
  'assistedByMo',
  'assistedByNa',
  'condition',
  'conditionNotes',
  'mode',
  // Field-registered casualty (95–105)
  'tempId',
  'age',
  'sex',
  'bloodGroup',
  'rhFactor',
  'registeredAt',
  'registeredBy',
  'link',
  'credentialId',
  'patientId',
  'enteredId',
  // Frequent values (106–127)
  'RAP',
  'ADS',
  'FSC',
  'RED',
  'YELLOW',
  'GREEN',
  'BLACK',
  'DIRECTORY',
  'MANUAL',
  'CONTINUE_AT_RAP',
  'CONTINUE_AT_ADS',
  'EVACUATE_HIGHER',
  'EVACUATE_TO_ADS',
  'EVACUATE_TO_FSC',
  'EVACUATE_TO_MH',
  'AMBULANCE',
  'HELICOPTER',
  'STRETCHER',
  'RECORDABLE',
  'NOT_RECORDABLE',
  'Tourniquet',
  'Gunshot',
  // Two-byte entries (128+)
  'F',
  'C',
  'MALE',
  'FEMALE',
  'NOT_RECORDED',
  'UNKNOWN',
  'POSITIVE',
  'NEGATIVE',
  'A',
  'B',
  'AB',
  'O',
  'MH',
  'CH',
  'BH',
  'M',
  'R',
  'H',
  'YES',
  'NO',
  'NA',
  'Direct pressure',
  'Pressure bandage',
  'Wound packing',
  'Other',
  'IED',
  'Landmine',
  'Grenade',
  'Artillery / Shelling',
  'Rocket / RPG',
  'Other Explosion',
  'Fragmentation / Shrapnel',
  'Stab / Sharp Object',
  'Fall',
  'Vehicle Accident',
  'Crush',
  'Hit by Object',
  'Physical Assault',
  'Heat / Fire Burn',
  'Electrical Injury',
  'Chemical Exposure',
  'Extreme Heat / Cold',
  'Drowning / Submersion',
  'Animal Bite / Sting',
  'Other Mechanism',
  'Unknown / Not Known',
  'Doctor / Medical Officer',
];

const DICT_INDEX: ReadonlyMap<string, number> = new Map(
  DICTIONARY_V1.map((word, i) => [word, i]),
);

/* ----------------------------- Packed shapes ---------------------------- */

const UUID_LOWER =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ISO_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAY_MS = 86_400_000;
const MAX_UINT48 = 2 ** 48 - 1;

export class CompactCodecError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CompactCodecError';
  }
}

/* -------------------------------- Writer -------------------------------- */

class Writer {
  private buf = new Uint8Array(256);
  private len = 0;

  private ensure(extra: number) {
    if (this.len + extra <= this.buf.length) {
      return;
    }
    let size = this.buf.length * 2;
    while (size < this.len + extra) {
      size *= 2;
    }
    const next = new Uint8Array(size);
    next.set(this.buf.subarray(0, this.len));
    this.buf = next;
  }

  byte(b: number) {
    this.ensure(1);
    this.buf[this.len++] = b & 0xff;
  }

  bytes(b: Uint8Array) {
    this.ensure(b.length);
    this.buf.set(b, this.len);
    this.len += b.length;
  }

  /** Unsigned LEB128 for 0 … 2^53 − 1 (arithmetic, not 32-bit shifts). */
  varint(n: number) {
    let v = n;
    while (v >= 0x80) {
      this.byte(v % 0x80 | 0x80);
      v = Math.floor(v / 0x80);
    }
    this.byte(v);
  }

  /** Big-endian unsigned integer of `size` bytes (size ≤ 6). */
  uint(n: number, size: number) {
    for (let i = size - 1; i >= 0; i--) {
      this.byte(Math.floor(n / 2 ** (8 * i)) % 256);
    }
  }

  result(): Uint8Array {
    return this.buf.slice(0, this.len);
  }
}

/* -------------------------------- Reader -------------------------------- */

class Reader {
  pos = 0;
  constructor(private readonly buf: Uint8Array) {}

  get remaining(): number {
    return this.buf.length - this.pos;
  }

  byte(): number {
    if (this.pos >= this.buf.length) {
      throw new CompactCodecError('Unexpected end of data');
    }
    return this.buf[this.pos++];
  }

  bytes(n: number): Uint8Array {
    if (n < 0 || n > this.remaining) {
      throw new CompactCodecError('Length runs past the end of data');
    }
    const out = this.buf.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }

  varint(): number {
    let result = 0;
    let scale = 1;
    for (let i = 0; i < 8; i++) {
      const b = this.byte();
      result += (b & 0x7f) * scale;
      if (result > Number.MAX_SAFE_INTEGER) {
        throw new CompactCodecError('Number too large');
      }
      if ((b & 0x80) === 0) {
        return result;
      }
      scale *= 0x80;
    }
    throw new CompactCodecError('Number too long');
  }

  uint(size: number): number {
    let n = 0;
    for (let i = 0; i < size; i++) {
      n = n * 256 + this.byte();
    }
    return n;
  }
}

/* -------------------------------- Encode -------------------------------- */

function encodeString(w: Writer, s: string) {
  if (s === '') {
    w.byte(T_EMPTY);
    return;
  }
  const index = DICT_INDEX.get(s);
  if (index !== undefined) {
    if (index < 128) {
      w.byte(T_DICT_SHORT + index);
    } else {
      w.byte(T_DICT_EXT);
      w.varint(index - 128);
    }
    return;
  }
  if (UUID_LOWER.test(s)) {
    w.byte(T_UUID);
    const hex = s.replace(/-/g, '');
    for (let i = 0; i < 32; i += 2) {
      w.byte(parseInt(hex.slice(i, i + 2), 16));
    }
    return;
  }
  if (ISO_MS.test(s)) {
    const ms = Date.parse(s);
    if (
      Number.isSafeInteger(ms) &&
      ms >= 0 &&
      ms <= MAX_UINT48 &&
      new Date(ms).toISOString() === s
    ) {
      w.byte(T_TIMESTAMP);
      w.uint(ms, 6);
      return;
    }
  }
  if (ISO_DATE.test(s)) {
    const ms = Date.parse(`${s}T00:00:00.000Z`);
    const days = ms / DAY_MS;
    if (
      Number.isSafeInteger(days) &&
      days >= 0 &&
      days <= 0xffff &&
      new Date(ms).toISOString().slice(0, 10) === s
    ) {
      w.byte(T_DATE);
      w.uint(days, 2);
      return;
    }
  }
  if (CLOCK.test(s)) {
    w.byte(T_CLOCK);
    w.uint(Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5)), 2);
    return;
  }
  const utf8 = strToU8(s);
  w.byte(T_TEXT);
  w.varint(utf8.length);
  w.bytes(utf8);
}

function encodeNumber(w: Writer, n: number) {
  if (!Number.isFinite(n)) {
    // JSON (and so the signature) cannot carry NaN or Infinity.
    throw new CompactCodecError('Cannot encode a non-finite number');
  }
  if (Number.isSafeInteger(n)) {
    if (n >= 0) {
      w.byte(T_UINT);
      w.varint(n);
    } else {
      w.byte(T_NEGINT);
      w.varint(-n);
    }
    return;
  }
  w.byte(T_FLOAT);
  const b = new Uint8Array(8);
  new DataView(b.buffer).setFloat64(0, n, false);
  w.bytes(b);
}

function encodeValue(w: Writer, value: unknown, depth: number) {
  if (depth > MAX_DEPTH) {
    throw new CompactCodecError('Value nested too deeply');
  }
  if (value === null) {
    w.byte(T_NULL);
    return;
  }
  switch (typeof value) {
    case 'boolean':
      w.byte(value ? T_TRUE : T_FALSE);
      return;
    case 'number':
      encodeNumber(w, value);
      return;
    case 'string':
      encodeString(w, value);
      return;
    case 'object': {
      if (Array.isArray(value)) {
        w.byte(T_ARRAY);
        w.varint(value.length);
        // As JSON does: a missing array item is null.
        value.forEach(item =>
          encodeValue(w, item === undefined ? null : item, depth + 1),
        );
        return;
      }
      const record = value as Record<string, unknown>;
      // As JSON does: undefined members are left out.
      const keys = Object.keys(record).filter(k => record[k] !== undefined);
      w.byte(T_OBJECT);
      w.varint(keys.length);
      for (const k of keys) {
        encodeString(w, k);
        encodeValue(w, record[k], depth + 1);
      }
      return;
    }
    default:
      throw new CompactCodecError(`Cannot encode a ${typeof value}`);
  }
}

const MAX_DEPTH = 32;

/** JSON value → compact bytes. Throws CompactCodecError for non-JSON input. */
export function encodeCompact(value: unknown): Uint8Array {
  const w = new Writer();
  encodeValue(w, value, 0);
  return w.result();
}

/* -------------------------------- Decode -------------------------------- */

function pad(n: number, width: number): string {
  return String(n).padStart(width, '0');
}

function decodeValue(r: Reader, depth: number): unknown {
  if (depth > MAX_DEPTH) {
    throw new CompactCodecError('Value nested too deeply');
  }
  const tag = r.byte();
  if (tag >= T_DICT_SHORT) {
    return dictionaryWord(tag - T_DICT_SHORT);
  }
  switch (tag) {
    case T_NULL:
      return null;
    case T_FALSE:
      return false;
    case T_TRUE:
      return true;
    case T_EMPTY:
      return '';
    case T_UINT:
      return r.varint();
    case T_NEGINT: {
      const n = r.varint();
      if (n === 0) {
        throw new CompactCodecError('Negative zero is not a valid integer');
      }
      return -n;
    }
    case T_FLOAT: {
      const b = r.bytes(8);
      const n = new DataView(b.buffer, b.byteOffset, 8).getFloat64(0, false);
      if (!Number.isFinite(n) || Number.isSafeInteger(n)) {
        // The encoder never writes these as floats: reject a second encoding.
        throw new CompactCodecError('Invalid float');
      }
      return n;
    }
    case T_TEXT: {
      const len = r.varint();
      return strFromU8(r.bytes(len));
    }
    case T_DICT_EXT:
      return dictionaryWord(r.varint() + 128);
    case T_UUID: {
      const hex = Array.from(r.bytes(16), b =>
        b.toString(16).padStart(2, '0'),
      ).join('');
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(
        12,
        16,
      )}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    }
    case T_TIMESTAMP:
      return new Date(r.uint(6)).toISOString();
    case T_DATE:
      return new Date(r.uint(2) * DAY_MS).toISOString().slice(0, 10);
    case T_CLOCK: {
      const minutes = r.uint(2);
      if (minutes >= 24 * 60) {
        throw new CompactCodecError('Invalid time of day');
      }
      return `${pad(Math.floor(minutes / 60), 2)}:${pad(minutes % 60, 2)}`;
    }
    case T_ARRAY: {
      const count = r.varint();
      if (count > r.remaining) {
        throw new CompactCodecError('Array longer than the data');
      }
      const out: unknown[] = [];
      for (let i = 0; i < count; i++) {
        out.push(decodeValue(r, depth + 1));
      }
      return out;
    }
    case T_OBJECT: {
      const count = r.varint();
      if (count > r.remaining) {
        throw new CompactCodecError('Object longer than the data');
      }
      const out: Record<string, unknown> = {};
      for (let i = 0; i < count; i++) {
        const key = decodeValue(r, depth + 1);
        if (typeof key !== 'string') {
          throw new CompactCodecError('Object key is not text');
        }
        // defineProperty: a key named "__proto__" stays an ordinary field.
        Object.defineProperty(out, key, {
          value: decodeValue(r, depth + 1),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
      return out;
    }
    default:
      throw new CompactCodecError(`Unknown tag 0x${tag.toString(16)}`);
  }
}

function dictionaryWord(index: number): string {
  const word = DICTIONARY_V1[index];
  if (word === undefined) {
    throw new CompactCodecError(`Unknown dictionary entry ${index}`);
  }
  return word;
}

/** Compact bytes → JSON value. Throws CompactCodecError on any malformed input. */
export function decodeCompact(bytes: Uint8Array): unknown {
  const r = new Reader(bytes);
  const value = decodeValue(r, 0);
  if (r.remaining !== 0) {
    throw new CompactCodecError('Unexpected bytes after the value');
  }
  return value;
}
