/**
 * Where this tablet finds the CASEVAC dashboard server.
 *
 * The built-in default (config.ts) only works in the Android emulator
 * (10.0.2.2 = the development PC). A real tablet or phone needs the
 * dashboard PC's address on the same network, e.g. http://192.168.0.157:3000
 * (the dashboard's Settings page lists it). It is set on the login screen
 * and kept on the tablet; every server and sync request reads it at send time.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { SERVER_URL } from '../../config';

const STORAGE_KEY = 'casevac.serverUrl.v1';

export interface KeyValueStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

let current = SERVER_URL;
const listeners = new Set<(url: string) => void>();

export function getServerUrl(): string {
  return current;
}

export function isDefaultServerUrl(): boolean {
  return current === SERVER_URL;
}

/**
 * "192.168.0.157:3000" → "http://192.168.0.157:3000". Null when it is not a
 * plain http(s) address with a host (and optional port), nothing more.
 */
export function normaliseServerUrl(input: string): string | null {
  let text = input.trim().replace(/\/+$/, '');
  if (!text) {
    return null;
  }
  if (!/^https?:\/\//i.test(text)) {
    text = `http://${text}`;
  }
  const match = /^(https?):\/\/([A-Za-z0-9.-]+|\[[0-9A-Fa-f:]+\])(?::(\d{1,5}))?$/i.exec(text);
  if (!match) {
    return null;
  }
  const port = match[3] ? Number(match[3]) : null;
  if (port !== null && (port < 1 || port > 65535)) {
    return null;
  }
  return `${match[1].toLowerCase()}://${match[2]}${match[3] ? `:${match[3]}` : ''}`;
}

function publish(url: string) {
  current = url;
  listeners.forEach(fn => fn(url));
}

/** Loads the saved address (call once at app start). */
export async function loadServerUrl(storage: KeyValueStorage = AsyncStorage): Promise<string> {
  try {
    const saved = await storage.getItem(STORAGE_KEY);
    const url = saved ? normaliseServerUrl(saved) : null;
    if (url && url !== current) {
      publish(url);
    }
  } catch {
    // Keep the default.
  }
  return current;
}

/** Saves a new address; returns it normalised, or null if invalid. */
export async function setServerUrl(
  input: string,
  storage: KeyValueStorage = AsyncStorage,
): Promise<string | null> {
  const url = normaliseServerUrl(input);
  if (!url) {
    return null;
  }
  await storage.setItem(STORAGE_KEY, url);
  publish(url);
  return url;
}

/** Back to the built-in default (emulator address). */
export async function resetServerUrl(storage: KeyValueStorage = AsyncStorage): Promise<string> {
  await storage.removeItem(STORAGE_KEY);
  publish(SERVER_URL);
  return SERVER_URL;
}

/** Called with the new address whenever it changes. */
export function subscribeServerUrl(fn: (url: string) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Tests only. */
export function resetServerUrlForTesting(): void {
  current = SERVER_URL;
  listeners.clear();
}
