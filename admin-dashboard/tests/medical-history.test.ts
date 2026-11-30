/**
 * Soldier medical history on the dashboard: synced tablet events grouped by
 * evacuation, latest version of each form, values shown as recorded.
 */
import { generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { uuidFromName as tabletUuidFromName } from "../../CasevacMobile/src/services/sync/protocol";
import { issuerKeyFromPkcs8, setIssuerKeyForTesting } from "@/lib/crypto/qr-issuer";
import { setRepositoryForTesting } from "@/lib/data";
import {
  buildMedicalHistory,
  describeInjuryLocation,
  getMedicalHistory,
  uuidFromName,
} from "@/lib/services/medical-history-service";
import { registerSoldier } from "@/lib/services/personnel-service";
import type { StoredEvent, SyncStore } from "@/lib/sync/sync-store";
import { closeTestRepository, openTestRepository } from "./helpers/test-repository";

const PATIENT = "22222222-2222-4222-8222-222222222222";
const EPISODE = "884eafed-d210-881d-bf08-e2d6672108a8";
let seq = 0;

function event(type: string, payload: Record<string, unknown>, extra: Partial<StoredEvent> = {}): StoredEvent {
  seq += 1;
  return {
    serverSeq: seq,
    eventId: `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`,
    casualtyId: PATIENT,
    episodeId: EPISODE,
    type,
    schemaV: 1,
    payload,
    supersedes: [],
    authorId: "MED-00012",
    facility: "RAP",
    deviceId: "33333333-3333-4333-8333-333333333333",
    deviceSeq: seq,
    recordedAt: "2026-11-14T09:30:00.000Z",
    signature: "x",
    receivedAt: "2026-11-14T09:31:00.000Z",
    deviceUnit: "2 Demo Rifles",
    deviceLabel: "Samsung SM-X200",
    ...extra,
  };
}

const assessment = () =>
  event("assessment.recorded", {
    recordedAt: "2026-11-14T08:47:10.775Z",
    conscious: true,
    incident: { mechanisms: ["Gunshot"], status: "YELLOW", injuryCount: null },
    march: { checked: ["M", "C"], additionalInjury: "" },
    vitals: { hr: 118, rr: null, bpSys: 100, bpDia: 60, spo2: 94, tempC: null, tempF: null, rs: "", cvs: "", pa: "", cns: "" },
  });

const interventions = (diagnosis = "GSW left thigh") =>
  event("interventions.recorded", {
    recordedAt: "2026-11-14T08:58:10.776Z",
    interventions: {
      bleedingControl: true,
      bleedingMethods: ["Tourniquet"],
      tourniquetTimes: ["08:50", "09:02"],
      airway: true,
      breathing: null,
      medicationGiven: true,
      medications: [{ name: "Morphine", dose: "10 mg IM", times: ["08:55", "12:55"] }],
    },
    triage: { initialStatus: "YELLOW", category: "RED", provisionalDiagnosis: diagnosis },
    injuryLocations: ["THL-F:610,556", "HD-B"],
    remarks: "",
  });

describe("building the history", () => {
  it("groups an evacuation's forms in order and shows what was recorded", () => {
    const h = buildMedicalHistory([
      event("evacuation.recorded", {
        recordedAt: "2026-11-14T09:10:10.777Z",
        procedure: "EVACUATE_TO_ADS",
        mode: "HELICOPTER",
        condition: "RED",
        conditionNotes: "Stable on O2",
        assistedByMo: true,
        assistedByNa: false,
      }),
      assessment(),
      interventions(),
      event("handover.recorded", {
        recordedAt: "2026-11-14T09:01:10.777Z",
        place: "ADS",
        officer: { fullName: "Meera Iyer", rank: "Maj", displayId: "MED-00045", designation: "RMO" },
        nextAction: "EVACUATE_HIGHER",
      }),
    ]);
    expect(h.episodes).toHaveLength(1);
    const e = h.episodes[0];
    expect(e).toMatchObject({ triage: "RED", diagnosis: "GSW left thigh", facilities: ["RAP"], startedAt: "2026-11-14T08:47:10.775Z" });
    expect(e.forms.map(f => f.title)).toEqual(["Initial assessment", "Interventions & triage", "Handover", "Prepare evacuation"]);

    const facts = (i: number) => Object.fromEntries(e.forms[i].facts.map(f => [f.label, f.value]));
    expect(facts(0)).toMatchObject({
      Conscious: "Yes",
      "Mechanism of injury": "Gunshot",
      "MARCH findings": "Massive haemorrhage, Circulation",
      "Heart rate": "118 /min",
      "Blood pressure": "100/60 mmHg",
      "Respiratory rate": null, // not recorded stays not recorded
      "Number of injuries": null,
    });
    expect(facts(1)).toMatchObject({
      "Triage category": "RED",
      "Injury locations": "Left thigh (front); Head (back)",
      "Bleeding control": "Tourniquet · tourniquet 08:50, 09:02",
      Medication: "Morphine 10 mg IM at 08:55, 12:55",
      Breathing: null,
    });
    expect(facts(2)).toMatchObject({
      "Handed over at": "Advanced Dressing Station (ADS)",
      "Handed over to": "Maj Meera Iyer (MED-00045) · RMO",
      "Next action": "Evacuate to next higher facility",
    });
    expect(facts(3)).toMatchObject({ Procedure: "Evacuate to ADS", Mode: "Helicopter (air)", "Assisted by": "Medical officer" });
    expect(e.forms[0]).toMatchObject({ recordedBy: "MED-00012", facility: "RAP", device: "Samsung SM-X200" });
  });

  it("shows only the latest version of a form edited on the tablet", () => {
    const first = interventions("Suspected fracture");
    const second = interventions("GSW left thigh");
    second.supersedes = [first.eventId];
    const h = buildMedicalHistory([assessment(), first, second]);
    const forms = h.episodes[0].forms;
    expect(forms.filter(f => f.type === "interventions.recorded")).toHaveLength(1);
    expect(h.episodes[0].diagnosis).toBe("GSW left thigh");
    expect(forms.find(f => f.type === "interventions.recorded")?.edits).toBe(1);
  });

  it("leaves NFC card taps out of the medical history (they are a log, not records)", () => {
    const tap = event("card.written", { cardUid: "04512A926B1C80", handover: true });
    const read = event("card.read", { cardUid: "04512A926B1C80" }, { episodeId: null });
    const h = buildMedicalHistory([assessment(), tap, read]);
    expect(h.episodes[0].forms.map(f => f.type)).toEqual(["assessment.recorded"]);
    expect(h.other).toEqual([]);
  });

  it("keeps evacuations apart, newest first, and records without an evacuation separately", () => {
    const older = assessment();
    const newer = event("assessment.recorded", { recordedAt: "2026-11-20T10:00:00.000Z", conscious: false }, {
      episodeId: "99999999-9999-4999-8999-999999999999",
    });
    const field = event("casualty.registered", { tempId: "TEMP-0001", fullName: "Unknown", recordedAt: "2026-11-20T09:55:00.000Z" }, { episodeId: null });
    const h = buildMedicalHistory([older, newer, field]);
    expect(h.episodes.map(e => e.startedAt)).toEqual(["2026-11-20T10:00:00.000Z", "2026-11-14T08:47:10.775Z"]);
    expect(h.other.map(f => f.title)).toEqual(["Casualty registered in the field"]);
  });

  it("names body locations and leaves unknown codes as recorded", () => {
    expect(describeInjuryLocation("THR-F:390,556")).toBe("Right thigh (front)");
    expect(describeInjuryLocation("NK-B")).toBe("Neck (back)");
    expect(describeInjuryLocation("ZZQ-F")).toBe("ZZQ-F");
  });
});

describe("loading a soldier's history", () => {
  beforeEach(async () => {
    setRepositoryForTesting(await openTestRepository());
    const der = generateKeyPairSync("ed25519").privateKey.export({ format: "der", type: "pkcs8" }).toString("base64url");
    const key = issuerKeyFromPkcs8("test-issuer", der);
    if (!key.ok) throw new Error(key.message);
    setIssuerKeyForTesting(key.key);
  });
  afterEach(() => {
    setRepositoryForTesting(null);
    setIssuerKeyForTesting(undefined);
    closeTestRepository();
  });

  it("finds records filed under the soldier's ID or the tablet's ID for their display ID", async () => {
    const r = await registerSoldier(
      { fullName: "History Test", serviceNumber: "demo-555", rank: "Sepoy", unit: "2 Demo Rifles", bloodGroup: "O", rhFactor: "NEGATIVE" },
      { id: "ADM-TEST-01", name: "Test" },
    );
    if (!r.ok) throw new Error(r.message);
    const asked: string[][] = [];
    const store = {
      listEventsForCasualties: async (ids: string[]) => {
        asked.push(ids);
        return [assessment()];
      },
    } as unknown as SyncStore;
    const h = await getMedicalHistory(r.value.person.id, store);
    expect(h.available).toBe(true);
    expect(h.episodes).toHaveLength(1);
    expect(asked[0]).toEqual([r.value.person.id, tabletUuidFromName("casualty", "PAT-00001")]);
  });

  it("says why when sync is not available", async () => {
    const h = await getMedicalHistory("x", null);
    expect(h.available).toBe(false);
    expect(h.reason).toContain("PostgreSQL");
  });

  it("derives the same casualty ID as the tablet", () => {
    expect(uuidFromName("casualty", "PAT-00042")).toBe(tabletUuidFromName("casualty", "PAT-00042"));
    expect(uuidFromName("episode", "ASM-MWYL9Y0N-7I50")).toBe(tabletUuidFromName("episode", "ASM-MWYL9Y0N-7I50"));
  });
});
