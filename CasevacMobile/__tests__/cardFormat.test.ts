/**
 * NFC patient card format (CASEVAC_DOCS/NFC_CARD_FORMAT.md): compact codec,
 * identity file, record log envelopes. Pure byte logic — no NFC hardware.
 */
import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { strToU8 } from 'fflate';
import {
  accessRightsBytes,
  encodeIdentityFile,
  IDENTITY_FILE_SIZE,
  KEY_APP_MASTER,
  KEY_ISSUER,
  KEYS_BY_ROLE,
  MAX_RECORDS,
  parseIdentityFile,
  RECORD_LOG_ACCESS,
  RECORD_LOG_CAPACITY,
  RECORD_SIZE,
} from '../src/services/card/cardLayout';
import {
  CompactCodecError,
  decodeCompact,
  DICTIONARY_V1,
  encodeCompact,
} from '../src/services/card/compactCodec';
import {
  buildEnvelope,
  CardLogError,
  readRecordLog,
  recordsNeeded,
  toRecords,
} from '../src/services/card/recordLog';
import type { TransferKey } from '../src/services/identity/provisioningStore';
import { parseCredentialPayload } from '../src/services/qr/credentialFormat';
import {
  canonicalJson,
  eventSigningBytes,
  signEvent,
  type SyncEvent,
  type UnsignedEvent,
} from '../src/services/sync/protocol';

const hex = (b: Uint8Array) =>
  Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
const sha = (b: Uint8Array) => hex(sha256(b));

/* ------------------------------ Fixtures ------------------------------ */

function deviceFrom(seed: number) {
  const secretKey = new Uint8Array(32).fill(seed);
  return { secretKey, publicKey: ed25519.getPublicKey(secretKey) };
}
const tabletA = deviceFrom(9);
const tabletB = deviceFrom(10);
const unitKey: TransferKey = {
  keyId: 'test-unit-01',
  key: Uint8Array.from({ length: 32 }, (_, i) => i + 7),
};
const cardUid = Uint8Array.of(0x04, 0x51, 0x2a, 0x92, 0x6b, 0x1c, 0x80);
const otherCardUid = Uint8Array.of(0x04, 0x51, 0x2a, 0x92, 0x6b, 0x1c, 0x81);
const fixedNonce = new Uint8Array(24).fill(0x5a);
const WRITTEN_AT = Date.parse('2026-11-14T09:30:00.000Z');

const PATIENT = '22222222-2222-4222-8222-222222222222';
const EPISODE = '884eafed-d210-881d-bf08-e2d6672108a8';
const KEYS = [PATIENT, 'PAT-00042'];
const LABEL = 'Test Soldier (PAT-00042)';

/** The four forms of one evacuation, as the sync outbox makes them. */
const PAYLOADS: [string, Record<string, unknown>][] = [
  [
    'assessment.recorded',
    {
      id: 'ASM-MWYL9Y0N-7I50', patientKeys: KEYS, patientLabel: LABEL,
      recordedAt: '2026-11-14T08:47:10.775Z', recordedBy: 'MED-00012', conscious: true,
      incident: { occurredAt: null, injuryTime: null, mechanisms: ['Gunshot'], unknownDetails: '', injuryCount: null, status: 'YELLOW' },
      march: { checked: [], additionalInjury: '' },
      vitals: { hr: 118, rr: null, bpSys: null, bpDia: null, spo2: null, tempC: null, tempF: null, tempUnit: null, systemicExam: null, rs: '', cvs: '', pa: '', cns: '' },
      additionalInfo: '',
    },
  ],
  [
    'interventions.recorded',
    {
      id: 'INT-MWYL9Y0O-AAR3', assessmentId: 'ASM-MWYL9Y0N-7I50', patientKeys: KEYS, patientLabel: LABEL,
      recordedAt: '2026-11-14T08:58:10.776Z', recordedBy: 'MED-00012',
      interventions: {
        bleedingControl: true, bleedingMethods: ['Tourniquet'], tourniquetTimes: ['08:50', '09:02'], tourniquetTime: '08:50',
        airway: true, breathing: null, splinting: null, oxygen: null, medicationGiven: true,
        medications: [{ name: 'Morphine', dose: '10 mg IM', times: ['08:55', '12:55'], time: '08:55' }],
      },
      triage: { initialStatus: 'YELLOW', category: 'RED', provisionalDiagnosis: 'GSW left thigh' },
      injuryLocations: ['THL-F:610,556', 'HD-B'],
      remarks: '',
    },
  ],
  [
    'handover.recorded',
    {
      id: 'HND-MWYL9Y0P-BR0Z', assessmentId: 'ASM-MWYL9Y0N-7I50', interventionsId: null, patientKeys: KEYS, patientLabel: LABEL,
      recordedAt: '2026-11-14T09:01:10.777Z', recordedBy: 'MED-00012', place: 'ADS', initiatedAt: '2026-11-14T03:30:00.000Z',
      officer: {
        source: 'DIRECTORY', staffId: 's1', displayId: 'MED-00045', fullName: 'Meera Iyer', rank: 'Maj', unit: 'Demo ADS',
        roleLabel: 'Doctor / Medical Officer', designation: 'RMO', dateOfBirth: null, contactPhone: '',
      },
      nextAction: 'EVACUATE_HIGHER', nextActionOther: '',
    },
  ],
  [
    'evacuation.recorded',
    {
      id: 'EVC-MWYL9Y0P-3Z5K', assessmentId: 'ASM-MWYL9Y0N-7I50', handoverId: 'HND-MWYL9Y0P-BR0Z', patientKeys: KEYS, patientLabel: LABEL,
      recordedAt: '2026-11-14T09:10:10.777Z', recordedBy: 'MED-00012', procedure: 'EVACUATE_TO_ADS', hospital: null, destinationNote: '',
      evacuatedAt: '2026-11-14T03:40:00.000Z', assistedByMo: true, assistedByNa: false, condition: 'RED',
      conditionNotes: 'Stable on O2', mode: 'HELICOPTER',
    },
  ],
];

function eventsOf(
  device: ReturnType<typeof deviceFrom>,
  deviceId: string,
  facility: 'RAP' | 'ADS',
  firstSeq = 1,
): SyncEvent[] {
  return PAYLOADS.map(([type, payload], i) =>
    signEvent(
      {
        eventId: `${'694d0ac1-daf6-4447-a5a9-a5d14192'}${String(6000 + firstSeq + i)}`,
        casualtyId: PATIENT,
        episodeId: EPISODE,
        type,
        schemaV: 1,
        payload,
        supersedes: [],
        authorId: facility === 'RAP' ? 'MED-00012' : 'MED-00045',
        facility,
        deviceId,
        deviceSeq: firstSeq + i,
        recordedAt: '2026-11-14T09:30:00.000Z',
      },
      device.secretKey,
    ),
  );
}
const DEVICE_A = '33333333-3333-4333-8333-333333333333';
const DEVICE_B = '44444444-4444-4444-8444-444444444444';
const eventsA = eventsOf(tabletA, DEVICE_A, 'RAP');
const eventsB = eventsOf(tabletB, DEVICE_B, 'ADS', 1).slice(1, 3);

/** A card's record log, as a list of 128-byte records. */
function newCard() {
  const records: Uint8Array[] = [];
  return {
    records,
    append(envelope: Uint8Array) {
      records.push(...toRecords(envelope));
    },
    read(keys: TransferKey[] = [unitKey], uid = cardUid) {
      return readRecordLog(records, uid, keys);
    },
  };
}

/* ---------------------------- Compact codec ---------------------------- */

describe('compact codec', () => {
  const roundTrip = (v: unknown) =>
    expect(canonicalJson(decodeCompact(encodeCompact(v)))).toBe(
      canonicalJson(v),
    );

  test('every JSON shape comes back exactly', () => {
    [
      null, true, false, 0, 1, 127, 128, 300, -1, -129, 2 ** 53 - 1, -(2 ** 53 - 1),
      1.5, -0.25, 1e21, 36.6, '', 'x', 'GSW left thigh', 'Rakesh कुमार 😀',
      [], [null, [1, [2]]], {}, { a: { b: { c: [] } } },
    ].forEach(roundTrip);
  });

  test('strings that only look packable stay as they were', () => {
    [
      '2026-11-14T09:10:00.000Z', // packed
      '2026-11-14T09:10:00Z', // no milliseconds: text
      '2026-02-30T00:00:00.000Z', // impossible date: text
      '1969-12-31T23:59:59.999Z', // before 1970: text
      '2026-11-14', '1998-04-12', '2026-13-01', '1960-01-01',
      '08:55', '23:59', '24:00', '8:55',
      PATIENT, PATIENT.toUpperCase(), `${PATIENT} `,
      'YELLOW', 'yellow', 'Tourniquet', 'Unknown / Not Known',
    ].forEach(roundTrip);
  });

  test('a key named __proto__ stays an ordinary field', () => {
    const tricky = JSON.parse('{"__proto__":{"polluted":true},"a":1}');
    const back = decodeCompact(encodeCompact(tricky)) as Record<string, unknown>;
    expect(Object.keys(back)).toEqual(['__proto__', 'a']);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    roundTrip(tricky);
  });

  test('undefined members are dropped and missing array items become null, as in JSON', () => {
    const v = { a: undefined, b: [undefined, 1] };
    expect(decodeCompact(encodeCompact(v))).toEqual(JSON.parse(JSON.stringify(v)));
  });

  test('refuses what JSON cannot carry and malformed bytes', () => {
    expect(() => encodeCompact(NaN)).toThrow(CompactCodecError);
    expect(() => encodeCompact({ f: () => 1 })).toThrow(CompactCodecError);
    const good = encodeCompact({ hr: 118 });
    expect(() => decodeCompact(Uint8Array.of(...good, 0x00))).toThrow('after the value');
    expect(() => decodeCompact(good.subarray(0, good.length - 1))).toThrow(CompactCodecError);
    expect(() => decodeCompact(Uint8Array.of(0x0f))).toThrow('Unknown tag');
    expect(() => decodeCompact(Uint8Array.of(0x08, 0x7f))).toThrow('dictionary');
    expect(() => decodeCompact(Uint8Array.of(0x05, 0x00))).toThrow('Negative zero');
  });

  test('dictionary v1 is fixed: unique words, frequent ones in the one-byte range', () => {
    expect(new Set(DICTIONARY_V1).size).toBe(DICTIONARY_V1.length);
    expect(DICTIONARY_V1.indexOf('eventId')).toBe(0);
    expect(DICTIONARY_V1.indexOf('Gunshot')).toBe(127);
    expect(DICTIONARY_V1.indexOf('F')).toBe(128);
    // Appending is allowed in a later version; this pins version 1.
    expect(sha(strToU8(DICTIONARY_V1.join('\n')))).toBe(
      'd4fe16c23a462e8b5333d8086441ec5fc09de5b1cab8d86d72c20bb314a95121',
    );
  });

  test('test vector: a small record has exactly these bytes', () => {
    const bytes = encodeCompact({
      hr: 118,
      status: 'YELLOW',
      recordedAt: '2026-11-14T09:10:00.000Z',
      tourniquetTimes: ['08:50'],
      patientId: PATIENT,
      remarks: 'GSW',
    });
    expect(hex(bytes)).toBe('0e06a304769eee8b0a01a1d9521e40b40d010c0212e80922222222222242228222222222222222960703475357');
  });

  test('a real evacuation shrinks to well under half its JSON size, and every signature still verifies', () => {
    let json = 0;
    let compact = 0;
    for (const event of eventsA) {
      const { signature, ...unsigned } = event;
      json += strToU8(JSON.stringify(event)).length;
      const bytes = encodeCompact(unsigned);
      compact += bytes.length + 64;
      const back = decodeCompact(bytes) as UnsignedEvent;
      expect(canonicalJson(back)).toBe(canonicalJson(unsigned));
      expect(
        ed25519.verify(
          Buffer.from(signature.replace(/-/g, '+').replace(/_/g, '/'), 'base64'),
          eventSigningBytes(back),
          tabletA.publicKey,
        ),
      ).toBe(true);
    }
    expect(compact).toBeLessThan(json * 0.45);
  });
});

/* ---------------------------- Card layout ---------------------------- */

describe('card layout', () => {
  test('fits a DESFire EV3 8K with room for its file system', () => {
    expect(IDENTITY_FILE_SIZE + RECORD_LOG_CAPACITY).toBeLessThanOrEqual(7680);
    expect(RECORD_SIZE * MAX_RECORDS).toBe(RECORD_LOG_CAPACITY);
  });

  test('tablets can read and append, never clear the log or change keys', () => {
    expect(KEYS_BY_ROLE.TABLET).not.toContain(KEY_APP_MASTER);
    expect(KEYS_BY_ROLE.TABLET).not.toContain(KEY_ISSUER);
    expect(KEYS_BY_ROLE.TABLET).toContain(RECORD_LOG_ACCESS.write);
    expect(KEYS_BY_ROLE.TABLET).toContain(RECORD_LOG_ACCESS.read);
    expect(KEYS_BY_ROLE.TABLET).not.toContain(RECORD_LOG_ACCESS.readWrite);
    // DESFire bytes: RW=1|Change=0, Read=2|Write=3.
    expect(Array.from(accessRightsBytes(RECORD_LOG_ACCESS))).toEqual([0x10, 0x23]);
  });
});

/* --------------------------- Identity file --------------------------- */

describe('identity file', () => {
  // Same vector as credentialVerification.test.ts and the dashboard.
  const QR =
    'CASEVAC:2:P:test-vector-01:11111111-1111-4111-8111-111111111111:22222222-2222-4222-8222-222222222222:1:1794470400:aV01UJYw8WEfoOZxVKcXPHXRsav66hFZepc9-O4fVOfNkye5NJ5xHKR1vJNFglteku3Qtw_dySOEBwAtwqS6DQ';

  test('holds the wristband credential text exactly; shared test vector', () => {
    const file = encodeIdentityFile(QR);
    expect(file.length).toBe(IDENTITY_FILE_SIZE);
    expect(sha(file)).toBe('748fc53a437af2a0f41587b829892bc61d2f013c3dc28230799b2de417bb996f');
    const back = parseIdentityFile(file);
    expect(back).toEqual({ ok: true, credentialPayload: QR });
    expect(parseCredentialPayload(QR).ok).toBe(true);
  });

  test('rejects a blank card, another format, or junk after the text', () => {
    expect(parseIdentityFile(new Uint8Array(IDENTITY_FILE_SIZE))).toEqual({ ok: false, reason: 'NOT_CASEVAC' });
    const file = encodeIdentityFile(QR);
    expect(parseIdentityFile(Uint8Array.of(...file.subarray(0, 2), 9, ...file.subarray(3)))).toEqual({
      ok: false,
      reason: 'UNSUPPORTED_VERSION',
    });
    const junk = file.slice();
    junk[IDENTITY_FILE_SIZE - 1] = 1;
    expect(parseIdentityFile(junk)).toEqual({ ok: false, reason: 'MALFORMED' });
    expect(() => encodeIdentityFile('x'.repeat(253))).toThrow('too long');
  });
});

/* ---------------------------- Record log ---------------------------- */

describe('record log', () => {
  const envelopeA = () =>
    buildEnvelope({
      events: eventsA,
      writer: tabletA,
      unitKey,
      cardUid,
      seq: 0,
      writtenAt: WRITTEN_AT,
      nonce: fixedNonce,
    });

  test('test vector: tablet A writing one evacuation produces exactly these bytes', async () => {
    const envelope = await envelopeA();
    expect(envelope.length).toBe(955);
    expect(sha(envelope)).toBe('c76deb0bc4902247b3f3ff396fab16b2761b3a60656ec8aaf42ecf53abbc828e');
  });

  test('one evacuation fits in a fraction of the card', async () => {
    const envelope = await envelopeA();
    expect(recordsNeeded(envelope.length)).toBeLessThanOrEqual(8);
  });

  test('doctor A writes, doctor B reads it offline, appends, and a third tablet sees both in order', async () => {
    const card = newCard();
    card.append(await envelopeA());

    const seenByB = card.read();
    expect(seenByB.problems).toEqual([]);
    expect(seenByB.envelopes).toHaveLength(1);
    expect(seenByB.envelopes[0].events).toEqual(eventsA);
    expect(seenByB.envelopes[0].writtenAt).toBe('2026-11-14T09:30:00.000Z');

    card.append(
      await buildEnvelope(
        {
          events: eventsB,
          writer: tabletB,
          unitKey,
          cardUid,
          seq: seenByB.envelopes.length,
          writtenAt: WRITTEN_AT + 3_600_000,
        },
        seenByB.freeRecords,
      ),
    );

    const third = card.read();
    expect(third.problems).toEqual([]);
    expect(third.envelopes.map(e => e.seq)).toEqual([0, 1]);
    expect(third.envelopes[0].events).toEqual(eventsA); // A's entries unchanged
    expect(third.envelopes[1].events).toEqual(eventsB);
    expect(third.envelopes[1].writerPublicKey).toEqual(tabletB.publicKey);
    expect(third.usedRecords + third.freeRecords).toBe(MAX_RECORDS);
  });

  test('a write torn mid-way is skipped and the retried write reads normally', async () => {
    const card = newCard();
    card.append(await envelopeA());
    const second = await buildEnvelope({
      events: eventsB, writer: tabletB, unitKey, cardUid, seq: 1, writtenAt: WRITTEN_AT,
    });
    const parts = toRecords(second);
    expect(parts.length).toBeGreaterThan(1);
    card.records.push(parts[0]); // card pulled away after the first record
    card.append(second); // retried in full

    const log = card.read();
    expect(log.envelopes.map(e => e.events)).toEqual([eventsA, eventsB]);
    expect(log.problems).toEqual([
      { kind: 'UNREADABLE_RECORD', record: card.records.length - parts.length - 1 },
    ]);
  });

  test('a changed byte, a copy on another card, or a missing key is never accepted', async () => {
    const card = newCard();
    card.append(await envelopeA());

    const tampered = newCard();
    tampered.append(await envelopeA());
    tampered.records[1][40] = tampered.records[1][40] === 0 ? 1 : 0;
    expect(tampered.read().envelopes).toEqual([]);

    expect(card.read([unitKey], otherCardUid).envelopes).toEqual([]);

    const other: TransferKey = { keyId: 'other-unit', key: new Uint8Array(32).fill(1) };
    const log = card.read([other]);
    expect(log.envelopes).toEqual([]);
    expect(log.problems[0]).toEqual({ kind: 'UNKNOWN_KEY', record: 0, keyId: 'test-unit-01' });
  });

  test('only the writing tablet’s own events go on the card under its key', async () => {
    await expect(
      buildEnvelope({ events: eventsA, writer: tabletB, unitKey, cardUid, seq: 0, writtenAt: WRITTEN_AT }),
    ).rejects.toMatchObject({ code: 'NOT_SIGNED_BY_WRITER' });
    await expect(
      buildEnvelope({ events: [], writer: tabletA, unitKey, cardUid, seq: 0, writtenAt: WRITTEN_AT }),
    ).rejects.toBeInstanceOf(CardLogError);
  });

  test('a full card says so instead of writing part of a record', async () => {
    await expect(
      buildEnvelope(
        { events: eventsA, writer: tabletA, unitKey, cardUid, seq: 0, writtenAt: WRITTEN_AT },
        1,
      ),
    ).rejects.toMatchObject({ code: 'CARD_FULL' });
  });

  test('a write that skipped an earlier one is flagged, not hidden', async () => {
    const card = newCard();
    card.append(
      await buildEnvelope({ events: eventsA, writer: tabletA, unitKey, cardUid, seq: 3, writtenAt: WRITTEN_AT }),
    );
    const log = card.read();
    expect(log.envelopes).toHaveLength(1);
    expect(log.problems).toEqual([{ kind: 'OUT_OF_ORDER', record: 0, expected: 0, found: 3 }]);
  });
});
