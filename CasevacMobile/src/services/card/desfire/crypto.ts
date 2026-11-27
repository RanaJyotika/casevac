/* eslint-disable no-bitwise */
/**
 * AES building blocks for MIFARE DESFire EV2/EV3 secure messaging and NXP
 * AN10922 key diversification. Pure TypeScript on @noble/ciphers, so the same
 * code runs on the tablet (Hermes) and in the desk writer (Node).
 */
import { cbc, cmac as nobleCmac, ecb } from '@noble/ciphers/aes.js';

export const BLOCK = 16;

export function concat(...parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export function xor(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length);
  for (let i = 0; i < a.length; i++) {
    out[i] = a[i] ^ b[i];
  }
  return out;
}

export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export function fromHex(hex: string): Uint8Array {
  const clean = hex.replace(/\s+/g, '');
  if (clean.length % 2 !== 0 || /[^0-9a-fA-F]/.test(clean)) {
    throw new Error('Invalid hex');
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, b => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
}

function checkKey(key: Uint8Array) {
  if (key.length !== BLOCK) {
    throw new Error('AES-128 key must be 16 bytes');
  }
}

/** One AES-128 block encryption (ECB). */
export function encryptBlock(key: Uint8Array, block: Uint8Array): Uint8Array {
  checkKey(key);
  return ecb(key, { disablePadding: true }).encrypt(block);
}

/** AES-128-CBC over whole blocks, no padding. */
export function cbcEncrypt(
  key: Uint8Array,
  iv: Uint8Array,
  data: Uint8Array,
): Uint8Array {
  checkKey(key);
  if (data.length % BLOCK !== 0) {
    throw new Error('CBC data must be whole blocks');
  }
  return cbc(key, iv, { disablePadding: true }).encrypt(data);
}

export function cbcDecrypt(
  key: Uint8Array,
  iv: Uint8Array,
  data: Uint8Array,
): Uint8Array {
  checkKey(key);
  if (data.length % BLOCK !== 0) {
    throw new Error('CBC data must be whole blocks');
  }
  return cbc(key, iv, { disablePadding: true }).decrypt(data);
}

/** Standard AES-CMAC (NIST SP 800-38B / RFC 4493), 16 bytes. */
export function cmac(key: Uint8Array, message: Uint8Array): Uint8Array {
  checkKey(key);
  return nobleCmac(message, key);
}

/**
 * The truncated 8-byte MAC of EV2 secure messaging: the CMAC bytes at odd
 * positions (1, 3, …, 15), i.e. S14 ‖ S12 ‖ … ‖ S0 in NXP notation.
 */
export function cmacTruncated(key: Uint8Array, message: Uint8Array): Uint8Array {
  const full = cmac(key, message);
  const out = new Uint8Array(8);
  for (let i = 0; i < 8; i++) {
    out[i] = full[2 * i + 1];
  }
  return out;
}

/** ISO/IEC 9797-1 padding method 2: 0x80 then zeros, always added. */
export function padM2(data: Uint8Array): Uint8Array {
  const length = (Math.floor(data.length / BLOCK) + 1) * BLOCK;
  const out = new Uint8Array(length);
  out.set(data);
  out[data.length] = 0x80;
  return out;
}

/** Removes method-2 padding; null if the padding is not valid. */
export function unpadM2(data: Uint8Array): Uint8Array | null {
  let i = data.length - 1;
  while (i >= 0 && data[i] === 0) {
    i--;
  }
  if (i < 0 || data[i] !== 0x80 || data.length - i > BLOCK) {
    return null;
  }
  return data.slice(0, i);
}

/**
 * DESFire's CRC32 for ChangeKey: IEEE 802.3 polynomial, initial value
 * FFFFFFFF, NO final complement (a.k.a. JAMCRC), sent least significant byte
 * first. NXP AN12196 §5.16.1: CRC32(F3847D627727ED3BC9C4CC050489B966) = 789DFADC.
 */
export function crc32Desfire(data: Uint8Array): Uint8Array {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  crc >>>= 0;
  return Uint8Array.of(crc & 0xff, (crc >>> 8) & 0xff, (crc >>> 16) & 0xff, (crc >>> 24) & 0xff);
}

/* -------------------------- AN10922 diversification -------------------------- */

function shiftLeft(block: Uint8Array): Uint8Array {
  const out = new Uint8Array(BLOCK);
  for (let i = 0; i < BLOCK; i++) {
    out[i] = ((block[i] << 1) | (i + 1 < BLOCK ? block[i + 1] >> 7 : 0)) & 0xff;
  }
  return out;
}

/** CMAC sub keys K1, K2 (NIST SP 800-38B). */
export function cmacSubkeys(key: Uint8Array): [Uint8Array, Uint8Array] {
  const l = encryptBlock(key, new Uint8Array(BLOCK));
  const k1 = shiftLeft(l);
  if (l[0] & 0x80) {
    k1[BLOCK - 1] ^= 0x87;
  }
  const k2 = shiftLeft(k1);
  if (k1[0] & 0x80) {
    k2[BLOCK - 1] ^= 0x87;
  }
  return [k1, k2];
}

/**
 * NXP AN10922 §2.2: AES-128 key diversification. D = 0x01 ‖ M, padded with
 * 80 00… to always 32 bytes; the last block is XORed with K2 when padded,
 * K1 when M is exactly 31 bytes; the diversified key is the CBC-MAC result.
 */
export function diversifyAes128(
  masterKey: Uint8Array,
  input: Uint8Array,
): Uint8Array {
  checkKey(masterKey);
  if (input.length < 1 || input.length > 31) {
    throw new Error('Diversification input must be 1–31 bytes');
  }
  const d = new Uint8Array(32);
  d[0] = 0x01;
  d.set(input, 1);
  const padded = input.length < 31;
  if (padded) {
    d[1 + input.length] = 0x80;
  }
  const [k1, k2] = cmacSubkeys(masterKey);
  const last = xor(d.subarray(16, 32), padded ? k2 : k1);
  const first = encryptBlock(masterKey, d.subarray(0, 16));
  return encryptBlock(masterKey, xor(first, last));
}
