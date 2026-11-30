/**
 * One tap of a patient card on this tablet (NFC_CARD_FORMAT.md §1, §5).
 *
 *   read    key 2: identity file (the signed credential, checked exactly
 *           like a wristband QR) + every envelope of the record log
 *   append  key 3: this tablet's new signed events for one evacuation, as
 *           one envelope; each record commits on its own, then the log is
 *           read back to prove the write landed
 *
 * Old records are never changed: the card only lets key 3 add records.
 */
import type { TransferKey } from '../identity/provisioningStore';
import {
  identifyPatient,
  type IdentificationDeps,
  type IdentificationResult,
} from '../qr/identifyPatient';
import type { SyncEvent } from '../sync/protocol';
import { randomBytes } from '../transfer/random';
import {
  CARD_AID,
  IDENTITY_FILE_NO,
  KEY_APPEND,
  KEY_READ,
  RECORD_LOG_FILE_NO,
  parseIdentityFile,
} from './cardLayout';
import { cardKey } from './desfire/cardKeys';
import { equalBytes, toHex } from './desfire/crypto';
import {
  DesfireClient,
  DesfireError,
  type CardTransport,
} from './desfire/desfire';
import {
  buildEnvelope,
  CardLogError,
  readRecordLog,
  toRecords,
  type CardLog,
  type Writer,
} from './recordLog';

export type CardSessionErrorCode =
  /** Not a CASEVAC card (no application or no identity). */
  | 'NOT_CASEVAC'
  /** The card refused this tablet's keys: another unit, or keys out of date. */
  | 'WRONG_KEYS'
  /** The card's real UID differs from the one seen on the air. */
  | 'UID_MISMATCH'
  /** This card is not the current patient's card. */
  | 'WRONG_PATIENT'
  /** The card was withdrawn on the dashboard (lost / replaced). */
  | 'WITHDRAWN'
  | 'CARD_FULL'
  /** The card left the field (or another radio error) — tap again. */
  | 'TAG_LOST'
  /** Written, but reading back did not show the new records. */
  | 'VERIFY_FAILED'
  | 'NO_CARD_KEYS'
  | 'NO_UNIT_KEY'
  /** No saved step for this evacuation on this tablet yet. */
  | 'NOTHING_TO_WRITE';

export class CardSessionError extends Error {
  constructor(public readonly code: CardSessionErrorCode, message: string) {
    super(message);
    this.name = 'CardSessionError';
  }
}

export interface CardContext {
  /** Master keys from provisioning (diversified per card here). */
  readMaster: Uint8Array;
  appendMaster: Uint8Array;
  /** Unit keys that open record envelopes (more than one during a key change). */
  unitKeys: readonly TransferKey[];
  identify: IdentificationDeps;
  random?: (count: number) => Promise<Uint8Array>;
}

export interface PatientCardRead {
  uid: Uint8Array;
  uidHex: string;
  identification: IdentificationResult;
  /** Signed credential text from the identity file. */
  credentialPayload: string;
  withdrawn: boolean;
  log: CardLog;
}

/** Card / radio errors → what the medic can do about them. */
function translate(e: unknown): never {
  if (e instanceof CardSessionError) {
    throw e;
  }
  if (e instanceof CardLogError && e.code === 'CARD_FULL') {
    throw new CardSessionError('CARD_FULL', e.message);
  }
  if (e instanceof DesfireError) {
    if (e.code === 'APPLICATION_NOT_FOUND' || e.code === 'FILE_NOT_FOUND') {
      throw new CardSessionError(
        'NOT_CASEVAC',
        'This is not a CASEVAC patient card.',
      );
    }
    if (
      e.code === 'AUTHENTICATION_ERROR' ||
      e.code === 'CARD_NOT_AUTHENTIC' ||
      e.code === 'NO_SUCH_KEY'
    ) {
      throw new CardSessionError(
        'WRONG_KEYS',
        'This tablet cannot open the card: it belongs to another unit, or this tablet needs to sign in online once to get the card keys.',
      );
    }
    if (e.code === 'BOUNDARY_ERROR') {
      throw new CardSessionError('CARD_FULL', 'The card is full.');
    }
  }
  throw new CardSessionError(
    'TAG_LOST',
    'The card moved away before it was finished. Hold it still on the back of the tablet and try again.',
  );
}

async function open(
  transport: CardTransport,
  tagUid: Uint8Array,
  ctx: CardContext,
): Promise<{
  client: DesfireClient;
  read: Omit<PatientCardRead, 'identification'>;
}> {
  if (tagUid.length !== 7) {
    throw new CardSessionError(
      'NOT_CASEVAC',
      'This is not a CASEVAC patient card.',
    );
  }
  const client = new DesfireClient(transport, ctx.random ?? randomBytes);
  try {
    await client.selectApplication(CARD_AID);
    await client.authenticateEv2First(
      KEY_READ,
      cardKey(ctx.readMaster, tagUid),
    );
    const realUid = (await client.getCardUid()).subarray(0, 7);
    if (!equalBytes(realUid, tagUid)) {
      throw new CardSessionError(
        'UID_MISMATCH',
        'The card did not answer as expected. Try again.',
      );
    }
    const identity = parseIdentityFile(
      await client.readData(IDENTITY_FILE_NO, 0, 0),
    );
    if (!identity.ok) {
      throw new CardSessionError(
        'NOT_CASEVAC',
        'This card holds no CASEVAC identity.',
      );
    }
    const records = await client.readAllRecords(RECORD_LOG_FILE_NO);
    const uidHex = toHex(tagUid).toUpperCase();
    return {
      client,
      read: {
        uid: tagUid,
        uidHex,
        credentialPayload: identity.credentialPayload,
        withdrawn: false,
        log: readRecordLog(records, tagUid, ctx.unitKeys),
      },
    };
  } catch (e) {
    translate(e);
  }
}

/** Reads and verifies a tapped card. Never writes. */
export async function readPatientCard(
  transport: CardTransport,
  tagUid: Uint8Array,
  ctx: CardContext,
): Promise<PatientCardRead> {
  const { read } = await open(transport, tagUid, ctx);
  const identification = await identifyPatient(
    read.credentialPayload,
    ctx.identify,
    'NFC',
  );
  const withdrawn =
    (await ctx.identify.directory.isCardWithdrawn?.(read.uidHex)) ?? false;
  return { ...read, identification, withdrawn };
}

export interface AppendInput {
  /** This tablet's signed events for the evacuation (cardEvents.ts). */
  events: readonly SyncEvent[];
  writer: Writer;
  /** The current patient's keys (UUID, display ID, TEMP-); the card must match one. */
  patientKeys: readonly string[];
  now?: () => number;
}

export interface AppendResult {
  /** Events written now (0 = the card already had everything). */
  written: number;
  writtenEventIds: string[];
  recordsUsed: number;
  freeRecords: number;
  read: PatientCardRead;
}

/**
 * Writes this tablet's events the card does not hold yet. Safe to repeat:
 * a second tap writes nothing new, and a write cut off half-way is simply
 * written again in fresh records (readers skip the torn one).
 */
export async function appendToCard(
  transport: CardTransport,
  tagUid: Uint8Array,
  ctx: CardContext,
  input: AppendInput,
): Promise<AppendResult> {
  const unitKey = ctx.unitKeys[0];
  if (!unitKey) {
    throw new CardSessionError(
      'NO_UNIT_KEY',
      'This tablet has no unit key yet. Sign in online once.',
    );
  }
  const { client, read: opened } = await open(transport, tagUid, ctx);
  const identification = await identifyPatient(
    opened.credentialPayload,
    ctx.identify,
    'NFC',
  );
  const withdrawn =
    (await ctx.identify.directory.isCardWithdrawn?.(opened.uidHex)) ?? false;
  const read: PatientCardRead = { ...opened, identification, withdrawn };
  if (withdrawn) {
    throw new CardSessionError(
      'WITHDRAWN',
      'This card was withdrawn on the dashboard (lost or replaced). Do not write to it.',
    );
  }
  const keys = new Set(input.patientKeys.map(k => k.toUpperCase()));
  if (
    !identification.ok ||
    !keys.has(identification.claims.patientId.toUpperCase())
  ) {
    throw new CardSessionError(
      'WRONG_PATIENT',
      'This card belongs to a different patient. Nothing was written.',
    );
  }

  const onCard = new Set(
    read.log.envelopes.flatMap(env => env.events.map(e => e.eventId)),
  );
  const fresh = input.events.filter(e => !onCard.has(e.eventId));
  if (fresh.length === 0) {
    return {
      written: 0,
      writtenEventIds: [],
      recordsUsed: read.log.usedRecords,
      freeRecords: read.log.freeRecords,
      read,
    };
  }

  try {
    const envelope = await buildEnvelope(
      {
        events: fresh,
        writer: input.writer,
        unitKey,
        cardUid: tagUid,
        seq: read.log.envelopes.length,
        writtenAt: (input.now ?? Date.now)(),
      },
      read.log.freeRecords,
    );
    await client.authenticateEv2First(
      KEY_APPEND,
      cardKey(ctx.appendMaster, tagUid),
    );
    for (const record of toRecords(envelope)) {
      await client.writeRecord(RECORD_LOG_FILE_NO, 0, record);
      await client.commitTransaction();
    }
    // Read back with the read key: the new envelope must be there, intact.
    await client.authenticateEv2First(
      KEY_READ,
      cardKey(ctx.readMaster, tagUid),
    );
    const after = readRecordLog(
      await client.readAllRecords(RECORD_LOG_FILE_NO),
      tagUid,
      ctx.unitKeys,
    );
    const nowOnCard = new Set(
      after.envelopes.flatMap(env => env.events.map(e => e.eventId)),
    );
    if (!fresh.every(e => nowOnCard.has(e.eventId))) {
      throw new CardSessionError(
        'VERIFY_FAILED',
        'The card did not read back as written. Tap again.',
      );
    }
    return {
      written: fresh.length,
      writtenEventIds: fresh.map(e => e.eventId),
      recordsUsed: after.usedRecords,
      freeRecords: after.freeRecords,
      read: { ...read, log: after },
    };
  } catch (e) {
    translate(e);
  }
}
