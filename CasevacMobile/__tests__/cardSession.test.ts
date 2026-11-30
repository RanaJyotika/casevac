/**
 * Phase 3: a tablet reads and appends to a patient card (simulated DESFire
 * card), and the next tablet picks up the records — fully offline.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { ed25519 } from '@noble/curves/ed25519.js';
import {
  AssessmentStore,
  EMPTY_ASSESSMENT,
  getAssessmentStore,
  validateAssessment,
} from '../src/services/evacuation/assessment';
import { eventsForEvacuation } from '../src/services/card/cardEvents';
import { importFromCard } from '../src/services/card/cardImport';
import {
  appendToCard,
  CardSessionError,
  readPatientCard,
  type CardContext,
} from '../src/services/card/cardSession';
import { fromHex } from '../src/services/card/desfire/crypto';
import {
  simulatedCasevacCard,
  SimulatedDesfireCard,
  type MasterKeys,
} from '../src/services/card/desfire/simulatedCard';
import {
  StaticIdentityDirectory,
  StaticTrustStore,
} from '../src/services/identity/bundledDemoProvisioning';
import type { TransferKey } from '../src/services/identity/provisioningStore';
import { DemoCardStore, DemoNfcReader } from '../src/services/nfc/demoCards';
import type { TappedCard } from '../src/services/nfc/nfcReader';
import { getPatientHistoryStore } from '../src/services/patients/historyStore';
import { decodeBase64Url } from '../src/services/qr/base64url';
import { SyncStateStore } from '../src/services/sync/syncState';
import type { DeviceIdentity } from '../src/services/transfer/deviceKey';
import { getTransferLog } from '../src/services/transfer/transferLog';

const PATIENT_ID = '22222222-2222-4222-8222-222222222222';
const QR =
  'CASEVAC:2:P:test-vector-01:11111111-1111-4111-8111-111111111111:22222222-2222-4222-8222-222222222222:1:1794470400:aV01UJYw8WEfoOZxVKcXPHXRsav66hFZepc9-O4fVOfNkye5NJ5xHKR1vJNFglteku3Qtw_dySOEBwAtwqS6DQ';
const masters: MasterKeys = {
  appMaster: fromHex('A0A1A2A3A4A5A6A7A8A9AAABACADAEAF'),
  issuer: fromHex('B0B1B2B3B4B5B6B7B8B9BABBBCBDBEBF'),
  read: fromHex('C0C1C2C3C4C5C6C7C8C9CACBCCCDCECF'),
  append: fromHex('D0D1D2D3D4D5D6D7D8D9DADBDCDDDEDF'),
};
const UID = fromHex('04512A926B1C80');
const unitKey: TransferKey = {
  keyId: 'test-unit-01',
  key: Uint8Array.from({ length: 32 }, (_, i) => i + 7),
};

function device(seed: number, id: string): DeviceIdentity {
  const secretKey = new Uint8Array(32).fill(seed);
  return { deviceId: id, secretKey, publicKey: ed25519.getPublicKey(secretKey) };
}
const A = device(9, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
const B = device(10, 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');

const random = async (n: number) =>
  Uint8Array.from({ length: n }, () => Math.floor(Math.random() * 256));

function context(withdrawn: string[] = []): CardContext {
  return {
    readMaster: masters.read,
    appendMaster: masters.append,
    unitKeys: [unitKey],
    random,
    identify: {
      trustStore: new StaticTrustStore([
        {
          keyId: 'test-vector-01',
          issuer: 'CASEVAC_ADMIN',
          algorithm: 'Ed25519',
          publicKey: decodeBase64Url('ebVWLo_mVPlAeLES6KmLp5AfhTrmlb7X4OORC60ElmQ')!,
        },
      ]),
      directory: new StaticIdentityDirectory({
        generatedAt: '2026-11-12T09:00:00.000Z',
        patients: [
          {
            patientId: PATIENT_ID,
            displayId: 'PAT-00042',
            fullName: 'Test Soldier',
            rank: 'Sepoy',
            unit: '9 Demo Rifles',
            bloodGroup: 'O',
            rhFactor: 'POSITIVE',
            sex: 'MALE',
            dateOfBirth: null,
            photo: null,
          },
        ],
        credentials: [
          {
            credentialId: '11111111-1111-4111-8111-111111111111',
            patientId: PATIENT_ID,
            keyId: 'test-vector-01',
            credentialVersion: 1,
            status: 'ACTIVE',
            issuedAt: '2026-11-12T08:00:00.000Z',
            revokedAt: null,
            payload: QR,
          },
        ],
        withdrawnCardUids: withdrawn,
      }),
    },
  };
}

const KEYS = [PATIENT_ID, 'PAT-00042'];

async function saveAssessment(recordedBy = 'MED-00001') {
  const a = validateAssessment({ ...EMPTY_ASSESSMENT, conscious: 'YES', status: 'RED' });
  if (!a.ok) {
    throw new Error('fixture should be valid');
  }
  return new AssessmentStore().save(a.value, {
    patientKeys: KEYS,
    patientLabel: 'Test Soldier (PAT-00042)',
    recordedBy,
  });
}

async function eventsOf(who: DeviceIdentity, assessmentId: string) {
  return eventsForEvacuation(assessmentId, 'RAP', {
    identity: async () => who,
    stateStore: new SyncStateStore(),
  });
}

beforeEach(async () => {
  await AsyncStorage.clear();
});

describe('patient card session', () => {
  test('reads a fresh card: patient verified by NFC, empty log', async () => {
    const card = simulatedCasevacCard(UID, masters, QR);
    const read = await readPatientCard(card, UID, context());
    expect(read.identification.ok && read.identification.method).toBe('NFC');
    expect(read.identification.ok && read.identification.lookup.status).toBe('FOUND');
    expect(read.withdrawn).toBe(false);
    expect(read.log.envelopes).toEqual([]);
    expect(read.uidHex).toBe('04512A926B1C80');
  });

  test('tablet A saves mid-way, B reads A’s records offline and continues; nothing old changes', async () => {
    const card = simulatedCasevacCard(UID, masters, QR);

    // Tablet A: assessment saved, "save to card" mid-way.
    const assessment = await saveAssessment();
    const first = await appendToCard(card, UID, context(), {
      events: await eventsOf(A, assessment.id),
      writer: A,
      patientKeys: KEYS,
    });
    expect(first.written).toBeGreaterThan(0);
    const before = card.records(0x435643, 2);

    // Tapping again writes nothing new.
    const again = await appendToCard(card, UID, context(), {
      events: await eventsOf(A, assessment.id),
      writer: A,
      patientKeys: KEYS,
    });
    expect(again.written).toBe(0);
    expect(card.records(0x435643, 2)).toEqual(before);

    // Tablet B (fresh storage) reads the card.
    await AsyncStorage.clear();
    const read = await readPatientCard(card, UID, context());
    expect(read.log.envelopes).toHaveLength(1);
    const result = await importFromCard(read.log, read.uidHex, B.deviceId, 'MED-00002');
    expect(result.imported).toBe(1);
    expect(result.relayed).toBe(first.written);
    const copy = await getAssessmentStore().get(assessment.id);
    expect(copy?.recordedBy).toBe('MED-00001');
    expect((await getPatientHistoryStore().get(assessment.id))?.title).toBe(
      'Initial casualty assessment',
    );
    expect((await getTransferLog().received())[0]).toMatchObject({
      channel: 'NFC',
      assessmentId: assessment.id,
      receivedBy: 'MED-00002',
    });
    // B never re-signs A's assessment as its own.
    expect(await eventsOf(B, assessment.id)).toEqual([]);
    // A's events wait in B's outbox to be passed to the server unchanged.
    const outbox = (await new SyncStateStore().load()).outbox;
    expect(outbox.map(o => o.event.deviceId)).toEqual(
      expect.arrayContaining([A.deviceId]),
    );

    // Importing the same card again changes nothing.
    const twice = await importFromCard(read.log, read.uidHex, B.deviceId, 'MED-00002');
    expect(twice.imported).toBe(0);
    expect(twice.relayed).toBe(0);

    // B records its own assessment for the same patient and appends.
    const own = await saveAssessment('MED-00002');
    const second = await appendToCard(card, UID, context(), {
      events: await eventsOf(B, own.id),
      writer: B,
      patientKeys: KEYS,
    });
    expect(second.written).toBeGreaterThan(0);
    expect(second.read.log.envelopes).toHaveLength(2);
    // A's records are still there, byte for byte.
    expect(card.records(0x435643, 2).slice(0, before.length)).toEqual(before);
  });

  test('refuses another patient’s card and writes nothing', async () => {
    const card = simulatedCasevacCard(UID, masters, QR);
    const assessment = await saveAssessment();
    await expect(
      appendToCard(card, UID, context(), {
        events: await eventsOf(A, assessment.id),
        writer: A,
        patientKeys: ['PAT-00099'],
      }),
    ).rejects.toMatchObject({ code: 'WRONG_PATIENT' });
    expect(card.records(0x435643, 2)).toEqual([]);
  });

  test('refuses a card the dashboard withdrew', async () => {
    const card = simulatedCasevacCard(UID, masters, QR);
    const assessment = await saveAssessment();
    const read = await readPatientCard(card, UID, context(['04512A926B1C80']));
    expect(read.withdrawn).toBe(true);
    await expect(
      appendToCard(card, UID, context(['04512A926B1C80']), {
        events: await eventsOf(A, assessment.id),
        writer: A,
        patientKeys: KEYS,
      }),
    ).rejects.toMatchObject({ code: 'WITHDRAWN' });
  });

  test('a card of another unit (other keys) cannot be opened', async () => {
    const card = simulatedCasevacCard(UID, { ...masters, read: masters.issuer }, QR);
    await expect(readPatientCard(card, UID, context())).rejects.toMatchObject({
      code: 'WRONG_KEYS',
    });
  });

  test('a write cut off half-way is written again on the next tap', async () => {
    const card = simulatedCasevacCard(UID, masters, QR);
    const assessment = await saveAssessment();
    const events = await eventsOf(A, assessment.id);
    card.failNextCommit();
    const error = await appendToCard(card, UID, context(), {
      events,
      writer: A,
      patientKeys: KEYS,
    }).catch(e => e);
    expect(error).toBeInstanceOf(CardSessionError);
    expect(error.code).toBe('TAG_LOST');
    card.setPresent(true);
    const retry = await appendToCard(card, UID, context(), {
      events,
      writer: A,
      patientKeys: KEYS,
    });
    expect(retry.written).toBe(events.length);
    const read = await readPatientCard(card, UID, context());
    expect(read.log.envelopes.flatMap(e => e.events.map(x => x.eventId))).toEqual(
      events.map(e => e.eventId),
    );
  });
});

describe('demo cards (no NFC on this device)', () => {
  test('a demo card keeps what was written between taps', async () => {
    const store = new DemoCardStore();
    const info = await store.create(PATIENT_ID, 'Test Soldier', QR, {
      keyVersion: 1,
      read: masters.read,
      append: masters.append,
    });
    expect(await store.forPatient(PATIENT_ID)).toEqual(info);

    const reader = new DemoNfcReader(store);
    const taps: TappedCard[] = [];
    await reader.start(c => taps.push(c));
    expect(await reader.tap(info.uidHex)).toBe(true);
    const tapped = taps[0];
    expect(tapped.demo).toBe(true);

    const assessment = await saveAssessment();
    const result = await appendToCard(tapped.transport, tapped.uid, context(), {
      events: await eventsOf(A, assessment.id),
      writer: A,
      patientKeys: KEYS,
    });
    await tapped.finish();
    expect(result.written).toBeGreaterThan(0);

    const reloaded = (await store.load(info.uidHex)) as SimulatedDesfireCard;
    const read = await readPatientCard(reloaded, reloaded.uid, context());
    expect(read.log.envelopes).toHaveLength(1);
    await reader.stop();
    expect(await reader.tap(info.uidHex)).toBe(false);
  });
});
