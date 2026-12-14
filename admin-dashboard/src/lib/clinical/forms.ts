/**
 * The forms a tablet syncs (CasevacMobile/src/services/evacuation/*), read
 * for display: assessment, interventions & triage, handover, evacuation and
 * field registration.
 *
 * The server checks an event's signature, not the meaning of its payload, and
 * tablets may run older or newer app versions. So every field is read
 * defensively: a missing or unexpected value becomes null / "" and is shown
 * as "Not recorded" — it is never guessed or filled in.
 */

type Raw = Record<string, unknown>;

const obj = (v: unknown): Raw => (v && typeof v === "object" && !Array.isArray(v) ? (v as Raw) : {});
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const strOrNull = (v: unknown): string | null => str(v) || null;
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const bool = (v: unknown): boolean | null => (typeof v === "boolean" ? v : null);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const strings = (v: unknown): string[] => list(v).map(str).filter(Boolean);

/* --------------------------------- Triage --------------------------------- */

export const TRIAGE_ORDER = ["RED", "YELLOW", "GREEN", "BLACK"] as const;
export type TriageCategory = (typeof TRIAGE_ORDER)[number];

/** Names as the tablet shows them. */
export const TRIAGE_LABEL: Record<TriageCategory, string> = {
  RED: "Critical",
  YELLOW: "Serious",
  GREEN: "Minor",
  BLACK: "Expectant",
};

export const isTriage = (v: unknown): v is TriageCategory => (TRIAGE_ORDER as readonly unknown[]).includes(v);
const triage = (v: unknown): TriageCategory | null => (isTriage(v) ? v : null);

/* --------------------------------- Wording --------------------------------- */

export const MARCH_ITEMS = [
  { key: "M", label: "Massive Haemorrhage" },
  { key: "A", label: "Airway" },
  { key: "R", label: "Respiration" },
  { key: "C", label: "Circulation" },
  { key: "H", label: "Hypothermia / Head Injury" },
] as const;

const PLACES: Record<string, string> = {
  RAP: "RAP — Regimental Aid Post",
  ADS: "ADS — Advanced Dressing Station",
  FSC: "FSC — Forward Surgical Centre",
};

const NEXT_ACTIONS: Record<string, string> = {
  CONTINUE_AT_RAP: "Continue Treatment at RAP",
  CONTINUE_AT_ADS: "Continue Treatment at ADS",
  EVACUATE_HIGHER: "Evacuate to Next Higher Facility",
  NEXT_ECHELON: "Evacuate to Next Higher Facility", // earlier app versions
};

const PROCEDURES: Record<string, string> = {
  CONTINUE_AT_RAP: "Continue at RAP",
  CONTINUE_AT_ADS: "Continue at ADS",
  EVACUATE_TO_ADS: "Evacuate to ADS",
  EVACUATE_TO_FSC: "Evacuate to FSC",
  EVACUATE_TO_MH: "Evacuate to MH / CH / BH",
};

const HOSPITALS: Record<string, string> = {
  MH: "Military Hospital (MH)",
  CH: "Command Hospital (CH)",
  BH: "Base Hospital (BH)",
};

const MODES: Record<string, string> = {
  AMBULANCE: "Ambulance (Ground)",
  HELICOPTER: "Helicopter (Air)",
  STRETCHER: "Stretcher (Manual / on-site)",
};

const OXYGEN: Record<string, string> = { YES: "Yes", NO: "No", NA: "N/A" };
const SYSTEMIC_EXAM: Record<string, string> = { RECORDABLE: "Recordable", NOT_RECORDABLE: "Not recordable" };

/** The tablet's wording; a value this dashboard does not know is shown as sent. */
const worded = (labels: Record<string, string>, v: unknown): string => {
  const value = str(v);
  return Object.hasOwn(labels, value) ? labels[value] : value;
};

/* ---------------------------------- Forms ---------------------------------- */

/** "Maj Meera Iyer (DOC-00001)" */
const doctor = (v: unknown): string => {
  const d = obj(v);
  const id = str(d.displayId);
  return [str(d.name), id && `(${id})`].filter(Boolean).join(" ");
};

export interface DeletedMark {
  at: string | null;
  by: string;
  reason: string;
}

export interface Registration {
  tempId: string;
  fullName: string;
  rank: string;
  unit: string;
  age: number | null;
  sex: string;
  bloodGroup: string;
  rhFactor: string;
  treatingDoctor: string;
  registeredAt: string | null;
  registeredBy: string;
  /** What was scanned or typed before registering by hand. */
  scannedPatientId: string;
  enteredId: string;
}

export function readRegistration(payload: unknown): Registration {
  const p = obj(payload);
  const link = obj(p.link);
  return {
    tempId: str(p.tempId),
    fullName: str(p.fullName),
    rank: str(p.rank),
    unit: str(p.unit),
    age: num(p.age),
    sex: str(p.sex),
    bloodGroup: str(p.bloodGroup),
    rhFactor: str(p.rhFactor),
    treatingDoctor: doctor(p.treatingDoctor),
    registeredAt: strOrNull(p.registeredAt),
    registeredBy: str(p.registeredBy),
    scannedPatientId: str(link.patientId),
    enteredId: str(link.enteredId),
  };
}

export function readAssessment(payload: unknown) {
  const p = obj(payload);
  const incident = obj(p.incident);
  const march = obj(p.march);
  const v = obj(p.vitals);
  const deleted = p.enteredInError ? obj(p.enteredInError) : null;
  const tempC = num(v.tempC);
  const tempF = num(v.tempF);
  const celsius = tempC === null ? "" : `${tempC} °C`;
  const fahrenheit = tempF === null ? "" : `${tempF} °F`;
  const [first, second] = v.tempUnit === "C" ? [celsius, fahrenheit] : [fahrenheit, celsius];
  const sys = num(v.bpSys);
  const dia = num(v.bpDia);
  return {
    patientUnit: str(p.patientUnit),
    treatingDoctor: doctor(p.treatingDoctor),
    conscious: bool(p.conscious),
    occurredAt: strOrNull(incident.occurredAt),
    injuryTime: strOrNull(incident.injuryTime),
    mechanisms: strings(incident.mechanisms),
    unknownDetails: str(incident.unknownDetails),
    injuryCount: num(incident.injuryCount),
    status: triage(incident.status),
    march: strings(march.checked),
    additionalInjury: str(march.additionalInjury),
    hr: num(v.hr),
    rr: num(v.rr),
    spo2: num(v.spo2),
    bp: sys !== null && dia !== null ? `${sys}/${dia}` : "",
    /** In the unit the medic typed first, e.g. "98.2 °F (36.8 °C)". */
    temperature: first && second ? `${first} (${second})` : first || second,
    systemicExam: worded(SYSTEMIC_EXAM, v.systemicExam),
    systemicExamRecordable: v.systemicExam === "RECORDABLE",
    rs: str(v.rs),
    cvs: str(v.cvs),
    pa: str(v.pa),
    cns: str(v.cns),
    additionalInfo: str(p.additionalInfo),
    deleted: deleted
      ? ({ at: strOrNull(deleted.at), by: str(deleted.by), reason: str(deleted.reason) } satisfies DeletedMark)
      : null,
  };
}

export function readInterventions(payload: unknown) {
  const p = obj(payload);
  const i = obj(p.interventions);
  const t = obj(p.triage);
  const bleedingMethods = strings(i.bleedingMethods);
  // Earlier app versions sent one tourniquet time, and one time per medicine.
  const tourniquets = list(i.tourniquetTimes).length ? list(i.tourniquetTimes) : [i.tourniquetTime];
  return {
    bleedingControl: bool(i.bleedingControl),
    bleedingMethods,
    /** One entry per tourniquet; null when its time was not recorded. */
    tourniquetTimes: bleedingMethods.includes("Tourniquet") ? tourniquets.map(strOrNull) : [],
    airway: bool(i.airway),
    breathing: bool(i.breathing),
    splinting: bool(i.splinting),
    oxygen: worded(OXYGEN, i.oxygen),
    medicationGiven: bool(i.medicationGiven),
    medications: list(i.medications).map(raw => {
      const m = obj(raw);
      const times = strings(m.times);
      return { name: str(m.name), dose: str(m.dose), times: times.length ? times : strings([m.time]) };
    }),
    triage: triage(t.category),
    provisionalDiagnosis: str(t.provisionalDiagnosis),
    injuryLocations: strings(p.injuryLocations),
    remarks: str(p.remarks),
  };
}

export function readHandover(payload: unknown) {
  const p = obj(payload);
  const o = obj(p.officer);
  return {
    place: worded(PLACES, p.place),
    initiatedAt: strOrNull(p.initiatedAt),
    officer: {
      /** Typed by hand on the tablet, not picked from the staff list. */
      typedByHand: o.source === "MANUAL",
      fullName: str(o.fullName),
      rank: str(o.rank),
      designation: str(o.designation),
      role: str(o.roleLabel),
      displayId: str(o.displayId),
      unit: str(o.unit),
      contactPhone: str(o.contactPhone),
    },
    nextAction:
      p.nextAction === "OTHER"
        ? ["Other", str(p.nextActionOther)].filter(Boolean).join(" — ")
        : worded(NEXT_ACTIONS, p.nextAction),
  };
}

export function readEvacuation(payload: unknown) {
  const p = obj(payload);
  const procedure = str(p.procedure);
  return {
    procedure: worded(PROCEDURES, procedure),
    /** The casualty stays where they are, so there is no mode of evacuation. */
    stays: procedure === "CONTINUE_AT_RAP" || procedure === "CONTINUE_AT_ADS",
    toHospital: procedure === "EVACUATE_TO_MH",
    hospital: worded(HOSPITALS, p.hospital),
    destinationNote: str(p.destinationNote),
    evacuatedAt: strOrNull(p.evacuatedAt),
    assistedByMo: bool(p.assistedByMo),
    assistedByNa: bool(p.assistedByNa),
    condition: triage(p.condition),
    conditionNotes: str(p.conditionNotes),
    mode: worded(MODES, p.mode),
  };
}

export type Assessment = ReturnType<typeof readAssessment>;
export type Interventions = ReturnType<typeof readInterventions>;
export type Handover = ReturnType<typeof readHandover>;
export type Evacuation = ReturnType<typeof readEvacuation>;
