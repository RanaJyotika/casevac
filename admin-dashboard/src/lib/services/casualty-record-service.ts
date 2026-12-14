/**
 * Casualty records synced from tablets, put together for the dashboard.
 *
 * Tablets send one event per saved form; correcting a form sends a new event
 * for it. Here the newest version of each form is taken and the forms of one
 * evacuation (episode) are put side by side. Nothing is stored or changed:
 * every figure comes from the events each time it is shown.
 */
import {
  readAssessment,
  readEvacuation,
  readHandover,
  readInterventions,
  readRegistration,
  type Assessment,
  type Evacuation,
  type Handover,
  type Interventions,
  type Registration,
  type TriageCategory,
} from "../clinical/forms";
import { getRepository } from "../data";
import type { PersonRecord, SoldierRecord } from "../domain/types";
import { UUID, type Facility } from "../sync/protocol";
import { getSyncStore } from "../sync/sync-service";
import type { DeviceSyncStatus, StoredEvent } from "../sync/sync-store";

/* ---------------------------------- Model ---------------------------------- */

export const FORM_LABELS: Record<string, string> = {
  "casualty.registered": "Casualty registration",
  "assessment.recorded": "Casualty assessment",
  "interventions.recorded": "Interventions & triage",
  "handover.recorded": "Handover details",
  "evacuation.recorded": "Prepare evacuation",
};

/** The same stages, decided the same way, as on the tablet (evacuation/status.ts). */
export type Stage = "HANDED_OVER" | "IN_TRANSIT" | "NOT_HANDED_OVER";
export const STAGE_LABELS: Record<Stage, string> = {
  HANDED_OVER: "Handed over",
  IN_TRANSIT: "In transit",
  NOT_HANDED_OVER: "Not handed over",
};

/** The newest version of one saved form. */
export interface SyncedForm<T> {
  data: T;
  recordedAt: string;
  recordedBy: string;
  /** Set when the medic corrected the form after first saving it. */
  editedAt: string | null;
  editedBy: string;
  facility: Facility;
  deviceId: string;
  receivedAt: string;
}

export interface Casualty {
  casualtyId: string;
  /** Null when the casualty has not been identified. */
  name: string | null;
  /** PAT-… for a registered soldier, else the tablet's TEMP-… ID. */
  displayId: string;
  rank: string;
  unit: string;
  /** The soldier on this dashboard, when the casualty was identified as one. */
  person: SoldierRecord | null;
  registration: SyncedForm<Registration> | null;
}

export interface EvacuationRecord {
  /** Episode ID, used in the page address. */
  id: string;
  casualty: Casualty;
  /** Unit confirmed for this evacuation, else the casualty's. */
  unit: string;
  assessment: SyncedForm<Assessment> | null;
  interventions: SyncedForm<Interventions> | null;
  handover: SyncedForm<Handover> | null;
  evacuation: SyncedForm<Evacuation> | null;
  stage: Stage;
  /** Latest triage recorded: evacuation, else interventions, else assessment. */
  triage: TriageCategory | null;
  /** One of the sample records built into the app's demo accounts. */
  sample: boolean;
  startedAt: string;
  lastReceivedAt: string;
  /** What is still open; null once handed over, or when deleted. */
  open: {
    /** The furthest step received, e.g. "Interventions & triage". */
    lastStep: string;
    /** Waiting since the first form, or in transit since the handover details. */
    since: string;
  } | null;
}

export interface TabletStatus extends DeviceSyncStatus {
  /** Events this tablet numbered that never arrived (gaps in 1, 2, 3 …). */
  missing: number;
}

/* ------------------------------ Events → records ------------------------------ */

const text = (v: unknown): string => (typeof v === "string" ? v : "");

const formId = (e: StoredEvent): string => text(e.payload.id) || text(e.payload.tempId) || e.eventId;

/** A tablet's own numbering decides; its clock only between two tablets. */
const isNewer = (a: StoredEvent, b: StoredEvent): boolean =>
  a.deviceId === b.deviceId ? a.deviceSeq > b.deviceSeq : a.recordedAt > b.recordedAt;

/** The newest version of every form, in the order the forms first arrived. */
export function currentEvents(events: readonly StoredEvent[]): StoredEvent[] {
  const newest = new Map<string, StoredEvent>();
  for (const e of events) {
    const key = `${e.casualtyId}|${e.type}|${formId(e)}`;
    const known = newest.get(key);
    if (!known || isNewer(e, known)) newest.set(key, e);
  }
  return [...newest.values()];
}

function synced<T>(e: StoredEvent | undefined, read: (payload: unknown) => T): SyncedForm<T> | null {
  if (!e) return null;
  return {
    data: read(e.payload),
    recordedAt: text(e.payload.recordedAt) || text(e.payload.registeredAt) || e.recordedAt,
    recordedBy: text(e.payload.recordedBy) || text(e.payload.registeredBy) || e.authorId,
    editedAt: text(e.payload.editedAt) || null,
    editedBy: text(e.payload.editedBy),
    facility: e.facility,
    deviceId: e.deviceId,
    receivedAt: e.receivedAt,
  };
}

/** Splits the tablet's "Name (ID)" label; an unidentified casualty has no name. */
function readLabel(label: string): { name: string | null; id: string } {
  const m = /^(.*?)\s*\(([^()]+)\)$/.exec(label.trim());
  const name = (m ? m[1] : label).trim();
  return { name: name && name !== "Unidentified casualty" ? name : null, id: m ? m[2] : "" };
}

function toCasualty(casualtyId: string, forms: readonly StoredEvent[], soldiers: Map<string, SoldierRecord>): Casualty {
  // Only the directory's own ID identifies a soldier. A name or PAT number
  // alone could belong to somebody else.
  const person = soldiers.get(casualtyId) ?? null;
  const registration = synced(forms.findLast(e => e.type === "casualty.registered"), readRegistration);
  const label = readLabel(text(forms.findLast(e => text(e.payload.patientLabel))?.payload.patientLabel));
  const r = registration?.data;
  return {
    casualtyId,
    name: person?.fullName ?? (r?.fullName || label.name),
    displayId: person?.displayId ?? (r?.tempId || label.id || casualtyId.slice(0, 8).toUpperCase()),
    rank: person?.rank ?? r?.rank ?? "",
    unit: person?.unit ?? r?.unit ?? "",
    person,
    registration,
  };
}

export interface BuiltRecords {
  /** Newest first. */
  evacuations: EvacuationRecord[];
  /** Registered on a tablet, with no evacuation recorded (yet). */
  registeredOnly: Casualty[];
}

export function buildRecords(events: readonly StoredEvent[], persons: readonly PersonRecord[]): BuiltRecords {
  const soldiers = new Map(
    persons.filter((p): p is SoldierRecord => p.category === "SOLDIER").map(p => [p.id.toLowerCase(), p]),
  );
  const byCasualty = Map.groupBy(currentEvents(events), e => e.casualtyId);
  const evacuations: EvacuationRecord[] = [];
  const registeredOnly: Casualty[] = [];

  for (const [casualtyId, forms] of byCasualty) {
    const casualty = toCasualty(casualtyId, forms, soldiers);
    const episodes = Map.groupBy(
      forms.filter(e => e.episodeId !== null),
      e => e.episodeId as string,
    );
    if (episodes.size === 0) {
      registeredOnly.push(casualty);
      continue;
    }
    for (const [id, parts] of episodes) {
      // If a form was filled twice for one evacuation, the last one counts (as on the tablet).
      const last = (type: string) =>
        parts.filter(e => e.type === type).reduce<StoredEvent | undefined>((a, b) => (a && isNewer(a, b) ? a : b), undefined);
      const assessment = synced(last("assessment.recorded"), readAssessment);
      const interventions = synced(last("interventions.recorded"), readInterventions);
      const handover = synced(last("handover.recorded"), readHandover);
      const evacuation = synced(last("evacuation.recorded"), readEvacuation);
      const recorded = [assessment, interventions, handover, evacuation].filter(f => f !== null);
      const startedAt = recorded.map(f => f.recordedAt).sort()[0] ?? parts[0].recordedAt;
      const lastStep = handover
        ? "handover.recorded"
        : interventions
          ? "interventions.recorded"
          : assessment
            ? "assessment.recorded"
            : parts[0].type;
      evacuations.push({
        id,
        casualty,
        unit: assessment?.data.patientUnit || casualty.unit,
        assessment,
        interventions,
        handover,
        evacuation,
        stage: evacuation ? "HANDED_OVER" : handover ? "IN_TRANSIT" : "NOT_HANDED_OVER",
        triage: evacuation?.data.condition ?? interventions?.data.triage ?? assessment?.data.status ?? null,
        sample: parts.some(e => /^[A-Z]+-DEMO-/.test(text(e.payload.id))),
        startedAt,
        lastReceivedAt: parts.map(e => e.receivedAt).sort().at(-1) as string,
        open:
          evacuation || assessment?.data.deleted
            ? null
            : { lastStep: FORM_LABELS[lastStep] ?? lastStep, since: handover?.recordedAt ?? startedAt },
      });
    }
  }
  evacuations.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  registeredOnly.sort((a, b) => (b.registration?.recordedAt ?? "").localeCompare(a.registration?.recordedAt ?? ""));
  return { evacuations, registeredOnly };
}

/* ---------------------------------- Pages ---------------------------------- */

/** "Naik Anita Verma (MED-00001)"; just the ID for accounts not registered here. */
export type NameOf = (userId: string) => string;

function namesFrom(persons: readonly PersonRecord[]): NameOf {
  const byId = new Map(persons.map(p => [p.displayId.toUpperCase(), p]));
  return userId => {
    const p = byId.get(userId.trim().toUpperCase());
    return p ? `${[p.rank, p.fullName].filter(Boolean).join(" ")} (${p.displayId})` : userId;
  };
}

/** "google sdk_gphone64 (android 35) · 77BFEEDB" */
export const tabletName = (t: { label: string | null; deviceId: string }): string =>
  `${t.label ?? "Tablet"} · ${t.deviceId.slice(0, 8).toUpperCase()}`;

const toTablet = (d: DeviceSyncStatus): TabletStatus => ({ ...d, missing: Math.max(0, d.highestSeq - d.received) });

export interface RecordsOverview extends BuiltRecords {
  tablets: TabletStatus[];
  /** Saved forms and corrections received from all tablets. */
  entries: number;
  checkedAt: string;
  nameOf: NameOf;
}

/** Null when sync is unavailable (the dashboard runs on the JSON demo file). */
export async function getRecordsOverview(): Promise<RecordsOverview | null> {
  const store = getSyncStore();
  if (!store) return null;
  const [events, devices, persons] = await Promise.all([
    store.listEvents(),
    store.listDeviceSync(),
    getRepository().listPersons(),
  ]);
  return {
    ...buildRecords(events, persons),
    tablets: devices.map(toTablet),
    entries: events.length,
    checkedAt: new Date().toISOString(),
    nameOf: namesFrom(persons),
  };
}

/** One received event, for the "Sync details" table. */
export interface ReceivedEntry {
  eventId: string;
  form: string;
  correction: boolean;
  /** A later correction has replaced it. */
  replaced: boolean;
  authorId: string;
  facility: Facility;
  tablet: string;
  /** Set when another tablet passed it on. */
  via: string | null;
  sentAt: string;
  receivedAt: string;
}

export interface CasualtyRecordView {
  casualty: Casualty;
  /** Null when the casualty was only registered. */
  record: EvacuationRecord | null;
  /** Other evacuations of the same casualty, newest first. */
  others: EvacuationRecord[];
  entries: ReceivedEntry[];
  checkedAt: string;
  nameOf: NameOf;
}

/** A record by evacuation ID, or by casualty ID when only registered. */
export async function getCasualtyRecord(rawId: string): Promise<CasualtyRecordView | null> {
  const id = rawId.toLowerCase();
  const store = getSyncStore();
  if (!store || !UUID.test(id)) return null;
  const casualtyId = await store.findCasualtyId(id);
  if (!casualtyId) return null;
  const [events, devices, persons] = await Promise.all([
    store.listEvents(casualtyId),
    store.listDeviceSync(),
    getRepository().listPersons(),
  ]);
  const { evacuations, registeredOnly } = buildRecords(events, persons);
  const record = evacuations.find(r => r.id === id) ?? null;
  const casualty = record?.casualty ?? evacuations[0]?.casualty ?? registeredOnly[0];
  if (!casualty) return null;

  const tablets = new Map(devices.map(d => [d.deviceId, tabletName(d)]));
  const current = new Set(currentEvents(events).map(e => e.eventId));
  return {
    casualty,
    record,
    others: evacuations.filter(r => r !== record),
    entries: events
      .filter(e => e.episodeId === null || !record || e.episodeId === record.id)
      .map(e => ({
        eventId: e.eventId,
        form: FORM_LABELS[e.type] ?? e.type,
        correction: e.supersedes.length > 0,
        replaced: !current.has(e.eventId),
        authorId: e.authorId,
        facility: e.facility,
        tablet: tablets.get(e.deviceId) ?? e.deviceId,
        via: e.receivedVia === e.deviceId ? null : (tablets.get(e.receivedVia) ?? e.receivedVia),
        sentAt: e.recordedAt,
        receivedAt: e.receivedAt,
      })),
    checkedAt: new Date().toISOString(),
    nameOf: namesFrom(persons),
  };
}
