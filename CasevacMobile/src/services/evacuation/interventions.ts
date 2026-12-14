/**
 * Interventions & Triage (client screens 6 + 7, combined) — form model,
 * validation, storage.
 *
 * Opens after the casualty assessment is saved. Records what the medic did
 * (bleeding control, airway, breathing, splinting, oxygen, medication) and
 * the decision taken (triage priority, provisional diagnosis). The triage
 * starts from the status recorded in the assessment; both are kept, so a
 * re-triage after treatment stays visible.
 *
 * Saved on this tablet and summarised in the patient's previous history.
 * Only the triage priority is required — everything else may be left blank:
 * an incomplete record now is worth more than a complete one late.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { TriageCategory } from '../../types';
import {
  getPatientHistoryStore,
  type PatientHistoryStore,
} from '../patients/historyStore';
import { formatTime12, type KeyValueStorage } from './assessment';
import { readEdit, stampEdit, type RecordEdit } from './audit';
import {
  describeInjuryCode,
  normaliseInjuryMarks,
  shortCode,
} from './injuryLocations';

/* --------------------------------- Model --------------------------------- */

export type YesNo = 'YES' | 'NO';
export type YesNoNa = 'YES' | 'NO' | 'NA';

export const BLEEDING_METHODS = [
  'Direct pressure',
  'Tourniquet',
  'Pressure bandage',
  'Wound packing',
  'Other',
] as const;
export type BleedingMethod = (typeof BLEEDING_METHODS)[number];

/** Priority as printed on AFMSF-21: 1 RED · 2 YELLOW · 3 GREEN (BLACK 4). */
export const TRIAGE_PRIORITY: Record<TriageCategory, number> = {
  RED: 1,
  YELLOW: 2,
  GREEN: 3,
  BLACK: 4,
};
export const TRIAGE_ORDER: TriageCategory[] = [
  'RED',
  'YELLOW',
  'GREEN',
  'BLACK',
];

/** A medicine as saved: one row per medicine, every time it was given. */
export interface MedicationRow {
  name: string;
  dose: string;
  /** HH:mm, each time this medicine was given, in the order entered. */
  times: string[];
  /**
   * The first of `times` (or null). Kept for tablets on earlier builds,
   * which read one time per medicine.
   */
  time: string | null;
}

/** A medicine as the screen edits it: a slot per time given. */
export interface MedicationFormRow {
  name: string;
  dose: string;
  /** HH:mm or null (slot added, time not picked yet). */
  times: (string | null)[];
  /** Drafts from earlier builds held one time. */
  time?: string | null;
}

export const EMPTY_MEDICATION: MedicationFormRow = {
  name: '',
  dose: '',
  times: [null],
};

/** The time slots of a medicine row, including drafts from earlier builds. */
export const medicationTimes = (m: MedicationFormRow): (string | null)[] =>
  m.times ?? [m.time ?? null];

/** What the screen edits. */
export interface InterventionsForm {
  bleedingControl: YesNo | null;
  bleedingMethods: BleedingMethod[];
  bleedingOther: string;
  /**
   * One slot per tourniquet applied: HH:mm it was applied, or null when not
   * picked yet.
   */
  tourniquetTimes: (string | null)[];
  /** Drafts from earlier builds held one tourniquet time. */
  tourniquetTime?: string | null;
  airway: YesNo | null;
  breathing: YesNo | null;
  splinting: YesNo | null;
  oxygen: YesNoNa | null;
  medication: YesNo | null;
  medications: MedicationFormRow[];
  triage: TriageCategory | null;
  /** Marks from the body chart, e.g. "THR-F:390,556", in the order made. */
  injuryLocations: string[];
  provisionalDiagnosis: string;
  remarks: string;
}

export function emptyInterventions(
  initialStatus: TriageCategory | null = null,
): InterventionsForm {
  return {
    bleedingControl: null,
    bleedingMethods: [],
    bleedingOther: '',
    tourniquetTimes: [null],
    airway: null,
    breathing: null,
    splinting: null,
    oxygen: null,
    medication: null,
    medications: [],
    triage: initialStatus,
    injuryLocations: [],
    provisionalDiagnosis: '',
    remarks: '',
  };
}

/** Saved record. Yes/No answers left blank are stored as null. */
export interface InterventionsRecord extends RecordEdit {
  id: string;
  /** The assessment this follows, when known. */
  assessmentId: string | null;
  patientKeys: string[];
  patientLabel: string;
  recordedAt: string;
  recordedBy: string;
  interventions: {
    bleedingControl: boolean | null;
    /** "Other" is replaced by its description. */
    bleedingMethods: string[];
    /**
     * One entry per tourniquet applied: HH:mm, or null when its time was not
     * recorded. Empty when no tourniquet was used.
     */
    tourniquetTimes: (string | null)[];
    /**
     * The first time recorded in `tourniquetTimes`. Kept for tablets on
     * earlier builds, which read one tourniquet time.
     */
    tourniquetTime: string | null;
    airway: boolean | null;
    breathing: boolean | null;
    splinting: boolean | null;
    oxygen: YesNoNa | null;
    medicationGiven: boolean | null;
    medications: MedicationRow[];
  };
  triage: {
    /** Status recorded in the assessment, before interventions. */
    initialStatus: TriageCategory | null;
    category: TriageCategory;
    provisionalDiagnosis: string;
  };
  /**
   * Location of injury marks, e.g. "THR-F:390,556" = right thigh (front)
   * at that spot; see injuryLocations.ts. Sent as text in the handover
   * package; the receiving tablet shows each mark on the same figure with
   * its meaning. Region-only codes ("THR-F") from older records are kept.
   */
  injuryLocations: string[];
  remarks: string;
}

/* ------------------------------ Validation ------------------------------ */

export type InterventionsErrors = Partial<
  Record<keyof InterventionsForm, string>
> & {
  /** Per medication row, by index. */
  medicationRows?: Record<number, string>;
};

export type InterventionsValidation =
  | {
      ok: true;
      value: Pick<
        InterventionsRecord,
        'interventions' | 'injuryLocations' | 'remarks'
      > & {
        triage: Omit<InterventionsRecord['triage'], 'initialStatus'>;
      };
    }
  | { ok: false; errors: InterventionsErrors };

const yesNo = (v: YesNo | null) => (v === null ? null : v === 'YES');

/** The tourniquet slots, including drafts from earlier builds. */
export const tourniquetTimesOf = (
  form: Pick<InterventionsForm, 'tourniquetTimes' | 'tourniquetTime'>,
): (string | null)[] => form.tourniquetTimes ?? [form.tourniquetTime ?? null];

export function validateInterventions(
  form: InterventionsForm,
): InterventionsValidation {
  const errors: InterventionsErrors = {};
  const bleeding = form.bleedingControl === 'YES';

  if (
    bleeding &&
    form.bleedingMethods.includes('Other') &&
    !form.bleedingOther.trim()
  ) {
    errors.bleedingOther = 'Describe the bleeding-control method.';
  }

  const picked = (m: MedicationFormRow) =>
    medicationTimes(m).filter((t): t is string => Boolean(t));
  const meds =
    form.medication === 'YES'
      ? form.medications.filter(
          m => m.name.trim() || m.dose.trim() || picked(m).length,
        )
      : [];
  const rowErrors: Record<number, string> = {};
  if (form.medication === 'YES') {
    form.medications.forEach((m, i) => {
      if (!m.name.trim() && (m.dose.trim() || picked(m).length)) {
        rowErrors[i] = 'Enter the medicine name.';
      }
    });
  }
  if (Object.keys(rowErrors).length) {
    errors.medicationRows = rowErrors;
  }
  if (form.medication === 'YES' && meds.length === 0) {
    errors.medications = 'Enter the medicine given, or answer No.';
  }

  if (!form.triage) {
    errors.triage = 'Select the casualty’s triage priority.';
  }

  if (Object.keys(errors).length || !form.triage) {
    return { ok: false, errors };
  }

  const tourniquet = bleeding && form.bleedingMethods.includes('Tourniquet');
  const tourniquetTimes = tourniquet ? tourniquetTimesOf(form) : [];
  return {
    ok: true,
    value: {
      interventions: {
        bleedingControl: yesNo(form.bleedingControl),
        bleedingMethods: bleeding
          ? BLEEDING_METHODS.filter(m => form.bleedingMethods.includes(m)).map(
              m => (m === 'Other' ? form.bleedingOther.trim() : m),
            )
          : [],
        tourniquetTimes,
        tourniquetTime: tourniquetTimes.find(t => t) ?? null,
        airway: yesNo(form.airway),
        breathing: yesNo(form.breathing),
        splinting: yesNo(form.splinting),
        oxygen: form.oxygen,
        medicationGiven: yesNo(form.medication),
        medications: meds.map(m => {
          const times = picked(m);
          return {
            name: m.name.trim(),
            dose: m.dose.trim(),
            times,
            time: times[0] ?? null,
          };
        }),
      },
      triage: {
        category: form.triage,
        provisionalDiagnosis: form.provisionalDiagnosis.trim(),
      },
      // Drafts saved before this field existed have no list.
      injuryLocations: normaliseInjuryMarks(form.injuryLocations ?? []),
      remarks: form.remarks.trim(),
    },
  };
}

/** "Tourniquet 9:30 AM" · "2 tourniquets (9:30 AM, 9:42 AM)". */
export function describeTourniquets(
  i: Pick<InterventionsRecord['interventions'], 'tourniquetTimes'>,
): string {
  const n = i.tourniquetTimes.length;
  const times = i.tourniquetTimes
    .filter((t): t is string => Boolean(t))
    .map(formatTime12);
  if (n <= 1) {
    return times.length ? `Tourniquet ${times[0]}` : 'Tourniquet';
  }
  return times.length
    ? `${n} tourniquets (${times.join(', ')})`
    : `${n} tourniquets`;
}

/** One-line summary for the patient's history list. */
export function summariseInterventions(r: InterventionsRecord): string {
  const parts: string[] = [
    `${r.triage.category} (priority ${TRIAGE_PRIORITY[r.triage.category]})`,
  ];
  const i = r.interventions;
  if (i.bleedingMethods.length) {
    parts.push(
      i.bleedingMethods
        .map(m => (m === 'Tourniquet' ? describeTourniquets(i) : m))
        .join(', '),
    );
  }
  const done = [
    i.airway && 'Airway',
    i.breathing && 'Breathing',
    i.splinting && 'Splint',
    i.oxygen === 'YES' && 'O₂',
  ].filter(Boolean);
  if (done.length) {
    parts.push(done.join(', '));
  }
  if (i.medications.length) {
    parts.push(
      i.medications
        .map(m => {
          const what = m.dose ? `${m.name} ${m.dose}` : m.name;
          return m.times.length > 1 ? `${what} ×${m.times.length}` : what;
        })
        .join(', '),
    );
  }
  if (r.injuryLocations.length) {
    const shown = r.injuryLocations
      .slice(0, 3)
      .map(c => describeInjuryCode(c) ?? shortCode(c));
    const more = r.injuryLocations.length - shown.length;
    parts.push(
      `Injury: ${shown.join(', ')}${more > 0 ? ` +${more} more` : ''}`,
    );
  }
  if (r.triage.provisionalDiagnosis) {
    parts.push(`Dx: ${r.triage.provisionalDiagnosis}`);
  }
  return parts.join(' · ');
}

/* -------------------------------- Storage -------------------------------- */

const STORAGE_KEY = 'casevac.interventions.v1';

/** History title once an evacuation has both its assessment and triage. */
export const EVACUATION_TITLE = 'Assessment, interventions & triage';
const CATEGORIES = new Set<string>(TRIAGE_ORDER);

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const strOrNull = (v: unknown): string | null =>
  typeof v === 'string' && v ? v : null;
const boolOrNull = (v: unknown): boolean | null =>
  typeof v === 'boolean' ? v : null;
const triageOrNull = (v: unknown): TriageCategory | null =>
  typeof v === 'string' && CATEGORIES.has(v) ? (v as TriageCategory) : null;

function normaliseTourniquets(i: Record<string, any>): {
  tourniquetTimes: (string | null)[];
  tourniquetTime: string | null;
} {
  const methods: unknown[] = Array.isArray(i.bleedingMethods)
    ? i.bleedingMethods
    : [];
  const times: (string | null)[] = Array.isArray(i.tourniquetTimes)
    ? i.tourniquetTimes.map(strOrNull)
    : strOrNull(i.tourniquetTime) || methods.includes('Tourniquet')
    ? [strOrNull(i.tourniquetTime)]
    : [];
  return {
    tourniquetTimes: times,
    tourniquetTime: times.find(t => t) ?? null,
  };
}

/** Brings a stored record up to the current shape; null if unusable. */
export function normaliseInterventions(
  raw: unknown,
): InterventionsRecord | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const r = raw as Record<string, any>;
  const triage = (r.triage ?? {}) as Record<string, any>;
  const category = triageOrNull(triage.category);
  if (typeof r.id !== 'string' || !category) {
    return null;
  }
  const i = (r.interventions ?? {}) as Record<string, any>;
  return {
    id: r.id,
    assessmentId: strOrNull(r.assessmentId),
    patientKeys: Array.isArray(r.patientKeys)
      ? r.patientKeys.filter((k: unknown) => typeof k === 'string')
      : [],
    patientLabel: str(r.patientLabel),
    recordedAt: str(r.recordedAt),
    recordedBy: str(r.recordedBy),
    ...readEdit(r),
    interventions: {
      bleedingControl: boolOrNull(i.bleedingControl),
      bleedingMethods: Array.isArray(i.bleedingMethods)
        ? i.bleedingMethods.filter((m: unknown) => typeof m === 'string' && m)
        : [],
      // Earlier builds saved one time; that is one tourniquet.
      ...normaliseTourniquets(i),
      airway: boolOrNull(i.airway),
      breathing: boolOrNull(i.breathing),
      splinting: boolOrNull(i.splinting),
      oxygen: ['YES', 'NO', 'NA'].includes(i.oxygen)
        ? (i.oxygen as YesNoNa)
        : null,
      medicationGiven: boolOrNull(i.medicationGiven),
      medications: Array.isArray(i.medications)
        ? i.medications
            .filter((m: unknown) => m && typeof m === 'object')
            .map((m: Record<string, unknown>) => {
              // Earlier builds saved one time per medicine.
              const times = Array.isArray(m.times)
                ? m.times.filter(
                    (t: unknown): t is string => typeof t === 'string' && !!t,
                  )
                : strOrNull(m.time)
                ? [m.time as string]
                : [];
              return {
                name: str(m.name),
                dose: str(m.dose),
                times,
                time: times[0] ?? null,
              };
            })
            .filter((m: MedicationRow) => m.name)
        : [],
    },
    triage: {
      initialStatus: triageOrNull(triage.initialStatus),
      category,
      provisionalDiagnosis: str(triage.provisionalDiagnosis),
    },
    injuryLocations: Array.isArray(r.injuryLocations)
      ? normaliseInjuryMarks(r.injuryLocations)
      : [],
    remarks: str(r.remarks),
  };
}

function newId(): string {
  return `INT-${Date.now().toString(36).toUpperCase()}-${Math.floor(
    Math.random() * 1e6,
  )
    .toString(36)
    .toUpperCase()}`;
}

export class InterventionsStore {
  constructor(
    private readonly storage: KeyValueStorage = AsyncStorage,
    private readonly history: PatientHistoryStore = getPatientHistoryStore(),
  ) {}

  async list(): Promise<InterventionsRecord[]> {
    try {
      const raw = await this.storage.getItem(STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed)
        ? parsed
            .map(normaliseInterventions)
            .filter((r): r is InterventionsRecord => r !== null)
        : [];
    } catch {
      return [];
    }
  }

  async get(id: string): Promise<InterventionsRecord | null> {
    return (await this.list()).find(r => r.id === id) ?? null;
  }

  /** Adds records received from another tablet (original IDs kept). */
  async importRecords(records: unknown[]): Promise<number> {
    const all = await this.list();
    const ids = new Set(all.map(r => r.id));
    const add = records
      .map(normaliseInterventions)
      .filter((r): r is InterventionsRecord => r !== null && !ids.has(r.id));
    if (add.length) {
      await this.storage.setItem(STORAGE_KEY, JSON.stringify([...all, ...add]));
    }
    return add.length;
  }

  /** The latest interventions recorded after the given assessment. */
  async findByAssessment(
    assessmentId: string,
  ): Promise<InterventionsRecord | null> {
    const matches = (await this.list()).filter(
      r => r.assessmentId === assessmentId,
    );
    return matches.length ? matches[matches.length - 1] : null;
  }

  /** Saves the record and adds it to the patient's history. */
  async save(
    data: Extract<InterventionsValidation, { ok: true }>['value'],
    meta: {
      assessmentId: string | null;
      initialStatus: TriageCategory | null;
      patientKeys: string[];
      patientLabel: string;
      recordedBy: string;
    },
  ): Promise<InterventionsRecord> {
    const { initialStatus, ...rest } = meta;
    const record: InterventionsRecord = {
      id: newId(),
      recordedAt: new Date().toISOString(),
      ...rest,
      interventions: data.interventions,
      triage: { initialStatus, ...data.triage },
      injuryLocations: data.injuryLocations,
      remarks: data.remarks,
    };
    const all = await this.list();
    await this.storage.setItem(STORAGE_KEY, JSON.stringify([...all, record]));

    // One evacuation, one history entry: extend the assessment's entry so
    // the patient's history opens the whole record (4 + 5 and 6 + 7).
    const existing = record.assessmentId
      ? await this.history.get(record.assessmentId)
      : null;
    if (existing) {
      await this.history.upsert({
        ...existing,
        patientKeys: Array.from(
          new Set([...existing.patientKeys, ...record.patientKeys]),
        ),
        title: EVACUATION_TITLE,
        detail: [summariseInterventions(record), existing.detail]
          .filter(Boolean)
          .join(' · '),
      });
    } else {
      await this.history.add({
        id: record.id,
        patientKeys: record.patientKeys,
        at: record.recordedAt,
        title: 'Interventions & triage',
        detail: summariseInterventions(record),
        recordedBy: record.recordedBy,
      });
    }
    return record;
  }

  /**
   * Replaces the answers of saved interventions (going back to correct
   * them). Id, links, author and time recorded stay; the caller refreshes
   * the history.
   */
  async update(
    id: string,
    data: Extract<InterventionsValidation, { ok: true }>['value'],
    initialStatus?: TriageCategory | null,
    editedBy?: string,
  ): Promise<InterventionsRecord> {
    const all = await this.list();
    const i = all.findIndex(r => r.id === id);
    if (i < 0) {
      throw new Error(`Interventions ${id} are not saved on this tablet`);
    }
    const old = all[i];
    const record: InterventionsRecord = {
      ...old,
      interventions: data.interventions,
      triage: {
        initialStatus:
          initialStatus === undefined
            ? old.triage.initialStatus
            : initialStatus,
        ...data.triage,
      },
      injuryLocations: data.injuryLocations,
      remarks: data.remarks,
    };
    all[i] = stampEdit(old, record, editedBy);
    await this.storage.setItem(STORAGE_KEY, JSON.stringify(all));
    return all[i];
  }
}

let defaultStore: InterventionsStore | null = null;
export function getInterventionsStore(): InterventionsStore {
  defaultStore ??= new InterventionsStore();
  return defaultStore;
}
