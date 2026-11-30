/**
 * Staying in step with the dashboard while online:
 *   - the dashboard address is a tablet setting (a real tablet cannot use the
 *     emulator's 10.0.2.2), read at the moment each request is sent;
 *   - every online sync also fetches the latest identity directory (photos,
 *     revocations), and only downloads it again when it changed.
 */
import { ed25519 } from '@noble/curves/ed25519.js';
import { SERVER_URL } from '../src/config';
import { createServerClient } from '../src/services/auth/serverClient';
import {
  getServerUrl,
  loadServerUrl,
  normaliseServerUrl,
  resetServerUrl,
  resetServerUrlForTesting,
  setServerUrl,
  subscribeServerUrl,
} from '../src/services/connectivity/serverAddress';
import type { RawProvisioning } from '../src/services/identity/provisioningStore';
import type { SyncTransport } from '../src/services/sync/syncClient';
import { runSync } from '../src/services/sync/syncEngine';
import { SyncStateStore } from '../src/services/sync/syncState';
import type { DeviceIdentity } from '../src/services/transfer/deviceKey';

function memory() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: async (k: string) => data.get(k) ?? null,
    setItem: async (k: string, v: string) => {
      data.set(k, v);
    },
    removeItem: async (k: string) => {
      data.delete(k);
    },
  };
}

afterEach(() => resetServerUrlForTesting());

describe('dashboard server address', () => {
  test('accepts what people type and refuses anything else', () => {
    expect(normaliseServerUrl('192.168.0.157:3000')).toBe('http://192.168.0.157:3000');
    expect(normaliseServerUrl(' http://192.168.0.157:3000/ ')).toBe('http://192.168.0.157:3000');
    expect(normaliseServerUrl('HTTPS://admin.casevac.example')).toBe('https://admin.casevac.example');
    expect(normaliseServerUrl('')).toBeNull();
    expect(normaliseServerUrl('http://192.168.0.157:3000/api')).toBeNull();
    expect(normaliseServerUrl('ftp://x')).toBeNull();
    expect(normaliseServerUrl('http://host:99999')).toBeNull();
  });

  test('is saved on the tablet, comes back after a restart, and can be reset', async () => {
    const storage = memory();
    const heard: string[] = [];
    subscribeServerUrl(url => heard.push(url));
    expect(getServerUrl()).toBe(SERVER_URL);
    expect(await setServerUrl('192.168.0.157:3000', storage)).toBe('http://192.168.0.157:3000');
    expect(await setServerUrl('not a url', storage)).toBeNull();

    resetServerUrlForTesting(); // app restart
    expect(getServerUrl()).toBe(SERVER_URL);
    expect(await loadServerUrl(storage)).toBe('http://192.168.0.157:3000');

    expect(await resetServerUrl(storage)).toBe(SERVER_URL);
    expect(storage.data.size).toBe(0);
    expect(heard).toEqual(['http://192.168.0.157:3000']);
  });

  test('sign-in and health checks go to the address set at that moment', async () => {
    const calls: string[] = [];
    global.fetch = jest.fn(async (url: string) => {
      calls.push(url);
      return { ok: true, json: async () => ({ ok: true }) } as Response;
    }) as unknown as typeof fetch;
    const client = createServerClient(); // created before the address changes
    await client.isReachable();
    await setServerUrl('192.168.0.157:3000', memory());
    await client.isReachable();
    expect(calls).toEqual([`${SERVER_URL}/api/mobile/health`, 'http://192.168.0.157:3000/api/mobile/health']);
  });
});

describe('directory refresh during online sync', () => {
  const SEED = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
  const ME: DeviceIdentity = {
    deviceId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    secretKey: SEED,
    publicKey: ed25519.getPublicKey(SEED),
  };
  const FRESH = { directory: { format: 'casevac.identity-directory' } } as unknown as RawProvisioning;

  function server(answer: () => ReturnType<NonNullable<SyncTransport['provisioning']>>) {
    const asked: (string | null)[] = [];
    const transport: SyncTransport = {
      push: async () => ({ kind: 'ok', results: [] }),
      pull: async after => ({ kind: 'ok', events: [], next: after, more: false }),
      provisioning: async have => {
        asked.push(have);
        return answer();
      },
    };
    return { asked, transport };
  }

  async function setup() {
    const stateStore = new SyncStateStore(memory());
    await stateStore.saveRegistration({ deviceId: ME.deviceId, status: 'REGISTERED' }, new Date().toISOString());
    const saveFromServer = jest.fn(async () => true);
    return { stateStore, saveFromServer };
  }

  test('a changed directory is saved; an unchanged one is not downloaded again', async () => {
    const { stateStore, saveFromServer } = await setup();
    let version = 'v1';
    const s = server(async () =>
      s.asked.at(-1) === version
        ? { kind: 'ok', version, provisioning: null }
        : { kind: 'ok', version, provisioning: FRESH },
    );
    const deps = {
      facility: 'RAP' as const,
      stateStore,
      identity: async () => ME,
      transport: () => s.transport,
      provisioning: { saveFromServer },
    };

    expect((await runSync(deps)).status).toBe('SYNCED');
    expect(saveFromServer).toHaveBeenCalledWith(FRESH);
    expect((await stateStore.load()).provisioningVersion).toBe('v1');

    await runSync(deps); // nothing changed on the dashboard
    expect(s.asked).toEqual([null, 'v1']);
    expect(saveFromServer).toHaveBeenCalledTimes(1);

    version = 'v2'; // a photo changed on the dashboard
    await runSync(deps);
    expect(saveFromServer).toHaveBeenCalledTimes(2);
    expect((await stateStore.load()).provisioningVersion).toBe('v2');
  });

  test('a failed refresh never fails the sync and keeps the old directory', async () => {
    const { stateStore, saveFromServer } = await setup();
    const s = server(async () => ({ kind: 'offline' }));
    const outcome = await runSync({
      facility: 'RAP',
      stateStore,
      identity: async () => ME,
      transport: () => s.transport,
      provisioning: { saveFromServer },
    });
    expect(outcome.status).toBe('SYNCED');
    expect(saveFromServer).not.toHaveBeenCalled();
    expect((await stateStore.load()).provisioningVersion).toBeUndefined();
  });
});
