/**
 * Sync protocol: the tablet must sign exactly the bytes the dashboard checks.
 * The vector below was produced by the dashboard's own code
 * (admin-dashboard/src/lib/sync/protocol.ts with Node's Ed25519); the same
 * vector is pinned in admin-dashboard/tests/sync-protocol.test.ts.
 */
import { ed25519 } from '@noble/curves/ed25519.js';
import { encodeBase64Url } from '../src/services/qr/base64url';
import {
  canonicalJson,
  contentHash,
  signEvent,
  signRequest,
  uuidFromName,
  type UnsignedEvent,
} from '../src/services/sync/protocol';

const SEED = Uint8Array.from({ length: 32 }, (_, i) => i + 1);

const EVENT: UnsignedEvent = {
  eventId: '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b',
  casualtyId: '22222222-2222-4222-8222-222222222222',
  episodeId: null,
  type: 'assessment.recorded',
  schemaV: 1,
  payload: {
    vitals: { spo2: 97, hr: 92, temp: 37.5 },
    conscious: true,
    mechanisms: ['Gunshot', 'Blast'],
    note: 'Ünïcödé – ok',
    missing: null,
  },
  supersedes: [],
  authorId: 'MED-00001',
  facility: 'RAP',
  deviceId: '11111111-1111-4111-8111-111111111111',
  deviceSeq: 7,
  recordedAt: '2026-11-25T10:02:03.409Z',
};

const VECTOR = {
  publicKey: 'ebVWLo_mVPlAeLES6KmLp5AfhTrmlb7X4OORC60ElmQ',
  canonical:
    '{"authorId":"MED-00001","casualtyId":"22222222-2222-4222-8222-222222222222","deviceId":"11111111-1111-4111-8111-111111111111","deviceSeq":7,"episodeId":null,"eventId":"0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b","facility":"RAP","payload":{"conscious":true,"mechanisms":["Gunshot","Blast"],"missing":null,"note":"Ünïcödé – ok","vitals":{"hr":92,"spo2":97,"temp":37.5}},"recordedAt":"2026-11-25T10:02:03.409Z","schemaV":1,"supersedes":[],"type":"assessment.recorded"}',
  eventSignature:
    'MnZIFfoyC0dqCt2t-hX8pIjhz0ffPjvbJyvVDo3tbQa1CfLyxSU3aBcJF8iRjgFGo21KKMPFpn3eFqKoBoMqAg',
  requestSignature:
    '09EYpIeWtvleQx0aGQpdWGGQU6SIjxYQYsJkLMrpjk7fuXaHlApBW5K7Vffbqp70t7DTnk1MxStwwQQUEy1JAQ',
};

test('produces the dashboard’s exact signing input and signatures', () => {
  expect(encodeBase64Url(ed25519.getPublicKey(SEED))).toBe(VECTOR.publicKey);
  expect(canonicalJson(EVENT)).toBe(VECTOR.canonical);
  expect(signEvent(EVENT, SEED).signature).toBe(VECTOR.eventSignature);
  expect(
    signRequest(
      'POST',
      '/api/mobile/sync/push',
      '2026-11-25T10:05:00.000Z',
      JSON.stringify({ events: [] }),
      SEED,
    ),
  ).toBe(VECTOR.requestSignature);
});

test('canonical JSON sorts keys at every level, drops undefined, refuses non-finite numbers', () => {
  expect(canonicalJson({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: undefined } })).toBe(
    '{"a":{"d":[3,{"y":2,"z":1}]},"b":1}',
  );
  expect(() => canonicalJson({ x: NaN })).toThrow();
  expect(() => canonicalJson({ x: Infinity })).toThrow();
});

test('derived UUIDs are stable, valid and distinct per kind', () => {
  const a = uuidFromName('episode', 'ASM-LX2K9-1A2B');
  expect(a).toBe(uuidFromName('episode', 'ASM-LX2K9-1A2B'));
  expect(a).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
  expect(uuidFromName('casualty', 'ASM-LX2K9-1A2B')).not.toBe(a);
});

test('content hashes ignore key order but notice any change', () => {
  expect(contentHash({ a: 1, b: 2 })).toBe(contentHash({ b: 2, a: 1 }));
  expect(contentHash({ a: 1, b: 2 })).not.toBe(contentHash({ a: 1, b: 3 }));
});
