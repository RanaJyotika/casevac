/**
 * A medic changes their app password from the tablet (online). The server
 * checks the current password; this tablet's offline copy then accepts only
 * the new one.
 */
import {
  changePassword,
  passwordProblem,
} from '../src/services/auth/changePassword';
import { OfflineCredentialStore } from '../src/services/auth/offlineCredentialStore';
import type {
  ServerChangePasswordResult,
  ServerClient,
} from '../src/services/auth/serverClient';
import type { AuthDeps } from '../src/services/auth/signIn';
import type { MobileProfile } from '../src/services/auth/types';

const PROFILE: MobileProfile = {
  accountId: 'acc-1',
  userId: 'DOC-00001',
  personId: 'person-1',
  displayId: 'DOC-00001',
  fullName: 'Kavya Iyer',
  rank: 'Major',
  unit: 'Demo MH',
  category: 'DOCTOR',
  role: 'MEDICAL_OFFICER',
  roleLabel: 'Doctor / Medical Officer',
  designation: 'RMO',
  permissions: ['clinical.record', 'clinical.handover'],
  teams: [],
  issuedAt: '2026-11-01T00:00:00.000Z',
};
const GENERATED = 'Kx7mPq3Rta';

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: async (k: string) => data.get(k) ?? null,
    setItem: async (k: string, v: string) => {
      data.set(k, v);
    },
  };
}

async function setup(answer: ServerChangePasswordResult = { kind: 'ok' }) {
  const calls: string[][] = [];
  const server = {
    isReachable: async () => true,
    signIn: async () => ({ kind: 'unreachable' as const }),
    sync: async () => null,
    changePassword: async (userId: string, current: string, next: string) => {
      calls.push([userId, current, next]);
      return answer;
    },
  } as unknown as ServerClient;
  const store = new OfflineCredentialStore(memoryStorage());
  await store.saveFromOnlineSignIn(PROFILE, GENERATED);
  const deps: AuthDeps = { server, store };
  return { deps, store, calls };
}

test('the rules match the dashboard', () => {
  expect(passwordProblem('abc1', 'DOC-00001')).toMatch(/8 characters/);
  expect(passwordProblem('abcdefgh', 'DOC-00001')).toMatch(/letter and one number/);
  expect(passwordProblem('my pass 123', 'DOC-00001')).toMatch(/spaces/);
  expect(passwordProblem('doc-00001ab', 'DOC-00001')).toMatch(/user ID/);
  expect(passwordProblem('Kavya2026', 'DOC-00001', 'Kavya2026')).toMatch(/different/);
  expect(passwordProblem('Kavya2026', 'DOC-00001', GENERATED)).toBeNull();
});

test('a new password is sent to the server and then opens this tablet offline too', async () => {
  const { deps, store, calls } = await setup();
  const result = await changePassword('DOC-00001', GENERATED, 'Kavya2026', 'Kavya2026', deps);
  expect(result).toEqual({ ok: true });
  expect(calls).toEqual([['DOC-00001', GENERATED, 'Kavya2026']]);
  const entry = (await store.get('DOC-00001'))!;
  expect(await store.passwordMatches(entry, 'Kavya2026')).toBe(true);
  expect(await store.passwordMatches(entry, GENERATED)).toBe(false);
  expect(entry.profile).toEqual(PROFILE);
});

test('mistakes are caught on the tablet before anything is sent', async () => {
  const { deps, calls } = await setup();
  expect(await changePassword('DOC-00001', GENERATED, 'Kavya2026', 'Kavya2027', deps)).toMatchObject({
    ok: false,
    field: 'confirm',
  });
  expect(await changePassword('DOC-00001', GENERATED, 'short', 'short', deps)).toMatchObject({
    ok: false,
    field: 'next',
  });
  expect(await changePassword('DOC-00001', '', 'Kavya2026', 'Kavya2026', deps)).toMatchObject({
    ok: false,
    field: 'current',
  });
  expect(calls).toEqual([]);
});

test('a wrong current password or no server leaves everything unchanged', async () => {
  const wrong = await setup({
    kind: 'rejected',
    error: 'INVALID_CREDENTIALS',
    message: 'Current password not recognised.',
  });
  expect(await changePassword('DOC-00001', 'Wrong1234', 'Kavya2026', 'Kavya2026', wrong.deps)).toEqual({
    ok: false,
    field: 'current',
    message: 'Current password not recognised.',
  });
  const entry = (await wrong.store.get('DOC-00001'))!;
  expect(await wrong.store.passwordMatches(entry, GENERATED)).toBe(true);

  const offline = await setup({ kind: 'unreachable' });
  const result = await changePassword('DOC-00001', GENERATED, 'Kavya2026', 'Kavya2026', offline.deps);
  expect(result).toMatchObject({ ok: false });
  expect(result.ok ? '' : result.message).toMatch(/base server/);
  const still = (await offline.store.get('DOC-00001'))!;
  expect(await offline.store.passwordMatches(still, GENERATED)).toBe(true);
});

describe('Change password screen', () => {
  const React = require('react');
  const ReactTestRenderer = require('react-test-renderer');
  const { ChangePasswordScreen } = require('../src/screens/ChangePasswordScreen');

  test('each password field has its own eye button to show what was typed', async () => {
    const { deps } = await setup();
    let tree: any;
    await ReactTestRenderer.act(async () => {
      tree = ReactTestRenderer.create(
        React.createElement(ChangePasswordScreen, {
          clinician: { id: 'DOC-00001', rank: 'Major', displayName: 'Kavya Iyer', team: 'A', isDemo: false, signInMode: 'online' },
          onBack: () => {},
          authDeps: deps,
        }),
      );
    });
    // Whether each field hides its text, read from the field by its label.
    const LABELS = ['Current password', 'New password', 'Confirm new password'];
    const secure = () =>
      LABELS.map(
        label =>
          tree.root.find((n: any) => n.props.label === label && n.props.secureTextEntry !== undefined).props
            .secureTextEntry,
      );
    expect(secure()).toEqual([true, true, true]);

    const eye = tree.root.find(
      (n: any) => n.props.accessibilityLabel === 'Show new password' && typeof n.props.onPress === 'function',
    );
    await ReactTestRenderer.act(async () => eye.props.onPress());
    expect(secure()).toEqual([true, false, true]);
    expect(
      tree.root.findAll((n: any) => n.props.accessibilityLabel === 'Hide new password').length,
    ).toBeGreaterThan(0);
    for (const label of ['Show current password', 'Show confirmed password']) {
      expect(tree.root.findAll((n: any) => n.props.accessibilityLabel === label).length).toBeGreaterThan(0);
    }
    await ReactTestRenderer.act(async () => tree.unmount());
  });
});
