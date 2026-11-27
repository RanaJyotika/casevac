/**
 * This tablet's own signing key (Ed25519), created on first use. Every
 * transfer package is signed with it, so the receiving tablet can tell the
 * record was not altered after it left this tablet, and which tablet sent it
 * (by its public-key fingerprint).
 *
 * Stored in app-private storage. Hardening still needed: keep it in the
 * Android Keystore and register each tablet's public key with the dashboard.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { decodeBase64Url, encodeBase64Url } from '../qr/base64url';
import { randomBytes } from './random';

const STORAGE_KEY = 'casevac.deviceSigningKey.v1';

export interface DeviceKey {
  secretKey: Uint8Array;
  publicKey: Uint8Array;
}

export interface KeyValueStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

let cached: DeviceKey | null = null;

export async function getDeviceKey(
  storage: KeyValueStorage = AsyncStorage,
): Promise<DeviceKey> {
  if (cached) {
    return cached;
  }
  const saved = await storage.getItem(STORAGE_KEY);
  const secret = saved ? decodeBase64Url(saved) : null;
  if (secret && secret.length === 32) {
    cached = { secretKey: secret, publicKey: ed25519.getPublicKey(secret) };
    return cached;
  }
  const secretKey = await randomBytes(32);
  await storage.setItem(STORAGE_KEY, encodeBase64Url(secretKey));
  cached = { secretKey, publicKey: ed25519.getPublicKey(secretKey) };
  return cached;
}

/* ----------------------------- Device ID (sync) ----------------------------- */

const DEVICE_ID_KEY = 'casevac.deviceId.v1';
const UUID_SHAPE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
let cachedId: string | null = null;

/** Random UUID v4, lower-case. */
export async function randomUuid(): Promise<string> {
  const b = await randomBytes(16);
  // eslint-disable-next-line no-bitwise
  b[6] = (b[6] & 0x0f) | 0x40;
  // eslint-disable-next-line no-bitwise
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(
    12,
    16,
  )}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * This tablet's permanent ID for sync, made once. Together with the signing
 * key it is registered with the dashboard at an online sign-in.
 */
export async function getDeviceId(
  storage: KeyValueStorage = AsyncStorage,
): Promise<string> {
  if (cachedId) {
    return cachedId;
  }
  const saved = await storage.getItem(DEVICE_ID_KEY);
  if (saved && UUID_SHAPE.test(saved)) {
    cachedId = saved;
    return saved;
  }
  const id = await randomUuid();
  await storage.setItem(DEVICE_ID_KEY, id);
  cachedId = id;
  return id;
}

export interface DeviceIdentity extends DeviceKey {
  deviceId: string;
}

export async function getDeviceIdentity(
  storage: KeyValueStorage = AsyncStorage,
): Promise<DeviceIdentity> {
  const [key, deviceId] = await Promise.all([
    getDeviceKey(storage),
    getDeviceId(storage),
  ]);
  return { ...key, deviceId };
}

/** Short, readable fingerprint of a public key, e.g. "3F9A-0C21". */
export function fingerprint(publicKey: Uint8Array): string {
  const h = sha256(publicKey);
  const hex = Array.from(h.slice(0, 4), b =>
    b.toString(16).padStart(2, '0'),
  ).join('');
  return `${hex.slice(0, 4)}-${hex.slice(4)}`.toUpperCase();
}

/** Tests only. */
export function resetDeviceKeyCacheForTesting(): void {
  cached = null;
  cachedId = null;
}
