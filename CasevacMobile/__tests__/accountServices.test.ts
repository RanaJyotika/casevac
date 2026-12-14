/** COY names, record corrections, profile edits, doctors list, password. */
import {
  checkDoctorName,
  DoctorListStore,
} from '../src/services/account/doctorList';
import {
  checkPhone,
  ProfileEditStore,
} from '../src/services/account/profile';
import {
  changePassword,
  checkNewPassword,
} from '../src/services/auth/changePassword';
import { COMPANIES, companyOf } from '../src/services/dashboard/dashboardStats';
import { parseDirectory } from '../src/services/identity/bundledDemoProvisioning';
import { currentUnitName } from '../src/services/patients/coy';
import { canCorrect, stampEdit } from '../src/services/evacuation/audit';
import type { Clinician } from '../src/types';

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: async (k: string) => data.get(k) ?? null,
    setItem: async (k: string, v: string) => {
      data.set(k, v);
    },
  };
}

const medic: Clinician = {
  id: 'MED-00001',
  rank: 'Nk.',
  displayName: 'Ravi Kumar',
  team: 'Team A',
  isDemo: false,
};

test('COYs are named HQ and SP; only an exact unit counts as a COY', () => {
  expect(COMPANIES).toEqual(['Alpha', 'Bravo', 'Charlie', 'Delta', 'HQ', 'SP']);
  expect(companyOf('hq coy')).toBe('HQ');
  expect(companyOf('Echo')).toBe('HQ'); // older records
  expect(companyOf('Foxtrot')).toBe('SP');
  expect(companyOf('2 Alpha Rifles')).toBeNull();
  expect(companyOf(null)).toBeNull();
  // Patients stored under the old names read with the new ones.
  expect(currentUnitName('Echo')).toBe('HQ');
  expect(currentUnitName('Echo Signals')).toBe('Echo Signals');
  const directory = parseDirectory({
    format: 'casevac.identity-directory',
    formatVersion: 2,
    patients: [
      {
        patientId: '22222222-2222-4222-8222-222222222222',
        displayId: 'PAT-00001',
        fullName: 'Test Soldier',
        unit: 'Foxtrot',
      },
    ],
  });
  expect(directory.patients[0].unit).toBe('SP');
});

test('only the recorder may correct, and not what came from another tablet', () => {
  const at = '2026-12-01T10:00:00.000Z';
  expect(canCorrect('med-00001', 'MED-00001', at, null)).toBe(true);
  expect(canCorrect('MED-00002', 'MED-00001', at, null)).toBe(false);
  expect(canCorrect('MED-00001', 'MED-00001', at, '2026-12-01T11:00:00Z')).toBe(
    false,
  );
  // Every emergency session shares one ID: nobody verified.
  expect(canCorrect('EMERGENCY', 'EMERGENCY', at, null)).toBe(false);
});

test('saving a step unchanged is not recorded as a correction', () => {
  const old = { recordedBy: 'MED-00001', note: 'a' };
  expect(stampEdit(old, { ...old })).toBe(old);
  expect(stampEdit(old, { ...old, note: 'b' }, 'MED-00002')).toMatchObject({
    note: 'b',
    editedBy: 'MED-00002',
  });
});

test('a new name on the dashboard replaces the one typed on the tablet', async () => {
  const store = new ProfileEditStore(memoryStorage());
  let me = await store.save(medic, { name: 'Ravi K', phone: '9876543210' });
  expect(me.displayName).toBe('Ravi K');
  me = await store.save(me, { name: 'Ravi  Kumaran', phone: '9876543210' });
  expect((await store.apply(medic)).displayName).toBe('Ravi Kumaran');
  const updated = await store.apply({ ...medic, displayName: 'R. Kumar' });
  expect(updated.displayName).toBe('R. Kumar');
  expect(updated.phone).toBe('9876543210');
  expect(checkPhone('+91 98765-43210')).toBeNull();
  expect(checkPhone('call me')).not.toBeNull();
});

test('each user keeps their own doctors, without duplicates', async () => {
  const store = new DoctorListStore(memoryStorage());
  await store.add('MED-00001', ' Maj  Meera Iyer ');
  expect(await store.list('med-00001')).toEqual(['Maj Meera Iyer']);
  expect(await store.list('MED-00002')).toEqual([]);
  expect(checkDoctorName('maj meera iyer', ['Maj Meera Iyer']).ok).toBe(false);
  expect(await store.remove('MED-00001', 'Maj Meera Iyer')).toEqual([]);
});

describe('password', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });
  const answer = (fn: () => Promise<unknown>) => {
    globalThis.fetch = jest.fn(fn) as unknown as typeof fetch;
  };

  test('is checked before anything is sent', () => {
    expect(checkNewPassword('', 'short', 'other')).toEqual({
      current: expect.any(String),
      next: expect.any(String),
      again: expect.any(String),
    });
    expect(checkNewPassword('old-secret', 'new-secret', 'new-secret')).toEqual(
      {},
    );
  });

  test('a server that cannot do it never counts as changed', async () => {
    answer(() => Promise.reject(new Error('offline')));
    expect(await changePassword(medic, 'a', 'b')).toEqual({
      kind: 'unreachable',
    });
    answer(async () => ({
      ok: false,
      json: () => Promise.reject(new Error('HTML 404 page')),
    }));
    expect(await changePassword(medic, 'a', 'b')).toEqual({
      kind: 'unsupported',
    });
    answer(async () => ({
      ok: false,
      json: async () => ({ ok: false, message: 'Current password is wrong.' }),
    }));
    expect(await changePassword(medic, 'a', 'b')).toEqual({
      kind: 'rejected',
      message: 'Current password is wrong.',
    });
  });
});
