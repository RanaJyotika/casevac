/**
 * NFC patient card keys (CasevacMobile/CASEVAC_DOCS/NFC_CARD_FORMAT.md §3).
 *
 * Four AES-128 MASTER keys live only here, on the dashboard server:
 *   app master (key 0) · issuer (key 1) · read (key 2) · append (key 3).
 * A card never holds a master key: each card holds keys DERIVED from them and
 * its own UID (NXP AN10922), so a key pulled out of one card opens no other.
 *
 *   - Issuing a card: the server derives that one card's four keys and hands
 *     them to the issuing desk (card writer) for that card only.
 *   - Tablets: receive the read and append MASTER keys at an online sign-in
 *     and derive each card's keys when it is tapped. They never receive keys
 *     0 or 1, so they cannot change a card's identity or clear its record log.
 *
 * DEVELOPMENT ONLY: keys live in .env.local (`npm run card:keygen`). Production
 * needs protected key storage (HSM / SAM) and device enrolment.
 */
import { createCipheriv } from "node:crypto";

/** DESFire application ID "CVC" — must match the mobile app's cardLayout.ts. */
const CARD_AID = 0x435643;
const SYSTEM_IDENTIFIER = Buffer.from("CASEVAC", "ascii");
const HEX_KEY = /^[0-9a-fA-F]{32}$/;
export const UID_PATTERN = /^[0-9A-F]{14}$/;

export interface CardMasterKeys {
  keyVersion: number;
  appMaster: Buffer;
  issuer: Buffer;
  read: Buffer;
  append: Buffer;
}

export interface CardKeySetHex {
  appMaster: string;
  issuer: string;
  read: string;
  append: string;
}

let testOverride: CardMasterKeys | null | undefined;

/** Tests only. `null` = not configured; `undefined` = use the environment. */
export function setCardMasterKeysForTesting(value: CardMasterKeys | null | undefined): void {
  testOverride = value;
}

export function getCardMasterKeys(): CardMasterKeys | null {
  if (testOverride !== undefined) return testOverride;
  const env = (name: string) => process.env[name]?.trim() ?? "";
  const version = Number(env("CASEVAC_CARD_KEY_VERSION"));
  const hex = [
    env("CASEVAC_CARD_MASTER_APP"),
    env("CASEVAC_CARD_MASTER_ISSUER"),
    env("CASEVAC_CARD_MASTER_READ"),
    env("CASEVAC_CARD_MASTER_APPEND"),
  ];
  if (!Number.isInteger(version) || version < 1 || version > 255 || !hex.every(h => HEX_KEY.test(h))) {
    return null;
  }
  const [appMaster, issuer, read, append] = hex.map(h => Buffer.from(h, "hex"));
  return { keyVersion: version, appMaster, issuer, read, append };
}

/* --------------------------- AN10922 diversification --------------------------- */

function encryptBlock(key: Buffer, block: Buffer): Buffer {
  const cipher = createCipheriv("aes-128-ecb", key, null);
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(block), cipher.final()]);
}

function shiftLeft(block: Buffer): Buffer {
  const out = Buffer.alloc(16);
  for (let i = 0; i < 16; i++) {
    out[i] = ((block[i] << 1) | (i < 15 ? block[i + 1] >> 7 : 0)) & 0xff;
  }
  return out;
}

function xor(a: Buffer, b: Buffer): Buffer {
  const out = Buffer.alloc(a.length);
  for (let i = 0; i < a.length; i++) out[i] = a[i] ^ b[i];
  return out;
}

/** CMAC sub keys K1, K2 (NIST SP 800-38B). */
export function cmacSubkeys(key: Buffer): [Buffer, Buffer] {
  const l = encryptBlock(key, Buffer.alloc(16));
  const k1 = shiftLeft(l);
  if (l[0] & 0x80) k1[15] ^= 0x87;
  const k2 = shiftLeft(k1);
  if (k1[0] & 0x80) k2[15] ^= 0x87;
  return [k1, k2];
}

/** NXP AN10922 §2.2 AES-128 key diversification (D always padded to 32 bytes). */
export function diversifyAes128(masterKey: Buffer, input: Buffer): Buffer {
  if (masterKey.length !== 16) throw new Error("AES-128 key must be 16 bytes");
  if (input.length < 1 || input.length > 31) throw new Error("Diversification input must be 1–31 bytes");
  const d = Buffer.alloc(32);
  d[0] = 0x01;
  input.copy(d, 1);
  const padded = input.length < 31;
  if (padded) d[1 + input.length] = 0x80;
  const [k1, k2] = cmacSubkeys(masterKey);
  const first = encryptBlock(masterKey, d.subarray(0, 16));
  return encryptBlock(masterKey, xor(first, xor(d.subarray(16, 32), padded ? k2 : k1)));
}

/** UID (7) ‖ AID (3, least significant byte first) ‖ "CASEVAC". */
export function diversificationInput(uid: Buffer): Buffer {
  if (uid.length !== 7) throw new Error("A DESFire card UID is 7 bytes");
  const aid = Buffer.from([CARD_AID & 0xff, (CARD_AID >> 8) & 0xff, (CARD_AID >> 16) & 0xff]);
  return Buffer.concat([uid, aid, SYSTEM_IDENTIFIER]);
}

/** Normalises a UID typed or reported as hex ("04:51:2a…" → "04512A…"); null if invalid. */
export function normaliseUid(text: string): string | null {
  const clean = text.replace(/[\s:-]/g, "").toUpperCase();
  return UID_PATTERN.test(clean) ? clean : null;
}

/** The four keys one card holds, as hex. Null when no master keys are configured. */
export function cardKeysFor(uidHex: string): { keyVersion: number; keys: CardKeySetHex } | null {
  const masters = getCardMasterKeys();
  const uid = normaliseUid(uidHex);
  if (!masters || !uid) return null;
  const input = diversificationInput(Buffer.from(uid, "hex"));
  const derive = (k: Buffer) => diversifyAes128(k, input).toString("hex").toUpperCase();
  return {
    keyVersion: masters.keyVersion,
    keys: {
      appMaster: derive(masters.appMaster),
      issuer: derive(masters.issuer),
      read: derive(masters.read),
      append: derive(masters.append),
    },
  };
}

/* ----------------------------- Tablet provisioning ----------------------------- */

/** What a tablet receives at sign-in: read and append master keys only. */
export interface TabletCardKeysFile {
  format: "casevac.card-keys";
  formatVersion: 1;
  generatedAt: string;
  notice: string;
  keyVersion: number;
  /** AES-128 master keys, hex. Secret. */
  readMasterKey: string;
  appendMasterKey: string;
}

export function buildTabletCardKeys(): TabletCardKeysFile | null {
  const m = getCardMasterKeys();
  if (!m) return null;
  return {
    format: "casevac.card-keys",
    formatVersion: 1,
    generatedAt: new Date().toISOString(),
    notice: "DEVELOPMENT NFC CARD KEYS — secret. Let tablets read and append to patient cards. Not for operational use.",
    keyVersion: m.keyVersion,
    readMasterKey: m.read.toString("hex").toUpperCase(),
    appendMasterKey: m.append.toString("hex").toUpperCase(),
  };
}
