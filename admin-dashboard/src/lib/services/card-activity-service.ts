/**
 * NFC card activity log and alerts (roadmap Phase 5.1, 5.3).
 *
 * One row per thing that happened to a patient card:
 *   - issued / withdrawn at the issuing desk (nfc_card table), and
 *   - every tap on a medic tablet — read or write, worked or failed — as the
 *     tablet logged it and sync delivered it (card.read / card.written
 *     events, CasevacMobile src/services/card/cardActivity.ts).
 *
 * Alerts are worked out here from those facts plus what only the dashboard
 * knows (which cards it issued, which it withdrew and when). Nothing here
 * changes a card or a record.
 */
import { getRepository } from "@/lib/data";
import type { NfcCard, PersonRecord } from "@/lib/domain/types";
import { formatUid } from "@/lib/services/card-service";
import type { Facility } from "@/lib/sync/protocol";
import { getSyncStore } from "@/lib/sync/sync-service";
import type { StoredEvent, SyncStore } from "@/lib/sync/sync-store";

export type CardLogAction = "ISSUED" | "WITHDRAWN" | "READ" | "WRITE";

export type CardAlertCode =
  | "WITHDRAWN_CARD_USED"
  | "BAD_SIGNATURE"
  | "UNKNOWN_CARD"
  | "OUT_OF_ORDER"
  | "UNREADABLE_ENTRIES"
  | "FOREIGN_ENTRIES"
  | "OTHER_UNIT_CARD"
  | "IDENTITY_FAILED"
  | "CARD_NEARLY_FULL";

export interface CardAlert {
  code: CardAlertCode;
  tone: "danger" | "warn";
  title: string;
  detail: string;
}

export interface CardLogPerson {
  id: string;
  displayId: string;
  fullName: string;
}

export interface CardLogRow {
  key: string;
  /** When it happened (on the tablet's clock for taps). */
  at: string;
  /** When the dashboard received it (taps only). */
  receivedAt: string | null;
  action: CardLogAction;
  /** Write at handover (vs "save so far" mid-way). */
  handover: boolean;
  cardUid: string;
  /** Simulated demo card (tablet without NFC). */
  demo: boolean;
  /** "OK", or what stopped the tap (tablet error code). */
  outcome: string;
  /** Identity check on the tablet: VERIFIED or the failure. */
  identity: string | null;
  written: number;
  imported: number;
  envelopes: number | null;
  recordsUsed: number | null;
  freeRecords: number | null;
  /** Medic (taps) or admin (desk). */
  by: string;
  facility: Facility | null;
  /** Tablet label / unit. */
  device: string | null;
  person: CardLogPerson | null;
  /** Desk rows: why the card was withdrawn. */
  note: string | null;
  alerts: CardAlert[];
}

/** Records a card's log holds at most (NFC_CARD_FORMAT.md §2). */
export const CARD_RECORDS = 56;
const NEARLY_FULL = 8;

/* ------------------------------ Payload reading ------------------------------ */

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** A tap as the tablet logged it; defensive (tablet data). */
export interface CardTap {
  eventId: string;
  at: string;
  action: "READ" | "WRITE";
  outcome: string;
  cardUid: string;
  patientId: string | null;
  patientKeys: string[];
  identity: string | null;
  withdrawn: boolean;
  handover: boolean;
  assessmentId: string | null;
  writtenEventIds: string[];
  imported: number;
  envelopes: number | null;
  recordsUsed: number | null;
  freeRecords: number | null;
  problems: { unreadable: number; unknownKey: number; badSignature: number; outOfOrder: number };
  medicId: string;
  demo: boolean;
}

export function readCardTap(e: StoredEvent): CardTap {
  const p = obj(e.payload);
  const problems = obj(p.problems);
  return {
    eventId: e.eventId,
    at: str(p.at) ?? e.recordedAt,
    action: e.type === "card.written" ? "WRITE" : "READ",
    outcome: str(p.outcome) ?? "OK",
    cardUid: (str(p.cardUid) ?? "").toUpperCase(),
    patientId: str(p.patientId)?.toLowerCase() ?? null,
    patientKeys: strings(p.patientKeys),
    identity: str(p.identity),
    withdrawn: p.withdrawn === true,
    handover: p.handover === true,
    assessmentId: str(p.assessmentId),
    writtenEventIds: strings(p.writtenEventIds),
    imported: num(p.imported) ?? 0,
    envelopes: num(p.envelopes),
    recordsUsed: num(p.recordsUsed),
    freeRecords: num(p.freeRecords),
    problems: {
      unreadable: num(problems.unreadable) ?? 0,
      unknownKey: num(problems.unknownKey) ?? 0,
      badSignature: num(problems.badSignature) ?? 0,
      outOfOrder: num(problems.outOfOrder) ?? 0,
    },
    medicId: str(p.medicId) ?? e.authorId,
    demo: p.demo === true,
  };
}

/* ---------------------------------- Alerts ---------------------------------- */

/** A card the desk withdrew (revoked / replaced) before `at`, with no active card on the same UID. */
function withdrawnBefore(uid: string, at: string, cards: readonly NfcCard[]): NfcCard | null {
  const same = cards.filter(c => c.uid === uid);
  if (same.some(c => c.status === "ACTIVE")) return null;
  return (
    same.find(c => (c.status === "REVOKED" || c.status === "REPLACED") && c.revokedAt !== null && c.revokedAt <= at) ??
    null
  );
}

export function cardAlerts(tap: CardTap, cards: readonly NfcCard[]): CardAlert[] {
  const out: CardAlert[] = [];
  const issued = tap.cardUid ? cards.some(c => c.uid === tap.cardUid) : false;
  const withdrawn = tap.cardUid ? withdrawnBefore(tap.cardUid, tap.at, cards) : null;
  if (tap.withdrawn || withdrawn) {
    out.push({
      code: "WITHDRAWN_CARD_USED",
      tone: "danger",
      title: "Withdrawn card used",
      detail: withdrawn
        ? `Card ${formatUid(tap.cardUid)} was ${withdrawn.status === "REPLACED" ? "replaced" : "revoked"} on the dashboard before this tap.`
        : "The tablet reports this card as withdrawn on the dashboard.",
    });
  }
  if (tap.identity === "INVALID_SIGNATURE" || tap.problems.badSignature > 0) {
    out.push({
      code: "BAD_SIGNATURE",
      tone: "danger",
      title: "Failed signature",
      detail:
        tap.identity === "INVALID_SIGNATURE"
          ? "The identity on the card is not signed by this dashboard — possible tampering."
          : `${tap.problems.badSignature} record(s) on the card are not signed by the tablet that claims to have written them.`,
    });
  }
  if (!tap.demo && tap.cardUid && !issued && tap.outcome !== "WRONG_KEYS") {
    out.push({
      code: "UNKNOWN_CARD",
      tone: "danger",
      title: "Card not issued here",
      detail: `No card ${formatUid(tap.cardUid)} was ever written at this dashboard's issuing desk.`,
    });
  }
  if (tap.problems.outOfOrder > 0) {
    out.push({
      code: "OUT_OF_ORDER",
      tone: "warn",
      title: "Entries out of order",
      detail: `${tap.problems.outOfOrder} record(s) on the card do not follow the write order — a write may be missing.`,
    });
  }
  if (tap.problems.unreadable > 0) {
    out.push({
      code: "UNREADABLE_ENTRIES",
      tone: "warn",
      title: "Unreadable entries",
      detail: `${tap.problems.unreadable} record(s) could not be read. Usually a write cut off when the card was pulled away (it is written again on the next tap).`,
    });
  }
  if (tap.problems.unknownKey > 0) {
    out.push({
      code: "FOREIGN_ENTRIES",
      tone: "warn",
      title: "Entries with another unit key",
      detail: `${tap.problems.unknownKey} record(s) are sealed with a unit key this tablet does not hold.`,
    });
  }
  if (tap.outcome === "WRONG_KEYS") {
    out.push({
      code: "OTHER_UNIT_CARD",
      tone: "warn",
      title: "Card could not be opened",
      detail: "The tablet's card keys did not open this card: another unit's card, or the tablet's keys are out of date.",
    });
  }
  if (tap.identity && tap.identity !== "VERIFIED" && tap.identity !== "INVALID_SIGNATURE") {
    out.push({
      code: "IDENTITY_FAILED",
      tone: "warn",
      title: "Identity check failed",
      detail: `The tablet could not verify the card's identity (${tap.identity}).`,
    });
  }
  if (tap.action === "WRITE" && tap.outcome === "OK" && tap.freeRecords !== null && tap.freeRecords <= NEARLY_FULL) {
    out.push({
      code: "CARD_NEARLY_FULL",
      tone: "warn",
      title: "Card nearly full",
      detail: `Only ${tap.freeRecords} of ${CARD_RECORDS} card records are free. Plan a replacement card.`,
    });
  }
  return out;
}

/* ---------------------------------- Building ---------------------------------- */

const deviceName = (e: StoredEvent) => e.deviceLabel ?? (e.deviceUnit ? `${e.deviceUnit} tablet` : null);

function personOf(
  tap: CardTap,
  cards: readonly NfcCard[],
  people: ReadonlyMap<string, PersonRecord>,
  byDisplayId: ReadonlyMap<string, PersonRecord>,
): CardLogPerson | null {
  const p =
    (tap.patientId ? people.get(tap.patientId) : undefined) ??
    (() => {
      const card = cards.find(c => c.uid === tap.cardUid);
      return card ? people.get(card.personId) : undefined;
    })() ??
    tap.patientKeys.map(k => people.get(k.toLowerCase()) ?? byDisplayId.get(k.toUpperCase())).find(Boolean);
  return p ? { id: p.id, displayId: p.displayId, fullName: p.fullName } : null;
}

/** Every row of the log, newest first. */
export function buildCardLog(input: {
  cards: readonly NfcCard[];
  events: readonly StoredEvent[];
  people: readonly PersonRecord[];
}): CardLogRow[] {
  const people = new Map(input.people.map(p => [p.id.toLowerCase(), p]));
  const byDisplayId = new Map(input.people.map(p => [p.displayId.toUpperCase(), p]));
  const rows: CardLogRow[] = [];

  for (const c of input.cards) {
    const p = people.get(c.personId.toLowerCase());
    const person = p ? { id: p.id, displayId: p.displayId, fullName: p.fullName } : null;
    const desk = {
      handover: false,
      cardUid: c.uid,
      demo: false,
      identity: null,
      written: 0,
      imported: 0,
      envelopes: null,
      recordsUsed: null,
      freeRecords: null,
      facility: null,
      device: "Issuing desk",
      person,
      receivedAt: null,
      alerts: [],
    };
    if (c.issuedAt) {
      rows.push({ ...desk, key: `issued:${c.id}`, at: c.issuedAt, action: "ISSUED", outcome: "OK", by: c.issuedBy ?? "", note: null });
    }
    if ((c.status === "REVOKED" || c.status === "REPLACED") && c.revokedAt) {
      rows.push({
        ...desk,
        key: `withdrawn:${c.id}`,
        at: c.revokedAt,
        action: "WITHDRAWN",
        outcome: c.status,
        by: c.revokedBy ?? "",
        note: c.revocationReason,
      });
    }
  }

  for (const e of input.events) {
    if (e.type !== "card.read" && e.type !== "card.written") continue;
    const tap = readCardTap(e);
    rows.push({
      key: `tap:${e.eventId}`,
      at: tap.at,
      receivedAt: e.receivedAt,
      action: tap.action,
      handover: tap.handover,
      cardUid: tap.cardUid,
      demo: tap.demo,
      outcome: tap.outcome,
      identity: tap.identity,
      written: tap.writtenEventIds.length,
      imported: tap.imported,
      envelopes: tap.envelopes,
      recordsUsed: tap.recordsUsed,
      freeRecords: tap.freeRecords,
      by: tap.medicId,
      facility: e.facility,
      device: deviceName(e),
      person: personOf(tap, input.cards, people, byDisplayId),
      note: null,
      alerts: cardAlerts(tap, input.cards),
    });
  }
  return rows.sort((a, b) => b.at.localeCompare(a.at) || a.key.localeCompare(b.key));
}

/* ---------------------------------- Loading ---------------------------------- */

export interface CardLogFilters {
  /** Card UID (with or without colons), soldier name / ID, or medic ID. */
  q?: string;
  action?: CardLogAction | "";
  facility?: Facility | "";
  alertsOnly?: boolean;
}

export interface CardLogView {
  /** False when sync is not available (demo data source): desk rows only. */
  tapsAvailable: boolean;
  rows: CardLogRow[];
  /** Rows with an alert, newest first (ignores filters). */
  alerts: CardLogRow[];
  totals: { cards: number; taps: number; alerts: number; dangerAlerts: number };
}

export function filterCardLog(rows: readonly CardLogRow[], f: CardLogFilters): CardLogRow[] {
  const q = (f.q ?? "").trim().toUpperCase();
  const qUid = q.replace(/[^0-9A-F]/g, "");
  return rows.filter(r => {
    if (f.action && r.action !== f.action) return false;
    if (f.facility && r.facility !== f.facility) return false;
    if (f.alertsOnly && r.alerts.length === 0) return false;
    if (!q) return true;
    return (
      (qUid.length >= 4 && r.cardUid.includes(qUid)) ||
      r.by.toUpperCase().includes(q) ||
      (r.person !== null && (r.person.displayId.toUpperCase().includes(q) || r.person.fullName.toUpperCase().includes(q)))
    );
  });
}

export async function getCardLog(filters: CardLogFilters = {}, store: SyncStore | null = getSyncStore()): Promise<CardLogView> {
  const repo = getRepository();
  const [cards, people, events] = await Promise.all([
    repo.listNfcCards(),
    repo.listPersons(),
    store ? store.listCardEvents() : Promise.resolve([] as StoredEvent[]),
  ]);
  const all = buildCardLog({ cards, events, people });
  const alerts = all.filter(r => r.alerts.length > 0);
  return {
    tapsAvailable: store !== null,
    rows: filterCardLog(all, filters),
    alerts,
    totals: {
      cards: new Set(cards.filter(c => c.status === "ACTIVE").map(c => c.uid)).size,
      taps: events.length,
      alerts: alerts.length,
      dangerAlerts: alerts.filter(r => r.alerts.some(a => a.tone === "danger")).length,
    },
  };
}
