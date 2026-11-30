/**
 * Records read from a patient card → this tablet, so the next doctor sees
 * (and continues) what earlier doctors recorded, fully offline.
 *
 *   - each form is stored with its original ID, read-only for this tablet
 *     (it belongs to the medic who recorded it);
 *   - when a form was rewritten on the card, only its latest version counts;
 *   - forms already on this tablet are kept as they are;
 *   - this tablet's own events on the card are skipped (it has them);
 *   - each card write is logged as received, so this tablet never re-signs
 *     another tablet's forms as its own (outbox.ts "fromElsewhere").
 */
import { getAssessmentStore } from '../evacuation/assessment';
import { refreshEvacuationHistory } from '../evacuation/editing';
import { getEvacuationStore } from '../evacuation/evacuation';
import { getHandoverStore } from '../evacuation/handover';
import { getInterventionsStore } from '../evacuation/interventions';
import { getFieldRegistry, type FieldPatient } from '../patients/fieldRegistry';
import { getPatientHistoryStore } from '../patients/historyStore';
import type { SyncEvent } from '../sync/protocol';
import {
  getSyncStateStore,
  withSyncStateLock,
  type OutboxEntry,
  type SyncStateStore,
} from '../sync/syncState';
import { getTransferLog } from '../transfer/transferLog';
import type { CardLog } from './recordLog';

export interface CardImportResult {
  /** Forms newly stored on this tablet. */
  imported: number;
  /** Other tablets' events newly queued to pass on to the server. */
  relayed: number;
  /** Evacuations (assessment IDs) the card holds records for. */
  assessmentIds: string[];
  /** Who wrote to the card, newest write last. */
  writes: { authorIds: string[]; writtenAt: string; mine: boolean }[];
}

const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
const str = (v: unknown): string | null =>
  typeof v === 'string' && v ? v : null;

/** The evacuation a form belongs to (its assessment ID). */
function assessmentIdOf(e: SyncEvent): string | null {
  const p = obj(e.payload);
  return e.type === 'assessment.recorded' ? str(p.id) : str(p.assessmentId);
}

export async function importFromCard(
  log: CardLog,
  cardUidHex: string,
  myDeviceId: string,
  receiverId: string,
): Promise<CardImportResult> {
  const all = log.envelopes.flatMap(env => env.events);
  const superseded = new Set(all.flatMap(e => e.supersedes));
  // Latest version of each form wins (a form's payload id is stable).
  const latest = new Map<string, SyncEvent>();
  for (const e of all) {
    if (superseded.has(e.eventId)) {
      continue;
    }
    const id =
      str(obj(e.payload).id) ?? str(obj(e.payload).tempId) ?? e.eventId;
    latest.set(`${e.type}:${id}`, e);
  }
  const others = [...latest.values()].filter(e => e.deviceId !== myDeviceId);

  const byType = (type: string) =>
    others.filter(e => e.type === type).map(e => e.payload);
  let imported = 0;
  imported += await getAssessmentStore().importRecords(
    byType('assessment.recorded'),
  );
  imported += await getInterventionsStore().importRecords(
    byType('interventions.recorded'),
  );
  imported += await getHandoverStore().importRecords(
    byType('handover.recorded'),
  );
  imported += await getEvacuationStore().importRecords(
    byType('evacuation.recorded'),
  );
  for (const raw of byType('casualty.registered')) {
    const p = obj(raw);
    if (str(p.tempId)) {
      if (
        await getFieldRegistry().importPatient(p as unknown as FieldPatient)
      ) {
        imported += 1;
      }
    }
  }

  // History entry per evacuation, so it shows in the patient's history.
  const history = getPatientHistoryStore();
  const assessmentIds = [
    ...new Set(all.map(assessmentIdOf).filter((x): x is string => !!x)),
  ];
  for (const id of assessmentIds) {
    const assessment = await getAssessmentStore().get(id);
    if (!assessment) {
      continue;
    }
    if (!(await history.get(id))) {
      await history.upsert({
        id,
        patientKeys: assessment.patientKeys,
        at: assessment.recordedAt,
        title: 'Initial casualty assessment',
        recordedBy: assessment.recordedBy,
      });
    }
    await refreshEvacuationHistory(id);
  }

  // Each write by another tablet is logged once as received.
  const transferLog = getTransferLog();
  const now = new Date().toISOString();
  for (const env of log.envelopes) {
    const theirs = env.events.filter(e => e.deviceId !== myDeviceId);
    if (theirs.length === 0) {
      continue;
    }
    const transferId = `NFC-${cardUidHex}-${env.index}`;
    if (await transferLog.wasReceived(transferId)) {
      continue;
    }
    const assessmentId =
      theirs.map(assessmentIdOf).find((x): x is string => !!x) ?? '';
    const authors = [...new Set(theirs.map(e => e.authorId))];
    await transferLog.recordReceived({
      transferId,
      assessmentId,
      patientLabel: str(obj(theirs[0].payload).patientLabel) ?? '',
      channel: 'NFC',
      senderId: authors.join(', '),
      senderName: authors.join(', '),
      receivedAt: now,
      receivedBy: receiverId,
    });
    const keys =
      (obj(theirs[0].payload).patientKeys as string[] | undefined) ?? [];
    if (keys.length) {
      await history.upsert({
        id: `RCV-${transferId}`,
        patientKeys: keys,
        at: env.writtenAt,
        title: `Read from patient card (written by ${authors.join(', ')})`,
        detail: `${theirs.length} ${
          theirs.length === 1 ? 'record' : 'records'
        } · NFC card`,
        recordedBy: receiverId,
      });
    }
  }

  // Other tablets' events go to the server from here too (worst case: their
  // tablet never comes online). The server checks each against its writer.
  const relayed = await queueForRelay(
    all.filter(e => e.deviceId !== myDeviceId),
  );

  return {
    imported,
    relayed,
    assessmentIds,
    writes: log.envelopes.map(env => ({
      authorIds: [...new Set(env.events.map(e => e.authorId))],
      writtenAt: env.writtenAt,
      mine: env.events.every(e => e.deviceId === myDeviceId),
    })),
  };
}

const RELAY_PREFIX = 'relay:';

/**
 * Adds another tablet's signed events (read from a card) to this tablet's
 * outbox, unchanged, so the next sync passes them to the server. Each event
 * is queued once (ledger key "relay:<eventId>").
 */
export async function queueForRelay(
  events: readonly SyncEvent[],
  stateStore: SyncStateStore = getSyncStateStore(),
): Promise<number> {
  if (events.length === 0) {
    return 0;
  }
  return withSyncStateLock(() => addRelayed(events, stateStore));
}

async function addRelayed(
  events: readonly SyncEvent[],
  stateStore: SyncStateStore,
): Promise<number> {
  const state = await stateStore.load();
  const queued = new Set(state.outbox.map(o => o.event.eventId));
  const ledger = { ...state.ledger };
  const add: OutboxEntry[] = [];
  for (const event of events) {
    const key = `${RELAY_PREFIX}${event.eventId}`;
    if (queued.has(event.eventId) || ledger[key]) {
      continue;
    }
    ledger[key] = { eventId: event.eventId, hash: 'relay', confirmed: false };
    add.push({ key, event });
    queued.add(event.eventId);
  }
  if (add.length) {
    await stateStore.save({
      ...state,
      ledger,
      outbox: [...state.outbox, ...add],
    });
  }
  return add.length;
}
