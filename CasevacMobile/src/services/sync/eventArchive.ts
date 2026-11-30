/**
 * Every signed event this tablet has made, kept after the server confirmed
 * it. The sync outbox drops confirmed events; an NFC patient card still needs
 * them (the card carries the same signed events the server received).
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { SyncEvent } from './protocol';

const KEY = 'casevac.signedEvents.v1';

export interface KeyValueStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

export class EventArchive {
  constructor(private readonly storage: KeyValueStorage = AsyncStorage) {}

  async all(): Promise<Record<string, SyncEvent>> {
    try {
      const raw = await this.storage.getItem(KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  /** Adds events not yet kept. */
  async remember(events: readonly SyncEvent[]): Promise<void> {
    if (events.length === 0) {
      return;
    }
    const all = await this.all();
    let changed = false;
    for (const e of events) {
      if (!all[e.eventId]) {
        all[e.eventId] = e;
        changed = true;
      }
    }
    if (changed) {
      await this.storage.setItem(KEY, JSON.stringify(all));
    }
  }

  async get(eventId: string): Promise<SyncEvent | null> {
    return (await this.all())[eventId] ?? null;
  }
}
