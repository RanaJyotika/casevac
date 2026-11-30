/**
 * What the screens call when a patient card is tapped:
 *
 *   readCard     identify the patient (same checks as the wristband QR) and
 *                copy every earlier team's records onto this tablet
 *   saveToCard   write this tablet's saved steps of one evacuation onto the
 *                card — mid-way ("save what we have so far") or at handover
 *
 * Both work fully offline. Keys: the card read/append master keys from the
 * dashboard (at sign-in); demo cards use the public demo keys when the
 * tablet has none. Every tap, worked or failed, is logged (cardActivity.ts)
 * and reaches the dashboard with the next sync.
 */
import {
  getActiveIdentityDirectory,
  getActiveTransferKey,
  getActiveTrustStore,
  getProvisioningStore,
} from '../identity/provisioningStore';
import { DEMO_CARD_KEYS } from '../nfc/demoCards';
import type { TappedCard } from '../nfc/nfcReader';
import type { Facility } from '../sync/protocol';
import { getDeviceIdentity } from '../transfer/deviceKey';
import { getTransferLog } from '../transfer/transferLog';
import {
  getCardActivityLog,
  logFacts,
  type CardActivity,
  type CardActivityLog,
} from './cardActivity';
import { eventsForEvacuation } from './cardEvents';
import { toHex } from './desfire/crypto';
import { importFromCard, type CardImportResult } from './cardImport';
import {
  appendToCard,
  CardSessionError,
  readPatientCard,
  type AppendResult,
  type CardContext,
  type PatientCardRead,
} from './cardSession';

/** Card keys this tablet uses for a card (demo cards fall back to demo keys). */
export function cardKeysFor(demo: boolean) {
  return getProvisioningStore().cardKeys() ?? (demo ? DEMO_CARD_KEYS : null);
}

export function cardContext(demo: boolean): CardContext {
  const keys = cardKeysFor(demo);
  if (!keys) {
    throw new CardSessionError(
      'NO_CARD_KEYS',
      'This tablet has no card keys yet. Sign in online once with your dashboard login.',
    );
  }
  const unitKey = getActiveTransferKey();
  return {
    readMaster: keys.read,
    appendMaster: keys.append,
    unitKeys: unitKey ? [unitKey] : [],
    identify: {
      trustStore: getActiveTrustStore(),
      directory: getActiveIdentityDirectory(),
    },
  };
}

export interface CardReadOutcome {
  read: PatientCardRead;
  imported: CardImportResult | null;
}

type ActivityBase = Omit<CardActivity, 'id' | 'at'>;

function baseActivity(card: TappedCard, medicId: string): ActivityBase {
  return {
    action: 'READ',
    outcome: 'OK',
    cardUid: card.uid.length ? toHex(card.uid) : '',
    patientId: null,
    identity: null,
    withdrawn: false,
    patientKeys: [],
    assessmentId: null,
    handover: false,
    writtenEventIds: [],
    imported: 0,
    medicId,
    demo: card.demo,
    ...logFacts(null),
  };
}

function fromRead(read: PatientCardRead): Partial<ActivityBase> {
  const id = read.identification;
  return {
    cardUid: read.uidHex,
    patientId: id.ok ? id.claims.patientId : null,
    identity: id.ok ? 'VERIFIED' : id.failure,
    withdrawn: read.withdrawn,
    ...logFacts(read.log),
  };
}

const outcomeOf = (e: unknown) =>
  e instanceof CardSessionError ? e.code : 'ERROR';

/** Logging must never break the tap itself. */
async function logTap(log: CardActivityLog, entry: ActivityBase) {
  try {
    await log.record(entry);
  } catch {
    // The tap worked; only its log line is missing.
  }
}

/** Reads a tapped card and stores earlier teams' records on this tablet. */
export async function readCard(
  card: TappedCard,
  medicId: string,
  activity: CardActivityLog = getCardActivityLog(),
): Promise<CardReadOutcome> {
  let entry = baseActivity(card, medicId);
  try {
    const read = await readPatientCard(
      card.transport,
      card.uid,
      cardContext(card.demo),
    );
    entry = { ...entry, ...fromRead(read) };
    if (!read.identification.ok) {
      return { read, imported: null };
    }
    const identity = await getDeviceIdentity();
    const imported = await importFromCard(
      read.log,
      read.uidHex,
      identity.deviceId,
      medicId,
    );
    entry = { ...entry, imported: imported.imported };
    return { read, imported };
  } catch (e) {
    entry = { ...entry, outcome: outcomeOf(e) };
    throw e;
  } finally {
    await card.finish();
    await logTap(activity, entry);
  }
}

export interface SaveToCardInput {
  assessmentId: string;
  patientKeys: readonly string[];
  patientLabel: string;
  facility: Facility;
  medicId: string;
  /** Handover write: also logged as "handed over by NFC card". */
  handover: boolean;
}

export interface SaveToCardOutcome extends AppendResult {
  imported: CardImportResult | null;
}

/** Writes this tablet's new records for the evacuation onto the card. */
export async function saveToCard(
  card: TappedCard,
  input: SaveToCardInput,
  activity: CardActivityLog = getCardActivityLog(),
): Promise<SaveToCardOutcome> {
  let entry: ActivityBase = {
    ...baseActivity(card, input.medicId),
    action: 'WRITE',
    patientKeys: [...input.patientKeys],
    assessmentId: input.assessmentId,
    handover: input.handover,
  };
  try {
    const identity = await getDeviceIdentity();
    const events = await eventsForEvacuation(
      input.assessmentId,
      input.facility,
    );
    if (events.length === 0) {
      throw new CardSessionError(
        'NOTHING_TO_WRITE',
        'Nothing saved for this patient yet. Save a step first, then tap the card.',
      );
    }
    const result = await appendToCard(
      card.transport,
      card.uid,
      cardContext(card.demo),
      {
        events,
        writer: identity,
        patientKeys: input.patientKeys,
      },
    );
    // Anything another team left on the card comes onto this tablet too.
    entry = {
      ...entry,
      ...fromRead(result.read),
      writtenEventIds: result.writtenEventIds,
    };
    const imported = await importFromCard(
      result.read.log,
      result.read.uidHex,
      identity.deviceId,
      input.medicId,
    );
    entry = { ...entry, imported: imported.imported };
    if (input.handover) {
      await getTransferLog().recordSent({
        transferId: `NFC-W-${result.read.uidHex}-${result.read.log.envelopes.length}`,
        assessmentId: input.assessmentId,
        patientLabel: input.patientLabel,
        channel: 'NFC',
        sentAt: new Date().toISOString(),
      });
    }
    return { ...result, imported };
  } catch (e) {
    entry = { ...entry, outcome: outcomeOf(e) };
    throw e;
  } finally {
    await card.finish();
    await logTap(activity, entry);
  }
}
