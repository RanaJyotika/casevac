/**
 * Identity provisioning downloaded from the dashboard at medic sign-in.
 *
 * Wristband QR codes carry only random IDs and a signature — no personal or
 * medical data — so a stray scan reveals nothing. A tablet resolves a scan
 * against this directory, which it receives only through a password-
 * authenticated sign-in (admin-dashboard mobileSignIn → `provisioning`):
 *   - trusted issuer public key(s): verify QR signatures offline
 *   - identity directory: patient details + revoked / replaced wristbands
 *
 * Saved in the app's private storage so offline sign-ins and scans keep
 * working; refreshed on every online sign-in. Until a tablet has signed in
 * online once, the bundled demo files are used.
 *
 * Hardening still needed: encrypt the saved directory with a hardware-backed
 * key (Android Keystore) and define how long a stale directory is trusted.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import transferKeyJson from '../../provisioning/transfer-key.json';
import { decodeBase64Url } from '../qr/base64url';
import {
  StaticIdentityDirectory,
  StaticTrustStore,
  getBundledIdentityDirectory,
  getBundledTrustStore,
  parseDirectory,
  parseTrustedKeys,
} from './bundledDemoProvisioning';
import type { IdentityDirectory, TrustStore } from './types';

const STORAGE_KEY = 'casevac.provisioning.v1';

export interface KeyValueStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

/** Unit key used to encrypt tablet-to-tablet casualty handover. */
export interface TransferKey {
  keyId: string;
  /** 32 bytes. Secret. */
  key: Uint8Array;
}

/** NFC card master keys a tablet holds: read (key 2) and append (key 3) only. */
export interface CardMasterKeys {
  keyVersion: number;
  read: Uint8Array;
  append: Uint8Array;
}

interface Active {
  trustStore: TrustStore;
  directory: IdentityDirectory;
  transferKey: TransferKey | null;
  cardKeys: CardMasterKeys | null;
}

/** Raw JSON as sent by the dashboard. */
export interface RawProvisioning {
  directory?: unknown;
  trustedKeys?: unknown;
  /** Unit transfer key file (casevac.transfer-key); absent on older dashboards. */
  transferKey?: unknown;
  /** NFC card keys file (casevac.card-keys); absent when not configured. */
  cardKeys?: unknown;
}

function hexBytes(text: unknown): Uint8Array | null {
  if (typeof text !== 'string' || !/^[0-9A-Fa-f]{32}$/.test(text)) {
    return null;
  }
  return Uint8Array.from(text.match(/.{2}/g)!.map(b => parseInt(b, 16)));
}

/** Parses a casevac.card-keys file; null if missing or malformed. */
export function parseCardKeys(json: unknown): CardMasterKeys | null {
  if (!json || typeof json !== 'object') {
    return null;
  }
  const f = json as Record<string, unknown>;
  const read = hexBytes(f.readMasterKey);
  const append = hexBytes(f.appendMasterKey);
  const version = f.keyVersion;
  if (
    f.format !== 'casevac.card-keys' ||
    f.formatVersion !== 1 ||
    typeof version !== 'number' ||
    !Number.isInteger(version) ||
    version < 1 ||
    version > 255 ||
    !read ||
    !append
  ) {
    return null;
  }
  return { keyVersion: version, read, append };
}

/** Parses a casevac.transfer-key file; null if missing or malformed. */
export function parseTransferKey(json: unknown): TransferKey | null {
  if (!json || typeof json !== 'object') {
    return null;
  }
  const f = json as Record<string, unknown>;
  if (
    f.format !== 'casevac.transfer-key' ||
    f.formatVersion !== 1 ||
    typeof f.keyId !== 'string' ||
    !/^[a-z0-9][a-z0-9-]{0,31}$/.test(f.keyId) ||
    typeof f.key !== 'string'
  ) {
    return null;
  }
  const key = decodeBase64Url(f.key);
  return key && key.length === 32 ? { keyId: f.keyId, key } : null;
}

let bundledTransferKey: TransferKey | null | undefined;
function getBundledTransferKey(): TransferKey | null {
  if (bundledTransferKey === undefined) {
    bundledTransferKey = parseTransferKey(transferKeyJson);
  }
  return bundledTransferKey;
}

function build(raw: RawProvisioning): Active | null {
  const parsedDirectory = parseDirectory(raw.directory);
  const keys = parseTrustedKeys(raw.trustedKeys);
  // A directory without the expected format, or no usable key, is rejected
  // whole rather than half-applied.
  if (
    !raw.directory ||
    parsedDirectory.generatedAt === null ||
    keys.length === 0
  ) {
    return null;
  }
  return {
    trustStore: new StaticTrustStore(keys),
    directory: new StaticIdentityDirectory(parsedDirectory, 'BACKEND'),
    transferKey: parseTransferKey(raw.transferKey),
    cardKeys: parseCardKeys(raw.cardKeys),
  };
}

export class ProvisioningStore {
  private active: Active | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly storage: KeyValueStorage = AsyncStorage) {}

  /** Called whenever a new directory becomes active (sign-in, online refresh). */
  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private activate(next: Active) {
    this.active = next;
    this.listeners.forEach(fn => {
      try {
        fn();
      } catch {
        // A screen's listener must never break saving.
      }
    });
  }

  /** Validates, saves and activates provisioning from an online sign-in. */
  async saveFromServer(raw: RawProvisioning | undefined): Promise<boolean> {
    if (!raw) {
      return false;
    }
    const next = build(raw);
    if (!next) {
      return false;
    }
    this.activate(next);
    try {
      await this.storage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          directory: raw.directory,
          trustedKeys: raw.trustedKeys,
          transferKey: raw.transferKey,
          cardKeys: raw.cardKeys,
          savedAt: new Date().toISOString(),
        }),
      );
    } catch {
      // Still active for this session; the next online sign-in retries.
    }
    return true;
  }

  /** Activates the last saved download (offline sign-in, app restart). */
  async loadSaved(): Promise<boolean> {
    try {
      const text = await this.storage.getItem(STORAGE_KEY);
      if (!text) {
        return false;
      }
      const next = build(JSON.parse(text) as RawProvisioning);
      if (next) {
        this.activate(next);
      }
      return next !== null;
    } catch {
      return false;
    }
  }

  trustStore(): TrustStore {
    return this.active?.trustStore ?? getBundledTrustStore();
  }

  directory(): IdentityDirectory {
    return this.active?.directory ?? getBundledIdentityDirectory();
  }

  /**
   * Unit key for casualty handover between tablets: the one downloaded at
   * sign-in, else the bundled development key. Null if neither is usable.
   */
  transferKey(): TransferKey | null {
    return this.active?.transferKey ?? getBundledTransferKey();
  }

  /** NFC card read/append master keys from the last online download, if any. */
  cardKeys(): CardMasterKeys | null {
    return this.active?.cardKeys ?? null;
  }
}

let defaultStore: ProvisioningStore | null = null;

export function getProvisioningStore(): ProvisioningStore {
  defaultStore ??= new ProvisioningStore();
  return defaultStore;
}

/** Trust store and directory the scanner and ID search should use now. */
export function getActiveTrustStore(): TrustStore {
  return getProvisioningStore().trustStore();
}

export function getActiveIdentityDirectory(): IdentityDirectory {
  return getProvisioningStore().directory();
}

export function getActiveTransferKey(): TransferKey | null {
  return getProvisioningStore().transferKey();
}
