/**
 * Tablet sync (services/sync): saved forms become signed events, are pushed
 * and confirmed, and other tablets' events are pulled — against an in-memory
 * server that checks every signature the way the dashboard does.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { ed25519 } from '@noble/curves/ed25519.js';
import { OfflineCredentialStore } from '../src/services/auth/offlineCredentialStore';
import type { ServerClient } from '../src/services/auth/serverClient';
import { signIn } from '../src/services/auth/signIn';
import type { MobileProfile } from '../src/services/auth/types';
import {
  AssessmentStore,
  EMPTY_ASSESSMENT,
  validateAssessment,
} from '../src/services/evacuation/assessment';
import {
  InterventionsStore,
  emptyInterventions,
  validateInterventions,
} from '../src/services/evacuation/interventions';
import { decodeBase64Url } from '../src/services/qr/base64url';
import { collectLocalForms, countUnsynced } from '../src/services/sync/outbox';
import {
  eventSigningBytes,
  requestSigningBytes,
  signEvent,
  type PulledEvent,
  type SyncEvent,
} from '../src/services/sync/protocol';
import {
  createSyncTransport,
  type SyncTransport,
} from '../src/services/sync/syncClient';
import { runSync, type SyncDeps } from '../src/services/sync/syncEngine';
import { SyncStateStore } from '../src/services/sync/syncState';
import { TransferLog } from '../src/services/transfer/transferLog';
import type { DeviceIdentity } from '../src/services/transfer/deviceKey';
import type { TriageCategory } from '../src/types';
import { queueForRelay } from '../src/services/card/cardImport';

const SEED = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const ME: DeviceIdentity = {
  deviceId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  secretKey: SEED,
  publicKey: ed25519.getPublicKey(SEED),
};
const OTHER_SEED = Uint8Array.from({ length: 32 }, (_, i) => 100 + i);
const OTHER: DeviceIdentity = {
  deviceId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  secretKey: OTHER_SEED,
  publicKey: ed25519.getPublicKey(OTHER_SEED),
};

const wait = (ms: number) => new Promise<void>(r => setTimeout(() => r(), ms));

/* --------------------- In-memory dashboard (signature-checking) --------------------- */

class FakeServer {
  keys = new Map<string, Uint8Array>([
    [ME.deviceId, ME.publicKey],
    [OTHER.deviceId, OTHER.publicKey],
  ]);
  stored: PulledEvent[] = [];
  offline = false;
  refuse: { status: number; error: string; message: string } | null = null;
  rejectIf: (e: SyncEvent) => boolean = () => false;
  pushes = 0;

  accept(e: SyncEvent) {
    const key = this.keys.get(e.deviceId);
    const sig = decodeBase64Url(e.signature);
    if (!key || !sig || !ed25519.verify(sig, eventSigningBytes(e), key)) {
      return {
        eventId: e.eventId,
        status: 'REJECTED' as const,
        error: 'BAD_SIGNATURE',
        message: '',
      };
    }
    const existing = this.stored.find(s => s.eventId === e.eventId);
    if (existing) {
      return {
        eventId: e.eventId,
        status: 'DUPLICATE' as const,
        serverSeq: existing.serverSeq,
      };
    }
    const serverSeq = this.stored.length + 1;
    this.stored.push({ ...e, serverSeq });
    return { eventId: e.eventId, status: 'STORED' as const, serverSeq };
  }

  transport(): SyncTransport {
    return {
      push: async events => {
        if (this.offline) {
          return { kind: 'offline' };
        }
        if (this.refuse) {
          return { kind: 'refused', ...this.refuse };
        }
        this.pushes += 1;
        return {
          kind: 'ok',
          results: events.map(e =>
            this.rejectIf(e)
              ? {
                  eventId: e.eventId,
                  status: 'REJECTED' as const,
                  error: 'INVALID_EVENT',
                  message: 'test',
                }
              : this.accept(e),
          ),
        };
      },
      pull: async (after, limit) => {
        if (this.offline) {
          return { kind: 'offline' };
        }
        const rows = this.stored.filter(s => s.serverSeq > after);
        const page = rows.slice(0, limit);
        return {
          kind: 'ok',
          events: page,
          next: page.at(-1)?.serverSeq ?? after,
          more: rows.length > limit,
        };
      },
    };
  }
}

/* ------------------------------- Helpers ------------------------------- */

let server: FakeServer;
let stateStore: SyncStateStore;

const deps = (): SyncDeps => ({
  facility: 'RAP',
  stateStore,
  identity: async () => ME,
  transport: () => server.transport(),
});

async function register() {
  await stateStore.saveRegistration(
    { deviceId: ME.deviceId, status: 'REGISTERED' },
    new Date().toISOString(),
  );
}

async function saveAssessment(
  status: TriageCategory = 'RED',
  keys = ['PAT-00042'],
) {
  const a = validateAssessment({
    ...EMPTY_ASSESSMENT,
    conscious: 'YES',
    status,
  });
  if (!a.ok) {
    throw new Error('fixture should be valid');
  }
  return new AssessmentStore().save(a.value, {
    patientKeys: keys,
    patientLabel: `Test Soldier (${keys[0]})`,
    recordedBy: 'MED-00001',
  });
}

async function unsynced() {
  return countUnsynced(await stateStore.load(), await collectLocalForms());
}

beforeEach(async () => {
  await AsyncStorage.clear();
  server = new FakeServer();
  stateStore = new SyncStateStore();
});

/* -------------------------------- Tests -------------------------------- */

test('without registration, events are signed and kept but nothing is sent', async () => {
  await saveAssessment();
  const outcome = await runSync(deps());
  expect(outcome.status).toBe('NOT_REGISTERED');
  expect(outcome.message).toContain('Sign in online once');
  expect((await stateStore.load()).outbox).toHaveLength(1);
  expect(server.pushes).toBe(0);
  expect(await unsynced()).toBe(1);
});

test('sends new forms, records the confirmation, then has nothing left to send', async () => {
  await register();
  await saveAssessment('RED', ['PAT-00042']);
  await saveAssessment('GREEN', ['TEMP-ABC234']);
  expect(await unsynced()).toBe(2);

  const outcome = await runSync(deps());
  expect(outcome).toMatchObject({ status: 'SYNCED', sent: 2, rejected: 0 });
  const state = await stateStore.load();
  expect(state.outbox).toHaveLength(0);
  expect(state.lastSyncedAt).not.toBeNull();
  expect(await unsynced()).toBe(0);
  expect(server.stored.map(e => [e.type, e.deviceSeq, e.facility])).toEqual([
    ['assessment.recorded', 1, 'RAP'],
    ['assessment.recorded', 2, 'RAP'],
  ]);

  const again = await runSync(deps());
  expect(again).toMatchObject({ status: 'SYNCED', sent: 0 });
  expect((await stateStore.load()).deviceSeq).toBe(2); // no new events
});

test('an edited form is sent again, superseding the earlier event', async () => {
  await register();
  const saved = await saveAssessment('YELLOW');
  await runSync(deps());
  const first = server.stored[0];

  const edited = validateAssessment({
    ...EMPTY_ASSESSMENT,
    conscious: 'NO',
    status: 'RED',
  });
  if (!edited.ok) {
    throw new Error('fixture should be valid');
  }
  await new AssessmentStore().update(saved.id, edited.value);
  expect(await unsynced()).toBe(1);

  await runSync(deps());
  const second = server.stored[1];
  expect(second.supersedes).toEqual([first.eventId]);
  expect(second.episodeId).toBe(first.episodeId); // same evacuation
  expect(second.payload.conscious).toBe(false);
  expect(await unsynced()).toBe(0);
});

test('events from other tablets land in the inbox; this tablet’s own do not', async () => {
  await register();
  await saveAssessment();
  const theirs = signEvent(
    {
      eventId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      casualtyId: '22222222-2222-4222-8222-222222222222',
      episodeId: null,
      type: 'assessment.recorded',
      schemaV: 1,
      payload: { from: 'ADS' },
      supersedes: [],
      authorId: 'MED-00009',
      facility: 'ADS',
      deviceId: OTHER.deviceId,
      deviceSeq: 1,
      recordedAt: new Date().toISOString(),
    },
    OTHER.secretKey,
  );
  server.accept(theirs);

  const outcome = await runSync(deps());
  expect(outcome).toMatchObject({ status: 'SYNCED', sent: 1, received: 1 });
  const inbox = await stateStore.inbox();
  expect(Object.keys(inbox)).toEqual([theirs.eventId]);
  expect((await stateStore.load()).pullCursor).toBe(server.stored.length);
});

test('a lost connection loses nothing: the next run finishes the job', async () => {
  await register();
  await saveAssessment();
  server.offline = true;
  expect((await runSync(deps())).status).toBe('OFFLINE');
  expect((await stateStore.load()).outbox).toHaveLength(1);

  server.offline = false;
  expect(await runSync(deps())).toMatchObject({ status: 'SYNCED', sent: 1 });
  expect(server.stored).toHaveLength(1);
});

test('events the server refuses are kept for review and do not block the rest', async () => {
  await register();
  await saveAssessment('RED', ['PAT-00001']);
  await saveAssessment('RED', ['PAT-00002']);
  server.rejectIf = e => e.deviceSeq === 1;

  const outcome = await runSync(deps());
  expect(outcome).toMatchObject({ status: 'SYNCED', sent: 1, rejected: 1 });
  const state = await stateStore.load();
  expect(state.outbox).toHaveLength(0);
  expect(state.rejected.map(r => r.error)).toEqual(['INVALID_EVENT']);
  expect(await unsynced()).toBe(1); // still not on the server
});

test('a tablet the server no longer knows stops and asks for an online sign-in', async () => {
  await register();
  await saveAssessment();
  server.refuse = {
    status: 401,
    error: 'UNKNOWN_DEVICE',
    message: 'Not registered.',
  };
  expect((await runSync(deps())).status).toBe('NOT_REGISTERED');
  expect((await stateStore.load()).registration?.status).toBe('UNKNOWN');

  server.refuse = null;
  expect((await runSync(deps())).status).toBe('NOT_REGISTERED');
  expect(server.pushes).toBe(0);
});

test('records received from another tablet are left to that tablet; later local ones are sent', async () => {
  await register();
  const imported = await saveAssessment('RED', ['PAT-00042']);
  await new TransferLog().recordReceived({
    transferId: '0123456789abcdef',
    assessmentId: imported.id,
    patientLabel: 'Test Soldier (PAT-00042)',
    channel: 'QR',
    senderId: 'MED-00009',
    senderName: 'RAP medic',
    receivedAt: new Date().toISOString(),
    receivedBy: 'MED-00001',
  });
  await wait(5);
  const i = validateInterventions({
    ...emptyInterventions('RED'),
    triage: 'RED',
  });
  if (!i.ok) {
    throw new Error('fixture should be valid');
  }
  await new InterventionsStore().save(i.value, {
    patientKeys: ['PAT-00042'],
    patientLabel: 'Test Soldier (PAT-00042)',
    recordedBy: 'MED-00001',
    assessmentId: imported.id,
    initialStatus: 'RED',
  });

  await runSync(deps());
  expect(server.stored.map(e => e.type)).toEqual(['interventions.recorded']);
});

test('a connection dropped mid-push resumes at the first unsent event (no repeats)', async () => {
  await register();
  for (const key of [
    'PAT-00001',
    'PAT-00002',
    'PAT-00003',
    'PAT-00004',
    'PAT-00005',
  ]) {
    await saveAssessment('RED', [key]);
  }
  // The server goes away after accepting the first batch of 2.
  const transport = server.transport();
  let pushes = 0;
  const dropping = (): SyncTransport => ({
    ...transport,
    push: async events => {
      pushes += 1;
      return pushes > 1 ? { kind: 'offline' } : transport.push(events);
    },
  });
  const first = await runSync({ ...deps(), batchSize: 2, transport: dropping });
  expect(first).toMatchObject({ status: 'OFFLINE', sent: 2 });
  expect(server.stored.map(e => e.deviceSeq)).toEqual([1, 2]);
  expect((await stateStore.load()).outbox.map(o => o.event.deviceSeq)).toEqual([
    3, 4, 5,
  ]);

  const second = await runSync({ ...deps(), batchSize: 2 });
  expect(second).toMatchObject({ status: 'SYNCED', sent: 3 });
  expect(server.stored.map(e => e.deviceSeq)).toEqual([1, 2, 3, 4, 5]);
  expect(await unsynced()).toBe(0);
});

test('an event queued while a run is pushing (a card read) is kept, not overwritten', async () => {
  await register();
  await saveAssessment();
  const relayed = signEvent(
    {
      eventId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      casualtyId: '22222222-2222-4222-8222-222222222222',
      episodeId: null,
      type: 'assessment.recorded',
      schemaV: 1,
      payload: { from: 'card' },
      supersedes: [],
      authorId: 'MED-00009',
      facility: 'ADS',
      deviceId: OTHER.deviceId,
      deviceSeq: 7,
      recordedAt: new Date().toISOString(),
    },
    OTHER.secretKey,
  );
  const transport = server.transport();
  let once = false;
  const slow = (): SyncTransport => ({
    ...transport,
    push: async events => {
      if (!once) {
        once = true;
        // Meanwhile a card read queues another tablet's event for relay.
        await queueForRelay([relayed], stateStore);
      }
      return transport.push(events);
    },
  });
  const outcome = await runSync({ ...deps(), transport: slow });
  expect(outcome.status).toBe('SYNCED');
  // The relayed event was not lost: pushed in the same run, after the first batch.
  expect(server.stored.map(e => e.eventId)).toContain(relayed.eventId);
  expect((await stateStore.load()).outbox).toHaveLength(0);
});

test('two runs at once share one run', async () => {
  await register();
  await saveAssessment();
  const [a, b] = await Promise.all([runSync(deps()), runSync(deps())]);
  expect(a).toBe(b);
  expect(server.pushes).toBe(1);
});

/* ----------------------------- HTTP client ----------------------------- */

function fakeResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

test('requests are signed; a clock-skew refusal is retried once with the server time', async () => {
  const serverTime = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(); // tablet 2 h slow
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = jest.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return calls.length === 1
      ? fakeResponse(401, {
          ok: false,
          error: 'CLOCK_SKEW',
          message: 'skew',
          serverTime,
        })
      : fakeResponse(200, { ok: true, serverTime, results: [] });
  }) as unknown as typeof fetch;
  const clock = { offsetMs: 0 };
  const transport = createSyncTransport({
    identity: ME,
    clock,
    baseUrl: 'http://dash',
    fetchImpl,
  });

  expect(await transport.push([])).toEqual({ kind: 'ok', results: [] });
  expect(calls).toHaveLength(2);
  expect(Math.abs(clock.offsetMs - 2 * 60 * 60 * 1000)).toBeLessThan(5000);

  const headers = calls[1].init.headers as Record<string, string>;
  expect(
    Math.abs(Date.parse(headers['X-Casevac-Time']) - Date.parse(serverTime)),
  ).toBeLessThan(5000);
  const message = requestSigningBytes(
    'POST',
    '/api/mobile/sync/push',
    headers['X-Casevac-Time'],
    String(calls[1].init.body),
  );
  expect(
    ed25519.verify(
      decodeBase64Url(headers['X-Casevac-Signature'])!,
      message,
      ME.publicKey,
    ),
  ).toBe(true);
  expect(headers['X-Casevac-Device']).toBe(ME.deviceId);
});

test('no answer from the server counts as offline', async () => {
  const transport = createSyncTransport({
    identity: ME,
    clock: { offsetMs: 0 },
    fetchImpl: (async () => {
      throw new TypeError('Network request failed');
    }) as unknown as typeof fetch,
  });
  expect(await transport.pull(0, 10)).toEqual({ kind: 'offline' });
});

/* ---------------------------- Sign-in registration ---------------------------- */

test('online sign-in sends this tablet’s ID and key and keeps the server’s answer', async () => {
  const profile: MobileProfile = {
    accountId: 'acc-1',
    userId: 'MED-00001',
    personId: 'person-1',
    displayId: 'MED-00001',
    fullName: 'Anita Verma',
    rank: 'Naik',
    unit: 'Demo FA',
    category: 'MEDIC',
    role: 'MEDIC',
    roleLabel: 'Medic',
    designation: '',
    permissions: ['clinical.record'],
    teams: [],
    issuedAt: '2026-11-01T00:00:00.000Z',
  };
  const sent: unknown[] = [];
  const fake: ServerClient = {
    isReachable: async () => true,
    signIn: async (_u, _p, _o, _s, device) => {
      sent.push(device);
      return {
        kind: 'ok',
        profile,
        firstLogin: false,
        device: { deviceId: ME.deviceId, status: 'REGISTERED' },
        serverTime: new Date(Date.now() + 60_000).toISOString(),
      };
    },
    sync: async () => [],
  };
  const claim = {
    deviceId: ME.deviceId,
    devicePublicKey: 'ebVWLo_mVPlAeLES6KmLp5AfhTrmlb7X4OORC60ElmQ',
  };
  const result = await signIn('med-00001', 'pw', {
    server: fake,
    store: new OfflineCredentialStore(),
    device: async () => claim,
    syncState: stateStore,
  });
  expect(result.ok).toBe(true);
  expect(sent).toEqual([claim]);
  const state = await stateStore.load();
  expect(state.registration).toMatchObject({
    deviceId: ME.deviceId,
    status: 'REGISTERED',
  });
  expect(Math.abs(state.clockOffsetMs - 60_000)).toBeLessThan(5000);
});
