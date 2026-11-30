/**
 * Every tap of a patient card on this tablet — read or write, worked or
 * failed — kept here and sent to the server by sync as a signed event
 * (`card.read` / `card.written`, outbox.ts). The dashboard builds its card
 * log, the evacuation flow and its alerts from these (roadmap Phase 5).
 *
 * Facts only: which card, which patient the card proved, which records
 * moved, what the card held, what went wrong. No clinical content.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { randomUuid } from '../transfer/deviceKey';
import type { CardLog } from './recordLog';

const KEY = 'casevac.cardActivity.v1';
/** Oldest entries drop off after this many (they were synced long before). */
const KEEP = 1000;

export type CardAction = 'READ' | 'WRITE';

export interface CardActivity {
  id: string;
  at: string;
  action: CardAction;
  /** 'OK', or what stopped the tap (a CardSessionError code). */
  outcome: string;
  /** Card UID, hex; empty when the card could not be read at all. */
  cardUid: string;
  /** Patient UUID the card's signed identity proved, if it did. */
  patientId: string | null;
  /** Identity check: 'VERIFIED' or the failure (INVALID_SIGNATURE, …). */
  identity: string | null;
  /** The card was withdrawn on the dashboard (lost / replaced). */
  withdrawn: boolean;
  /** The current patient's keys (write) — links the tap to the casualty. */
  patientKeys: string[];
  assessmentId: string | null;
  /** Write at handover (true) or "save so far" (false). */
  handover: boolean;
  /** Event IDs written to the card in this tap. */
  writtenEventIds: string[];
  /** Records from other tablets copied onto this tablet. */
  imported: number;
  /** What the card held after the tap. */
  envelopes: number;
  recordsUsed: number;
  freeRecords: number;
  /** Authors (medic IDs) of the records on the card. */
  writers: string[];
  /** Card content that could not be trusted, counted by kind. */
  problems: {
    unreadable: number;
    unknownKey: number;
    badSignature: number;
    outOfOrder: number;
  };
  medicId: string;
  /** Simulated demo card (no NFC on this tablet). */
  demo: boolean;
}

export interface KeyValueStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

/** What the card's record log says, for the activity entry. */
export function logFacts(
  log: CardLog | null,
): Pick<
  CardActivity,
  'envelopes' | 'recordsUsed' | 'freeRecords' | 'writers' | 'problems'
> {
  const count = (kind: string) =>
    log ? log.problems.filter(p => p.kind === kind).length : 0;
  return {
    envelopes: log?.envelopes.length ?? 0,
    recordsUsed: log?.usedRecords ?? 0,
    freeRecords: log?.freeRecords ?? 0,
    writers: log
      ? [...new Set(log.envelopes.flatMap(e => e.events.map(x => x.authorId)))]
      : [],
    problems: {
      unreadable: count('UNREADABLE_RECORD'),
      unknownKey: count('UNKNOWN_KEY'),
      badSignature: count('BAD_SIGNATURE'),
      outOfOrder: count('OUT_OF_ORDER'),
    },
  };
}

export class CardActivityLog {
  constructor(private readonly storage: KeyValueStorage = AsyncStorage) {}

  async list(): Promise<CardActivity[]> {
    try {
      const raw = await this.storage.getItem(KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  async record(entry: Omit<CardActivity, 'id' | 'at'>): Promise<CardActivity> {
    const full: CardActivity = {
      id: await randomUuid(),
      at: new Date().toISOString(),
      ...entry,
    };
    const all = await this.list();
    await this.storage.setItem(
      KEY,
      JSON.stringify([...all, full].slice(-KEEP)),
    );
    return full;
  }
}

let defaultLog: CardActivityLog | null = null;
export function getCardActivityLog(): CardActivityLog {
  defaultLog ??= new CardActivityLog();
  return defaultLog;
}
