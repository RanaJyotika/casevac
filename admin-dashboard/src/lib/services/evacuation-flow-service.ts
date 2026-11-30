/**
 * A soldier's evacuation flow (roadmap Phase 5.2): where they went and what
 * was done at each stop — card issued at the desk, then RAP → ADS → FSC —
 * and how each record travelled:
 *
 *   on card   written to the patient's NFC card (a card.written tap lists it)
 *   synced    pushed to the server by the tablet that recorded it
 *   relayed   pushed by another tablet that read it from the card
 *
 * Built only from what the server holds (nfc_card rows and synced events);
 * a tablet that has not synced yet is simply not in it.
 */
import { getRepository } from "@/lib/data";
import type { NfcCard } from "@/lib/domain/types";
import { cardAlerts, readCardTap, type CardAlert } from "@/lib/services/card-activity-service";
import { formatUid, listCardsForPerson } from "@/lib/services/card-service";
import { formTitle, uuidFromName } from "@/lib/services/medical-history-service";
import type { Facility } from "@/lib/sync/protocol";
import { getSyncStore } from "@/lib/sync/sync-service";
import type { StoredEvent, SyncStore } from "@/lib/sync/sync-store";

export type FlowPlace = "DESK" | Facility;

export const PLACE_LABEL: Record<FlowPlace, string> = {
  DESK: "Issuing desk",
  RAP: "RAP · Regimental Aid Post",
  ADS: "ADS · Advanced Dressing Station",
  FSC: "FSC · Forward Surgical Centre",
};

export type FlowItemKind = "CARD_ISSUED" | "CARD_WITHDRAWN" | "FORM" | "CARD_READ" | "CARD_WRITE";
export type Travel = "ON_CARD" | "SYNCED" | "RELAYED";

export interface FlowItem {
  key: string;
  at: string;
  kind: FlowItemKind;
  title: string;
  /** Medic or admin ID. */
  by: string;
  /** Tablet label, or "Issuing desk". */
  device: string | null;
  /** How a form reached the next team and the server. */
  travel: Travel[];
  /** e.g. "Relayed by ADS tablet", "3 records written". */
  detail: string | null;
  alerts: CardAlert[];
}

export interface FlowStop {
  place: FlowPlace;
  label: string;
  from: string;
  to: string;
  items: FlowItem[];
}

export interface EvacuationFlow {
  available: boolean;
  reason?: string;
  stops: FlowStop[];
  /** Places reached, in order, for the at-a-glance strip. */
  path: FlowPlace[];
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

const deviceName = (unit: string | null | undefined, label: string | null | undefined) =>
  label ?? (unit ? `${unit} tablet` : null);

export function buildEvacuationFlow(input: { cards: readonly NfcCard[]; events: readonly StoredEvent[] }): FlowStop[] {
  const items: (FlowItem & { place: FlowPlace })[] = [];

  for (const c of input.cards) {
    if (c.issuedAt) {
      items.push({
        key: `issued:${c.id}`,
        place: "DESK",
        at: c.issuedAt,
        kind: "CARD_ISSUED",
        title: `NFC card ${formatUid(c.uid)} issued`,
        by: c.issuedBy ?? "",
        device: "Issuing desk",
        travel: [],
        detail: null,
        alerts: [],
      });
    }
    if ((c.status === "REVOKED" || c.status === "REPLACED") && c.revokedAt) {
      items.push({
        key: `withdrawn:${c.id}`,
        place: "DESK",
        at: c.revokedAt,
        kind: "CARD_WITHDRAWN",
        title: `NFC card ${formatUid(c.uid)} ${c.status === "REPLACED" ? "replaced" : "revoked"}`,
        by: c.revokedBy ?? "",
        device: "Issuing desk",
        travel: [],
        detail: c.revocationReason,
        alerts: [],
      });
    }
  }

  // Which events went onto a card (any version of a form counts).
  const onCard = new Set<string>();
  for (const e of input.events) {
    if (e.type === "card.written") readCardTap(e).writtenEventIds.forEach(id => onCard.add(id));
  }
  const superseded = new Set(input.events.flatMap(e => e.supersedes));
  const byId = new Map(input.events.map(e => [e.eventId, e]));
  const everOnCard = (e: StoredEvent, seen = new Set<string>()): boolean => {
    if (onCard.has(e.eventId)) return true;
    if (seen.has(e.eventId)) return false;
    seen.add(e.eventId);
    return e.supersedes.some(id => {
      const prev = byId.get(id);
      return prev ? everOnCard(prev, seen) : onCard.has(id);
    });
  };

  for (const e of input.events) {
    const device = deviceName(e.deviceUnit, e.deviceLabel);
    if (e.type === "card.read" || e.type === "card.written") {
      const tap = readCardTap(e);
      const write = tap.action === "WRITE";
      const failed = tap.outcome !== "OK";
      items.push({
        key: e.eventId,
        place: e.facility,
        at: tap.at,
        kind: write ? "CARD_WRITE" : "CARD_READ",
        title: failed
          ? `Card ${write ? "write" : "read"} failed (${tap.outcome})`
          : write
            ? tap.handover
              ? "Written to card at handover"
              : "Saved to card (so far)"
            : "Card read",
        by: tap.medicId,
        device,
        travel: [],
        detail: failed
          ? null
          : write
            ? `${tap.writtenEventIds.length} record(s) written${tap.demo ? " · demo card" : ""}`
            : `${tap.imported} earlier record(s) taken onto this tablet${tap.demo ? " · demo card" : ""}`,
        alerts: cardAlerts(tap, input.cards),
      });
      continue;
    }
    if (superseded.has(e.eventId)) continue; // latest version of each form only
    const relayed = e.receivedVia !== undefined && e.receivedVia !== e.deviceId;
    const travel: Travel[] = [];
    if (everOnCard(e)) travel.push("ON_CARD");
    travel.push(relayed ? "RELAYED" : "SYNCED");
    items.push({
      key: e.eventId,
      place: e.facility,
      at: str(obj(e.payload).recordedAt) ?? e.recordedAt,
      kind: "FORM",
      title: formTitle(e.type),
      by: e.authorId,
      device,
      travel,
      detail: relayed ? `Reached the server through ${deviceName(e.viaUnit, e.viaLabel) ?? "another tablet"} (read from the card)` : null,
      alerts: [],
    });
  }

  items.sort((a, b) => a.at.localeCompare(b.at) || a.key.localeCompare(b.key));
  const stops: FlowStop[] = [];
  for (const { place, ...item } of items) {
    const last = stops[stops.length - 1];
    if (last && last.place === place) {
      last.items.push(item);
      last.to = item.at;
    } else {
      stops.push({ place, label: PLACE_LABEL[place], from: item.at, to: item.at, items: [item] });
    }
  }
  return stops;
}

export async function getEvacuationFlow(personId: string, store: SyncStore | null = getSyncStore()): Promise<EvacuationFlow> {
  const person = await getRepository().getPerson(personId);
  const cards = person ? await listCardsForPerson(person.id) : [];
  if (!store) {
    const stops = buildEvacuationFlow({ cards, events: [] });
    return {
      available: false,
      reason: "Tablet records need the PostgreSQL backend (CASEVAC_DATA_SOURCE=backend); only the issuing desk is shown.",
      stops,
      path: stops.map(s => s.place),
    };
  }
  const events = person
    ? await store.listEventsForCasualties([person.id.toLowerCase(), uuidFromName("casualty", person.displayId.toUpperCase())])
    : [];
  const stops = buildEvacuationFlow({ cards, events });
  return { available: true, stops, path: stops.map(s => s.place) };
}
