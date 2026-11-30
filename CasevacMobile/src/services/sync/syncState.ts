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
 *
 * Every change goes through withSyncStateLock (update / updateAsync): a card
 * write, a card read queuing relayed events and a sync run can overlap, and
 * each must start from the other's saved result, never overwrite it.
 */
import { EventArchive } from './eventArchive';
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
  /**
   * Version of the identity directory + keys last downloaded while online
   * (absent until the first refresh; sign-in downloads keep working as before).
   */
  provisioningVersion?: string;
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

let lockChain: Promise<unknown> = Promise.resolve();

/**
 * Runs `fn` alone among sync-state changes (one queue for the whole app).
 * Inside, use load() / save() — never update(), which would wait for itself.
 */
export function withSyncStateLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = lockChain.then(fn, fn);
  lockChain = run.catch(() => undefined);
  return run;
}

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
    // Keep every signed event: NFC cards need them after the server confirmed them.
    await new EventArchive(this.storage).remember(
      state.outbox.map(o => o.event),
    );
  }

  /** Read, change and save in one locked step. */
  update(change: (state: SyncState) => SyncState): Promise<SyncState> {
    return this.updateAsync(async s => change(s));
  }

  updateAsync(
    change: (state: SyncState) => Promise<SyncState>,
  ): Promise<SyncState> {
    return withSyncStateLock(async () => {
      const next = await change(await this.load());
      await this.save(next);
      return next;
    });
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
