/**
 * DESFire core (roadmap Phase 1). Crypto is pinned to published vectors
 * (NIST/RFC 4493 CMAC, NXP AN10922 diversification, NXP AN12196 EV2
 * authentication and secure messaging); command flows run against the
 * simulated card.
 */
import { ed25519 } from '@noble/curves/ed25519.js';
import {
  CARD_AID,
  IDENTITY_FILE_NO,
  KEY_APP_MASTER,
  KEY_APPEND,
  KEY_ISSUER,
  KEY_READ,
  encodeIdentityFile,
  MAX_RECORDS,
  parseIdentityFile,
  RECORD_LOG_FILE_NO,
  RECORD_SIZE,
} from '../src/services/card/cardLayout';
import { cardKey, diversificationInput } from '../src/services/card/desfire/cardKeys';
import { issueCasevacCard, type IssueJob } from '../src/services/card/desfire/issuing';
import {
  cmac,
  cmacSubkeys,
  crc32Desfire,
  diversifyAes128,
  fromHex,
  padM2,
  toHex,
  unpadM2,
} from '../src/services/card/desfire/crypto';
import {
  DesfireClient,
  DesfireError,
  Ev2Session,
  type CardTransport,
} from '../src/services/card/desfire/desfire';
import {
  SimulatedDesfireCard,
  simulatedCasevacCard,
  TagLostError,
  type MasterKeys,
} from '../src/services/card/desfire/simulatedCard';
import { buildEnvelope, readRecordLog, toRecords } from '../src/services/card/recordLog';
import type { TransferKey } from '../src/services/identity/provisioningStore';
import { signEvent } from '../src/services/sync/protocol';

const h = toHex;
const x = fromHex;
const secureRandom = async (n: number) =>
  globalThis.crypto.getRandomValues(new Uint8Array(n));

/* ------------------------- Published test vectors ------------------------- */

describe('crypto matches published vectors', () => {
  test('AES-CMAC, RFC 4493 examples 1 and 2', () => {
    const key = x('2b7e151628aed2a6abf7158809cf4f3c');
    expect(h(cmac(key, new Uint8Array()))).toBe('BB1D6929E95937287FA37D129B756746');
    expect(h(cmac(key, x('6bc1bee22e409f96e93d7e117393172a')))).toBe(
      '070A16B46B4D4144F79BDD9DD04A287C',
    );
  });

  test('key diversification, NXP AN10922 §2.2.1 Table 2', () => {
    const master = x('00112233445566778899AABBCCDDEEFF');
    const [k1, k2] = cmacSubkeys(master);
    expect(h(k1)).toBe('FBC9F75C9413C041DFEE452D3F0706D1');
    expect(h(k2)).toBe('F793EEB928278083BFDC8A5A7E0E0D25');
    const m = x('04782E21801D80' + '3042F5' + '4E585020416275');
    expect(h(diversifyAes128(master, m))).toBe('A8DD63A3B89D54B37CA802473FDA9175');
  });

  test('AuthenticateEV2First, NXP AN12196 Table 14: same APDUs and session keys', async () => {
    const script: [string, string][] = [
      ['9071000002000000', 'A04C124213C186F22399D33AC2A3021591AF'],
      [
        '90AF00002035C3E05A752E0144BAC0DE51C1F22C56B34408A23D8AEA266CAB947EA8E0118D00',
        '3FA64DB5446D1F34CD6EA311167F5E4985B89690C04A05F17FA7AB2F081206639100',
      ],
    ];
    const sent: string[] = [];
    const transport: CardTransport = {
      async transceive(apdu) {
        sent.push(h(apdu));
        const step = script[sent.length - 1];
        return x(step[1]);
      },
    };
    const rndA = x('13C5DB8A5930439FC3DEF9A4C675360F');
    const client = new DesfireClient(transport, async () => rndA);
    await client.authenticateEv2First(0, new Uint8Array(16));
    expect(sent).toEqual(script.map(s => s[0]));
    expect(client.authenticatedKey).toBe(0);

    const session = Ev2Session.fromAuthentication(
      new Uint8Array(16),
      rndA,
      x('B9E2FC789B64BF237CCCAA20EC7E6E48'),
      x('9D00C4DF'),
    );
    expect(h(session.encKey)).toBe('1309C877509E5A215007FF0ED19CA564');
    expect(h(session.macKey)).toBe('4C6626F5E72EA694202139295C7A7FC7');
  });

  test('Full-mode command, NXP AN12196 (SetConfiguration enabling Random ID)', () => {
    const s = new Ev2Session(
      x('D779B1D0'),
      x('7951A705F47F3C29B596454DC1490383'),
      x('FE4EDBF46536557E304682F33E63A84F'),
    );
    expect(h(s.commandIv())).toBe('FEFB918047F385563FA8356DE86E5182');
    expect(h(s.wrapCommand(0x5c, x('00'), x('02'), 'FULL'))).toBe(
      '00' + '8EA0138A7AF6FC8E99DF2A3A305602C4' + '3A7A3C9228C3134A',
    );
    expect(h(s.unwrapResponse(0x00, x('86044208CAD1676A'), 'MAC'))).toBe('');
    expect(s.cmdCtr).toBe(1);
  });

  test('Full-mode response, NXP AN12196 Table 28 (GetCardUID)', () => {
    const s = new Ev2Session(
      x('DF055522'),
      x('2B4D963C014DC36F24F69A50A394F875'),
      x('379D32130CE61705DD5FD8C36B95D764'),
    );
    expect(h(s.wrapCommand(0x51, new Uint8Array(), new Uint8Array(), 'MAC'))).toBe(
      '8E2C155ADDA99BE3',
    );
    expect(h(s.responseIv())).toBe('7F6BB0B278EA054CBD238C5D9E9E342B');
    const uid = s.unwrapResponse(
      0x00,
      x('70756055688505B52A5E26E59E329CD6' + '595F672298EA41B7'),
      'FULL',
    );
    expect(h(uid)).toBe('04958CAA5C5E80');
  });

  test('a reply with a wrong MAC is refused and the counter does not move', () => {
    const s = new Ev2Session(
      x('D779B1D0'),
      x('7951A705F47F3C29B596454DC1490383'),
      x('FE4EDBF46536557E304682F33E63A84F'),
    );
    expect(() => s.unwrapResponse(0x00, x('86044208CAD1676B'), 'MAC')).toThrow(DesfireError);
    expect(s.cmdCtr).toBe(0);
  });

  test('ISO 9797-1 method 2 padding is always added and removed exactly', () => {
    expect(h(padM2(x('02')))).toBe('02800000000000000000000000000000');
    expect(padM2(new Uint8Array(16)).length).toBe(32);
    const withZeros = x('0100000000');
    expect(h(unpadM2(padM2(withZeros))!)).toBe('0100000000');
    expect(unpadM2(new Uint8Array(16))).toBeNull();
  });
});

/* ---------------------------- CASEVAC card keys ---------------------------- */

describe('per-card keys', () => {
  const uid = x('04512A926B1C80');
  test('diversification input is UID, AID and "CASEVAC"', () => {
    expect(h(diversificationInput(uid))).toBe('04512A926B1C80' + '435643' + '43415345564143');
  });
  test('two cards never share a key', () => {
    const master = x('000102030405060708090A0B0C0D0E0F');
    expect(h(cardKey(master, uid))).not.toBe(h(cardKey(master, x('04512A926B1C81'))));
  });
});

/* ------------------------- Against the simulated card ------------------------- */

const QR =
  'CASEVAC:2:P:test-vector-01:11111111-1111-4111-8111-111111111111:22222222-2222-4222-8222-222222222222:1:1794470400:aV01UJYw8WEfoOZxVKcXPHXRsav66hFZepc9-O4fVOfNkye5NJ5xHKR1vJNFglteku3Qtw_dySOEBwAtwqS6DQ';
const masters: MasterKeys = {
  appMaster: x('A0A1A2A3A4A5A6A7A8A9AAABACADAEAF'),
  issuer: x('B0B1B2B3B4B5B6B7B8B9BABBBCBDBEBF'),
  read: x('C0C1C2C3C4C5C6C7C8C9CACBCCCDCECF'),
  append: x('D0D1D2D3D4D5D6D7D8D9DADBDCDDDEDF'),
};
const UID = x('04512A926B1C80');
const unitKey: TransferKey = { keyId: 'test-unit-01', key: Uint8Array.from({ length: 32 }, (_, i) => i + 7) };

function tablet(seed: number) {
  const secretKey = new Uint8Array(32).fill(seed);
  return { secretKey, publicKey: ed25519.getPublicKey(secretKey) };
}

function eventFrom(device: ReturnType<typeof tablet>, seq: number, note: string) {
  return signEvent(
    {
      eventId: `11111111-2222-4333-8444-${String(555555555500 + seq)}`,
      casualtyId: '22222222-2222-4222-8222-222222222222',
      episodeId: null,
      type: 'interventions.recorded',
      schemaV: 1,
      payload: { remarks: note, triage: { category: 'RED' } },
      supersedes: [],
      authorId: 'MED-00012',
      facility: 'RAP',
      deviceId: '33333333-3333-4333-8333-333333333333',
      deviceSeq: seq,
      recordedAt: '2026-11-14T09:30:00.000Z',
    },
    device.secretKey,
  );
}

/** What a tablet does: read with the read key, append with the append key. */
async function tabletReads(client: DesfireClient) {
  await client.selectApplication(CARD_AID);
  await client.authenticateEv2First(KEY_READ, cardKey(masters.read, UID));
  const identity = parseIdentityFile(await client.readData(IDENTITY_FILE_NO, 0, 0));
  const records = await client.readAllRecords(RECORD_LOG_FILE_NO);
  return { identity, log: readRecordLog(records, UID, [unitKey]) };
}

async function tabletAppends(client: DesfireClient, envelope: Uint8Array) {
  await client.selectApplication(CARD_AID);
  await client.authenticateEv2First(KEY_APPEND, cardKey(masters.append, UID));
  for (const record of toRecords(envelope)) {
    await client.writeRecord(RECORD_LOG_FILE_NO, 0, record);
    await client.commitTransaction();
  }
}

describe('tablet and card, end to end (simulated card)', () => {
  test('tablet A appends offline, tablet B reads A’s entries and appends, nothing old changes', async () => {
    const card = simulatedCasevacCard(UID, masters, QR);
    const a = tablet(9);
    const b = tablet(10);

    const first = await tabletReads(new DesfireClient(card, secureRandom));
    expect(first.identity).toEqual({ ok: true, credentialPayload: QR });
    expect(first.log.envelopes).toEqual([]);

    const eventsA = [eventFrom(a, 1, 'GSW left thigh'), eventFrom(a, 2, 'Tourniquet 08:50')];
    await tabletAppends(
      new DesfireClient(card, secureRandom),
      await buildEnvelope({ events: eventsA, writer: a, unitKey, cardUid: UID, seq: 0, writtenAt: 1 }),
    );
    const afterA = card.records(CARD_AID, RECORD_LOG_FILE_NO);

    const seenByB = await tabletReads(new DesfireClient(card, secureRandom));
    expect(seenByB.log.problems).toEqual([]);
    expect(seenByB.log.envelopes[0].events).toEqual(eventsA);

    const eventsB = [eventFrom(b, 1, 'Received at ADS')];
    await tabletAppends(
      new DesfireClient(card, secureRandom),
      await buildEnvelope({ events: eventsB, writer: b, unitKey, cardUid: UID, seq: 1, writtenAt: 2 }),
    );

    const later = await tabletReads(new DesfireClient(card, secureRandom));
    expect(later.log.envelopes.map(e => e.events)).toEqual([eventsA, eventsB]);
    const all = card.records(CARD_AID, RECORD_LOG_FILE_NO);
    expect(all.slice(0, afterA.length)).toEqual(afterA); // A's records untouched
  });

  test('tablet keys cannot change the identity or clear the log; card refuses outsiders', async () => {
    const card = simulatedCasevacCard(UID, masters, QR);
    const client = new DesfireClient(card, secureRandom);

    // Append key cannot read the identity.
    await client.selectApplication(CARD_AID);
    await client.authenticateEv2First(KEY_APPEND, cardKey(masters.append, UID));
    await expect(client.readData(IDENTITY_FILE_NO, 0, 0)).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
    });

    // Read key cannot append.
    await client.selectApplication(CARD_AID);
    await client.authenticateEv2First(KEY_READ, cardKey(masters.read, UID));
    await expect(client.writeRecord(RECORD_LOG_FILE_NO, 0, new Uint8Array(RECORD_SIZE))).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
    });

    // The undiversified master, or another card's key, does not open this card.
    await client.selectApplication(CARD_AID);
    await expect(client.authenticateEv2First(KEY_READ, masters.read)).rejects.toMatchObject({
      code: 'AUTHENTICATION_ERROR',
    });
    await client.selectApplication(CARD_AID);
    await expect(
      client.authenticateEv2First(KEY_READ, cardKey(masters.read, x('04512A926B1C81'))),
    ).rejects.toMatchObject({ code: 'AUTHENTICATION_ERROR' });

    // Not authenticated: nothing is sent unprotected.
    const fresh = new DesfireClient(card, secureRandom);
    await expect(fresh.readData(IDENTITY_FILE_NO, 0, 0)).rejects.toMatchObject({
      code: 'NOT_AUTHENTICATED',
    });
    expect([KEY_APP_MASTER, KEY_ISSUER]).not.toContain(KEY_READ);
  });

  test('card pulled away before the commit: nothing is written, and a retry succeeds', async () => {
    const card = simulatedCasevacCard(UID, masters, QR);
    const a = tablet(9);
    const envelope = await buildEnvelope({
      events: [eventFrom(a, 1, 'x')], writer: a, unitKey, cardUid: UID, seq: 0, writtenAt: 1,
    });

    card.failNextCommit();
    await expect(tabletAppends(new DesfireClient(card, secureRandom), envelope)).rejects.toBeInstanceOf(
      TagLostError,
    );
    expect(card.records(CARD_AID, RECORD_LOG_FILE_NO)).toEqual([]);

    card.setPresent(true);
    await tabletAppends(new DesfireClient(card, secureRandom), envelope);
    const { log } = await tabletReads(new DesfireClient(card, secureRandom));
    expect(log.envelopes).toHaveLength(1);
    expect(log.problems).toEqual([]);
  });

  test('a full record log is refused by the card, not overwritten', async () => {
    const card = simulatedCasevacCard(UID, masters, QR);
    const client = new DesfireClient(card, secureRandom);
    await client.selectApplication(CARD_AID);
    await client.authenticateEv2First(KEY_APPEND, cardKey(masters.append, UID));
    for (let i = 0; i < MAX_RECORDS; i++) {
      await client.writeRecord(RECORD_LOG_FILE_NO, 0, Uint8Array.of(i + 1));
      await client.commitTransaction();
    }
    await expect(client.writeRecord(RECORD_LOG_FILE_NO, 0, Uint8Array.of(99))).rejects.toMatchObject({
      code: 'BOUNDARY_ERROR',
    });
    expect(card.records(CARD_AID, RECORD_LOG_FILE_NO)).toHaveLength(MAX_RECORDS);
  });

  test('records come back oldest first; offsets count back from the newest', async () => {
    const card = simulatedCasevacCard(UID, masters, QR);
    const client = new DesfireClient(card, secureRandom);
    await client.selectApplication(CARD_AID);
    await client.authenticateEv2First(KEY_APPEND, cardKey(masters.append, UID));
    for (const n of [1, 2, 3]) {
      await client.writeRecord(RECORD_LOG_FILE_NO, 0, Uint8Array.of(n));
      await client.commitTransaction();
    }
    await client.selectApplication(CARD_AID);
    await client.authenticateEv2First(KEY_READ, cardKey(masters.read, UID));
    expect((await client.readAllRecords(RECORD_LOG_FILE_NO)).map(r => r[0])).toEqual([1, 2, 3]);
    const newestTwo = await client.readRecords(RECORD_LOG_FILE_NO, 0, 2);
    expect([newestTwo[0], newestTwo[RECORD_SIZE]]).toEqual([2, 3]);
    const settings = await client.getFileSettings(RECORD_LOG_FILE_NO);
    expect(settings).toMatchObject({ recordSize: RECORD_SIZE, maxRecords: MAX_RECORDS, currentRecords: 3 });
    expect(h(await client.getCardUid())).toBe(h(UID));
  });

  test('a reply altered in the air is caught by its MAC', async () => {
    const card = simulatedCasevacCard(UID, masters, QR);
    let corrupt = false;
    const noisy: CardTransport = {
      async transceive(apdu) {
        const reply = await card.transceive(apdu);
        if (corrupt && reply.length > 4) {
          const bad = reply.slice();
          bad[0] = bad[0] === 0 ? 1 : 0;
          return bad;
        }
        return reply;
      },
    };
    const client = new DesfireClient(noisy, secureRandom);
    await client.selectApplication(CARD_AID);
    await client.authenticateEv2First(KEY_READ, cardKey(masters.read, UID));
    corrupt = true;
    await expect(client.readData(IDENTITY_FILE_NO, 0, 0)).rejects.toMatchObject({ code: 'RESPONSE_MAC' });
    // The session is dropped: nothing more is trusted until a new authentication.
    expect(client.authenticatedKey).toBeNull();
  });
});

/* ------------------------------ Issuing (Phase 2) ------------------------------ */

describe('issuing a card at the admin desk', () => {
  test('ChangeKey, NXP AN12196 §5.16.1: CRC32 and the exact command bytes', () => {
    const newKey = x('F3847D627727ED3BC9C4CC050489B966');
    expect(h(crc32Desfire(newKey))).toBe('789DFADC');
    const s = new Ev2Session(
      x('7614281A'),
      x('4CF3CB41A22583A61E89B158D252FC53'),
      x('5529860B2FC5FB6154B7F28361D30BF9'),
      2,
    );
    expect(h(s.commandIv())).toBe('307EDE1814707F30CFE603DD6CA62353');
    const data = new Uint8Array([...newKey, 0x01, ...crc32Desfire(newKey)]); // XOR with an all-zero old key
    // Header + encrypted key data must match NXP byte for byte. The trailing
    // 8-byte MAC is left out here: the session MAC key printed with this
    // example could not be read reliably from the PDF, and the MAC
    // construction itself is pinned by the SetConfiguration vector above.
    expect(h(s.wrapCommand(0xc4, x('02'), data, 'FULL')).slice(0, 66)).toBe(
      '02' + '2CF362B7BF4311FF3BE1DAA295E8C68DE09050560D19B9E16C2393AE9CD1FAC7',
    );
  });

  const job = (m: MasterKeys = masters, uid = UID): IssueJob => ({
    uid,
    keyVersion: 1,
    identityFile: encodeIdentityFile(QR),
    keys: {
      appMaster: cardKey(m.appMaster, uid),
      issuer: cardKey(m.issuer, uid),
      read: cardKey(m.read, uid),
      append: cardKey(m.append, uid),
    },
  });

  test('a blank card becomes a CASEVAC card that tablets can read and append to', async () => {
    const card = new SimulatedDesfireCard(UID);
    const steps: string[] = [];
    const result = await issueCasevacCard(new DesfireClient(card, secureRandom), job(), UID, s => steps.push(s));
    expect(result.uid).toBe('04512A926B1C80');
    expect(steps).toEqual([
      'CHECKING_CARD', 'CREATING_APPLICATION', 'CREATING_FILES', 'SETTING_KEYS', 'WRITING_IDENTITY', 'VERIFYING',
    ]);

    const seen = await tabletReads(new DesfireClient(card, secureRandom));
    expect(seen.identity).toEqual({ ok: true, credentialPayload: QR });
    const a = tablet(9);
    await tabletAppends(
      new DesfireClient(card, secureRandom),
      await buildEnvelope({ events: [eventFrom(a, 1, 'x')], writer: a, unitKey, cardUid: UID, seq: 0, writtenAt: 1 }),
    );
    expect((await tabletReads(new DesfireClient(card, secureRandom))).log.envelopes).toHaveLength(1);

    // The factory zero key no longer opens the application.
    const client = new DesfireClient(card, secureRandom);
    await client.selectApplication(CARD_AID);
    await expect(client.authenticateEv2First(KEY_APP_MASTER, new Uint8Array(16))).rejects.toMatchObject({
      code: 'AUTHENTICATION_ERROR',
    });
  });

  test('a write cut off half-way is cleaned up and redone on the next attempt', async () => {
    const card = new SimulatedDesfireCard(UID);
    let budget = 9; // the card leaves the field after 9 commands (inside key setup)
    const flaky: CardTransport = {
      async transceive(apdu) {
        if (budget-- <= 0) {
          throw new TagLostError();
        }
        return card.transceive(apdu);
      },
    };
    await expect(issueCasevacCard(new DesfireClient(flaky, secureRandom), job(), UID)).rejects.toBeInstanceOf(
      TagLostError,
    );
    const steps: string[] = [];
    await issueCasevacCard(new DesfireClient(card, secureRandom), job(), UID, s => steps.push(s));
    expect(steps).toContain('REMOVING_OLD_APPLICATION');
    expect((await tabletReads(new DesfireClient(card, secureRandom))).identity.ok).toBe(true);
  });

  test('a card issued by a system with other master keys is left alone', async () => {
    const card = new SimulatedDesfireCard(UID);
    await issueCasevacCard(new DesfireClient(card, secureRandom), job(), UID);
    const otherMasters: MasterKeys = { ...masters, appMaster: x('0F0E0D0C0B0A09080706050403020100') };
    await expect(issueCasevacCard(new DesfireClient(card, secureRandom), job(otherMasters), UID)).rejects.toMatchObject({
      code: 'CARD_IN_USE',
    });
    expect((await tabletReads(new DesfireClient(card, secureRandom))).identity.ok).toBe(true);
  });

  test('keys made for one card are never written to another', async () => {
    const card = new SimulatedDesfireCard(x('04512A926B1C81'));
    await expect(
      issueCasevacCard(new DesfireClient(card, secureRandom), job(), x('04512A926B1C81')),
    ).rejects.toMatchObject({ code: 'UID_MISMATCH' });
    expect(card.log).toHaveLength(0);
  });
});
