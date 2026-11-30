/**
 * Saved forms → signed sync events.
 *
 * Each form saved on this tablet (casualty registration, assessment,
 * interventions & triage, handover, prepare evacuation) becomes one event.
 * When a form is edited, the next event for it supersedes the previous one;
 * an unchanged form makes no new event. Records received from another tablet
 * are that tablet's to send and are skipped (relaying them needs the signed
 * handover package, a later step) — unless they were added here after the
 * handover arrived.
 *
 * Until the encrypted database replaces AsyncStorage, events are made when
 * sync runs rather than at the moment of saving; the payload keeps each
 * form's own recordedAt.
 */
import {
  getAssessmentStore,
  type AssessmentStore,
} from '../evacuation/assessment';
import {
  getEvacuationStore,
  type EvacuationStore,
} from '../evacuation/evacuation';
import { getHandoverStore, type HandoverStore } from '../evacuation/handover';
import {
  getInterventionsStore,
  type InterventionsStore,
} from '../evacuation/interventions';
import {
  getFieldRegistry,
  type FieldRegistry,
} from '../patients/fieldRegistry';
import { getTransferLog, type TransferLog } from '../transfer/transferLog';
import { getCardActivityLog, type CardActivityLog } from '../card/cardActivity';
import { randomUuid, type DeviceIdentity } from '../transfer/deviceKey';
import {
  contentHash,
  signEvent,
  uuidFromName,
  type Facility,
} from './protocol';
import type { SyncState } from './syncState';

export interface FormSources {
  assessments?: Pick<AssessmentStore, 'list'>;
  interventions?: Pick<InterventionsStore, 'list'>;
  handovers?: Pick<HandoverStore, 'list'>;
  evacuations?: Pick<EvacuationStore, 'list'>;
  fieldRegistry?: Pick<FieldRegistry, 'list'>;
  transferLog?: Pick<TransferLog, 'received'>;
  cardActivity?: Pick<CardActivityLog, 'list'>;
}

/** One saved form, ready to become an event. */
export interface LocalForm {
  /** Ledger key, e.g. "assessment:ASM-…". */
  key: string;
  type: string;
  casualtyId: string;
  episodeId: string | null;
  authorId: string;
  payload: Record<string, unknown>;
  hash: string;
  /** When the form was first saved (orders the events). */
  savedAt: string;
}

const UUID_ANY_CASE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The patient's directory UUID when known, else one derived from PAT-/TEMP-. */
export function casualtyIdFor(keys: readonly string[]): string {
  const uuid = keys.find(k => UUID_ANY_CASE.test(k));
  if (uuid) {
    return uuid.toLowerCase();
  }
  const named = keys.find(k => /^(PAT|TEMP)-/i.test(k)) ?? keys[0] ?? 'UNKNOWN';
  return uuidFromName('casualty', named.toUpperCase());
}

export const episodeIdFor = (assessmentId: string): string =>
  uuidFromName('episode', assessmentId);

/** User IDs travel as [A-Za-z0-9-]{1,40}. */
function authorIdOf(recordedBy: string): string {
  const clean = recordedBy.replace(/[^A-Za-z0-9-]/g, '-').slice(0, 40);
  return clean || 'UNKNOWN';
}

const ORDER: Record<string, number> = {
  'casualty.registered': 0,
  'assessment.recorded': 1,
  'interventions.recorded': 2,
  'handover.recorded': 3,
  'evacuation.recorded': 4,
  'card.read': 5,
  'card.written': 6,
};

/** Card taps are logged as events too, but are not patient records. */
export const isCardActivity = (type: string): boolean =>
  type.startsWith('card.');

/** Every form saved on this tablet that is this tablet's to send. */
export async function collectLocalForms(
  sources: FormSources = {},
): Promise<LocalForm[]> {
  const [
    assessments,
    interventions,
    handovers,
    evacuations,
    patients,
    received,
    cardTaps,
  ] = await Promise.all([
    (sources.assessments ?? getAssessmentStore()).list(),
    (sources.interventions ?? getInterventionsStore()).list(),
    (sources.handovers ?? getHandoverStore()).list(),
    (sources.evacuations ?? getEvacuationStore()).list(),
    (sources.fieldRegistry ?? getFieldRegistry()).list(),
    (sources.transferLog ?? getTransferLog()).received(),
    (sources.cardActivity ?? getCardActivityLog()).list(),
  ]);

  // Evacuations received from another tablet, and when they arrived.
  const arrived = new Map<string, string>();
  for (const r of received) {
    const seen = arrived.get(r.assessmentId);
    if (!seen || r.receivedAt > seen) {
      arrived.set(r.assessmentId, r.receivedAt);
    }
  }
  const fromElsewhere = (assessmentId: string | null, savedAt: string) => {
    const at = assessmentId ? arrived.get(assessmentId) : undefined;
    return at !== undefined && savedAt <= at;
  };
  const receivedKeys = new Set<string>();
  for (const a of assessments) {
    if (fromElsewhere(a.id, a.recordedAt)) {
      a.patientKeys.forEach(k => receivedKeys.add(k.toUpperCase()));
    }
  }

  const forms: Omit<LocalForm, 'hash'>[] = [];
  for (const p of patients) {
    if (receivedKeys.has(p.tempId.toUpperCase())) {
      continue;
    }
    forms.push({
      key: `casualty:${p.tempId}`,
      type: 'casualty.registered',
      casualtyId: casualtyIdFor([p.tempId]),
      episodeId: null,
      authorId: authorIdOf(p.registeredBy),
      payload: { ...p },
      savedAt: p.registeredAt,
    });
  }
  for (const a of assessments) {
    if (fromElsewhere(a.id, a.recordedAt)) {
      continue;
    }
    forms.push({
      key: `assessment:${a.id}`,
      type: 'assessment.recorded',
      casualtyId: casualtyIdFor(a.patientKeys),
      episodeId: episodeIdFor(a.id),
      authorId: authorIdOf(a.recordedBy),
      payload: { ...a },
      savedAt: a.recordedAt,
    });
  }
  for (const r of interventions) {
    if (fromElsewhere(r.assessmentId, r.recordedAt)) {
      continue;
    }
    forms.push({
      key: `interventions:${r.id}`,
      type: 'interventions.recorded',
      casualtyId: casualtyIdFor(r.patientKeys),
      episodeId: episodeIdFor(r.assessmentId ?? r.id),
      authorId: authorIdOf(r.recordedBy),
      payload: { ...r },
      savedAt: r.recordedAt,
    });
  }
  for (const h of handovers) {
    if (fromElsewhere(h.assessmentId, h.recordedAt)) {
      continue;
    }
    // The receiving officer's photo stays on the dashboard, not in events.
    const officer: Record<string, unknown> = { ...h.officer };
    delete officer.photo;
    forms.push({
      key: `handover:${h.id}`,
      type: 'handover.recorded',
      casualtyId: casualtyIdFor(h.patientKeys),
      episodeId: episodeIdFor(h.assessmentId),
      authorId: authorIdOf(h.recordedBy),
      payload: { ...h, officer },
      savedAt: h.recordedAt,
    });
  }
  for (const e of evacuations) {
    if (fromElsewhere(e.assessmentId, e.recordedAt)) {
      continue;
    }
    forms.push({
      key: `evacuation:${e.id}`,
      type: 'evacuation.recorded',
      casualtyId: casualtyIdFor(e.patientKeys),
      episodeId: episodeIdFor(e.assessmentId),
      authorId: authorIdOf(e.recordedBy),
      payload: { ...e },
      savedAt: e.recordedAt,
    });
  }

  // Every card tap (Phase 4): who, which card, which records, when.
  for (const c of cardTaps) {
    forms.push({
      key: `card:${c.id}`,
      type: c.action === 'WRITE' ? 'card.written' : 'card.read',
      casualtyId: c.patientId
        ? c.patientId.toLowerCase()
        : casualtyIdFor(
            c.patientKeys.length
              ? c.patientKeys
              : [`CARD-${c.cardUid || 'UNKNOWN'}`],
          ),
      episodeId: c.assessmentId ? episodeIdFor(c.assessmentId) : null,
      authorId: authorIdOf(c.medicId),
      payload: { ...c },
      savedAt: c.at,
    });
  }

  return forms
    .map(f => {
      // Exactly what JSON will carry: drops undefined, NaN → null.
      const payload = JSON.parse(JSON.stringify(f.payload)) as Record<
        string,
        unknown
      >;
      return { ...f, payload, hash: contentHash(payload) };
    })
    .sort(
      (x, y) =>
        x.savedAt.localeCompare(y.savedAt) ||
        (ORDER[x.type] ?? 9) - (ORDER[y.type] ?? 9),
    );
}

/** Forms whose latest content the server has not confirmed yet. */
export function countUnsynced(
  state: SyncState,
  forms: readonly LocalForm[],
): number {
  return forms.filter(f => {
    if (isCardActivity(f.type)) {
      return false; // a log of taps, not a patient record
    }
    const entry = state.ledger[f.key];
    return !entry || !entry.confirmed || entry.hash !== f.hash;
  }).length;
}

/**
 * Signs an event for every new or changed form and adds it to the outbox.
 * Returns the new state and how many events were made.
 */
export async function prepareOutbox(
  state: SyncState,
  forms: readonly LocalForm[],
  identity: DeviceIdentity,
  facility: Facility,
  now = Date.now(),
): Promise<{ state: SyncState; created: number }> {
  let deviceSeq = state.deviceSeq;
  const ledger = { ...state.ledger };
  const outbox = [...state.outbox];
  let created = 0;
  for (const form of forms) {
    const previous = ledger[form.key];
    if (previous && previous.hash === form.hash) {
      continue;
    }
    deviceSeq += 1;
    const event = signEvent(
      {
        eventId: await randomUuid(),
        casualtyId: form.casualtyId,
        episodeId: form.episodeId,
        type: form.type,
        schemaV: 1,
        payload: form.payload,
        supersedes: previous ? [previous.eventId] : [],
        authorId: form.authorId,
        facility,
        deviceId: identity.deviceId,
        deviceSeq,
        recordedAt: new Date(now).toISOString(),
      },
      identity.secretKey,
    );
    outbox.push({ key: form.key, event });
    ledger[form.key] = {
      eventId: event.eventId,
      hash: form.hash,
      confirmed: false,
    };
    created += 1;
  }
  return { state: { ...state, deviceSeq, ledger, outbox }, created };
}
