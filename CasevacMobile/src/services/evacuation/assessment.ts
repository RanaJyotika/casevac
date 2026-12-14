/**
 * Initial Casualty Assessment (screen 4) — form model, validation, storage.
 *
 * Saved on this tablet with the patient's keys, and summarised as an entry in
 * the patient's previous history (screen 3). Every field except the
 * consciousness question is optional: an incomplete assessment recorded now is
 * worth more than a complete one recorded late. Numbers are range-checked to
 * catch typos, not to judge clinically.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { TriageCategory } from '../../types';
import {
  readTreatingDoctor,
  type TreatingDoctor,
} from '../account/doctorList';
import {
  getPatientHistoryStore,
  type PatientHistoryStore,
} from '../patients/historyStore';
import {
  readEdit,
  readEnteredInError,
  stampEdit,
  type EnteredInError,
  type RecordEdit,
} from './audit';

/* --------------------------------- Model --------------------------------- */

/** Mechanisms of injury, grouped as the form shows them. */
export const MOI_GROUPS = [
  {
    key: 'blast',
    title: 'Blast / Explosion',
    options: [
      'IED',
      'Landmine',
      'Grenade',
      'Artillery / Shelling',
      'Rocket / RPG',
      'Other Explosion',
    ],
  },
  {
    key: 'penetrating',
    title: 'Bullet / Sharp Object',
    options: ['Gunshot', 'Fragmentation / Shrapnel', 'Stab / Sharp Object'],
  },
  {
    key: 'impact',
    title: 'Accident / Impact',
    options: [
      'Fall',
      'Vehicle Accident',
      'Crush',
      'Hit by Object',
      'Physical Assault',
    ],
  },
  {
    key: 'exposure',
    title: 'Burn / Exposure',
    options: [
      'Heat / Fire Burn',
      'Electrical Injury',
      'Chemical Exposure',
      'Extreme Heat / Cold',
    ],
  },
  {
    key: 'other',
    title: 'Other',
    options: [
      'Drowning / Submersion',
      'Animal Bite / Sting',
      'Other Mechanism',
    ],
  },
] as const;
export type MoiGroup = (typeof MOI_GROUPS)[number];
export type MoiGroupKey = MoiGroup['key'];

/** Recorded when nobody can say how the casualty was injured. */
export const MOI_UNKNOWN = 'Unknown / Not Known' as const;
/** Needs a description, which is saved in its place. */
export const MOI_OTHER = 'Other Mechanism' as const;

export type Mechanism = MoiGroup['options'][number] | typeof MOI_UNKNOWN;

/** Every option, in form order. */
export const MOI_OPTIONS: readonly Mechanism[] = [
  ...MOI_GROUPS.flatMap(g => g.options),
  MOI_UNKNOWN,
];

/**
 * Labels saved by earlier builds that mean exactly a current option. Used
 * when a saved assessment is reopened for correction, so its box is ticked.
 */
export const LEGACY_MOI: Readonly<Record<string, Mechanism>> = {
  Fragmentation: 'Fragmentation / Shrapnel',
  'Vehicle accident': 'Vehicle Accident',
  Burn: 'Heat / Fire Burn',
  Unknown: MOI_UNKNOWN,
};

/** Earlier labels with no exact current option, but a clear group. */
const LEGACY_GROUP: Readonly<Record<string, MoiGroupKey>> = {
  'Blast / IED': 'blast',
};

/**
 * The group a saved mechanism belongs to: "unknown" for Unknown, "other" for
 * free text (an "Other Mechanism" description).
 */
export function mechanismGroup(label: string): MoiGroupKey | 'unknown' {
  const current = LEGACY_MOI[label] ?? label;
  if (current === MOI_UNKNOWN) {
    return 'unknown';
  }
  const group = MOI_GROUPS.find(g =>
    (g.options as readonly string[]).includes(current),
  );
  return group?.key ?? LEGACY_GROUP[label] ?? 'other';
}

/**
 * The selection after tapping `option`. "Unknown" cannot sit beside a known
 * mechanism: choosing it clears the others, and choosing any other mechanism
 * clears "Unknown".
 */
export function toggleMechanismIn(
  current: readonly Mechanism[],
  option: Mechanism,
): Mechanism[] {
  if (current.includes(option)) {
    return current.filter(m => m !== option);
  }
  if (option === MOI_UNKNOWN) {
    return [MOI_UNKNOWN];
  }
  return [...current.filter(m => m !== MOI_UNKNOWN), option];
}

export const MARCH_ITEMS = [
  { key: 'M', label: 'Massive Haemorrhage' },
  { key: 'A', label: 'Airway' },
  { key: 'R', label: 'Respiration' },
  { key: 'C', label: 'Circulation' },
  { key: 'H', label: 'Hypothermia / Head Injury' },
] as const;
export type MarchKey = (typeof MARCH_ITEMS)[number]['key'];

export type SystemicExam = 'RECORDABLE' | 'NOT_RECORDABLE';

/* ------------------------------ Temperature ------------------------------ */

export type TempUnit = 'F' | 'C';
export const TEMP_UNITS: readonly TempUnit[] = ['F', 'C'];
/** Unit the form starts in. */
export const DEFAULT_TEMP_UNIT: TempUnit = 'F';
/** Accepted readings (typo check, not a clinical judgement): 25–45 °C. */
const TEMP_RANGE: Record<TempUnit, { min: number; max: number }> = {
  C: { min: 25, max: 45 },
  F: { min: 77, max: 113 },
};

const round1 = (n: number) => Math.round(n * 10) / 10;
/** °C → °F, to one decimal. */
export const celsiusToFahrenheit = (c: number) => round1((c * 9) / 5 + 32);
/** °F → °C, to one decimal. */
export const fahrenheitToCelsius = (f: number) => round1(((f - 32) * 5) / 9);

/**
 * The unit a form's temperature is typed in: °F unless the medic chose °C.
 * (Drafts saved before the unit choice existed have none. A °C number left
 * in one fails the °F range check, so it is caught, not misread.)
 */
export const formTempUnit = (form: AssessmentForm): TempUnit =>
  form.tempUnit ?? DEFAULT_TEMP_UNIT;

/** What the screen edits — text as typed, converted on save. */
export interface AssessmentForm {
  /**
   * The casualty's unit: starts as the wristband / registration says and can
   * be corrected. Undefined in drafts and records from earlier builds.
   */
  patientUnit?: string;
  treatingDoctor?: TreatingDoctor | null;
  conscious: 'YES' | 'NO' | null;
  /** YYYY-MM-DD */
  occurredDate: string | null;
  /** HH:mm (24 h internally; shown as 12 h with AM/PM) */
  occurredTime: string | null;
  /**
   * Not shown. Date and time of occurrence and time of injury were once
   * separate fields; they mean the same, so the form now asks once (date
   * and time of injury, above). This only carries a separate time of injury
   * from an earlier record or draft, so editing never drops it.
   */
  injuryTime: string | null;
  /** Every mechanism that applies (multi-select). */
  mechanisms: Mechanism[];
  mechanismOther: string;
  /** With Unknown: what was seen or reported, without guessing a cause. */
  mechanismUnknownDetails: string;
  injuryCount: string;
  status: TriageCategory | null;
  march: Record<MarchKey, boolean>;
  additionalInjury: string;
  hr: string;
  rr: string;
  bpSys: string;
  bpDia: string;
  spo2: string;
  /** As typed, in `tempUnit`. */
  temp: string;
  tempUnit: TempUnit;
  systemicExam: SystemicExam | null;
  rs: string;
  cvs: string;
  pa: string;
  cns: string;
  additionalInfo: string;
}

export const EMPTY_ASSESSMENT: AssessmentForm = {
  conscious: null,
  occurredDate: null,
  occurredTime: null,
  injuryTime: null,
  mechanisms: [],
  mechanismOther: '',
  mechanismUnknownDetails: '',
  injuryCount: '',
  status: null,
  march: { M: false, A: false, R: false, C: false, H: false },
  additionalInjury: '',
  hr: '',
  rr: '',
  bpSys: '',
  bpDia: '',
  spo2: '',
  temp: '',
  tempUnit: DEFAULT_TEMP_UNIT,
  systemicExam: null,
  rs: '',
  cvs: '',
  pa: '',
  cns: '',
  additionalInfo: '',
};

/** Saved record. */
export interface InitialAssessment extends RecordEdit {
  id: string;
  /** Keys the patient is known by (UUID, PAT-…, TEMP-…). */
  patientKeys: string[];
  patientLabel: string;
  recordedAt: string;
  recordedBy: string;
  /**
   * The casualty's unit for this evacuation, as confirmed or corrected by the
   * medic ('' = left blank). Absent on records from earlier builds: the unit
   * then comes from the directory or registration.
   */
  patientUnit?: string;
  /** Absent when no doctor was selected. */
  treatingDoctor?: TreatingDoctor;
  /** Set when the whole evacuation was marked entered in error ("deleted"). */
  enteredInError?: EnteredInError;
  conscious: boolean;
  incident: {
    /** ISO-8601, from the date and time of injury; null if not given. */
    occurredAt: string | null;
    /**
     * HH:mm or null. The time of `occurredAt`, kept for tablets on earlier
     * builds; differs only in records made when it was a separate field.
     */
    injuryTime: string | null;
    /**
     * Every mechanism selected; "Other Mechanism" is replaced by its
     * description.
     */
    mechanisms: string[];
    /** When the mechanism is Unknown: what is known. Empty otherwise. */
    unknownDetails: string;
    injuryCount: number | null;
    status: TriageCategory | null;
  };
  march: { checked: MarchKey[]; additionalInjury: string };
  vitals: {
    hr: number | null;
    rr: number | null;
    bpSys: number | null;
    bpDia: number | null;
    spo2: number | null;
    /**
     * Body temperature, kept in both units. `tempUnit` is the one shown first
     * and when the record is reopened: the unit the medic typed in (°F unless
     * they chose °C). All null if not recorded.
     */
    tempC: number | null;
    tempF: number | null;
    tempUnit: TempUnit | null;
    systemicExam: SystemicExam | null;
    rs: string;
    cvs: string;
    pa: string;
    cns: string;
  };
  additionalInfo: string;
}

/* ------------------------------ Formatting ------------------------------ */

const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');

export const pad2 = (n: number) => String(n).padStart(2, '0');

export function toDateValue(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function toTimeValue(d: Date): string {
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** "13 Nov 2026" */
export function formatDateLabel(value: string): string {
  const [y, m, d] = value.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

/** "2:05 PM" from "14:05" */
export function formatTime12(value: string): string {
  const [h, m] = value.split(':').map(Number);
  const suffix = h < 12 ? 'AM' : 'PM';
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour}:${pad2(m)} ${suffix}`;
}

/** Local Date from YYYY-MM-DD + HH:mm (either may be missing). */
export function combine(date: string | null, time: string | null): Date | null {
  if (!date) {
    return null;
  }
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = (time ?? '00:00').split(':').map(Number);
  return new Date(y, m - 1, d, hh, mm);
}

/* ------------------------------ Validation ------------------------------ */

export type AssessmentErrors = Partial<Record<keyof AssessmentForm, string>>;

function number(
  errors: AssessmentErrors,
  key: keyof AssessmentForm,
  raw: string,
  {
    min,
    max,
    decimals = 0,
    label,
  }: { min: number; max: number; decimals?: number; label: string },
): number | null {
  const text = raw.trim();
  if (!text) {
    return null;
  }
  const pattern = decimals ? /^\d{1,3}([.,]\d{1,2})?$/ : /^\d{1,3}$/;
  const value = Number(text.replace(',', '.'));
  if (
    !pattern.test(text) ||
    Number.isNaN(value) ||
    value < min ||
    value > max
  ) {
    errors[key] = `${label}: enter ${
      decimals ? 'a number' : 'a whole number'
    } from ${min} to ${max}.`;
    return null;
  }
  return value;
}

export type AssessmentValidation =
  | {
      ok: true;
      value: Omit<
        InitialAssessment,
        | 'id'
        | 'patientKeys'
        | 'patientLabel'
        | 'recordedAt'
        | 'recordedBy'
        | 'enteredInError'
        | keyof RecordEdit
      >;
    }
  | { ok: false; errors: AssessmentErrors };

export function validateAssessment(
  form: AssessmentForm,
  now: Date = new Date(),
): AssessmentValidation {
  const errors: AssessmentErrors = {};
  if (!form.conscious) {
    errors.conscious =
      'Answer whether the casualty is conscious and able to provide details.';
  }

  const occurred = combine(form.occurredDate, form.occurredTime);
  if (!form.occurredDate && form.occurredTime) {
    errors.occurredDate = 'Select the date of injury for this time.';
  } else if (occurred && occurred.getTime() > now.getTime() + 60_000) {
    errors.occurredDate = 'Date and time of injury cannot be in the future.';
  }

  if (form.mechanisms.includes(MOI_OTHER) && !form.mechanismOther.trim()) {
    errors.mechanismOther = 'Describe the mechanism of injury.';
  }
  const patientUnit = form.patientUnit?.trim();
  if (patientUnit && patientUnit.length > 80) {
    errors.patientUnit = 'Unit is too long (80 characters max).';
  }
  const injuryCount = number(errors, 'injuryCount', form.injuryCount, {
    min: 0,
    max: 99,
    label: 'Number of injuries',
  });

  const hr = number(errors, 'hr', form.hr, { min: 0, max: 300, label: 'HR' });
  const rr = number(errors, 'rr', form.rr, { min: 0, max: 80, label: 'RR' });
  const bpSys = number(errors, 'bpSys', form.bpSys, {
    min: 0,
    max: 300,
    label: 'BP systolic',
  });
  const bpDia = number(errors, 'bpDia', form.bpDia, {
    min: 0,
    max: 200,
    label: 'BP diastolic',
  });
  if (!errors.bpSys && !errors.bpDia && (bpSys === null) !== (bpDia === null)) {
    errors.bpSys = 'Enter both systolic and diastolic, or leave BP blank.';
  }
  const spo2 = number(errors, 'spo2', form.spo2, {
    min: 0,
    max: 100,
    label: 'SpO₂',
  });
  const tempUnit = formTempUnit(form);
  const temp = number(errors, 'temp', form.temp, {
    ...TEMP_RANGE[tempUnit],
    decimals: 1,
    label: `Temperature (°${tempUnit})`,
  });
  const tempC =
    temp === null ? null : tempUnit === 'C' ? temp : fahrenheitToCelsius(temp);
  const tempF =
    temp === null ? null : tempUnit === 'F' ? temp : celsiusToFahrenheit(temp);

  if (Object.keys(errors).length) {
    return { ok: false, errors };
  }
  const recordable = form.systemicExam === 'RECORDABLE';
  return {
    ok: true,
    value: {
      patientUnit,
      treatingDoctor: form.treatingDoctor ?? undefined,
      conscious: form.conscious === 'YES',
      incident: {
        occurredAt: occurred ? occurred.toISOString() : null,
        injuryTime: form.injuryTime ?? form.occurredTime,
        // Kept in the order of MOI_OPTIONS, whatever order they were tapped.
        mechanisms: MOI_OPTIONS.filter(o => form.mechanisms.includes(o)).map(
          o => (o === MOI_OTHER ? form.mechanismOther.trim() : o),
        ),
        unknownDetails: form.mechanisms.includes(MOI_UNKNOWN)
          ? form.mechanismUnknownDetails.trim()
          : '',
        injuryCount,
        status: form.status,
      },
      march: {
        checked: (Object.keys(form.march) as MarchKey[]).filter(
          k => form.march[k],
        ),
        additionalInjury: form.additionalInjury.trim(),
      },
      vitals: {
        hr,
        rr,
        bpSys,
        bpDia,
        spo2,
        tempC,
        tempF,
        tempUnit: temp === null ? null : tempUnit,
        systemicExam: form.systemicExam,
        rs: recordable ? form.rs.trim() : '',
        cvs: recordable ? form.cvs.trim() : '',
        pa: recordable ? form.pa.trim() : '',
        cns: recordable ? form.cns.trim() : '',
      },
      additionalInfo: form.additionalInfo.trim(),
    },
  };
}

/** One-line summary for the patient's history list. */
export function summarise(a: InitialAssessment): string {
  const parts: string[] = [];
  if (a.incident.status) {
    parts.push(a.incident.status);
  }
  if (a.incident.mechanisms.length) {
    parts.push(a.incident.mechanisms.join(', '));
  }
  if (a.incident.injuryCount !== null) {
    parts.push(
      `${a.incident.injuryCount} ${
        a.incident.injuryCount === 1 ? 'injury' : 'injuries'
      }`,
    );
  }
  if (a.march.checked.length) {
    parts.push(`MARCH: ${a.march.checked.join(', ')}`);
  }
  const v = a.vitals;
  if (v.hr !== null) {
    parts.push(`HR ${v.hr}`);
  }
  if (v.bpSys !== null && v.bpDia !== null) {
    parts.push(`BP ${v.bpSys}/${v.bpDia}`);
  }
  if (v.spo2 !== null) {
    parts.push(`SpO₂ ${v.spo2}%`);
  }
  parts.push(a.conscious ? 'Conscious' : 'Not able to give details');
  return parts.join(' · ');
}

/* -------------------------------- Storage -------------------------------- */

const STORAGE_KEY = 'casevac.assessments.v1';

export interface KeyValueStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

function newId(): string {
  return `ASM-${Date.now().toString(36).toUpperCase()}-${Math.floor(
    Math.random() * 1e6,
  )
    .toString(36)
    .toUpperCase()}`;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const strOrNull = (v: unknown): string | null =>
  typeof v === 'string' && v ? v : null;
const numOrNull = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;

/**
 * Brings a stored record up to the current shape. Records saved by earlier
 * builds (e.g. a single `incident.mechanism` instead of `mechanisms`) or with
 * missing fields must still open — a missing value reads as not recorded,
 * never as something invented.
 */
/**
 * Temperature in both units. Records from earlier builds hold one `temp`,
 * always typed in °C.
 */
function normaliseTemp(
  vitals: Record<string, any>,
): Pick<InitialAssessment['vitals'], 'tempC' | 'tempF' | 'tempUnit'> {
  let tempC = numOrNull(vitals.tempC) ?? numOrNull(vitals.temp);
  let tempF = numOrNull(vitals.tempF);
  if (tempC === null && tempF === null) {
    return { tempC: null, tempF: null, tempUnit: null };
  }
  tempF ??= celsiusToFahrenheit(tempC!);
  tempC ??= fahrenheitToCelsius(tempF);
  // Earlier records have no unit: shown in °F, the default (one-decimal
  // °C → °F → °C comes back unchanged, so nothing is lost on re-saving).
  const unit: TempUnit =
    vitals.tempUnit === 'F' || vitals.tempUnit === 'C'
      ? vitals.tempUnit
      : DEFAULT_TEMP_UNIT;
  return { tempC, tempF, tempUnit: unit };
}

/** "98.6 °F (37.0 °C)": the unit typed first. Null if not recorded. */
export function formatTemperature(
  vitals: Pick<InitialAssessment['vitals'], 'tempC' | 'tempF' | 'tempUnit'>,
): string | null {
  if (vitals.tempC === null || vitals.tempF === null) {
    return null;
  }
  const c = `${vitals.tempC.toFixed(1)} °C`;
  const f = `${vitals.tempF.toFixed(1)} °F`;
  return vitals.tempUnit === 'C' ? `${c} (${f})` : `${f} (${c})`;
}

export function normaliseAssessment(raw: unknown): InitialAssessment | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const r = raw as Record<string, any>;
  if (typeof r.id !== 'string') {
    return null;
  }
  const incident = (r.incident ?? {}) as Record<string, any>;
  const march = (r.march ?? {}) as Record<string, any>;
  const vitals = (r.vitals ?? {}) as Record<string, any>;
  const mechanisms: string[] = Array.isArray(incident.mechanisms)
    ? incident.mechanisms.filter((m: unknown) => typeof m === 'string' && m)
    : typeof incident.mechanism === 'string' && incident.mechanism
    ? [incident.mechanism]
    : [];
  const validKeys = new Set<string>(MARCH_ITEMS.map(i => i.key));
  const status = ['RED', 'YELLOW', 'GREEN', 'BLACK'].includes(incident.status)
    ? (incident.status as TriageCategory)
    : null;
  const se =
    vitals.systemicExam === 'RECORDABLE' ||
    vitals.systemicExam === 'NOT_RECORDABLE'
      ? (vitals.systemicExam as SystemicExam)
      : null;
  const treatingDoctor = readTreatingDoctor(r.treatingDoctor);
  const enteredInError = readEnteredInError(r.enteredInError);
  return {
    id: r.id,
    patientKeys: Array.isArray(r.patientKeys)
      ? r.patientKeys.filter((k: unknown) => typeof k === 'string')
      : [],
    patientLabel: str(r.patientLabel),
    recordedAt: str(r.recordedAt),
    recordedBy: str(r.recordedBy),
    // Only when present: an untouched older record keeps its exact content,
    // so sync does not see it as edited and send it again.
    ...(typeof r.patientUnit === 'string'
      ? { patientUnit: r.patientUnit }
      : {}),
    ...(treatingDoctor ? { treatingDoctor } : {}),
    ...(enteredInError ? { enteredInError } : {}),
    ...readEdit(r),
    conscious: r.conscious === true,
    incident: {
      occurredAt: strOrNull(incident.occurredAt),
      injuryTime: strOrNull(incident.injuryTime),
      mechanisms,
      unknownDetails: str(incident.unknownDetails),
      injuryCount: numOrNull(incident.injuryCount),
      status,
    },
    march: {
      checked: Array.isArray(march.checked)
        ? (march.checked.filter((k: unknown) =>
            validKeys.has(k as string),
          ) as MarchKey[])
        : [],
      additionalInjury: str(march.additionalInjury),
    },
    vitals: {
      hr: numOrNull(vitals.hr),
      rr: numOrNull(vitals.rr),
      bpSys: numOrNull(vitals.bpSys),
      bpDia: numOrNull(vitals.bpDia),
      spo2: numOrNull(vitals.spo2),
      ...normaliseTemp(vitals),
      systemicExam: se,
      rs: str(vitals.rs),
      cvs: str(vitals.cvs),
      pa: str(vitals.pa),
      cns: str(vitals.cns),
    },
    additionalInfo: str(r.additionalInfo),
  };
}

export class AssessmentStore {
  constructor(
    private readonly storage: KeyValueStorage = AsyncStorage,
    private readonly history: PatientHistoryStore = getPatientHistoryStore(),
  ) {}

  async list(): Promise<InitialAssessment[]> {
    try {
      const raw = await this.storage.getItem(STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed)
        ? parsed
            .map(normaliseAssessment)
            .filter((a): a is InitialAssessment => a !== null)
        : [];
    } catch {
      return [];
    }
  }

  /**
   * Adds records received from another tablet, keeping their original IDs.
   * Records already on this tablet are left as they are.
   */
  async importRecords(records: unknown[]): Promise<number> {
    const all = await this.list();
    const ids = new Set(all.map(r => r.id));
    const add = records
      .map(normaliseAssessment)
      .filter((r): r is InitialAssessment => r !== null && !ids.has(r.id));
    if (add.length) {
      await this.storage.setItem(STORAGE_KEY, JSON.stringify([...all, ...add]));
    }
    return add.length;
  }

  /** The saved assessment behind a history entry (same id), if any. */
  async get(id: string): Promise<InitialAssessment | null> {
    return (await this.list()).find(a => a.id === id) ?? null;
  }

  /** Saves the assessment and adds it to the patient's history. */
  async save(
    data: Extract<AssessmentValidation, { ok: true }>['value'],
    meta: { patientKeys: string[]; patientLabel: string; recordedBy: string },
  ): Promise<InitialAssessment> {
    const record: InitialAssessment = {
      id: newId(),
      recordedAt: new Date().toISOString(),
      ...meta,
      ...data,
    };
    const all = await this.list();
    await this.storage.setItem(STORAGE_KEY, JSON.stringify([...all, record]));
    await this.history.add({
      id: record.id,
      patientKeys: record.patientKeys,
      at: record.recordedAt,
      title: 'Initial casualty assessment',
      detail: summarise(record),
      recordedBy: record.recordedBy,
    });
    return record;
  }

  /**
   * Replaces the answers of a saved assessment (going back to correct it).
   * The id, patient, author and time recorded stay, so later steps that
   * point at this assessment still do. The caller refreshes the history.
   */
  async update(
    id: string,
    data: Extract<AssessmentValidation, { ok: true }>['value'],
    editedBy?: string,
  ): Promise<InitialAssessment> {
    return this.change(id, old => ({ ...old, ...data }), editedBy);
  }

  /** Marks the evacuation entered in error, or (null) restores it. */
  async setEnteredInError(
    id: string,
    mark: EnteredInError | null,
    editedBy: string,
  ): Promise<InitialAssessment> {
    return this.change(
      id,
      old => ({ ...old, enteredInError: mark ?? undefined }),
      editedBy,
    );
  }

  private async change(
    id: string,
    edit: (old: InitialAssessment) => InitialAssessment,
    editedBy?: string,
  ): Promise<InitialAssessment> {
    const all = await this.list();
    const i = all.findIndex(a => a.id === id);
    if (i < 0) {
      throw new Error(`Assessment ${id} is not saved on this tablet`);
    }
    const record = stampEdit(all[i], edit(all[i]), editedBy);
    all[i] = record;
    await this.storage.setItem(STORAGE_KEY, JSON.stringify(all));
    return record;
  }
}

let defaultStore: AssessmentStore | null = null;
export function getAssessmentStore(): AssessmentStore {
  defaultStore ??= new AssessmentStore();
  return defaultStore;
}
