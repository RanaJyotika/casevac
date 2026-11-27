/**
 * What this tablet knows about sync, saved as one AsyncStorage entry so every
 * change is written in a single step:
 *
 *   deviceSeq      last per-tablet event number used (never reused)
 *   ledger         per saved form ("assessment:ASM-…"): the latest event made
 *                  for it, the content it covered, and whether the server
 *                  confirmed it
 *   outbox         signed events waiting to be sent, oldest first
 *   rejected       events the server refused for good, kept for review
 *   pullCursor     last serverSeq pulled
 *   clockOffsetMs  server time minus tablet time, from the last answer
 *   registration   result of registering this tablet at an online sign-in
 *
 * Events pulled from other tablets are kept separately (INBOX_KEY).
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { PulledEvent, SyncEvent } from './protocol';

const STATE_KEY = 'casevac.sync.v1';
const INBOX_KEY = 'casevac.sync.inbox.v1';

export interface KeyValueStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

export interface LedgerEntry {
  eventId: string;
  hash: string;
  confirmed: boolean;
}

export interface OutboxEntry {
  /** Ledger key of the form this event carries. */
  key: string;
  event: SyncEvent;
}

export interface RejectedEntry extends OutboxEntry {
  error: string;
  message: string;
  at: string;
}

/** REGISTERED / UPDATED: may sync. Anything else: may not. */
export interface Registration {
  deviceId: string;
  status: string;
  at: string;
}

export interface SyncState {
  v: 1;
  deviceSeq: number;
  ledger: Record<string, LedgerEntry>;
  outbox: OutboxEntry[];
  rejected: RejectedEntry[];
  pullCursor: number;
  lastSyncedAt: string | null;
  clockOffsetMs: number;
  registration: Registration | null;
}

export const emptySyncState = (): SyncState => ({
  v: 1,
  deviceSeq: 0,
  ledger: {},
  outbox: [],
  rejected: [],
  pullCursor: 0,
  lastSyncedAt: null,
  clockOffsetMs: 0,
  registration: null,
});

export const canSync = (registration: Registration | null): boolean =>
  registration?.status === 'REGISTERED' || registration?.status === 'UPDATED';

export class SyncStateStore {
  constructor(private readonly storage: KeyValueStorage = AsyncStorage) {}

  async load(): Promise<SyncState> {
    try {
      const raw = await this.storage.getItem(STATE_KEY);
      const parsed = raw ? (JSON.parse(raw) as Partial<SyncState>) : null;
      return parsed && parsed.v === 1
        ? { ...emptySyncState(), ...parsed }
        : emptySyncState();
    } catch {
      return emptySyncState();
    }
  }

  async save(state: SyncState): Promise<void> {
    await this.storage.setItem(STATE_KEY, JSON.stringify(state));
  }

  async update(change: (state: SyncState) => SyncState): Promise<SyncState> {
    const next = change(await this.load());
    await this.save(next);
    return next;
  }

  /** After an online sign-in: the server's answer about this tablet. */
  async saveRegistration(
    registration: { deviceId: string; status: string } | undefined,
    serverTime: string | undefined,
    now = Date.now(),
  ): Promise<void> {
    await this.update(s => ({
      ...s,
      registration: registration
        ? { ...registration, at: new Date(now).toISOString() }
        : s.registration,
      clockOffsetMs: clockOffset(serverTime, now) ?? s.clockOffsetMs,
    }));
  }

  /** Events from other tablets, by eventId. */
  async inbox(): Promise<Record<string, PulledEvent>> {
    try {
      const raw = await this.storage.getItem(INBOX_KEY);
      return raw ? (JSON.parse(raw) as Record<string, PulledEvent>) : {};
    } catch {
      return {};
    }
  }

  async addToInbox(events: PulledEvent[]): Promise<number> {
    if (events.length === 0) {
      return 0;
    }
    const all = await this.inbox();
    let added = 0;
    for (const e of events) {
      if (!all[e.eventId]) {
        added += 1;
      }
      all[e.eventId] = e;
    }
    await this.storage.setItem(INBOX_KEY, JSON.stringify(all));
    return added;
  }
}

/** Server time minus tablet time (ms), or null when the time is unusable. */
export function clockOffset(
  serverTime: string | undefined,
  now = Date.now(),
): number | null {
  const at = serverTime ? Date.parse(serverTime) : NaN;
  return Number.isNaN(at) ? null : at - now;
}

let defaultStore: SyncStateStore | null = null;
export function getSyncStateStore(): SyncStateStore {
  defaultStore ??= new SyncStateStore();
  return defaultStore;
}
