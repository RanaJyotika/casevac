/**
 * View all → records list → a record's history, with correcting, deleting
 * and restoring it; unit and treating doctor entered with the patient;
 * My Account; Request an account.
 */
import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { Alert, Text } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import App from '../App';
import { DoctorListStore } from '../src/services/account/doctorList';
import {
  AssessmentStore,
  EMPTY_ASSESSMENT,
  getAssessmentStore,
  validateAssessment,
  type InitialAssessment,
} from '../src/services/evacuation/assessment';

jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);

jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({ width: 1280, height: 800, scale: 1.5, fontScale: 1 }),
}));

jest.mock('../src/provisioning/demo-identity-directory.json', () => ({
  format: 'casevac.identity-directory',
  formatVersion: 2,
  generatedAt: '2026-11-12T09:00:00.000Z',
  patients: [
    {
      patientId: '22222222-2222-4222-8222-222222222222',
      displayId: 'PAT-00042',
      fullName: 'Test Soldier',
      rank: 'Sepoy',
      unit: '9 Demo Rifles',
      bloodGroup: 'O',
      rhFactor: 'POSITIVE',
    },
  ],
  credentials: [],
}));

type Renderer = ReactTestRenderer.ReactTestRenderer;

const wait = (ms: number) =>
  new Promise<void>(resolve => setTimeout(() => resolve(), ms));

function allText(tree: Renderer): string {
  return tree.root
    .findAllByType(Text)
    .map(node => {
      const children = node.props.children;
      return Array.isArray(children) ? children.join('') : String(children);
    })
    .join(' | ');
}

const matches = (tree: Renderer, label: string | RegExp) =>
  tree.root.findAll(
    n =>
      typeof n.props.accessibilityLabel === 'string' &&
      (typeof label === 'string'
        ? n.props.accessibilityLabel === label
        : label.test(n.props.accessibilityLabel)) &&
      (typeof n.props.onPress === 'function' ||
        typeof n.props.onChangeText === 'function'),
  );

async function press(tree: Renderer, label: string | RegExp) {
  const [node] = matches(tree, label);
  if (!node) {
    throw new Error(`No button ${label}`);
  }
  await ReactTestRenderer.act(async () => {
    node.props.onPress();
    await wait(40);
  });
}

async function type(tree: Renderer, label: string, value: string) {
  await ReactTestRenderer.act(async () => {
    matches(tree, label)[0].props.onChangeText(value);
    await wait(5);
  });
}

const valueOf = (tree: Renderer, label: string) =>
  tree.root.find(
    n =>
      n.props.accessibilityLabel === label &&
      typeof n.props.onChangeText === 'function',
  ).props.value;

async function openLogin(): Promise<Renderer> {
  let tree!: Renderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<App />);
    await wait(20);
  });
  return tree;
}

async function signIn(tree: Renderer) {
  await type(tree, 'User ID', 'MED-DEMO-01');
  await type(tree, 'Password', '1234');
  await ReactTestRenderer.act(async () => {
    matches(tree, 'Login')[0].props.onPress();
    await wait(400);
  });
}

async function openHome(): Promise<Renderer> {
  const tree = await openLogin();
  await signIn(tree);
  return tree;
}

async function seed(
  n: number,
  recordedBy = 'MED-DEMO-01',
  patientUnit?: string,
): Promise<InitialAssessment> {
  const checked = validateAssessment({
    ...EMPTY_ASSESSMENT,
    conscious: 'YES',
    status: 'YELLOW',
    ...(patientUnit === undefined ? {} : { patientUnit }),
  });
  if (!checked.ok) {
    throw new Error('fixture should be valid');
  }
  const id = `TEMP-ABC${100 + n}`;
  return new AssessmentStore().save(checked.value, {
    patientKeys: [id],
    patientLabel: `Soldier ${n} (${id})`,
    recordedBy,
  });
}

beforeEach(async () => {
  await AsyncStorage.clear();
});

afterEach(() => {
  jest.restoreAllMocks();
});

test('View all lists every record of the medic, searchable, and opens one', async () => {
  for (let n = 1; n <= 7; n++) {
    await seed(n, 'MED-DEMO-01', n === 3 ? 'HQ' : undefined);
  }
  await seed(8, 'MED-00007');
  const tree = await openHome();
  expect(allText(tree)).toContain('View all (7)');

  await press(tree, 'My Recent Records: View all (7)');
  let text = allText(tree);
  expect(text).toContain('My Records');
  expect(text).toContain('7 records');
  expect(text).toContain('TEMP-ABC101');
  expect(text).toContain('TEMP-ABC107');
  expect(text).not.toContain('TEMP-ABC108'); // another medic's

  // By COY, then open it; Back keeps the search.
  await type(tree, 'Search records', 'hq');
  text = allText(tree);
  expect(text).toContain('1 record');
  expect(text).not.toContain('TEMP-ABC101');
  await press(tree, /^TEMP-ABC103,/);
  expect(allText(tree)).toContain('CASUALTY HISTORY');
  await press(tree, 'Back');
  expect(valueOf(tree, 'Search records')).toBe('hq');
});

test('Home in the patient panel leaves the records list and an open record', async () => {
  await seed(1);
  await AsyncStorage.setItem(
    'casevac.tabs.v1:MED-DEMO-01',
    JSON.stringify({
      tabs: [1, 2].map(number => ({
        id: `tab-${number}`,
        number,
        stack: [{ name: 'NewPatient' }],
      })),
      nextNumber: 3,
    }),
  );
  const tree = await openHome();
  const onHomePage = () => allText(tree).includes('Operational Snapshot');
  expect(onHomePage()).toBe(true);

  // From the list.
  await press(tree, 'My Recent Records: View all (1)');
  expect(onHomePage()).toBe(false);
  await press(tree, 'Home tab');
  expect(onHomePage()).toBe(true);

  // From a record opened in the list.
  await press(tree, 'My Recent Records: View all (1)');
  await press(tree, /^TEMP-ABC101,/);
  expect(allText(tree)).toContain('CASUALTY HISTORY');
  await press(tree, 'Home tab');
  expect(onHomePage()).toBe(true);

  // From a patient, with the list still open behind it.
  await press(tree, 'My Recent Records: View all (1)');
  await press(tree, /^Patient tab: Patient 1,/);
  await press(tree, 'Home tab');
  expect(onHomePage()).toBe(true);
});

test('View all for active evacuations continues or opens a record', async () => {
  await seed(1);
  const tree = await openHome();
  await press(tree, 'Continue Active Evacuations: View all (1)');
  expect(allText(tree)).toContain('Active Evacuations');
  await press(tree, /^TEMP-ABC101, Soldier 1, triage YELLOW/);
  expect(allText(tree)).toContain('CASUALTY HISTORY');
  await press(tree, 'Back');
  await press(tree, 'Continue TEMP-ABC101');
  expect(allText(tree)).toContain('Interventions');
  // Home from the evacuation is Home, not the list.
  await press(tree, 'Home');
  expect(allText(tree)).toContain('Operational Snapshot');
});

test('the medic corrects a saved step; the record says so', async () => {
  const saved = await seed(1);
  const tree = await openHome();
  await press(tree, /^TEMP-ABC101, Soldier 1, COY not recorded/);
  await press(tree, 'Edit Casualty assessment');
  await type(tree, 'Unit', 'SP');
  await press(tree, 'Save changes');
  const text = allText(tree);
  expect(text).toContain('CASUALTY HISTORY');
  expect(text).toContain('SP');
  expect(text).toContain('Corrected');
  const now = await getAssessmentStore().get(saved.id);
  expect(now?.patientUnit).toBe('SP');
  expect(now?.editedBy).toBe('MED-DEMO-01');
  expect(now?.recordedAt).toBe(saved.recordedAt);
});

test('another medic’s record cannot be corrected or deleted', async () => {
  // Waiting RED casualties are listed for everyone; open through the alert.
  const other = await seed(1, 'MED-00007');
  const all = JSON.parse(
    (await AsyncStorage.getItem('casevac.assessments.v1')) ?? '[]',
  );
  expect(all).toHaveLength(1);
  all[0].recordedAt = new Date(Date.now() - 3_600_000).toISOString();
  await AsyncStorage.setItem('casevac.assessments.v1', JSON.stringify(all));
  const tree = await openHome();
  await press(tree, /Reassess/i);
  expect(allText(tree)).toContain('Reassessment Due');
  await press(tree, /^TEMP-ABC101,/);
  expect(allText(tree)).toContain('CASUALTY HISTORY');
  expect(matches(tree, /^Edit /)).toHaveLength(0);
  expect(matches(tree, 'Delete record')).toHaveLength(0);
  expect((await getAssessmentStore().get(other.id))?.editedBy).toBeUndefined();
});

test('delete needs a reason, hides the record everywhere, and can be undone', async () => {
  const saved = await seed(1);
  const tree = await openHome();
  await press(tree, /^TEMP-ABC101, Soldier 1, COY/);
  await press(tree, 'Delete record');
  await press(tree, 'Confirm delete');
  expect(allText(tree)).toContain('Enter why this record is being deleted.');
  await type(tree, 'Reason for deleting', 'Wrong casualty');
  await press(tree, 'Confirm delete');
  let text = allText(tree);
  expect(text).toContain('DELETED — ENTERED IN ERROR');
  expect(text).toContain('Wrong casualty');
  expect(matches(tree, 'Continue evacuation')).toHaveLength(0);
  // Still stored, only marked.
  expect((await getAssessmentStore().get(saved.id))?.enteredInError).toMatchObject(
    { by: 'MED-DEMO-01', reason: 'Wrong casualty' },
  );

  await press(tree, 'Back');
  text = allText(tree);
  expect(text).toContain('You have not recorded any casualties yet.');
  await press(tree, 'My Recent Records: View all (0)');
  await press(tree, 'Deleted (1)');
  await press(tree, /^TEMP-ABC101,/);
  await press(tree, 'Restore record');
  expect(allText(tree)).not.toContain('DELETED — ENTERED IN ERROR');
  expect(
    (await getAssessmentStore().get(saved.id))?.enteredInError ?? null,
  ).toBeNull();
});

test('deleting an evacuation that is open in a tab closes the tab', async () => {
  await seed(1);
  jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  const tree = await openHome();
  await press(tree, 'Continue TEMP-ABC101');
  await press(tree, 'Home');
  await press(tree, /^TEMP-ABC101, Soldier 1, COY/);
  await press(tree, 'Delete record');
  await type(tree, 'Reason for deleting', 'Duplicate');
  await press(tree, 'Confirm delete');
  await press(tree, 'Back');
  const tabs = JSON.parse(
    (await AsyncStorage.getItem('casevac.tabs.v1:MED-DEMO-01')) ?? '{}',
  );
  expect(tabs.tabs).toEqual([]);
});

test('the known unit is shown, can be changed, and is saved with the evacuation', async () => {
  await new DoctorListStore().add('MED-DEMO-01', 'Maj Meera Iyer');
  const tree = await openHome();
  await type(tree, 'Patient or casualty ID', 'PAT-00042');
  await press(tree, 'Find patient');
  expect(valueOf(tree, 'Unit')).toBe('9 Demo Rifles');
  // Nobody is chosen until the medic chooses.
  expect(allText(tree)).toContain('Select the treating doctor');
  await type(tree, 'Unit', 'HQ');
  expect(allText(tree)).toContain('On record: 9 Demo Rifles');
  await press(tree, 'Treating doctor');
  await press(tree, 'Maj Meera Iyer');
  await press(tree, /^Start Evacuation/i);

  expect(valueOf(tree, 'Unit')).toBe('HQ');
  expect(allText(tree)).toContain('Maj Meera Iyer');

  // Back, change again: the form follows.
  await press(tree, 'Back');
  expect(valueOf(tree, 'Unit')).toBe('HQ');
  await type(tree, 'Unit', 'SP');
  await press(tree, /^Start Evacuation/i);
  expect(valueOf(tree, 'Unit')).toBe('SP');
});

test('My Account changes name, phone and the doctors list', async () => {
  let tree = await openHome();
  await press(tree, 'My account');
  expect(allText(tree)).toContain('Only the admin can change these');
  await type(tree, 'Phone number', '12');
  await press(tree, 'Save details');
  expect(allText(tree)).toContain('Enter a valid phone number');
  await type(tree, 'Full name', 'Ravi Demo');
  await type(tree, 'Phone number', '+91 98765 43210');
  await press(tree, 'Save details');
  expect(allText(tree)).toContain('Saved on this tablet.');
  await type(tree, 'Doctor’s name', 'Capt A. Nair');
  await press(tree, 'Add doctor');
  expect(await new DoctorListStore().list('MED-DEMO-01')).toEqual([
    'Capt A. Nair',
  ]);
  await press(tree, 'Back');
  expect(allText(tree)).toContain('Cpl. Ravi Demo');
  await ReactTestRenderer.act(async () => tree.unmount());

  // Still there at the next sign-in.
  tree = await openHome();
  expect(allText(tree)).toContain('Cpl. Ravi Demo');
});

test('an account request is kept on the tablet and gives no access', async () => {
  const tree = await openLogin();
  await press(tree, 'Request an account');
  await press(tree, 'Save request');
  expect(allText(tree)).toContain('Choose Medic or Doctor.');
  await type(tree, 'Full name', 'Asha Rao');
  await type(tree, 'Rank', 'Capt');
  await type(tree, 'Phone number', '9876543210');
  await type(tree, 'Unit', '2 Demo Rifles');
  await press(tree, 'Doctor');
  await press(tree, 'RAP');
  await press(tree, 'Save request');
  const text = allText(tree);
  expect(text).toContain('Capt Asha Rao · Doctor');
  expect(text).toContain('Not sent yet');
  await press(tree, 'Back');
  expect(allText(tree)).toContain('Medic Login');
});
