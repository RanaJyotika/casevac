/**
 * NFC patient cards, roadmap Phase 2: dashboard key derivation, the issue
 * service, and the card writer service end to end on a simulated DESFire card.
 * The written card is then opened with the MOBILE app's own code, so the
 * dashboard and the tablet are proven to derive the same keys.
 */
import { generateKeyPairSync } from "node:crypto";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cardKey } from "../../CasevacMobile/src/services/card/desfire/cardKeys";
import { DesfireClient } from "../../CasevacMobile/src/services/card/desfire/desfire";
import {
  CARD_AID,
  IDENTITY_FILE_NO,
  KEY_APPEND,
  KEY_READ,
  parseIdentityFile,
} from "../../CasevacMobile/src/services/card/cardLayout";
import { createCardWriterServer } from "../scripts/card-writer/server";
import { SimulatedReader } from "../scripts/card-writer/reader-port";
import {
  buildTabletCardKeys,
  cardKeysFor,
  cmacSubkeys,
  diversificationInput,
  diversifyAes128,
  setCardMasterKeysForTesting,
  type CardMasterKeys,
} from "@/lib/crypto/card-keys";
import { issuerKeyFromPkcs8, setIssuerKeyForTesting } from "@/lib/crypto/qr-issuer";
import { setRepositoryForTesting } from "@/lib/data";
import type { Actor } from "@/lib/domain/types";
import { confirmCardIssued, listCardsForPerson, prepareCardIssue, revokeCard } from "@/lib/services/card-service";
import { buildIdentityDirectory } from "@/lib/services/directory-service";
import { reissueCredential } from "@/lib/services/identity-service";
import { registerSoldier } from "@/lib/services/personnel-service";
import { closeTestRepository, openTestRepository } from "./helpers/test-repository";

const actor: Actor = { id: "ADM-TEST-01", name: "Test Admin" };
const ORIGIN = "http://localhost:3000";
const hex = (s: string) => Buffer.from(s, "hex");
const MASTERS: CardMasterKeys = {
  keyVersion: 1,
  appMaster: hex("A0A1A2A3A4A5A6A7A8A9AAABACADAEAF"),
  issuer: hex("B0B1B2B3B4B5B6B7B8B9BABBBCBDBEBF"),
  read: hex("C0C1C2C3C4C5C6C7C8C9CACBCCCDCECF"),
  append: hex("D0D1D2D3D4D5D6D7D8D9DADBDCDDDEDF"),
};

function unwrap<T>(r: { ok: true; value: T } | { ok: false; message: string }): T {
  if (!r.ok) throw new Error(`Expected success, got: ${r.message}`);
  return r.value;
}

async function newSoldier(serviceNumber = "demo-777") {
  return unwrap(
    await registerSoldier(
      { fullName: "Card Test", serviceNumber, rank: "Sepoy", unit: "2 Demo Rifles", bloodGroup: "B", rhFactor: "POSITIVE" },
      actor,
    ),
  );
}

/* ------------------------------- Key derivation ------------------------------- */

describe("card keys on the dashboard", () => {
  it("matches NXP AN10922 Table 2", () => {
    const master = hex("00112233445566778899AABBCCDDEEFF");
    const [k1, k2] = cmacSubkeys(master);
    expect(k1.toString("hex").toUpperCase()).toBe("FBC9F75C9413C041DFEE452D3F0706D1");
    expect(k2.toString("hex").toUpperCase()).toBe("F793EEB928278083BFDC8A5A7E0E0D25");
    expect(diversifyAes128(master, hex("04782E21801D803042F54E585020416275")).toString("hex").toUpperCase()).toBe(
      "A8DD63A3B89D54B37CA802473FDA9175",
    );
  });

  it("derives exactly the keys the medic app derives for the same card", () => {
    const uid = hex("04512A926B1C80");
    expect(diversificationInput(uid).toString("hex").toUpperCase()).toBe("04512A926B1C80" + "435643" + "43415345564143");
    setCardMasterKeysForTesting(MASTERS);
    const keys = cardKeysFor("04:51:2a:92:6b:1c:80");
    expect(keys?.keys.read).toBe(Buffer.from(cardKey(new Uint8Array(MASTERS.read), new Uint8Array(uid))).toString("hex").toUpperCase());
    expect(keys?.keys.append).toBe(Buffer.from(cardKey(new Uint8Array(MASTERS.append), new Uint8Array(uid))).toString("hex").toUpperCase());
    setCardMasterKeysForTesting(undefined);
  });

  it("gives tablets the read and append master keys only", () => {
    setCardMasterKeysForTesting(MASTERS);
    const file = buildTabletCardKeys();
    expect(file).toMatchObject({ format: "casevac.card-keys", keyVersion: 1 });
    expect(JSON.stringify(file)).not.toContain(MASTERS.appMaster.toString("hex").toUpperCase());
    expect(JSON.stringify(file)).not.toContain(MASTERS.issuer.toString("hex").toUpperCase());
    setCardMasterKeysForTesting(null);
    expect(buildTabletCardKeys()).toBeNull();
    setCardMasterKeysForTesting(undefined);
  });
});

/* -------------------------- Card writer, end to end -------------------------- */

describe("writing a card from the dashboard", () => {
  let base = "";
  let reader: SimulatedReader;
  let close: () => Promise<void>;
  let nextUid = 0x80;

  beforeEach(async () => {
    setRepositoryForTesting(await openTestRepository());
    const der = generateKeyPairSync("ed25519").privateKey.export({ format: "der", type: "pkcs8" }).toString("base64url");
    const key = issuerKeyFromPkcs8("test-issuer", der);
    if (!key.ok) throw new Error(key.message);
    setIssuerKeyForTesting(key.key);
    setCardMasterKeysForTesting(MASTERS);
    reader = new SimulatedReader(() => Uint8Array.of(0x04, 0x51, 0x2a, 0x92, 0x6b, 0x1c, nextUid++));
    const server = createCardWriterServer({ reader, allowedOrigins: [ORIGIN] });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => new Promise(resolve => server.close(() => resolve()));
  });

  afterEach(async () => {
    await close();
    setRepositoryForTesting(null);
    setIssuerKeyForTesting(undefined);
    setCardMasterKeysForTesting(undefined);
    closeTestRepository();
  });

  const status = async () =>
    (await (await fetch(`${base}/status`, { headers: { Origin: ORIGIN } })).json()) as {
      ok: boolean;
      card: { uid: string } | null;
      reader: string | null;
    };

  const writeCard = async (job: unknown) =>
    (await (
      await fetch(`${base}/issue`, {
        method: "POST",
        headers: { Origin: ORIGIN, "Content-Type": "application/json" },
        body: JSON.stringify({ job }),
      })
    ).json()) as { ok: boolean; uid?: string; code?: string; message?: string };

  it("issues a card a tablet can read with its own keys, and records it", async () => {
    const { person, credential } = await newSoldier();
    const seen = await status();
    expect(seen.reader).toContain("Simulated");
    const uid = seen.card!.uid;

    const job = unwrap(await prepareCardIssue(person.id, uid, actor));
    expect((await listCardsForPerson(person.id))[0].status).toBe("PENDING");

    const written = await writeCard(job);
    expect(written).toEqual({ ok: true, uid });
    const card = unwrap(await confirmCardIssued(job.cardId, uid, actor));
    expect(card).toMatchObject({ status: "ACTIVE", uid, credentialId: credential.id, keyVersion: 1 });

    // A tablet, using the medic app's code and only the read/append masters:
    const physical = reader.written[0];
    const tablet = new DesfireClient(physical, async n => globalThis.crypto.getRandomValues(new Uint8Array(n)));
    const uidBytes = new Uint8Array(hex(uid));
    await tablet.selectApplication(CARD_AID);
    await tablet.authenticateEv2First(KEY_READ, cardKey(new Uint8Array(MASTERS.read), uidBytes));
    expect(parseIdentityFile(await tablet.readData(IDENTITY_FILE_NO, 0, 0))).toEqual({
      ok: true,
      credentialPayload: credential.payload,
    });
    await tablet.selectApplication(CARD_AID);
    await tablet.authenticateEv2First(KEY_APPEND, cardKey(new Uint8Array(MASTERS.append), uidBytes));

    // The next card on the reader is a fresh blank one.
    expect((await status()).card!.uid).not.toBe(uid);
  });

  it("a revoked card is refused by tablets and cannot be written again", async () => {
    const { person } = await newSoldier();
    const uid = (await status()).card!.uid;
    const job = unwrap(await prepareCardIssue(person.id, uid, actor));
    expect((await writeCard(job)).ok).toBe(true);
    const card = unwrap(await confirmCardIssued(job.cardId, uid, actor));

    expect((await revokeCard(card.id, "", actor)).ok).toBe(false); // reason required
    unwrap(await revokeCard(card.id, "Card lost", actor));
    expect((await buildIdentityDirectory()).withdrawnCardUids).toEqual([uid]);
    const again = await prepareCardIssue(person.id, uid, actor);
    expect(again.ok).toBe(false);
  });

  it("a new card replaces the soldier's previous card", async () => {
    const { person } = await newSoldier();
    const first = (await status()).card!.uid;
    const job1 = unwrap(await prepareCardIssue(person.id, first, actor));
    expect((await writeCard(job1)).ok).toBe(true);
    unwrap(await confirmCardIssued(job1.cardId, first, actor));

    const second = (await status()).card!.uid;
    const job2 = unwrap(await prepareCardIssue(person.id, second, actor));
    expect((await writeCard(job2)).ok).toBe(true);
    unwrap(await confirmCardIssued(job2.cardId, second, actor));

    const cards = await listCardsForPerson(person.id);
    expect(cards.map(c => [c.uid, c.status])).toEqual([
      [second, "ACTIVE"],
      [first, "REPLACED"],
    ]);
    expect((await buildIdentityDirectory()).withdrawnCardUids).toEqual([first]);
  });

  it("refuses to confirm a card whose credential changed while it was written", async () => {
    const { person } = await newSoldier();
    const uid = (await status()).card!.uid;
    const job = unwrap(await prepareCardIssue(person.id, uid, actor));
    expect((await writeCard(job)).ok).toBe(true);
    unwrap(await reissueCredential(person.id, "Wristband damaged", actor));
    const confirmed = await confirmCardIssued(job.cardId, uid, actor);
    expect(confirmed.ok).toBe(false);
  });

  it("keys for one card are never written to another card", async () => {
    const { person } = await newSoldier();
    const job = unwrap(await prepareCardIssue(person.id, "04512A926B1CFF", actor));
    const result = await writeCard(job);
    expect(result).toMatchObject({ ok: false, code: "UID_MISMATCH" });
  });

  it("serves only the dashboard origin", async () => {
    const other = await fetch(`${base}/status`, { headers: { Origin: "https://evil.example" } });
    expect(other.status).toBe(403);
    const noOrigin = await fetch(`${base}/issue`, { method: "POST", body: "{}" });
    expect(noOrigin.status).toBe(403);
    const preflight = await fetch(`${base}/issue`, {
      method: "OPTIONS",
      headers: {
        Origin: ORIGIN,
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Private-Network": "true",
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    expect(preflight.headers.get("access-control-allow-private-network")).toBe("true");
  });

  it("refuses to prepare a card without master keys or a signed credential", async () => {
    const { person } = await newSoldier();
    setCardMasterKeysForTesting(null);
    const r = await prepareCardIssue(person.id, "04512A926B1C80", actor);
    expect(r.ok).toBe(false);
    expect(r.ok ? "" : r.message).toContain("card:keygen");
  });
});
