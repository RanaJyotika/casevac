/**
 * Phase 5: NFC card activity log, alerts and the evacuation flow, built from
 * desk card records and tablet events as sync delivers them.
 */
import { describe, expect, it } from "vitest";
import type { NfcCard, PersonRecord } from "@/lib/domain/types";
import { buildCardLog, cardAlerts, filterCardLog, readCardTap } from "@/lib/services/card-activity-service";
import { buildEvacuationFlow } from "@/lib/services/evacuation-flow-service";
import type { StoredEvent } from "@/lib/sync/sync-store";

const PATIENT = "22222222-2222-4222-8222-222222222222";
const RAP_TABLET = "33333333-3333-4333-8333-333333333333";
const ADS_TABLET = "44444444-4444-4444-8444-444444444444";
const UID = "04512A926B1C80";

const person = { id: PATIENT, displayId: "PAT-00042", fullName: "Test Soldier" } as unknown as PersonRecord;

function card(over: Partial<NfcCard> = {}): NfcCard {
  return {
    id: "c1",
    uid: UID,
    personId: PATIENT,
    credentialId: "11111111-1111-4111-8111-111111111111",
    credentialVersion: 1,
    keyVersion: 1,
    status: "ACTIVE",
    preparedAt: "2026-11-14T08:00:00.000Z",
    preparedBy: "ADMIN-1",
    issuedAt: "2026-11-14T08:01:00.000Z",
    issuedBy: "ADMIN-1",
    revokedAt: null,
    revokedBy: null,
    revocationReason: null,
    replacedByCardId: null,
    ...over,
  };
}

let seq = 0;
function event(type: string, payload: Record<string, unknown>, over: Partial<StoredEvent> = {}): StoredEvent {
  seq += 1;
  return {
    serverSeq: seq,
    eventId: `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`,
    casualtyId: PATIENT,
    episodeId: null,
    type,
    schemaV: 1,
    payload,
    supersedes: [],
    authorId: "MED-00012",
    facility: "RAP",
    deviceId: RAP_TABLET,
    deviceSeq: seq,
    recordedAt: "2026-11-14T09:00:00.000Z",
    signature: "x",
    receivedAt: "2026-11-14T14:00:00.000Z",
    deviceUnit: "RAP",
    deviceLabel: null,
    receivedVia: RAP_TABLET,
    viaUnit: "RAP",
    viaLabel: null,
    ...over,
  };
}

const tap = (type: "card.read" | "card.written", p: Record<string, unknown>, over: Partial<StoredEvent> = {}) =>
  event(
    type,
    {
      id: `tap-${seq + 1}`,
      at: "2026-11-14T10:00:00.000Z",
      outcome: "OK",
      cardUid: UID,
      patientId: PATIENT,
      identity: "VERIFIED",
      withdrawn: false,
      patientKeys: [PATIENT, "PAT-00042"],
      handover: false,
      writtenEventIds: [],
      imported: 0,
      envelopes: 1,
      recordsUsed: 3,
      freeRecords: 53,
      problems: { unreadable: 0, unknownKey: 0, badSignature: 0, outOfOrder: 0 },
      medicId: "MED-00012",
      demo: false,
      ...p,
    },
    over,
  );

describe("card activity log", () => {
  it("lists desk issue and tablet taps, newest first, linked to the soldier", () => {
    const write = tap("card.written", { handover: true, writtenEventIds: ["a", "b"], at: "2026-11-14T11:00:00.000Z" });
    const read = tap(
      "card.read",
      { imported: 2, at: "2026-11-14T13:00:00.000Z", medicId: "MED-00031" },
      { facility: "ADS", deviceId: ADS_TABLET, deviceUnit: "ADS", authorId: "MED-00031" },
    );
    const rows = buildCardLog({ cards: [card()], events: [write, read], people: [person] });
    expect(rows.map(r => [r.action, r.by, r.facility])).toEqual([
      ["READ", "MED-00031", "ADS"],
      ["WRITE", "MED-00012", "RAP"],
      ["ISSUED", "ADMIN-1", null],
    ]);
    expect(rows[1]).toMatchObject({ handover: true, written: 2, person: { displayId: "PAT-00042" }, alerts: [] });
    expect(rows[0]).toMatchObject({ imported: 2, device: "ADS tablet" });
  });

  it("finds rows by card UID (with colons), soldier, or medic; filters alerts only", () => {
    const ok = tap("card.read", {});
    const bad = tap("card.read", { identity: "INVALID_SIGNATURE", medicId: "MED-00099" });
    const rows = buildCardLog({ cards: [card()], events: [ok, bad], people: [person] });
    expect(filterCardLog(rows, { q: "04:51:2a" })).toHaveLength(3);
    expect(filterCardLog(rows, { q: "test sold" })).toHaveLength(3);
    expect(filterCardLog(rows, { q: "MED-00099" })).toHaveLength(1);
    expect(filterCardLog(rows, { alertsOnly: true }).map(r => r.by)).toEqual(["MED-00099"]);
    expect(filterCardLog(rows, { action: "ISSUED" })).toHaveLength(1);
  });

  it("logs a failed tap with what stopped it", () => {
    const failed = tap("card.read", { outcome: "TAG_LOST", identity: null, patientId: null, patientKeys: [] });
    const [row] = buildCardLog({ cards: [card()], events: [failed], people: [person] }).filter(r => r.action === "READ");
    expect(row.outcome).toBe("TAG_LOST");
    // The UID still links the tap to the card's soldier.
    expect(row.person?.displayId).toBe("PAT-00042");
  });
});

describe("card alerts", () => {
  const alertsFor = (p: Record<string, unknown>, cards: NfcCard[] = [card()]) =>
    cardAlerts(readCardTap(tap("card.read", p)), cards).map(a => a.code);

  it("a card used after the desk withdrew it — even if the tablet did not know yet", () => {
    const revoked = card({ status: "REVOKED", revokedAt: "2026-11-14T09:30:00.000Z", revokedBy: "ADMIN-1" });
    expect(alertsFor({}, [revoked])).toEqual(["WITHDRAWN_CARD_USED"]);
    expect(alertsFor({ withdrawn: true })).toEqual(["WITHDRAWN_CARD_USED"]);
    // Used before it was revoked: no alert.
    expect(alertsFor({ at: "2026-11-14T09:00:00.000Z" }, [revoked])).toEqual([]);
  });

  it("failed signatures, tampering and a card this dashboard never issued", () => {
    expect(alertsFor({ identity: "INVALID_SIGNATURE" })).toEqual(["BAD_SIGNATURE"]);
    expect(alertsFor({ problems: { badSignature: 1 } })).toEqual(["BAD_SIGNATURE"]);
    expect(alertsFor({}, [])).toEqual(["UNKNOWN_CARD"]);
    expect(alertsFor({ demo: true }, [])).toEqual([]); // demo cards are never issued here
  });

  it("entries out of order, unreadable, other unit keys, wrong keys, failed identity, nearly full", () => {
    expect(alertsFor({ problems: { outOfOrder: 1, unreadable: 2, unknownKey: 1 } })).toEqual([
      "OUT_OF_ORDER",
      "UNREADABLE_ENTRIES",
      "FOREIGN_ENTRIES",
    ]);
    expect(alertsFor({ outcome: "WRONG_KEYS", identity: null })).toEqual(["OTHER_UNIT_CARD"]);
    expect(alertsFor({ identity: "CREDENTIAL_REVOKED" })).toEqual(["IDENTITY_FAILED"]);
    expect(cardAlerts(readCardTap(tap("card.written", { freeRecords: 5 })), [card()]).map(a => a.code)).toEqual([
      "CARD_NEARLY_FULL",
    ]);
  });
});

describe("evacuation flow", () => {
  it("issue → RAP → ADS, showing which records went on the card and how they reached the server", () => {
    const assessment = event("assessment.recorded", { recordedAt: "2026-11-14T09:10:00.000Z" });
    const handover = event("handover.recorded", { recordedAt: "2026-11-14T10:50:00.000Z" });
    // A handover record that reached the server only through the ADS tablet (read from the card).
    const relayedHandover = { ...handover, receivedVia: ADS_TABLET, viaUnit: "ADS", viaLabel: null };
    const write = tap("card.written", {
      handover: true,
      at: "2026-11-14T11:00:00.000Z",
      writtenEventIds: [assessment.eventId, handover.eventId],
    });
    const read = tap(
      "card.read",
      { at: "2026-11-14T13:00:00.000Z", imported: 2, medicId: "MED-00031" },
      { facility: "ADS", deviceId: ADS_TABLET, deviceUnit: "ADS", authorId: "MED-00031" },
    );
    const adsAssessment = event(
      "assessment.recorded",
      { recordedAt: "2026-11-14T13:20:00.000Z" },
      { facility: "ADS", deviceId: ADS_TABLET, deviceUnit: "ADS", receivedVia: ADS_TABLET, authorId: "MED-00031" },
    );

    const stops = buildEvacuationFlow({
      cards: [card()],
      events: [assessment, relayedHandover, write, read, adsAssessment],
    });
    expect(stops.map(s => s.place)).toEqual(["DESK", "RAP", "ADS"]);
    const [rapAssessment, rapHandover, rapWrite] = stops[1].items;
    expect(rapAssessment).toMatchObject({ kind: "FORM", title: "Initial assessment", travel: ["ON_CARD", "SYNCED"] });
    expect(rapHandover.travel).toEqual(["ON_CARD", "RELAYED"]);
    expect(rapHandover.detail).toContain("ADS tablet");
    expect(rapWrite).toMatchObject({ kind: "CARD_WRITE", title: "Written to card at handover" });
    expect(stops[2].items.map(i => i.kind)).toEqual(["CARD_READ", "FORM"]);
    expect(stops[2].items[1].travel).toEqual(["SYNCED"]);
  });

  it("shows each form once (its latest version); a later version still counts as on the card", () => {
    const v1 = event("assessment.recorded", { recordedAt: "2026-11-14T09:10:00.000Z" });
    const write = tap("card.written", { writtenEventIds: [v1.eventId], at: "2026-11-14T09:20:00.000Z" });
    const v2 = event("assessment.recorded", { recordedAt: "2026-11-14T09:10:00.000Z" }, { supersedes: [v1.eventId] });
    const stops = buildEvacuationFlow({ cards: [], events: [v1, write, v2] });
    const forms = stops.flatMap(s => s.items).filter(i => i.kind === "FORM");
    expect(forms).toHaveLength(1);
    expect(forms[0].key).toBe(v2.eventId);
    expect(forms[0].travel).toContain("ON_CARD");
  });

  it("a withdrawn card appears back at the desk", () => {
    const stops = buildEvacuationFlow({
      cards: [card({ status: "REPLACED", revokedAt: "2026-11-15T08:00:00.000Z", revokedBy: "ADMIN-1", revocationReason: "Lost" })],
      events: [event("assessment.recorded", { recordedAt: "2026-11-14T09:10:00.000Z" })],
    });
    expect(stops.map(s => s.place)).toEqual(["DESK", "RAP", "DESK"]);
    expect(stops[2].items[0]).toMatchObject({ kind: "CARD_WITHDRAWN", detail: "Lost" });
  });
});
