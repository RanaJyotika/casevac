/**
 * Server side of tablet sync: device registration at sign-in, signed push and
 * pull (src/lib/sync, src/app/api/mobile/sync). Runs against PostgreSQL with
 * `npm run test:pg`; with the JSON demo store only the "unavailable" checks run.
 */
import { generateKeyPairSync, randomUUID, sign, type KeyObject } from "node:crypto";
import pg from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET as pullRoute } from "@/app/api/mobile/sync/pull/route";
import { POST as pushRoute } from "@/app/api/mobile/sync/push/route";
import { setTransferKeyForTesting } from "@/lib/crypto/transfer-key";
import { setRepositoryForTesting } from "@/lib/data";
import type { Actor } from "@/lib/domain/types";
import { issueMobileLogin, mobileSignIn, resetSignInThrottleForTesting } from "@/lib/services/mobile-access-service";
import { registerStaff } from "@/lib/services/personnel-service";
import { eventSigningBytes, requestSigningBytes, type PulledEvent, type SyncEvent } from "@/lib/sync/protocol";
import { setSyncStoreForTesting, verifyEd25519 } from "@/lib/sync/sync-service";
import { SyncStore } from "@/lib/sync/sync-store";
import { closeTestRepository, openTestRepository, testBackend, testDatabaseUrls } from "./helpers/test-repository";

const actor: Actor = { id: "ADM-TEST-01", name: "Test Admin" };
const onPostgres = testBackend === "postgres";

function unwrap<T>(r: { ok: true; value: T } | { ok: false; message: string }): T {
  if (!r.ok) throw new Error(`Expected success, got: ${r.message}`);
  return r.value;
}

/* ------------------------------ A test tablet ------------------------------ */

interface Tablet {
  id: string;
  key: KeyObject;
  publicKey: string;
  seq: number;
}

function newTablet(): Tablet {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return { id: randomUUID(), key: privateKey, publicKey: publicKey.export({ format: "jwk" }).x as string, seq: 0 };
}

function makeEvent(t: Tablet, overrides: Partial<Omit<SyncEvent, "signature">> = {}): SyncEvent {
  t.seq += 1;
  const unsigned = {
    eventId: randomUUID(),
    casualtyId: randomUUID(),
    episodeId: randomUUID(),
    type: "assessment.recorded",
    schemaV: 1,
    payload: { conscious: true, vitals: { hr: 92, spo2: 97 }, mechanisms: ["Gunshot"] },
    supersedes: [] as string[],
    authorId: "MED-00001",
    facility: "RAP" as const,
    deviceId: t.id,
    deviceSeq: t.seq,
    recordedAt: new Date().toISOString(),
    ...overrides,
  };
  return { ...unsigned, signature: sign(null, eventSigningBytes(unsigned), t.key).toString("base64url") };
}

function signedRequest(
  t: Tablet,
  method: "GET" | "POST",
  path: string,
  body = "",
  opts: { time?: string; key?: KeyObject } = {},
): Request {
  const time = opts.time ?? new Date().toISOString();
  const signature = sign(null, requestSigningBytes(method, path, time, body), opts.key ?? t.key).toString("base64url");
  return new Request(`http://localhost${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      "x-casevac-device": t.id,
      "x-casevac-time": time,
      "x-casevac-signature": signature,
    },
    body: method === "POST" ? body : undefined,
  });
}

async function push(t: Tablet, events: unknown[]) {
  const res = await pushRoute(signedRequest(t, "POST", "/api/mobile/sync/push", JSON.stringify({ events })));
  return { status: res.status, json: await res.json() };
}

async function pull(t: Tablet, after = 0, limit?: number) {
  const path = `/api/mobile/sync/pull?after=${after}${limit ? `&limit=${limit}` : ""}`;
  const res = await pullRoute(signedRequest(t, "GET", path));
  return { status: res.status, json: await res.json() };
}

/** A medic with a mobile login in `unit`, signed in online on `tablet`. */
async function signInOn(tablet: Tablet, unit = "Demo FA", sn = `DEMO-M-${randomUUID().slice(0, 6)}`) {
  const person = unwrap(
    await registerStaff({ fullName: "Anita Verma", serviceNumber: sn, rank: "Naik", unit, role: "MEDIC" }, actor),
  );
  const { password } = unwrap(await issueMobileLogin(person.id, actor));
  const result = await mobileSignIn({
    userId: person.displayId,
    password,
    device: "Test tablet",
    deviceId: tablet.id,
    devicePublicKey: tablet.publicKey,
  });
  if (!result.ok) throw new Error(result.message);
  return result;
}

/* --------------------------------- Setup --------------------------------- */

let ownerPool: pg.Pool | null = null;
let appPool: pg.Pool | null = null;

beforeEach(async () => {
  setRepositoryForTesting(await openTestRepository());
  resetSignInThrottleForTesting();
  setTransferKeyForTesting(null);
  setSyncStoreForTesting(onPostgres ? SyncStore.connect(testDatabaseUrls().app) : null);
});

afterEach(() => {
  setRepositoryForTesting(null);
  setSyncStoreForTesting(undefined);
  closeTestRepository();
});

afterAll(async () => {
  await ownerPool?.end();
  await appPool?.end();
});

function owner(): pg.Pool {
  ownerPool ??= new pg.Pool({ connectionString: testDatabaseUrls().owner, max: 1 });
  return ownerPool;
}

/* ----------------------------- Without PostgreSQL ----------------------------- */

describe.skipIf(onPostgres)("sync on the JSON demo store", () => {
  it("is reported unavailable, and sign-in still works", async () => {
    const tablet = newTablet();
    const signedIn = await signInOn(tablet);
    expect(signedIn.device).toEqual({ deviceId: tablet.id, status: "SYNC_UNAVAILABLE" });
    const { status, json } = await push(tablet, []);
    expect(status).toBe(503);
    expect(json.error).toBe("SYNC_UNAVAILABLE");
  });
});

/* ------------------------------ With PostgreSQL ------------------------------ */

describe.runIf(onPostgres)("device registration at sign-in", () => {
  it("registers a new tablet, refreshes a known one and refuses a reused ID or key", async () => {
    const tablet = newTablet();
    expect((await signInOn(tablet)).device?.status).toBe("REGISTERED");
    expect((await signInOn(tablet)).device?.status).toBe("UPDATED");

    const sameIdNewKey = { ...newTablet(), id: tablet.id };
    expect((await signInOn(sameIdNewKey)).device?.status).toBe("KEY_MISMATCH");
    const sameKeyNewId = { ...tablet, id: randomUUID() };
    expect((await signInOn(sameKeyNewId)).device?.status).toBe("KEY_MISMATCH");

    const bad = await mobileSignIn({ userId: "X", password: "y", deviceId: "not-a-uuid", devicePublicKey: "short" });
    expect(bad.ok).toBe(false); // wrong password still wins over device checks
  });

  it("older app versions that send no device details sign in as before", async () => {
    const person = unwrap(
      await registerStaff({ fullName: "Old App", serviceNumber: "DEMO-M-OLD", rank: "Naik", unit: "Demo FA", role: "MEDIC" }, actor),
    );
    const { password } = unwrap(await issueMobileLogin(person.id, actor));
    const result = await mobileSignIn({ userId: person.displayId, password });
    expect(result.ok && result.device).toBeUndefined();
  });
});

describe.runIf(onPostgres)("push", () => {
  it("stores signed events in order, and a repeated push changes nothing", async () => {
    const tablet = newTablet();
    await signInOn(tablet);
    const events = [makeEvent(tablet), makeEvent(tablet), makeEvent(tablet, { type: "interventions.recorded" })];

    const first = await push(tablet, events);
    expect(first.status).toBe(200);
    expect(first.json.results.map((r: { status: string }) => r.status)).toEqual(["STORED", "STORED", "STORED"]);
    const seqs = first.json.results.map((r: { serverSeq: number }) => r.serverSeq);
    expect([...seqs].sort((a: number, b: number) => a - b)).toEqual(seqs);
    expect(typeof first.json.serverTime).toBe("string");

    const again = await push(tablet, events);
    expect(again.json.results).toEqual(
      events.map((e, i) => ({ eventId: e.eventId, status: "DUPLICATE", serverSeq: seqs[i] })),
    );
  });

  it("rejects bad events one by one without blocking the rest", async () => {
    const tablet = newTablet();
    await signInOn(tablet);
    const good = makeEvent(tablet);
    const tampered = { ...makeEvent(tablet), payload: { conscious: false } };
    const stranger = newTablet(); // never signed in
    const fromStranger = makeEvent(stranger);
    const malformed = { ...makeEvent(tablet), recordedAt: "25/11/2026 10:00" };
    const extraField = { ...makeEvent(tablet), note: "x" };

    const { json } = await push(tablet, [tampered, good, fromStranger, malformed, extraField, null]);
    expect(json.results.map((r: { status: string; error?: string }) => r.error ?? r.status)).toEqual([
      "BAD_SIGNATURE",
      "STORED",
      "UNKNOWN_DEVICE",
      "INVALID_EVENT",
      "INVALID_EVENT",
      "INVALID_EVENT",
    ]);
  });

  it("refuses a different event under a used deviceSeq or eventId", async () => {
    const tablet = newTablet();
    await signInOn(tablet);
    const original = makeEvent(tablet);
    await push(tablet, [original]);

    tablet.seq -= 1; // a tablet that lost its counter
    const reusedSeq = makeEvent(tablet);
    const reusedId = makeEvent(tablet, { eventId: original.eventId });
    const { json } = await push(tablet, [reusedSeq, reusedId]);
    expect(json.results.map((r: { error?: string }) => r.error)).toEqual(["DEVICE_SEQ_CONFLICT", "EVENT_ID_CONFLICT"]);
  });

  it("lets an ADS tablet relay events a RAP tablet recorded", async () => {
    const rap = newTablet();
    const ads = newTablet();
    await signInOn(rap, "Demo FA");
    await signInOn(ads, "Demo ADS");
    const recordedAtRap = makeEvent(rap);

    const relayed = await push(ads, [recordedAtRap]);
    expect(relayed.json.results[0].status).toBe("STORED");
    // RAP comes online later and pushes the same event: acknowledged, not doubled.
    const late = await push(rap, [recordedAtRap]);
    expect(late.json.results[0]).toMatchObject({ status: "DUPLICATE", serverSeq: relayed.json.results[0].serverSeq });

    const { rows } = await owner().query("SELECT received_via FROM casevac.event WHERE event_id = $1", [recordedAtRap.eventId]);
    expect(rows[0].received_via).toBe(ads.id);
  });
});

describe.runIf(onPostgres)("pull", () => {
  it("returns the unit's casualties in order, page by page, with signatures intact", async () => {
    const rap = newTablet();
    const otherUnit = newTablet();
    await signInOn(rap, "Demo FA");
    await signInOn(otherUnit, "Demo Engineers");
    const casualty = randomUUID();
    const mine = [1, 2, 3].map(() => makeEvent(rap, { casualtyId: casualty }));
    await push(rap, mine);
    await push(otherUnit, [makeEvent(otherUnit)]);

    const page1 = await pull(rap, 0, 2);
    expect(page1.status).toBe(200);
    expect(page1.json.events.map((e: PulledEvent) => e.eventId)).toEqual([mine[0].eventId, mine[1].eventId]);
    expect(page1.json.more).toBe(true);
    const page2 = await pull(rap, page1.json.next, 2);
    expect(page2.json.events.map((e: PulledEvent) => e.eventId)).toEqual([mine[2].eventId]);
    expect(page2.json.more).toBe(false);
    const empty = await pull(rap, page2.json.next);
    expect(empty.json).toMatchObject({ events: [], next: page2.json.next, more: false });

    // What comes back is exactly what was signed: another tablet can re-check it.
    const pulled: PulledEvent = page1.json.events[0];
    const { serverSeq: _seq, ...asSent } = pulled;
    expect(asSent).toEqual(mine[0]);
    expect(verifyEd25519(Buffer.from(rap.publicKey, "base64url"), eventSigningBytes(asSent), asSent.signature)).toBe(true);

    // Another unit sees none of these casualties.
    const theirs = await pull(otherUnit, 0);
    expect(theirs.json.events.every((e: PulledEvent) => e.casualtyId !== casualty)).toBe(true);
  });

  it("validates the cursor", async () => {
    const tablet = newTablet();
    await signInOn(tablet);
    const res = await pullRoute(signedRequest(tablet, "GET", "/api/mobile/sync/pull?after=-1"));
    expect(res.status).toBe(400);
  });
});

describe.runIf(onPostgres)("request authentication", () => {
  it("refuses unsigned, wrongly signed, unknown, skewed and revoked requests", async () => {
    const tablet = newTablet();
    await signInOn(tablet);
    const body = JSON.stringify({ events: [] });
    const path = "/api/mobile/sync/push";

    const unsigned = await pushRoute(new Request(`http://localhost${path}`, { method: "POST", body }));
    expect((await unsigned.json()).error).toBe("MISSING_SIGNATURE");

    const wrongKey = await pushRoute(signedRequest(tablet, "POST", path, body, { key: newTablet().key }));
    expect(wrongKey.status).toBe(401);
    expect((await wrongKey.json()).error).toBe("BAD_SIGNATURE");

    const unknown = await pushRoute(signedRequest(newTablet(), "POST", path, body));
    expect((await unknown.json()).error).toBe("UNKNOWN_DEVICE");

    const skewed = await pushRoute(
      signedRequest(tablet, "POST", path, body, { time: new Date(Date.now() - 60 * 60 * 1000).toISOString() }),
    );
    const skewedJson = await skewed.json();
    expect(skewedJson.error).toBe("CLOCK_SKEW");
    expect(Math.abs(Date.parse(skewedJson.serverTime) - Date.now())).toBeLessThan(60_000);

    await owner().query("UPDATE casevac.device SET revoked_at = now() WHERE device_id = $1", [tablet.id]);
    const revoked = await pushRoute(signedRequest(tablet, "POST", path, body));
    expect(revoked.status).toBe(403);
    expect((await revoked.json()).error).toBe("DEVICE_REVOKED");
  });
});

describe.runIf(onPostgres)("the event log", () => {
  it("cannot be changed or deleted by the app's database user", async () => {
    const tablet = newTablet();
    await signInOn(tablet);
    const event = makeEvent(tablet);
    await push(tablet, [event]);

    appPool ??= new pg.Pool({ connectionString: testDatabaseUrls().app, max: 1 });
    await expect(
      appPool.query("UPDATE casevac.event SET payload = '{}' WHERE event_id = $1", [event.eventId]),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(appPool.query("DELETE FROM casevac.event WHERE event_id = $1", [event.eventId])).rejects.toMatchObject({
      code: "42501",
    });
  });
});
