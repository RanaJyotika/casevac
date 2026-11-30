/**
 * Phase 4: card taps become sync events, failed syncs retry with growing
 * gaps, and other tablets' records (pulled by sync) show in patient history.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { ed25519 } from '@noble/curves/ed25519.js';
import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import {
  AssessmentStore,
  EMPTY_ASSESSMENT,
  validateAssessment,
} from '../src/services/evacuation/assessment';
import { CardActivityLog, logFacts } from '../src/services/card/cardActivity';
import { eventsForEvacuation } from '../src/services/card/cardEvents';
import { readCard } from '../src/services/card/cardFlow';
import { fromHex } from '../src/services/card/desfire/crypto';
import { simulatedCasevacCard } from '../src/services/card/desfire/simulatedCard';
import { DEMO_CARD_KEYS } from '../src/services/nfc/demoCards';
import type { TappedCard } from '../src/services/nfc/nfcReader';
import { listPatientHistory } from '../src/services/patients/patientHistory';
import { PatientHistoryStore } from '../src/services/patients/historyStore';
import {
  collectLocalForms,
  countUnsynced,
  prepareOutbox,
} from '../src/services/sync/outbox';
import { signEvent, type PulledEvent } from '../src/services/sync/protocol';
import { SyncedRecords } from '../src/services/sync/syncedRecords';
import { SyncStateStore } from '../src/services/sync/syncState';
import type { SyncOutcome } from '../src/services/sync/syncEngine';
import {
  isRetryable,
  retryDelay,
  useAutoSync,
} from '../src/services/sync/useAutoSync';
import type { DeviceIdentity } from '../src/services/transfer/deviceKey';

const SEED = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const ME: DeviceIdentity = {
  deviceId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  secretKey: SEED,
  publicKey: ed25519.getPublicKey(SEED),
};
const OTHER_SEED = Uint8Array.from({ length: 32 }, (_, i) => 100 + i);
const OTHER = {
  deviceId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  secretKey: OTHER_SEED,
};
const PATIENT_ID = '22222222-2222-4222-8222-222222222222';
const QR =
  'CASEVAC:2:P:test-vector-01:11111111-1111-4111-8111-111111111111:22222222-2222-4222-8222-222222222222:1:1794470400:aV01UJYw8WEfoOZxVKcXPHXRsav66hFZepc9-O4fVOfNkye5NJ5xHKR1vJNFglteku3Qtw_dySOEBwAtwqS6DQ';

beforeEach(async () => {
  await AsyncStorage.clear();
});

async function saveAssessment(keys = ['PAT-00042'], by = 'MED-00001') {
  const a = validateAssessment({
    ...EMPTY_ASSESSMENT,
    conscious: 'YES',
    status: 'RED',
  });
  if (!a.ok) {
    throw new Error('fixture should be valid');
  }
  return new AssessmentStore().save(a.value, {
    patientKeys: keys,
    patientLabel: 'Test Soldier (PAT-00042)',
    recordedBy: by,
  });
}

/* ------------------------------ 4.1 Card taps ------------------------------ */

describe('card taps become sync events', () => {
  const tapEntry = {
    action: 'WRITE' as const,
    outcome: 'OK',
    cardUid: '04512A926B1C80',
    patientId: PATIENT_ID,
    identity: 'VERIFIED',
    withdrawn: false,
    patientKeys: [PATIENT_ID, 'PAT-00042'],
    assessmentId: 'ASM-1',
    handover: true,
    writtenEventIds: ['e1', 'e2'],
    imported: 0,
    medicId: 'MED-00001',
    demo: false,
    ...logFacts(null),
  };

  test('a logged tap is signed as card.written for the patient, and is not a "record to sync"', async () => {
    await new CardActivityLog().record(tapEntry);
    const forms = await collectLocalForms();
    const card = forms.find(f => f.key.startsWith('card:'));
    expect(card).toMatchObject({
      type: 'card.written',
      casualtyId: PATIENT_ID,
      authorId: 'MED-00001',
    });
    expect(card?.payload).toMatchObject({
      cardUid: '04512A926B1C80',
      handover: true,
    });
    const { state } = await prepareOutbox(
      await new SyncStateStore().load(),
      forms,
      ME,
      'RAP',
    );
    expect(state.outbox.map(o => o.event.type)).toEqual(['card.written']);
    // Home's "waiting to sync" counts patient records only.
    expect(countUnsynced(state, forms)).toBe(0);
  });

  test('card taps never go onto the card itself', async () => {
    const a = await saveAssessment();
    await new CardActivityLog().record({ ...tapEntry, assessmentId: a.id });
    const events = await eventsForEvacuation(a.id, 'RAP', {
      identity: async () => ME,
      stateStore: new SyncStateStore(),
    });
    expect(events.map(e => e.type)).toEqual(['assessment.recorded']);
  });

  test('a read is logged — also one that failed', async () => {
    const log = new CardActivityLog();
    const uid = fromHex('04512A926B1C80');
    const card = simulatedCasevacCard(
      uid,
      {
        appMaster: fromHex('A0A1A2A3A4A5A6A7A8A9AAABACADAEAF'),
        issuer: fromHex('B0B1B2B3B4B5B6B7B8B9BABBBCBDBEBF'),
        read: DEMO_CARD_KEYS.read,
        append: DEMO_CARD_KEYS.append,
      },
      QR,
    );
    const tapped = (transport = card): TappedCard => ({
      uid,
      transport,
      demo: true,
      finish: async () => undefined,
    });
    // The bundled trust store does not hold the test issuer: read works,
    // the identity check fails, and both facts are logged.
    const outcome = await readCard(tapped(), 'MED-00007', log);
    expect(outcome.read.identification.ok).toBe(false);
    // A card of another unit: this tablet's keys do not open it.
    const blank = simulatedCasevacCard(
      uid,
      {
        appMaster: fromHex('A0A1A2A3A4A5A6A7A8A9AAABACADAEAF'),
        issuer: fromHex('B0B1B2B3B4B5B6B7B8B9BABBBCBDBEBF'),
        read: fromHex('C0C1C2C3C4C5C6C7C8C9CACBCCCDCECF'),
        append: DEMO_CARD_KEYS.append,
      },
      QR,
    );
    await expect(
      readCard(tapped(blank), 'MED-00007', log),
    ).rejects.toMatchObject({
      code: 'WRONG_KEYS',
    });

    const entries = await log.list();
    expect(entries.map(e => [e.action, e.outcome, e.identity])).toEqual([
      ['READ', 'OK', 'UNKNOWN_ISSUER_KEY'],
      ['READ', 'WRONG_KEYS', null],
    ]);
    expect(entries[0]).toMatchObject({
      cardUid: '04512A926B1C80',
      medicId: 'MED-00007',
      demo: true,
      envelopes: 0,
    });
  });
});

/* ------------------------------ 4.2 Retry ------------------------------ */

describe('retry with back-off', () => {
  test('gaps grow 5 s → 15 s → 30 s → 60 s, then stay at 60 s', () => {
    expect([1, 2, 3, 4, 5, 9].map(retryDelay)).toEqual([
      5000, 15000, 30000, 60000, 60000, 60000,
    ]);
  });

  test('only network failures are retried early', () => {
    const o = (status: SyncOutcome['status']): SyncOutcome => ({
      status,
      sent: 0,
      rejected: 0,
      received: 0,
      message: '',
    });
    expect(isRetryable(o('OFFLINE'))).toBe(true);
    expect(isRetryable(o('ERROR'))).toBe(true);
    expect(isRetryable(o('REFUSED'))).toBe(false);
    expect(isRetryable(o('NOT_REGISTERED'))).toBe(false);
    expect(isRetryable(o('SYNCED'))).toBe(false);
  });

  test('a failed run is retried after 5 s, then 15 s; success stops the retries', async () => {
    jest.useFakeTimers();
    const results: SyncOutcome['status'][] = ['OFFLINE', 'OFFLINE', 'SYNCED'];
    const run = jest.fn(async () => ({
      status: results.shift() ?? 'SYNCED',
      sent: 0,
      rejected: 0,
      received: 0,
      message: '',
    }));
    function Probe() {
      useAutoSync(true, 'RAP', undefined, 10 * 60_000, run);
      return null;
    }
    let tree!: ReactTestRenderer.ReactTestRenderer;
    await ReactTestRenderer.act(async () => {
      tree = ReactTestRenderer.create(<Probe />);
    });
    expect(run).toHaveBeenCalledTimes(1);
    await ReactTestRenderer.act(async () => {
      jest.advanceTimersByTime(4_999);
    });
    expect(run).toHaveBeenCalledTimes(1);
    await ReactTestRenderer.act(async () => {
      jest.advanceTimersByTime(1);
    });
    expect(run).toHaveBeenCalledTimes(2);
    await ReactTestRenderer.act(async () => {
      jest.advanceTimersByTime(15_000);
    });
    expect(run).toHaveBeenCalledTimes(3); // SYNCED: no more early retries
    await ReactTestRenderer.act(async () => {
      jest.advanceTimersByTime(60_000);
    });
    expect(run).toHaveBeenCalledTimes(3);
    await ReactTestRenderer.act(async () => tree.unmount());
    jest.useRealTimers();
  });
});

/* -------------------------- 4.3 Synced history -------------------------- */

describe('other tablets’ records in patient history', () => {
  let seq = 0;
  function pulled(
    type: string,
    payload: Record<string, unknown>,
    supersedes: string[] = [],
  ): PulledEvent {
    seq += 1;
    const e = signEvent(
      {
        eventId: `cccccccc-cccc-4ccc-8ccc-${String(seq).padStart(12, '0')}`,
        casualtyId: PATIENT_ID,
        episodeId: null,
        type,
        schemaV: 1,
        payload,
        supersedes,
        authorId: 'MED-00009',
        facility: 'ADS',
        deviceId: OTHER.deviceId,
        deviceSeq: seq,
        recordedAt: new Date().toISOString(),
      },
      OTHER.secretKey,
    );
    return { ...e, serverSeq: seq };
  }

  async function assessmentPayload(keys: string[]) {
    // A real record, saved then read back, as the other tablet would send it.
    const a = await saveAssessment(keys, 'MED-00009');
    await AsyncStorage.clear();
    return { ...a } as unknown as Record<string, unknown>;
  }

  test('pulled evacuations show (latest version, read only) without entering this tablet’s stores', async () => {
    const first = await assessmentPayload(['PAT-00042', PATIENT_ID]);
    const v1 = pulled('assessment.recorded', first);
    const v2 = pulled('assessment.recorded', { ...first, conscious: false }, [
      v1.eventId,
    ]);
    const tap = pulled('card.read', { cardUid: '04512A926B1C80' });
    const store = new SyncStateStore();
    await store.addToInbox([v1, v2, tap]);

    const synced = new SyncedRecords(store);
    const entries = await synced.historyFor(['pat-00042']);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      id: first.id,
      source: 'SYNC',
      sourceDetail: 'ADS tablet',
      recordedBy: 'MED-00009',
      title: 'Initial casualty assessment',
    });
    expect((await synced.get(first.id as string))?.assessment.conscious).toBe(
      false,
    );
    // Nothing was copied into this tablet's own records.
    expect(await new AssessmentStore().list()).toEqual([]);
    expect(await synced.historyFor(['PAT-00099'])).toEqual([]);
  });

  test('an evacuation this tablet holds itself is listed once, from this tablet', async () => {
    const payload = await assessmentPayload(['PAT-00042']);
    const store = new SyncStateStore();
    await store.addToInbox([pulled('assessment.recorded', payload)]);
    const history = new PatientHistoryStore();
    await history.add({
      id: payload.id as string,
      patientKeys: ['PAT-00042'],
      at: payload.recordedAt as string,
      title: 'Initial casualty assessment',
      recordedBy: 'MED-00009',
    });
    const list = await listPatientHistory(
      ['PAT-00042'],
      history,
      new SyncedRecords(store),
    );
    expect(list).toHaveLength(1);
    expect(list[0].source).toBeUndefined();
  });
});
