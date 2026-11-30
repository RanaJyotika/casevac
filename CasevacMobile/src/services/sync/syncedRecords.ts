/**
 * Records other tablets of this unit sent to the server, as this tablet
 * pulled them (the sync inbox) — shown read only in a patient's history.
 *
 * They are NOT copied into this tablet's own record stores: the Home figures
 * ("on this tablet", "my casualties") stay this tablet's, and nothing here is
 * ever re-signed or re-sent. An evacuation this tablet also holds itself
 * (saved here, or read from a card / QR / Bluetooth) is shown once, from
 * this tablet's copy (patientHistory.ts).
 */
import {
  normaliseAssessment,
  type InitialAssessment,
} from '../evacuation/assessment';
import { evacuationHistoryText } from '../evacuation/editing';
import {
  normaliseEvacuation,
  type EvacuationRecord,
} from '../evacuation/evacuation';
import { normaliseHandover, type HandoverRecord } from '../evacuation/handover';
import {
  normaliseInterventions,
  type InterventionsRecord,
} from '../evacuation/interventions';
import type { HistoryEntry } from '../patients/historyStore';
import type { Facility, PulledEvent } from './protocol';
import { getSyncStateStore, type SyncStateStore } from './syncState';

export interface SyncedEvacuation {
  assessment: InitialAssessment;
  interventions: InterventionsRecord | null;
  handover: HandoverRecord | null;
  evacuation: EvacuationRecord | null;
  /** Where the latest of these records was recorded. */
  facility: Facility;
  /** Medic IDs who recorded them. */
  authors: string[];
  /** When this tablet received the newest of them from the server. */
  receivedAt: string | null;
}

const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
const str = (v: unknown): string | null =>
  typeof v === 'string' && v ? v : null;

const FORM_TYPES = new Set([
  'assessment.recorded',
  'interventions.recorded',
  'handover.recorded',
  'evacuation.recorded',
]);

/** Latest version of each form, superseded ones dropped. */
function currentForms(events: readonly PulledEvent[]): PulledEvent[] {
  const superseded = new Set(events.flatMap(e => e.supersedes));
  const latest = new Map<string, PulledEvent>();
  for (const e of events) {
    if (!FORM_TYPES.has(e.type) || superseded.has(e.eventId)) {
      continue;
    }
    const key = `${e.type}:${str(obj(e.payload).id) ?? e.eventId}`;
    const seen = latest.get(key);
    if (!seen || e.serverSeq > seen.serverSeq) {
      latest.set(key, e);
    }
  }
  return [...latest.values()];
}

/** Every evacuation in the pulled records, by assessment ID. */
export function groupSyncedEvacuations(
  events: readonly PulledEvent[],
): Map<string, SyncedEvacuation> {
  const forms = currentForms(events);
  const out = new Map<string, SyncedEvacuation>();
  const meta = new Map<string, PulledEvent[]>();
  for (const e of forms) {
    if (e.type !== 'assessment.recorded') {
      continue;
    }
    const a = normaliseAssessment(e.payload);
    if (!a) {
      continue;
    }
    out.set(a.id, {
      assessment: a,
      interventions: null,
      handover: null,
      evacuation: null,
      facility: e.facility,
      authors: [],
      receivedAt: null,
    });
    meta.set(a.id, [e]);
  }
  for (const e of forms) {
    const aid = str(obj(e.payload).assessmentId);
    const group = aid ? out.get(aid) : undefined;
    if (!group || !aid) {
      continue;
    }
    if (e.type === 'interventions.recorded') {
      group.interventions = normaliseInterventions(e.payload);
    } else if (e.type === 'handover.recorded') {
      group.handover = normaliseHandover(e.payload);
    } else if (e.type === 'evacuation.recorded') {
      group.evacuation = normaliseEvacuation(e.payload);
    } else {
      continue;
    }
    meta.get(aid)!.push(e);
  }
  for (const [id, list] of meta) {
    const group = out.get(id)!;
    const newest = [...list].sort((x, y) => y.serverSeq - x.serverSeq)[0];
    group.facility = newest.facility;
    group.authors = [...new Set(list.map(e => e.authorId))];
    group.receivedAt = str((newest as { receivedAt?: unknown }).receivedAt);
  }
  return out;
}

export class SyncedRecords {
  constructor(private readonly store: SyncStateStore = getSyncStateStore()) {}

  async all(): Promise<Map<string, SyncedEvacuation>> {
    return groupSyncedEvacuations(Object.values(await this.store.inbox()));
  }

  async get(assessmentId: string): Promise<SyncedEvacuation | null> {
    return (await this.all()).get(assessmentId) ?? null;
  }

  /** History entries for a patient's keys, newest first. */
  async historyFor(
    keys: readonly (string | null | undefined)[],
  ): Promise<HistoryEntry[]> {
    const wanted = new Set(
      keys.filter((k): k is string => !!k).map(k => k.trim().toUpperCase()),
    );
    if (wanted.size === 0) {
      return [];
    }
    const out: HistoryEntry[] = [];
    for (const group of (await this.all()).values()) {
      const a = group.assessment;
      if (!a.patientKeys.some(k => wanted.has(k.trim().toUpperCase()))) {
        continue;
      }
      out.push({
        id: a.id,
        patientKeys: a.patientKeys,
        at: a.recordedAt,
        recordedBy: a.recordedBy,
        source: 'SYNC',
        sourceDetail: `${group.facility} tablet`,
        ...evacuationHistoryText(group),
      });
    }
    return out.sort((x, y) => y.at.localeCompare(x.at));
  }
}

let defaultRecords: SyncedRecords | null = null;
export function getSyncedRecords(): SyncedRecords {
  defaultRecords ??= new SyncedRecords();
  return defaultRecords;
}
