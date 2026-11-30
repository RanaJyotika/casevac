/**
 * A soldier's medical history as recorded by medics on the tablet app and
 * synced to this dashboard (signed events in the `event` table).
 *
 * Read-only: the dashboard never edits clinical records. Values are shown
 * exactly as the medic recorded them; nothing is inferred or filled in.
 * When a form was edited on the tablet, only its latest version is shown
 * (the newer event supersedes the older one).
 */
import { createHash } from "node:crypto";
import { getRepository } from "../data";
import { getSyncStore } from "../sync/sync-service";
import type { StoredEvent, SyncStore } from "../sync/sync-store";

/* --------------------------------- Labels --------------------------------- */

const MARCH: Record<string, string> = {
  M: "Massive haemorrhage",
  A: "Airway",
  R: "Respiration",
  C: "Circulation",
  H: "Hypothermia / head injury",
};

const PROCEDURES: Record<string, string> = {
  CONTINUE_AT_RAP: "Continue at RAP",
  CONTINUE_AT_ADS: "Continue at ADS",
  EVACUATE_TO_ADS: "Evacuate to ADS",
  EVACUATE_TO_FSC: "Evacuate to FSC",
  EVACUATE_TO_MH: "Evacuate to MH / CH / BH",
};

const MODES: Record<string, string> = {
  AMBULANCE: "Ambulance (ground)",
  HELICOPTER: "Helicopter (air)",
  STRETCHER: "Stretcher (manual / on-site)",
};

const HOSPITALS: Record<string, string> = { MH: "Military Hospital", CH: "Command Hospital", BH: "Base Hospital" };

const NEXT_ACTIONS: Record<string, string> = {
  CONTINUE_AT_RAP: "Continue treatment at RAP",
  CONTINUE_AT_ADS: "Continue treatment at ADS",
  EVACUATE_HIGHER: "Evacuate to next higher facility",
  OTHER: "Other",
};

const PLACES: Record<string, string> = {
  RAP: "Regimental Aid Post (RAP)",
  ADS: "Advanced Dressing Station (ADS)",
  FSC: "Forward Surgical Centre (FSC)",
};

const BODY_REGIONS: Record<string, string> = {
  HD: "Head",
  NK: "Neck",
  SH: "Shoulder",
  CH: "Chest",
  UB: "Upper back",
  AB: "Abdomen",
  LB: "Lower back",
  UA: "Upper arm",
  FA: "Forearm",
  HN: "Hand",
  GR: "Groin / genitals",
  BT: "Buttock",
  TH: "Thigh",
  KN: "Knee",
  LL: "Lower leg",
  FT: "Foot / ankle",
};

/** "THR-F:390,556" → "Right thigh (front)". Unknown codes are shown as recorded. */
export function describeInjuryLocation(code: string): string {
  const m = /^([A-Z]{2})([RL]?)-([FB])(?::\d{1,3},\d{1,3})?$/.exec(code);
  const region = m ? BODY_REGIONS[m[1]] : undefined;
  if (!m || !region) return code;
  const side = m[2] === "R" ? "Right " : m[2] === "L" ? "Left " : "";
  const name = side ? `${side}${region.charAt(0).toLowerCase()}${region.slice(1)}` : region;
  return `${name} (${m[3] === "F" ? "front" : "back"})`;
}

/* ------------------------------ Reading payloads ------------------------------ */

type Obj = Record<string, unknown>;

const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x !== "") : []);
const yesNo = (v: unknown): string | null => (v === true ? "Yes" : v === false ? "No" : null);
const label = (map: Record<string, string>, v: unknown): string | null => {
  const s = str(v);
  return s ? (map[s] ?? s) : null;
};

/** One line of a section: label and the recorded value (null = not recorded). */
export interface Fact {
  label: string;
  value: string | null;
}

export interface FormRecord {
  /** Event type, e.g. "assessment.recorded". */
  type: string;
  title: string;
  facts: Fact[];
  recordedBy: string;
  facility: string;
  /** When the medic saved the form on the tablet. */
  recordedAt: string | null;
  /** When the dashboard received it. */
  receivedAt: string;
  device: string | null;
  /** How many earlier versions this form replaced on the tablet. */
  edits: number;
}

export type TriageCategory = "RED" | "YELLOW" | "GREEN" | "BLACK";

export interface Episode {
  /** Tablet's episode ID (one evacuation). */
  id: string;
  startedAt: string | null;
  triage: TriageCategory | null;
  diagnosis: string | null;
  facilities: string[];
  /** Assessment → interventions → handover → evacuation, then anything else. */
  forms: FormRecord[];
}

export interface MedicalHistory {
  available: boolean;
  /** Why it is not available (no PostgreSQL). */
  reason?: string;
  episodes: Episode[];
  /** Forms not tied to an evacuation (e.g. casualty registered in the field). */
  other: FormRecord[];
  lastReceivedAt: string | null;
}

function assessmentFacts(p: Obj): Fact[] {
  const incident = obj(p.incident);
  const vitals = obj(p.vitals);
  const march = obj(p.march);
  const bp = num(vitals.bpSys) !== null || num(vitals.bpDia) !== null ? `${num(vitals.bpSys) ?? "—"}/${num(vitals.bpDia) ?? "—"} mmHg` : null;
  const temp =
    num(vitals.tempC) !== null
      ? `${num(vitals.tempC)} °C`
      : num(vitals.tempF) !== null
        ? `${num(vitals.tempF)} °F`
        : null;
  return [
    { label: "Conscious", value: yesNo(p.conscious) },
    { label: "Triage at assessment", value: str(incident.status) },
    { label: "Injury time", value: str(incident.injuryTime) ?? str(incident.occurredAt) },
    { label: "Mechanism of injury", value: strings(incident.mechanisms).join(", ") || null },
    { label: "Number of injuries", value: num(incident.injuryCount)?.toString() ?? null },
    { label: "Injury details", value: str(incident.unknownDetails) },
    { label: "MARCH findings", value: strings(march.checked).map(k => MARCH[k] ?? k).join(", ") || null },
    { label: "Additional injury", value: str(march.additionalInjury) },
    { label: "Heart rate", value: num(vitals.hr) !== null ? `${num(vitals.hr)} /min` : null },
    { label: "Respiratory rate", value: num(vitals.rr) !== null ? `${num(vitals.rr)} /min` : null },
    { label: "Blood pressure", value: bp },
    { label: "SpO₂", value: num(vitals.spo2) !== null ? `${num(vitals.spo2)} %` : null },
    { label: "Temperature", value: temp },
    {
      label: "Systemic examination",
      value:
        [
          str(vitals.rs) && `RS: ${str(vitals.rs)}`,
          str(vitals.cvs) && `CVS: ${str(vitals.cvs)}`,
          str(vitals.pa) && `P/A: ${str(vitals.pa)}`,
          str(vitals.cns) && `CNS: ${str(vitals.cns)}`,
        ]
          .filter(Boolean)
          .join(" · ") || (str(vitals.systemicExam) === "NOT_RECORDABLE" ? "Not recordable" : null),
    },
    { label: "Additional information", value: str(p.additionalInfo) },
  ];
}

function interventionsFacts(p: Obj): Fact[] {
  const i = obj(p.interventions);
  const t = obj(p.triage);
  const meds = Array.isArray(i.medications)
    ? i.medications
        .map(m => {
          const med = obj(m);
          const times = strings(med.times).length ? strings(med.times) : strings([med.time]);
          return [str(med.name), str(med.dose), times.length ? `at ${times.join(", ")}` : null].filter(Boolean).join(" ");
        })
        .filter(Boolean)
    : [];
  const tourniquets = strings(i.tourniquetTimes).length ? strings(i.tourniquetTimes) : strings([i.tourniquetTime]);
  const methods = strings(i.bleedingMethods);
  return [
    { label: "Triage category", value: str(t.category) },
    { label: "Initial status", value: str(t.initialStatus) },
    { label: "Provisional diagnosis", value: str(t.provisionalDiagnosis) },
    { label: "Injury locations", value: strings(p.injuryLocations).map(describeInjuryLocation).join("; ") || null },
    {
      label: "Bleeding control",
      value:
        i.bleedingControl === true
          ? [methods.join(", ") || "Yes", tourniquets.length ? `tourniquet ${tourniquets.join(", ")}` : null].filter(Boolean).join(" · ")
          : yesNo(i.bleedingControl),
    },
    { label: "Airway", value: yesNo(i.airway) },
    { label: "Breathing", value: yesNo(i.breathing) },
    { label: "Oxygen", value: yesNo(i.oxygen) },
    { label: "Splinting", value: yesNo(i.splinting) },
    { label: "Medication", value: meds.length ? meds.join("; ") : yesNo(i.medicationGiven) },
    { label: "Remarks", value: str(p.remarks) },
  ];
}

function handoverFacts(p: Obj): Fact[] {
  const o = obj(p.officer);
  const officer = [str(o.rank), str(o.fullName)].filter(Boolean).join(" ");
  const officerLine = officer
    ? `${officer}${str(o.displayId) ? ` (${str(o.displayId)})` : ""}${str(o.designation) ? ` · ${str(o.designation)}` : ""}${str(o.unit) ? ` · ${str(o.unit)}` : ""}`
    : null;
  const next = label(NEXT_ACTIONS, p.nextAction);
  return [
    { label: "Handed over at", value: label(PLACES, p.place) },
    { label: "Handed over to", value: officerLine },
    { label: "Handover time", value: str(p.initiatedAt) },
    { label: "Next action", value: next && str(p.nextActionOther) ? `${next}: ${str(p.nextActionOther)}` : next },
  ];
}

function evacuationFacts(p: Obj): Fact[] {
  const assisted = [p.assistedByMo === true ? "Medical officer" : null, p.assistedByNa === true ? "Nursing assistant" : null].filter(Boolean);
  return [
    { label: "Procedure", value: label(PROCEDURES, p.procedure) },
    { label: "Hospital", value: label(HOSPITALS, p.hospital) },
    { label: "Destination note", value: str(p.destinationNote) },
    { label: "Evacuated at", value: str(p.evacuatedAt) },
    { label: "Mode", value: label(MODES, p.mode) },
    { label: "Condition during evacuation", value: str(p.condition) },
    { label: "Condition notes", value: str(p.conditionNotes) },
    {
      label: "Assisted by",
      value: assisted.length ? assisted.join(", ") : p.assistedByMo === false && p.assistedByNa === false ? "No one recorded" : null,
    },
  ];
}

function registeredFacts(p: Obj): Fact[] {
  return [
    { label: "Temporary ID", value: str(p.tempId) },
    { label: "Name", value: str(p.fullName) },
    { label: "Rank", value: str(p.rank) },
    { label: "Unit", value: str(p.unit) },
  ];
}

const FORMS: Record<string, { title: string; order: number; facts: (p: Obj) => Fact[] }> = {
  "casualty.registered": { title: "Casualty registered in the field", order: 0, facts: registeredFacts },
  "assessment.recorded": { title: "Initial assessment", order: 1, facts: assessmentFacts },
  "interventions.recorded": { title: "Interventions & triage", order: 2, facts: interventionsFacts },
  "handover.recorded": { title: "Handover", order: 3, facts: handoverFacts },
  "evacuation.recorded": { title: "Prepare evacuation", order: 4, facts: evacuationFacts },
};

/** Human title of a tablet form event type, e.g. "Initial assessment". */
export function formTitle(type: string): string {
  return FORMS[type]?.title ?? type;
}

const TRIAGE = new Set(["RED", "YELLOW", "GREEN", "BLACK"]);

/** Groups events into evacuations, keeping each form's latest version. */
export function buildMedicalHistory(events: readonly StoredEvent[]): Omit<MedicalHistory, "available" | "reason"> {
  const superseded = new Set(events.flatMap(e => e.supersedes));
  const editsOf = new Map<string, number>();
  const count = (id: string, seen = new Set<string>()): number => {
    if (seen.has(id)) return 0;
    seen.add(id);
    const e = events.find(x => x.eventId === id);
    if (!e) return 0;
    return e.supersedes.reduce((n, prev) => n + 1 + count(prev, seen), 0);
  };
  // Card taps (card.read / card.written) are a log, not patient records; the card log page shows them.
  const current = events.filter(e => !superseded.has(e.eventId) && !e.type.startsWith("card."));
  for (const e of current) editsOf.set(e.eventId, count(e.eventId));

  const toForm = (e: StoredEvent): FormRecord => {
    const def = FORMS[e.type];
    const p = obj(e.payload);
    return {
      type: e.type,
      title: def?.title ?? e.type,
      facts: def ? def.facts(p) : [],
      recordedBy: e.authorId,
      facility: e.facility,
      recordedAt: str(p.recordedAt) ?? e.recordedAt,
      receivedAt: e.receivedAt,
      device: e.deviceLabel ?? e.deviceUnit,
      edits: editsOf.get(e.eventId) ?? 0,
    };
  };
  const byOrder = (a: FormRecord, b: FormRecord) =>
    (FORMS[a.type]?.order ?? 9) - (FORMS[b.type]?.order ?? 9) || (a.recordedAt ?? "").localeCompare(b.recordedAt ?? "");

  const groups = new Map<string, StoredEvent[]>();
  const other: FormRecord[] = [];
  for (const e of current) {
    if (!e.episodeId) {
      other.push(toForm(e));
      continue;
    }
    groups.set(e.episodeId, [...(groups.get(e.episodeId) ?? []), e]);
  }

  const episodes: Episode[] = [...groups.entries()].map(([id, list]) => {
    const forms = list.map(toForm).sort(byOrder);
    const interventions = list.find(e => e.type === "interventions.recorded");
    const assessment = list.find(e => e.type === "assessment.recorded");
    const triageRaw = str(obj(obj(interventions?.payload).triage).category) ?? str(obj(obj(assessment?.payload).incident).status);
    const starts = forms.map(f => f.recordedAt).filter((x): x is string => !!x).sort();
    return {
      id,
      startedAt: starts[0] ?? null,
      triage: triageRaw && TRIAGE.has(triageRaw) ? (triageRaw as TriageCategory) : null,
      diagnosis: str(obj(obj(interventions?.payload).triage).provisionalDiagnosis),
      facilities: [...new Set(list.map(e => e.facility))],
      forms,
    };
  });
  episodes.sort((a, b) => (b.startedAt ?? "").localeCompare(a.startedAt ?? ""));

  const lastReceivedAt = events.reduce<string | null>((max, e) => (!max || e.receivedAt > max ? e.receivedAt : max), null);
  return { episodes, other: other.sort(byOrder), lastReceivedAt };
}

/* -------------------------------- Loading -------------------------------- */

/**
 * The casualty ID a tablet files a patient's records under. Identified
 * patients use the directory UUID (Person.id); when only the display ID was
 * known, the tablet derives a stable UUID from it (CasevacMobile
 * src/services/sync/protocol.ts uuidFromName / outbox.ts casualtyIdFor).
 */
export function uuidFromName(kind: string, name: string): string {
  const b = createHash("sha256").update(`casevac:${kind}:${name}`, "utf8").digest().subarray(0, 16);
  b[6] = (b[6] & 0x0f) | 0x80;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = b.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export async function getMedicalHistory(personId: string, store: SyncStore | null = getSyncStore()): Promise<MedicalHistory> {
  const empty = { episodes: [], other: [], lastReceivedAt: null };
  if (!store) {
    return { available: false, reason: "Medical records sync needs the PostgreSQL backend (CASEVAC_DATA_SOURCE=backend).", ...empty };
  }
  const person = await getRepository().getPerson(personId);
  if (!person) return { available: true, ...empty };
  const ids = [person.id.toLowerCase(), uuidFromName("casualty", person.displayId.toUpperCase())];
  const events = await store.listEventsForCasualties(ids);
  return { available: true, ...buildMedicalHistory(events) };
}
