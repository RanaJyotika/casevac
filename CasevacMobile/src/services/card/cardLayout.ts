/**
 * CASEVAC patient card — MIFARE DESFire EV3 8K layout (NFC_CARD_FORMAT.md §2–3).
 * Mobile copy of the shared contract; the dashboard copy is
 * admin-dashboard/src/lib/domain/card-format.ts. Both pin the same identity
 * file test vector, as the QR format does.
 *
 * Like a bus card: the admin's issuing desk is the only "recharge counter"
 * (writes the identity); doctors' tablets are the validators (read every
 * entry, append new ones, never change or delete old ones).
 */

/** DESFire application ID "CVC" (3 bytes, sent least significant first). */
export const CARD_AID = 0x435643;

export const IDENTITY_FILE_NO = 0x01;
export const RECORD_LOG_FILE_NO = 0x02;

/** Standard data file holding the signed patient credential. */
export const IDENTITY_FILE_SIZE = 256;
/** Linear record file: one envelope spans one or more whole records. */
export const RECORD_SIZE = 128;
export const MAX_RECORDS = 56;
export const RECORD_LOG_CAPACITY = RECORD_SIZE * MAX_RECORDS; // 7,168 bytes

/** AES-128 application keys, by number. */
export const KEY_APP_MASTER = 0;
export const KEY_ISSUER = 1;
export const KEY_READ = 2;
export const KEY_APPEND = 3;
export const APP_KEY_COUNT = 4;

export type CardRole = 'ADMIN_DESK' | 'TABLET';

/** Which keys each role ever holds. Tablets never get 0 or 1. */
export const KEYS_BY_ROLE: Readonly<Record<CardRole, readonly number[]>> = {
  ADMIN_DESK: [KEY_APP_MASTER, KEY_ISSUER, KEY_READ],
  TABLET: [KEY_READ, KEY_APPEND],
};

/**
 * DESFire access rights per file: which key may Read, Write, Read&Write and
 * Change access rights. On a linear record file "Write" can only append a
 * new record; clearing the file needs Read&Write — the issuer's key.
 */
export interface FileAccess {
  read: number;
  write: number;
  readWrite: number;
  change: number;
}

export const IDENTITY_FILE_ACCESS: FileAccess = {
  read: KEY_READ,
  write: KEY_ISSUER,
  readWrite: KEY_ISSUER,
  change: KEY_APP_MASTER,
};

export const RECORD_LOG_ACCESS: FileAccess = {
  read: KEY_READ,
  write: KEY_APPEND,
  readWrite: KEY_ISSUER,
  change: KEY_APP_MASTER,
};

/** Both files: DESFire "full" mode — encrypted and MACed on the air. */
export const COMM_MODE_FULL = 0x03;

/** DESFire's 2-byte access-rights field: Read|Write in byte 1, RW|Change in byte 0. */
export function accessRightsBytes(a: FileAccess): Uint8Array {
  // eslint-disable-next-line no-bitwise
  return Uint8Array.of((a.readWrite << 4) | a.change, (a.read << 4) | a.write);
}

/* ---------------------------- Identity file ---------------------------- */

/**
 * 256 bytes: "CI" · version 1 · payload length · the signed credential text
 * exactly as printed in the wristband QR · zero padding. The tablet verifies
 * the text with the same code as a scanned QR.
 */
const IDENTITY_MAGIC = [0x43, 0x49]; // "CI"
const IDENTITY_VERSION = 1;
const IDENTITY_HEADER = 4;
export const MAX_CREDENTIAL_LENGTH = IDENTITY_FILE_SIZE - IDENTITY_HEADER;

export function encodeIdentityFile(credentialPayload: string): Uint8Array {
  if (!/^[\x21-\x7e]+$/.test(credentialPayload)) {
    throw new Error('Credential payload must be printable ASCII');
  }
  if (credentialPayload.length > MAX_CREDENTIAL_LENGTH) {
    throw new Error('Credential payload too long for the identity file');
  }
  const out = new Uint8Array(IDENTITY_FILE_SIZE);
  out[0] = IDENTITY_MAGIC[0];
  out[1] = IDENTITY_MAGIC[1];
  out[2] = IDENTITY_VERSION;
  out[3] = credentialPayload.length;
  for (let i = 0; i < credentialPayload.length; i++) {
    out[IDENTITY_HEADER + i] = credentialPayload.charCodeAt(i);
  }
  return out;
}

export type IdentityFileResult =
  | { ok: true; credentialPayload: string }
  | { ok: false; reason: 'NOT_CASEVAC' | 'UNSUPPORTED_VERSION' | 'MALFORMED' };

/** Reads the credential text back. Does NOT verify it — identifyPatient does. */
export function parseIdentityFile(bytes: Uint8Array): IdentityFileResult {
  if (
    bytes.length < IDENTITY_HEADER ||
    bytes[0] !== IDENTITY_MAGIC[0] ||
    bytes[1] !== IDENTITY_MAGIC[1]
  ) {
    return { ok: false, reason: 'NOT_CASEVAC' };
  }
  if (bytes[2] !== IDENTITY_VERSION) {
    return { ok: false, reason: 'UNSUPPORTED_VERSION' };
  }
  const len = bytes[3];
  if (
    len === 0 ||
    len > MAX_CREDENTIAL_LENGTH ||
    IDENTITY_HEADER + len > bytes.length
  ) {
    return { ok: false, reason: 'MALFORMED' };
  }
  let text = '';
  for (let i = 0; i < len; i++) {
    const c = bytes[IDENTITY_HEADER + i];
    if (c < 0x21 || c > 0x7e) {
      return { ok: false, reason: 'MALFORMED' };
    }
    text += String.fromCharCode(c);
  }
  for (let i = IDENTITY_HEADER + len; i < bytes.length; i++) {
    if (bytes[i] !== 0) {
      return { ok: false, reason: 'MALFORMED' };
    }
  }
  return { ok: true, credentialPayload: text };
}
