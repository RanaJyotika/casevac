/**
 * Issuing a CASEVAC patient card (roadmap Phase 2, NFC_CARD_FORMAT.md §9).
 * Runs at the admin desk (dashboard + ACR122U card writer), never on a tablet.
 *
 * The dashboard server derives this card's keys from the master keys and the
 * card's UID and hands them over for this one card; master keys never leave
 * the server. Steps:
 *
 *   1. PICC level: is the CASEVAC application already there?
 *        - no            → create it
 *        - yes, zero key → a write that stopped half-way: delete it, start again
 *        - yes, our key  → issued before for this UID (the server allowed this
 *                          job, so it is not an active card): delete, start again
 *        - yes, other key→ CARD_IN_USE: issued by another system; stop
 *   2. Create the identity file and the record log (factory zero master key).
 *   3. Replace the four application keys with this card's keys.
 *   4. Write the identity file with the issuer key.
 *   5. Verify as a tablet would: read key → identity matches, log empty, UID matches.
 */
import {
  accessRightsBytes,
  APP_KEY_COUNT,
  CARD_AID,
  COMM_MODE_FULL,
  IDENTITY_FILE_ACCESS,
  IDENTITY_FILE_NO,
  IDENTITY_FILE_SIZE,
  KEY_APP_MASTER,
  KEY_APPEND,
  KEY_ISSUER,
  KEY_READ,
  MAX_RECORDS,
  RECORD_LOG_ACCESS,
  RECORD_LOG_FILE_NO,
  RECORD_SIZE,
} from '../cardLayout';
import { equalBytes, toHex } from './crypto';
import { DesfireClient, DesfireError, PICC_AID } from './desfire';

/**
 * Application key settings: master key changeable, configuration changeable,
 * no free file creation or directory listing, keys changed only with the
 * application master key.
 */
export const APP_KEY_SETTINGS_1 = 0x09;
/** AES keys, four of them. */
export const APP_KEY_SETTINGS_2 = 0x80 + APP_KEY_COUNT;

const ZERO_KEY = new Uint8Array(16);
const WRITE_CHUNK = 128;

/** This card's keys (already diversified for its UID). */
export interface CardKeySet {
  appMaster: Uint8Array;
  issuer: Uint8Array;
  read: Uint8Array;
  append: Uint8Array;
}

export interface IssueJob {
  uid: Uint8Array;
  keys: CardKeySet;
  keyVersion: number;
  /** encodeIdentityFile(credential payload), 256 bytes. */
  identityFile: Uint8Array;
}

export type IssueStep =
  | 'CHECKING_CARD'
  | 'REMOVING_OLD_APPLICATION'
  | 'CREATING_APPLICATION'
  | 'CREATING_FILES'
  | 'SETTING_KEYS'
  | 'WRITING_IDENTITY'
  | 'VERIFYING';

export type IssueErrorCode = 'UID_MISMATCH' | 'CARD_IN_USE' | 'VERIFY_FAILED' | 'BAD_JOB';

export class IssueError extends Error {
  constructor(public readonly code: IssueErrorCode, message: string) {
    super(message);
    this.name = 'IssueError';
  }
}

async function canAuthenticate(
  client: DesfireClient,
  keyNo: number,
  key: Uint8Array,
): Promise<boolean> {
  try {
    await client.selectApplication(CARD_AID);
    await client.authenticateEv2First(keyNo, key);
    return true;
  } catch (e) {
    if (e instanceof DesfireError) {
      return false;
    }
    throw e;
  }
}

/**
 * Personalises a blank (or half-written) DESFire EV3 card. `uidOnAir` is the
 * UID the reader saw; it must match the job's UID, so keys derived for one
 * card are never written to another.
 */
export async function issueCasevacCard(
  client: DesfireClient,
  job: IssueJob,
  uidOnAir: Uint8Array,
  onStep: (step: IssueStep) => void = () => {},
): Promise<{ uid: string }> {
  const { keys } = job;
  if (job.identityFile.length !== IDENTITY_FILE_SIZE || job.uid.length !== 7) {
    throw new IssueError('BAD_JOB', 'The issue job is incomplete.');
  }
  if (!equalBytes(uidOnAir, job.uid)) {
    throw new IssueError(
      'UID_MISMATCH',
      'A different card is on the reader. Keep the same card on the reader from start to finish.',
    );
  }

  onStep('CHECKING_CARD');
  await client.selectApplication(PICC_AID);
  const apps = await client.getApplicationIds();
  if (apps.includes(CARD_AID)) {
    onStep('REMOVING_OLD_APPLICATION');
    const removable =
      (await canAuthenticate(client, KEY_APP_MASTER, ZERO_KEY)) ||
      (await canAuthenticate(client, KEY_APP_MASTER, keys.appMaster));
    if (!removable) {
      throw new IssueError(
        'CARD_IN_USE',
        'This card already holds a CASEVAC application with keys this dashboard does not have. Use a new card.',
      );
    }
    await client.deleteApplication(CARD_AID);
    await client.selectApplication(PICC_AID);
  }

  onStep('CREATING_APPLICATION');
  await client.createApplication(CARD_AID, APP_KEY_SETTINGS_1, APP_KEY_SETTINGS_2);

  onStep('CREATING_FILES');
  await client.selectApplication(CARD_AID);
  await client.authenticateEv2First(KEY_APP_MASTER, ZERO_KEY);
  await client.createStdDataFile(
    IDENTITY_FILE_NO,
    COMM_MODE_FULL,
    accessRightsBytes(IDENTITY_FILE_ACCESS),
    IDENTITY_FILE_SIZE,
  );
  await client.createLinearRecordFile(
    RECORD_LOG_FILE_NO,
    COMM_MODE_FULL,
    accessRightsBytes(RECORD_LOG_ACCESS),
    RECORD_SIZE,
    MAX_RECORDS,
  );

  onStep('SETTING_KEYS');
  await client.changeKey(KEY_ISSUER, keys.issuer, ZERO_KEY, job.keyVersion);
  await client.changeKey(KEY_READ, keys.read, ZERO_KEY, job.keyVersion);
  await client.changeKey(KEY_APPEND, keys.append, ZERO_KEY, job.keyVersion);
  // Last: changing the key we are authenticated with ends the session.
  await client.changeKey(KEY_APP_MASTER, keys.appMaster, ZERO_KEY, job.keyVersion);

  onStep('WRITING_IDENTITY');
  await client.selectApplication(CARD_AID);
  await client.authenticateEv2First(KEY_ISSUER, keys.issuer);
  for (let at = 0; at < job.identityFile.length; at += WRITE_CHUNK) {
    await client.writeData(IDENTITY_FILE_NO, at, job.identityFile.subarray(at, at + WRITE_CHUNK));
  }

  onStep('VERIFYING');
  await client.selectApplication(CARD_AID);
  await client.authenticateEv2First(KEY_READ, keys.read);
  const identity = await client.readData(IDENTITY_FILE_NO, 0, 0);
  const log = await client.getFileSettings(RECORD_LOG_FILE_NO);
  const realUid = await client.getCardUid();
  if (
    !equalBytes(identity, job.identityFile) ||
    log.recordSize !== RECORD_SIZE ||
    log.maxRecords !== MAX_RECORDS ||
    log.currentRecords !== 0 ||
    !equalBytes(realUid.subarray(0, 7), job.uid)
  ) {
    throw new IssueError(
      'VERIFY_FAILED',
      'The card did not read back as written. Try again with the same card.',
    );
  }
  // The append key must open the card too (a tablet needs it at handover).
  if (!(await canAuthenticate(client, KEY_APPEND, keys.append))) {
    throw new IssueError('VERIFY_FAILED', 'The tablet append key was not accepted by the card.');
  }
  return { uid: toHex(job.uid) };
}
