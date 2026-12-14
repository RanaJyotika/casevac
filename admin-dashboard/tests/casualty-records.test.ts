/**
 * Casualty Records pages: synced events put back together as evacuations.
 * The grouping rules run everywhere; the database checks need PostgreSQL
 * (`npm run test:pg`).
 */
import { randomBytes, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readAssessment, readEvacuation, readHandover, readInterventions } from "@/lib/clinical/forms";
import { setRepositoryForTesting } from "@/lib/data";
import type { Actor, SoldierRecord } from "@/lib/domain/types";
import { formatDuration } from "@/lib/format";
import { buildRecords, getCasualtyRecord, getRecordsOverview } from "@/lib/services/casualty-record-service";
import { registerSoldier } from "@/lib/services/personnel-service";
import type { SyncEvent } from "@/lib/sync/protocol";
import { setSyncStoreForTesting } from "@/lib/sync/sync-service";
import { SyncStore, type StoredEvent } from "@/lib/sync/sync-store";
import { closeTestRepository, openTestRepository, testBackend, testDatabaseUrls } from "./helpers/test-repository";

const actor: Actor = { id: "ADM-TEST-01", name: "Test Admin" };
const onPostgres = testBackend === "postgres";

const TABLET = randomUUID();
let seq = 0;
beforeEach(() => {
  seq = 0;
});

/** An event as stored, with the envelope a tablet would give it. */
function event(type: string, payload: Record<string, unknown>, over: Partial<StoredEvent> = {}): StoredEvent {
  seq += 1;
  const minute = String(seq).padStart(2, "0");
  return {
    serverSeq: seq,
    eventId: randomUUID(),
    casualtyId: "22222222-2222-4222-8222-222222222222",
    episodeId: "33333333-3333-4333-8333-333333333333",
    type,
    schemaV: 1,
    payload,
    supersedes: [],
    authorId: "MED-00001",
    facility: "RAP",
    deviceId: TABLET,
    deviceSeq: seq,
    recordedAt: `2026-12-01T10:${minute}:00.000Z`,
    receivedAt: `2026-12-01T11:${minute}:00.000Z`,
    receivedVia: TABLET,
    ...over,
  };
}

const saved = (id: string, at: string, rest: Record<string, unknown> = {}) => ({
  id,
  recordedAt: at,
  recordedBy: "MED-00001",
  patientLabel: "Unidentified casualty (TEMP-ABC234)",
  ...rest,
});
const assessment = (rest: Record<string, unknown> = {}) =>
  event("assessment.recorded", saved("ASM-1", "2026-12-01T09:00:00.000Z", { incident: { status: "RED" }, ...rest }));
const interventions = (category: string) =>
  event("interventions.recorded", saved("INT-1", "2026-12-01T09:05:00.000Z", { triage: { category } }));
const handover = () => event("handover.recorded", saved("HND-1", "2026-12-01T09:10:00.000Z", { place: "RAP" }));
const evacuation = (condition: string) =>
  event("evacuation.recorded", saved("EVC-1", "2026-12-01T09:15:00.000Z", { condition }));

const only = (events: StoredEvent[]) => {
  const { evacuations } = buildRecords(events, []);
  expect(evacuations).toHaveLength(1);
  return evacuations[0];
};

describe("putting an evacuation together", () => {
  it("follows the tablet's stages and takes the latest triage", () => {
    const events = [assessment()];
    expect(only(events)).toMatchObject({ stage: "NOT_HANDED_OVER", triage: "RED", startedAt: "2026-12-01T09:00:00.000Z" });
    events.push(interventions("YELLOW"));
    expect(only(events)).toMatchObject({ stage: "NOT_HANDED_OVER", triage: "YELLOW" });
    events.push(handover());
    expect(only(events)).toMatchObject({ stage: "IN_TRANSIT", triage: "YELLOW" });
    events.push(evacuation("GREEN"));
    expect(only(events)).toMatchObject({ stage: "HANDED_OVER", triage: "GREEN" });
  });

  it("says how far an open evacuation got and since when it waits", () => {
    const events = [assessment()];
    expect(only(events).open).toEqual({ lastStep: "Casualty assessment", since: "2026-12-01T09:00:00.000Z" });
    events.push(interventions("RED"));
    expect(only(events).open).toEqual({ lastStep: "Interventions & triage", since: "2026-12-01T09:00:00.000Z" });
    events.push(handover());
    expect(only(events).open).toEqual({ lastStep: "Handover details", since: "2026-12-01T09:10:00.000Z" });
    expect(only([...events, evacuation("RED")]).open).toBeNull();
    const deleted = assessment({ enteredInError: { at: "x", by: "y", reason: "z" } });
    expect(only([...events, deleted]).open).toBeNull();

    const from = "2026-12-01T09:00:00.000Z";
    expect(formatDuration(from, "2026-12-01T08:59:00.000Z")).toBe("under 1 min");
    expect(formatDuration(from, "2026-12-01T09:59:59.000Z")).toBe("59 min");
    expect(formatDuration(from, "2026-12-03T08:59:00.000Z")).toBe("47 h");
    expect(formatDuration(from, "2026-12-03T09:00:00.000Z")).toBe("2 days");
  });

  it("shows the correction, also when the older version arrives last", () => {
    const first = assessment({ additionalInfo: "first" });
    const corrected = assessment({
      additionalInfo: "corrected",
      editedAt: "2026-12-01T09:30:00.000Z",
      editedBy: "MED-00001",
    });
    for (const order of [[first, corrected], [corrected, first]]) {
      const record = only(order);
      expect(record.assessment?.data.additionalInfo).toBe("corrected");
      expect(record.assessment?.editedBy).toBe("MED-00001");
    }
  });

  it("keeps a deleted evacuation, marked with the reason, and follows a restore", () => {
    const deleted = assessment({
      enteredInError: { at: "2026-12-01T10:00:00.000Z", by: "MED-00001", reason: "Wrong casualty" },
    });
    expect(only([assessment(), deleted]).assessment?.data.deleted).toBeNull(); // newer one wins
    const later = assessment({ enteredInError: { at: "2026-12-01T10:00:00.000Z", by: "MED-00001", reason: "Wrong casualty" } });
    expect(only([deleted, later]).assessment?.data.deleted?.reason).toBe("Wrong casualty");
  });

  it("still shows an evacuation whose assessment has not arrived", () => {
    expect(only([handover()])).toMatchObject({ assessment: null, stage: "IN_TRANSIT", triage: null });
  });

  it("lists a casualty who was only registered separately", () => {
    const registered = event(
      "casualty.registered",
      { tempId: "TEMP-ABC234", fullName: null, rank: "Naik", unit: "Alpha", registeredBy: "MED-00001" },
      { episodeId: null },
    );
    const { evacuations, registeredOnly } = buildRecords([registered], []);
    expect(evacuations).toEqual([]);
    expect(registeredOnly[0]).toMatchObject({ name: null, displayId: "TEMP-ABC234", rank: "Naik", unit: "Alpha" });
    expect(only([registered, assessment()]).casualty).toMatchObject({ displayId: "TEMP-ABC234", unit: "Alpha" });
  });

  it("identifies a soldier only by the directory ID, never by name or PAT number", () => {
    const soldier = {
      id: "22222222-2222-4222-8222-222222222222",
      displayId: "PAT-00007",
      category: "SOLDIER",
      fullName: "Vikram Singh",
      rank: "Sepoy",
      unit: "Alpha",
    } as SoldierRecord;
    const matched = buildRecords([assessment()], [soldier]).evacuations[0];
    expect(matched.casualty).toMatchObject({ name: "Vikram Singh", displayId: "PAT-00007", unit: "Alpha" });

    const sameNumber = assessment({ patientLabel: "Someone Else (PAT-00007)" });
    const other = buildRecords([{ ...sameNumber, casualtyId: randomUUID() }], [soldier]).evacuations[0];
    expect(other.casualty.person).toBeNull();
    expect(other.casualty.name).toBe("Someone Else");
  });
});

describe("reading forms", () => {
  it("never invents a value for what is missing or malformed", () => {
    for (const payload of [null, {}, { incident: [], vitals: "x", march: { checked: "M" } }]) {
      expect(readAssessment(payload)).toMatchObject({
        conscious: null, occurredAt: null, injuryCount: null, status: null, march: [], bp: "", temperature: "", deleted: null,
      });
      expect(readInterventions(payload)).toMatchObject({ bleedingControl: null, triage: null, tourniquetTimes: [], medications: [] });
      expect(readEvacuation(payload)).toMatchObject({ procedure: "", condition: null, assistedByMo: null, mode: "" });
      expect(readHandover(payload)).toMatchObject({ place: "", nextAction: "", officer: { fullName: "" } });
    }
  });

  it("shows temperature in the unit the medic used, and reads earlier app versions", () => {
    expect(readAssessment({ vitals: { tempC: 36.8, tempF: 98.2, tempUnit: "C" } }).temperature).toBe("36.8 °C (98.2 °F)");
    expect(readAssessment({ vitals: { tempC: 36.8, tempF: 98.2, tempUnit: "F" } }).temperature).toBe("98.2 °F (36.8 °C)");
    const old = readInterventions({
      interventions: {
        bleedingMethods: ["Tourniquet"],
        tourniquetTime: "07:20",
        medications: [{ name: "Paracetamol", dose: "1 g", time: "07:38" }],
      },
    });
    expect(old.tourniquetTimes).toEqual(["07:20"]);
    expect(old.medications[0].times).toEqual(["07:38"]);
    expect(readHandover({ nextAction: "FROM_A_NEWER_APP" }).nextAction).toBe("FROM_A_NEWER_APP");
  });
});

describe.skipIf(onPostgres)("without PostgreSQL", () => {
  afterEach(() => setSyncStoreForTesting(undefined));
  it("reports sync as unavailable", async () => {
    setSyncStoreForTesting(null);
    expect(await getRecordsOverview()).toBeNull();
    expect(await getCasualtyRecord(randomUUID())).toBeNull();
  });
});

describe.runIf(onPostgres)("from the database", () => {
  let store: SyncStore;
  beforeEach(async () => {
    setRepositoryForTesting(await openTestRepository());
    store = SyncStore.connect(testDatabaseUrls().app);
    setSyncStoreForTesting(store);
  });
  afterEach(() => {
    setRepositoryForTesting(null);
    setSyncStoreForTesting(undefined);
    closeTestRepository();
  });

  const send = (events: StoredEvent[]) =>
    store.appendEvents(
      events.map((e): SyncEvent => ({ ...e, signature: randomBytes(64).toString("base64url") })),
      TABLET,
    );

  it("shows a soldier's evacuation, its entries and what a tablet still owes", async () => {
    const soldier = await registerSoldier(
      {
        fullName: "Vikram Singh", serviceNumber: "DEMO-P-1", rank: "Sepoy", unit: "Alpha", status: "ACTIVE",
        sex: "MALE", bloodGroup: "B", rhFactor: "POSITIVE",
      } as Parameters<typeof registerSoldier>[0],
      actor,
    );
    if (!soldier.ok) throw new Error(JSON.stringify(soldier));
    const casualtyId = soldier.value.person.id;
    await store.registerDevice({ deviceId: TABLET, publicKey: randomBytes(32), unit: "Alpha", label: "Tab", userId: "MED-00001" });
    expect((await getRecordsOverview())?.tablets[0]).toMatchObject({ received: 0, missing: 0, lastReceivedAt: null });

    const first = { ...assessment(), casualtyId };
    const fixed = { ...assessment({ additionalInfo: "fixed" }), casualtyId, supersedes: [first.eventId] };
    const lost = interventions("YELLOW"); // numbered 3 by the tablet, never arrives
    const last = { ...handover(), casualtyId };
    await send([first, fixed, last]);

    const overview = await getRecordsOverview();
    expect(overview?.entries).toBe(3);
    expect(overview?.evacuations).toHaveLength(1);
    expect(overview?.evacuations[0].casualty.displayId).toBe(soldier.value.person.displayId);
    expect(overview?.tablets[0]).toMatchObject({ received: 3, highestSeq: 4, missing: 1 });

    const view = await getCasualtyRecord((first.episodeId as string).toUpperCase());
    expect(view?.record).toMatchObject({ stage: "IN_TRANSIT", triage: "RED" });
    expect(view?.record?.assessment?.data.additionalInfo).toBe("fixed");
    expect(view?.entries.map(e => [e.form, e.correction, e.replaced])).toEqual([
      ["Casualty assessment", false, true],
      ["Casualty assessment", true, false],
      ["Handover details", false, false],
    ]);

    await send([{ ...lost, casualtyId }]);
    expect((await getRecordsOverview())?.tablets[0].missing).toBe(0);
    expect(await getCasualtyRecord(randomUUID())).toBeNull();
    expect(await getCasualtyRecord("not-an-id")).toBeNull();
  });
});
