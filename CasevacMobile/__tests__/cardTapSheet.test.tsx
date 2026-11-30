/**
 * "Tap patient card" sheet on a tablet without NFC: demo cards.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { Text } from 'react-native';
import { CardTapSheet } from '../src/components/CardTapSheet';
import { DemoCardStore, DemoNfcReader, DEMO_CARD_KEYS } from '../src/services/nfc/demoCards';
import type { NfcReader } from '../src/services/nfc/nfcReader';

const PATIENT_ID = '22222222-2222-4222-8222-222222222222';
const QR =
  'CASEVAC:2:P:test-vector-01:11111111-1111-4111-8111-111111111111:22222222-2222-4222-8222-222222222222:1:1794470400:aV01UJYw8WEfoOZxVKcXPHXRsav66hFZepc9-O4fVOfNkye5NJ5xHKR1vJNFglteku3Qtw_dySOEBwAtwqS6DQ';

const noNfc: NfcReader = {
  demo: false,
  state: async () => 'UNSUPPORTED',
  start: async () => undefined,
  stop: async () => undefined,
};

const texts = (tree: ReactTestRenderer.ReactTestRenderer) =>
  tree.root
    .findAllByType(Text)
    .map(t => [].concat(t.props.children).join(''))
    .join('\n');

async function render(el: React.ReactElement) {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(el);
  });
  return tree;
}

async function press(tree: ReactTestRenderer.ReactTestRenderer, label: string) {
  const target = tree.root.find(
    n => n.props.accessibilityLabel === label && typeof n.props.onPress === 'function',
  );
  await ReactTestRenderer.act(async () => {
    target.props.onPress();
  });
}

beforeEach(async () => {
  await AsyncStorage.clear();
});

test('write: offers to make a demo card; without signed card data it says why', async () => {
  const demo = new DemoNfcReader(new DemoCardStore());
  const tree = await render(
    <CardTapSheet
      visible
      purpose={{
        kind: 'write',
        assessmentId: 'ASM-1',
        patientKeys: [PATIENT_ID, 'PAT-00042'],
        patientLabel: 'Test Soldier (PAT-00042)',
        handover: false,
      }}
      medicId="MED-00001"
      facility="RAP"
      onClose={() => undefined}
      nativeReader={noNfc}
      demoReader={demo}
    />,
  );
  expect(texts(tree)).toContain('DEMO CARD');
  expect(texts(tree)).toContain('No demo card for this patient yet.');
  await press(tree, 'Make demo card for this patient');
  expect(texts(tree)).toContain('Cannot make a demo card');
  await ReactTestRenderer.act(async () => tree.unmount());
});

test('read: tapping a demo card runs the same identity checks as a QR', async () => {
  const store = new DemoCardStore();
  await store.create(PATIENT_ID, 'Test Soldier', QR, DEMO_CARD_KEYS);
  const demo = new DemoNfcReader(store);
  const onRead = jest.fn();
  const tree = await render(
    <CardTapSheet
      visible
      purpose={{ kind: 'read' }}
      medicId="MED-00001"
      facility="RAP"
      onClose={() => undefined}
      onRead={onRead}
      nativeReader={noNfc}
      demoReader={demo}
    />,
  );
  expect(texts(tree)).toContain('Test Soldier');
  await press(tree, 'Tap this card');
  // The test credential is signed by a key this tablet does not trust.
  expect(onRead).not.toHaveBeenCalled();
  expect(texts(tree)).toContain('Try again');
  await ReactTestRenderer.act(async () => tree.unmount());
});
