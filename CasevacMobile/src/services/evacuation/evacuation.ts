/**
 * Prepare Evacuation (client screen 9) — form model, validation, storage.
 *
 * The final step of an evacuation record. Opens after Handover Details (8).
 * Starts with the Evacuation Procedure — the next action for the casualty,
 * for the unit the medic is logged in at: continue treatment there, or
 * evacuate to a facility above it (RAP → ADS · FSC · MH / CH / BH;
 * ADS → FSC · MH / CH / BH; for MH / CH / BH the medic may say which
 * hospital and add a note). Then records when the casualty was evacuated
 * (or, when continuing at the unit, when that was decided), whether a
 * medical officer (MO) and
 * nursing assistant (NA) assisted, the patient's condition during evacuation
 * (triage colour, pre-filled from the latest triage) and the mode of
 * evacuation. Saving completes the record: it is then handed over and read
 * only.
 *
 * Status of an evacuation by the last step saved:
 *   assessment / interventions → Awaiting pickup
 *   handover details (8)       → In transit
 *   prepare evacuation (9)     → Handed over (read only)
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { TriageCategory } from '../../types';
import {
  getPatientHistoryStore,
  type PatientHistoryStore,
} from '../patients/historyStore';
import type { LoginStation } from '../auth/station';
import { combine, type KeyValueStorage } from './assessment';
import { readEdit, stampEdit, type RecordEdit } from './audit';
import type { YesNo } from './interventions';

/* --------------------------------- Model --------------------------------- */

export const MODES = [
  { value: 'AMBULANCE', label: 'Ambulance', meaning: 'Ground' },
  { value: 'HELICOPTER', label: 'Helicopter', meaning: 'Air' },
  { value: 'STRETCHER', label: 'Stretcher', meaning: 'Manual / on-site' },
] as const;
export type EvacuationMode = (typeof MODES)[number]['value'];

export const MODE_LABEL = Object.fromEntries(
  MODES.map(m => [m.value, `${m.label} (${m.meaning})`]),
) as Record<EvacuationMode, string>;

/**
 * Evacuation procedure: the next action for the casualty, chosen once the
 * doctor's assessment is complete. `action` is the "Selected action" line.
 */
export const PROCEDURES = [
  {
    value: 'CONTINUE_AT_RAP',
    label: 'Continue at RAP',
    meaning: 'Regimental Aid Post',
    action: 'Continue treatment at RAP',
  },
  {
    value: 'CONTINUE_AT_ADS',
    label: 'Continue at ADS',
    meaning: 'Advanced Dressing Station',
    action: 'Continue treatment at ADS',
  },
  {
    value: 'EVACUATE_TO_ADS',
    label: 'Evacuate to ADS',
    meaning: 'Advanced Dressing Station',
    action: 'Prepare transfer to ADS',
  },
  {
    value: 'EVACUATE_TO_FSC',
    label: 'Evacuate to FSC',
    meaning: 'Forward Surgical Centre',
    action: 'Prepare transfer to FSC',
  },
  {
    value: 'EVACUATE_TO_MH',
    label: 'Evacuate to MH / CH / BH',
    meaning: 'Military / Command / Base Hospital',
    action: 'Prepare transfer to MH / CH / BH',
  },
] as const;
export type EvacuationProcedure = (typeof PROCEDURES)[number]['value'];

export const PROCEDURE_LABEL = Object.fromEntries(
  PROCEDURES.map(p => [p.value, p.label]),
) as Record<EvacuationProcedure, string>;
export const PROCEDURE_ACTION = Object.fromEntries(
  PROCEDURES.map(p => [p.value, p.action]),
) as Record<EvacuationProcedure, string>;

/** Hospitals behind "Evacuate to MH / CH / BH"; the medic may name one. */
export const HOSPITALS = [
  { value: 'MH', label: 'MH', meaning: 'Military Hospital' },
  { value: 'CH', label: 'CH', meaning: 'Command Hospital' },
  { value: 'BH', label: 'BH', meaning: 'Base Hospital' },
] as const;
export type HospitalType = (typeof HOSPITALS)[number]['value'];

/** "Command Hospital (CH)". */
export const HOSPITAL_LABEL = Object.fromEntries(
  HOSPITALS.map(h => [h.value, `${h.meaning} (${h.label})`]),
) as Record<HospitalType, string>;

/** The procedure that asks which hospital, with an optional note. */
export const asksHospital = (p: EvacuationProcedure | null): boolean =>
  p === 'EVACUATE_TO_MH';

/**
 * The "Selected action" line, naming the hospital when one was chosen:
 * "Prepare transfer to Command Hospital (CH)".
 */
export function procedureAction(
  p: EvacuationProcedure,
  hospital: HospitalType | null = null,
): string {
  return asksHospital(p) && hospital
    ? `Prepare transfer to ${HOSPITAL_LABEL[hospital]}`
    : PROCEDURE_ACTION[p];
}

/** The procedure's label, naming the hospital when one was chosen. */
export function procedureLabel(
  p: EvacuationProcedure,
  hospital: HospitalType | null = null,
): string {
  return asksHospital(p) && hospital
    ? `Evacuate to ${HOSPITAL_LABEL[hospital]}`
    : PROCEDURE_LABEL[p];
}

/** Continuing treatment at each unit; the casualty is not moved. */
export const CONTINUE_PROCEDURE: Record<LoginStation, EvacuationProcedure> = {
  RAP: 'CONTINUE_AT_RAP',
  ADS: 'CONTINUE_AT_ADS',
};

/** The unit the casualty stays at, or null when they are evacuated. */
export function stayUnit(p: EvacuationProcedure | null): LoginStation | null {
  return p === 'CONTINUE_AT_RAP'
    ? 'RAP'
    : p === 'CONTINUE_AT_ADS'
    ? 'ADS'
    : null;
}

/** The casualty stays where they are: no mode of evacuation is asked. */
export const staysAtUnit = (p: EvacuationProcedure | null): boolean =>
  stayUnit(p) !== null;

/** Where each unit may evacuate to: only facilities above it. */
const EVACUATE_FROM: Record<LoginStation, EvacuationProcedure[]> = {
  RAP: ['EVACUATE_TO_ADS', 'EVACUATE_TO_FSC', 'EVACUATE_TO_MH'],
  ADS: ['EVACUATE_TO_FSC', 'EVACUATE_TO_MH'],
};

/**
 * The choices shown to a medic at `unit`: continue treatment there, then
 * the facilities above it. A saved answer not in that list (the record was
 * made at another unit) is kept, so it stays visible and selected.
 */
export function proceduresFor(
  unit: LoginStation,
  current: EvacuationProcedure | null = null,
): (typeof PROCEDURES)[number][] {
  const offered = new Set<EvacuationProcedure>([
    CONTINUE_PROCEDURE[unit],
    ...EVACUATE_FROM[unit],
    ...(current ? [current] : []),
  ]);
  return PROCEDURES.filter(p => offered.has(p.value));
}

/** What the screen edits. */
export interface EvacuationForm {
  /** Next action for the casualty (Evacuation Procedure). */
  procedure: EvacuationProcedure | null;
  /** Evacuate to MH / CH / BH: which one, if the medic specifies it. */
  hospital?: HospitalType | null;
  /** Evacuate to MH / CH / BH: hospital name or any other detail. */
  destinationNote?: string;
  /** YYYY-MM-DD */
  date: string | null;
  /** HH:mm */
  time: string | null;
  assistedByMo: YesNo | null;
  assistedByNa: YesNo | null;
  /** Patient condition during evacuation, as a triage colour. */
  condition: TriageCategory | null;
  conditionNotes: string;
  mode: EvacuationMode | null;
}

export interface EvacuationRecord extends RecordEdit {
  id: string;
  assessmentId: string;
  handoverId: string | null;
  patientKeys: string[];
  patientLabel: string;
  recordedAt: string;
  recordedBy: string;
  /**
   * Next action chosen for the casualty. Null only on records saved before
   * the evacuation procedure was asked.
   */
  procedure: EvacuationProcedure | null;
  /** Evacuate to MH / CH / BH: MH, CH or BH when specified, else null. */
  hospital: HospitalType | null;
  /** Evacuate to MH / CH / BH: hospital name or other detail ('' if none). */
  destinationNote: string;
  /** ISO-8601 from the date + time of evacuation. */
  evacuatedAt: string;
  assistedByMo: boolean;
  assistedByNa: boolean;
  condition: TriageCategory;
  conditionNotes: string;
  /** Null when the casualty continues at the RAP (not evacuated). */
  mode: EvacuationMode | null;
}

/* ------------------------------ Validation ------------------------------ */

export type EvacuationErrors = Partial<Record<keyof EvacuationForm, string>>;

export type EvacuationValidation =
  | {
      ok: true;
      value: Pick<
        EvacuationRecord,
        | 'procedure'
        | 'hospital'
        | 'destinationNote'
        | 'evacuatedAt'
        | 'assistedByMo'
        | 'assistedByNa'
        | 'condition'
        | 'conditionNotes'
        | 'mode'
      >;
    }
  | { ok: false; errors: EvacuationErrors };

export function validateEvacuation(
  form: EvacuationForm,
  now: Date = new Date(),
): EvacuationValidation {
  const errors: EvacuationErrors = {};
  if (!form.procedure) {
    errors.procedure = 'Select the next action for this casualty.';
  }
  const staying = staysAtUnit(form.procedure);
  const what = staying ? 'decision' : 'evacuation';
  if (!form.date) {
    errors.date = `Select the date of ${what}.`;
  }
  if (!form.time) {
    errors.time = `Select the time of ${what}.`;
  }
  const at = combine(form.date, form.time);
  if (at && at.getTime() > now.getTime() + 60_000) {
    errors.time = `Date and time of ${what} cannot be in the future.`;
  }
  if (!form.assistedByMo) {
    errors.assistedByMo = 'Answer whether a medical officer assisted.';
  }
  if (!form.assistedByNa) {
    errors.assistedByNa = 'Answer whether a nursing assistant assisted.';
  }
  if (!form.condition) {
    errors.condition = 'Select the patient’s condition during evacuation.';
  }
  if (!form.mode && !staying) {
    errors.mode = 'Select the mode of evacuation.';
  }
  if (
    Object.keys(errors).length ||
    !form.procedure ||
    !at ||
    !form.assistedByMo ||
    !form.assistedByNa ||
    !form.condition ||
    (!form.mode && !staying)
  ) {
    return { ok: false, errors };
  }
  const hospitalAsked = asksHospital(form.procedure);
  return {
    ok: true,
    value: {
      procedure: form.procedure,
      hospital: hospitalAsked ? form.hospital ?? null : null,
      destinationNote: hospitalAsked ? (form.destinationNote ?? '').trim() : '',
      evacuatedAt: at.toISOString(),
      assistedByMo: form.assistedByMo === 'YES',
      assistedByNa: form.assistedByNa === 'YES',
      condition: form.condition,
      conditionNotes: form.conditionNotes.trim(),
      mode: staying ? null : form.mode,
    },
  };
}

/** One-line summary for the patient's history list. */
export function summariseEvacuation(r: EvacuationRecord): string {
  const assisted = [r.assistedByMo && 'MO', r.assistedByNa && 'NA'].filter(
    Boolean,
  );
  return [
    r.procedure ? procedureLabel(r.procedure, r.hospital) : '',
    r.destinationNote,
    r.mode ? `Evacuated by ${MODE_LABEL[r.mode]}` : '',
    `condition ${r.condition}`,
    assisted.length ? `assisted by ${assisted.join(' + ')}` : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

/* -------------------------------- Storage -------------------------------- */

const STORAGE_KEY = 'casevac.evacuations.v1';

/** History title once the evacuation record is complete. */
export const HANDED_OVER_TITLE = 'Evacuation — handed over';

const MODE_VALUES = new Set<string>(MODES.map(m => m.value));
const PROCEDURE_VALUES = new Set<string>(PROCEDURES.map(p => p.value));
const HOSPITAL_VALUES = new Set<string>(HOSPITALS.map(h => h.value));
const TRIAGE = new Set<string>(['RED', 'YELLOW', 'GREEN', 'BLACK']);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Brings a stored record up to the current shape; null if unusable. */
export function normaliseEvacuation(raw: unknown): EvacuationRecord | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const r = raw as Record<string, any>;
  const procedure: EvacuationProcedure | null = PROCEDURE_VALUES.has(
    r.procedure,
  )
    ? r.procedure
    : null;
  const mode: EvacuationMode | null = MODE_VALUES.has(r.mode) ? r.mode : null;
  if (
    typeof r.id !== 'string' ||
    typeof r.assessmentId !== 'string' ||
    // Only a casualty continuing at their unit has no mode of evacuation.
    (!mode && !staysAtUnit(procedure)) ||
    !TRIAGE.has(r.condition)
  ) {
    return null;
  }
  return {
    id: r.id,
    assessmentId: r.assessmentId,
    handoverId: typeof r.handoverId === 'string' ? r.handoverId : null,
    patientKeys: Array.isArray(r.patientKeys)
      ? r.patientKeys.filter((k: unknown) => typeof k === 'string')
      : [],
    patientLabel: str(r.patientLabel),
    recordedAt: str(r.recordedAt),
    recordedBy: str(r.recordedBy),
    ...readEdit(r),
    procedure,
    hospital:
      asksHospital(procedure) && HOSPITAL_VALUES.has(r.hospital)
        ? (r.hospital as HospitalType)
        : null,
    destinationNote: asksHospital(procedure) ? str(r.destinationNote) : '',
    evacuatedAt: str(r.evacuatedAt),
    assistedByMo: r.assistedByMo === true,
    assistedByNa: r.assistedByNa === true,
    condition: r.condition as TriageCategory,
    conditionNotes: str(r.conditionNotes),
    mode: staysAtUnit(procedure) ? null : mode,
  };
}

function newId(): string {
  return `EVC-${Date.now().toString(36).toUpperCase()}-${Math.floor(
    Math.random() * 1e6,
  )
    .toString(36)
    .toUpperCase()}`;
}

export class EvacuationStore {
  constructor(
    private readonly storage: KeyValueStorage = AsyncStorage,
    private readonly history: PatientHistoryStore = getPatientHistoryStore(),
  ) {}

  async list(): Promise<EvacuationRecord[]> {
    try {
      const raw = await this.storage.getItem(STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed)
        ? parsed
            .map(normaliseEvacuation)
            .filter((r): r is EvacuationRecord => r !== null)
        : [];
    } catch {
      return [];
    }
  }

  async findByAssessment(
    assessmentId: string,
  ): Promise<EvacuationRecord | null> {
    const matches = (await this.list()).filter(
      r => r.assessmentId === assessmentId,
    );
    return matches.length ? matches[matches.length - 1] : null;
  }

  /** Adds records received from another tablet (original IDs kept). */
  async importRecords(records: unknown[]): Promise<number> {
    const all = await this.list();
    const ids = new Set(all.map(r => r.id));
    const add = records
      .map(normaliseEvacuation)
      .filter((r): r is EvacuationRecord => r !== null && !ids.has(r.id));
    if (add.length) {
      await this.storage.setItem(STORAGE_KEY, JSON.stringify([...all, ...add]));
    }
    return add.length;
  }

  /** Saves the final step and marks the evacuation handed over. */
  async save(
    data: Extract<EvacuationValidation, { ok: true }>['value'],
    meta: {
      assessmentId: string;
      handoverId: string | null;
      patientKeys: string[];
      patientLabel: string;
      recordedBy: string;
    },
  ): Promise<EvacuationRecord> {
    const record: EvacuationRecord = {
      id: newId(),
      recordedAt: new Date().toISOString(),
      ...meta,
      ...data,
    };
    const all = await this.list();
    await this.storage.setItem(STORAGE_KEY, JSON.stringify([...all, record]));

    // Same history entry as the rest of the evacuation.
    const existing = await this.history.get(record.assessmentId);
    await this.history.upsert({
      id: record.assessmentId,
      patientKeys: Array.from(
        new Set([...(existing?.patientKeys ?? []), ...record.patientKeys]),
      ),
      at: existing?.at ?? record.recordedAt,
      title: HANDED_OVER_TITLE,
      detail: [summariseEvacuation(record), existing?.detail]
        .filter(Boolean)
        .join(' · '),
      recordedBy: existing?.recordedBy ?? record.recordedBy,
    });
    return record;
  }

  /**
   * Replaces the answers of the saved final step (going back to correct
   * it). Id, links, author and time recorded stay; the caller refreshes the
   * history.
   */
  async update(
    id: string,
    data: Extract<EvacuationValidation, { ok: true }>['value'],
    editedBy?: string,
  ): Promise<EvacuationRecord> {
    const all = await this.list();
    const i = all.findIndex(r => r.id === id);
    if (i < 0) {
      throw new Error(`Evacuation ${id} is not saved on this tablet`);
    }
    const record = stampEdit(all[i], { ...all[i], ...data }, editedBy);
    all[i] = record;
    await this.storage.setItem(STORAGE_KEY, JSON.stringify(all));
    return record;
  }
}

let defaultStore: EvacuationStore | null = null;
export function getEvacuationStore(): EvacuationStore {
  defaultStore ??= new EvacuationStore();
  return defaultStore;
}
