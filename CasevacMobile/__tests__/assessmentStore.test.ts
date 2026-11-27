/**
 * Saved assessments must open in the read-only history report even when an
 * earlier build saved them in an older shape.
 */
import {
  AssessmentStore,
  EMPTY_ASSESSMENT,
  formatTemperature,
  mechanismGroup,
  normaliseAssessment,
  toggleMechanismIn,
  validateAssessment,
} from '../src/services/evacuation/assessment';
import { assessmentToForm } from '../src/services/evacuation/editing';
import {
  InterventionsStore,
  emptyInterventions,
  validateInterventions,
} from '../src/services/evacuation/interventions';
import { PatientHistoryStore } from '../src/services/patients/historyStore';

function memoryStorage(initial: Record<string, string> = {}) {
  const data = { ...initial };
  return {
    getItem: async (key: string) => data[key] ?? null,
    setItem: async (key: string, value: string) => {
      data[key] = value;
    },
  };
}

// Shape written by the first build of screen 4 (single `mechanism`).
const OLD_RECORD = {
  id: 'ASM-OLD-1',
  patientKeys: ['PAT-00042'],
  patientLabel: 'Test Soldier (PAT-00042)',
  recordedAt: '2026-11-13T10:00:00.000Z',
  recordedBy: 'MED-00003',
  conscious: true,
  incident: {
    occurredAt: null,
    injuryTime: '09:30',
    mechanism: 'Gunshot',
    injuryCount: 1,
    status: 'RED',
  },
  march: { checked: ['M'], additionalInjury: '' },
  vitals: {
    hr: 110,
    rr: null,
    bpSys: null,
    bpDia: null,
    spo2: null,
    temp: null,
    systemicExam: null,
    rs: '',
    cvs: '',
    pa: '',
    cns: '',
  },
  additionalInfo: '',
};

test('an assessment saved in the older shape is upgraded when read', async () => {
  const store = new AssessmentStore(
    memoryStorage({ 'casevac.assessments.v1': JSON.stringify([OLD_RECORD]) }),
    new PatientHistoryStore(memoryStorage()),
  );
  const a = await store.get('ASM-OLD-1');
  expect(a).not.toBeNull();
  expect(a!.incident.mechanisms).toEqual(['Gunshot']);
  expect(a!.incident.status).toBe('RED');
  expect(a!.vitals.hr).toBe(110);
});

test('saving interventions extends the assessment’s history entry, not a second one', async () => {
  const history = new PatientHistoryStore(memoryStorage());
  const storage = memoryStorage();
  const assessments = new AssessmentStore(storage, history);
  const interventions = new InterventionsStore(storage, history);

  const a = validateAssessment({
    ...EMPTY_ASSESSMENT,
    conscious: 'YES',
    hr: '98',
  });
  if (!a.ok) {
    throw new Error('fixture should be valid');
  }
  const saved = await assessments.save(a.value, {
    patientKeys: ['PAT-00042'],
    patientLabel: 'Test Soldier (PAT-00042)',
    recordedBy: 'MED-00003',
  });
  const i = validateInterventions({
    ...emptyInterventions('GREEN'),
    triage: 'YELLOW',
    airway: 'YES',
  });
  if (!i.ok) {
    throw new Error('fixture should be valid');
  }
  const r = await interventions.save(i.value, {
    assessmentId: saved.id,
    initialStatus: 'GREEN',
    patientKeys: ['PAT-00042'],
    patientLabel: 'Test Soldier (PAT-00042)',
    recordedBy: 'MED-00003',
  });

  const entries = await history.listFor(['PAT-00042']);
  expect(entries).toHaveLength(1);
  expect(entries[0].id).toBe(saved.id);
  expect(entries[0].title).toBe('Assessment, interventions & triage');
  expect(entries[0].detail).toContain('YELLOW (priority 2)');
  expect(entries[0].detail).toContain('HR 98');
  expect((await interventions.findByAssessment(saved.id))?.id).toBe(r.id);
});

test('missing or broken fields read as not recorded, never crash', () => {
  const a = normaliseAssessment({ id: 'ASM-BARE' });
  expect(a).not.toBeNull();
  expect(a!.incident.mechanisms).toEqual([]);
  expect(a!.march.checked).toEqual([]);
  expect(a!.vitals.hr).toBeNull();
  expect(a!.incident.status).toBeNull();
  expect(normaliseAssessment(null)).toBeNull();
  expect(normaliseAssessment({ noId: true })).toBeNull();
});

test('"Unknown / Not Known" excludes the known mechanisms, and vice versa', () => {
  expect(
    toggleMechanismIn(['Gunshot', 'Heat / Fire Burn'], 'Unknown / Not Known'),
  ).toEqual(['Unknown / Not Known']);
  expect(
    toggleMechanismIn(['Unknown / Not Known'], 'Chemical Exposure'),
  ).toEqual(['Chemical Exposure']);
  expect(toggleMechanismIn(['Gunshot'], 'Animal Bite / Sting')).toEqual([
    'Gunshot',
    'Animal Bite / Sting',
  ]);
  expect(
    toggleMechanismIn(['Unknown / Not Known'], 'Unknown / Not Known'),
  ).toEqual([]);
  expect(toggleMechanismIn(['Gunshot', 'Crush'], 'Gunshot')).toEqual(['Crush']);
});

test('mechanisms are saved in form order; Other is saved as its description', () => {
  const r = validateAssessment({
    ...EMPTY_ASSESSMENT,
    conscious: 'YES',
    mechanisms: ['Other Mechanism', 'Chemical Exposure', 'Grenade'],
    mechanismOther: 'Rope injury',
    mechanismUnknownDetails: 'ignored unless Unknown',
  });
  expect(r.ok).toBe(true);
  expect(r.ok && r.value.incident.mechanisms).toEqual([
    'Grenade',
    'Chemical Exposure',
    'Rope injury',
  ]);
  expect(r.ok && r.value.incident.unknownDetails).toBe('');
});

test('Unknown keeps what is known, and it comes back when reopened', () => {
  const r = validateAssessment({
    ...EMPTY_ASSESSMENT,
    conscious: 'NO',
    mechanisms: ['Unknown / Not Known'],
    mechanismUnknownDetails: '  Found near a vehicle, no witnesses ',
  });
  if (!r.ok) {
    throw new Error('should be valid');
  }
  expect(r.value.incident.mechanisms).toEqual(['Unknown / Not Known']);
  expect(r.value.incident.unknownDetails).toBe(
    'Found near a vehicle, no witnesses',
  );
  const form = assessmentToForm({
    id: 'ASM-1',
    patientKeys: [],
    patientLabel: '',
    recordedAt: '',
    recordedBy: '',
    ...r.value,
  });
  expect(form.mechanisms).toEqual(['Unknown / Not Known']);
  expect(form.mechanismUnknownDetails).toBe(
    'Found near a vehicle, no witnesses',
  );
});

test('labels from earlier builds reopen as the matching option, or as Other text', () => {
  const old = normaliseAssessment({
    ...OLD_RECORD,
    incident: {
      ...OLD_RECORD.incident,
      mechanism: undefined,
      mechanisms: ['Fragmentation', 'Burn', 'Blast / IED'],
    },
  })!;
  expect(old.incident.unknownDetails).toBe('');
  const form = assessmentToForm(old);
  expect(form.mechanisms).toEqual([
    'Fragmentation / Shrapnel',
    'Heat / Fire Burn',
    'Other Mechanism',
  ]);
  expect(form.mechanismOther).toBe('Blast / IED');
  expect(mechanismGroup('Blast / IED')).toBe('blast');
  expect(mechanismGroup('Vehicle accident')).toBe('impact');
  expect(mechanismGroup('Snake bite')).toBe('other');
  expect(mechanismGroup('Unknown / Not Known')).toBe('unknown');
});

describe('temperature', () => {
  const withTemp = (temp: string, tempUnit?: 'F' | 'C') =>
    validateAssessment({
      ...EMPTY_ASSESSMENT,
      conscious: 'YES',
      temp,
      ...(tempUnit ? { tempUnit } : {}),
    });

  test('the form starts in °F', () => {
    expect(EMPTY_ASSESSMENT.tempUnit).toBe('F');
  });

  test('°F as typed is saved in both units', () => {
    const r = withTemp('98.6');
    expect(r.ok && r.value.vitals).toMatchObject({
      tempF: 98.6,
      tempC: 37,
      tempUnit: 'F',
    });
  });

  test('°C as typed is saved in both units', () => {
    const r = withTemp('38,5', 'C');
    expect(r.ok && r.value.vitals).toMatchObject({
      tempC: 38.5,
      tempF: 101.3,
      tempUnit: 'C',
    });
  });

  test('the range follows the unit', () => {
    const f = withTemp('37.2');
    expect(f.ok).toBe(false);
    expect(!f.ok && f.errors.temp).toBe(
      'Temperature (°F): enter a number from 77 to 113.',
    );
    expect(withTemp('37.2', 'C').ok).toBe(true);
    expect(withTemp('101', 'C').ok).toBe(false);
  });

  test('not recorded: every temperature field is empty', () => {
    const r = withTemp('');
    expect(r.ok && r.value.vitals).toMatchObject({
      tempC: null,
      tempF: null,
      tempUnit: null,
    });
  });

  test('a draft from before the unit choice reads as °F; a °C number is caught', () => {
    const oldDraft: Partial<typeof EMPTY_ASSESSMENT> = { ...EMPTY_ASSESSMENT };
    delete oldDraft.tempUnit;
    const draft = (temp: string) =>
      validateAssessment({
        ...(oldDraft as typeof EMPTY_ASSESSMENT),
        conscious: 'YES',
        temp,
      });
    const f = draft('99.1');
    expect(f.ok && f.value.vitals.tempUnit).toBe('F');
    const c = draft('36.6');
    expect(!c.ok && c.errors.temp).toBe(
      'Temperature (°F): enter a number from 77 to 113.',
    );
  });

  test('an older record (°C only) gains °F and reopens in °F', () => {
    const a = normaliseAssessment({
      ...OLD_RECORD,
      vitals: { ...OLD_RECORD.vitals, temp: 39 },
    })!;
    expect(a.vitals).toMatchObject({ tempC: 39, tempF: 102.2, tempUnit: 'F' });
    expect(formatTemperature(a.vitals)).toBe('102.2 °F (39.0 °C)');
    const form = assessmentToForm(a);
    expect(form).toMatchObject({ temp: '102.2', tempUnit: 'F' });
    // Saving it again keeps the original °C reading. (The record holds a
    // time of injury without a date; the medic adds the date when editing.)
    const again = validateAssessment({ ...form, occurredDate: '2026-11-13' });
    expect(again.ok && again.value.vitals.tempC).toBe(39);
  });

  test('a record the medic typed in °C still reopens in °C', () => {
    const r = withTemp('38.2', 'C');
    if (!r.ok) {
      throw new Error('should be valid');
    }
    const form = assessmentToForm({
      id: 'ASM-C',
      patientKeys: [],
      patientLabel: '',
      recordedAt: '',
      recordedBy: '',
      ...r.value,
    });
    expect(form).toMatchObject({ temp: '38.2', tempUnit: 'C' });
  });

  test('a °F record reopens in °F and is reported °F first', () => {
    const r = withTemp('100.4');
    if (!r.ok) {
      throw new Error('should be valid');
    }
    const saved = {
      id: 'ASM-T',
      patientKeys: [],
      patientLabel: '',
      recordedAt: '',
      recordedBy: '',
      ...r.value,
    };
    expect(formatTemperature(saved.vitals)).toBe('100.4 °F (38.0 °C)');
    expect(assessmentToForm(saved)).toMatchObject({
      temp: '100.4',
      tempUnit: 'F',
    });
  });
});

describe('date and time of injury (one field, was occurrence + injury time)', () => {
  const NOW = new Date(2026, 10, 25, 12, 0);
  const saved = (r: ReturnType<typeof validateAssessment>) => {
    if (!r.ok) {
      throw new Error('should be valid');
    }
    return {
      id: 'ASM-I',
      patientKeys: [],
      patientLabel: '',
      recordedAt: '',
      recordedBy: '',
      ...r.value,
    };
  };

  test('asked once; the time is also kept as time of injury for older tablets', () => {
    const a = saved(
      validateAssessment(
        {
          ...EMPTY_ASSESSMENT,
          conscious: 'YES',
          occurredDate: '2026-11-25',
          occurredTime: '09:30',
        },
        NOW,
      ),
    );
    expect(a.incident.injuryTime).toBe('09:30');
    expect(assessmentToForm(a)).toMatchObject({
      occurredDate: '2026-11-25',
      occurredTime: '09:30',
      injuryTime: null,
    });
  });

  test('a time without a date asks for the date of injury', () => {
    const r = validateAssessment(
      { ...EMPTY_ASSESSMENT, conscious: 'YES', occurredTime: '09:30' },
      NOW,
    );
    expect(r.ok).toBe(false);
    expect(!r.ok && r.errors.occurredDate).toBe(
      'Select the date of injury for this time.',
    );
  });

  test('an older record with only a time of injury shows it in the one field', async () => {
    const storage = memoryStorage({
      'casevac.assessments.v1': JSON.stringify([OLD_RECORD]),
    });
    const [old] = await new AssessmentStore(storage).list();
    const form = assessmentToForm(old);
    expect(form).toMatchObject({
      occurredDate: null,
      occurredTime: '09:30',
      injuryTime: null,
    });
    // No date is guessed: saving an edit asks for it.
    const r = validateAssessment(form, NOW);
    expect(!r.ok && r.errors.occurredDate).toBe(
      'Select the date of injury for this time.',
    );
  });

  test('an older record with a different time of injury keeps it through an edit', () => {
    const first = saved(
      validateAssessment(
        {
          ...EMPTY_ASSESSMENT,
          conscious: 'YES',
          occurredDate: '2026-11-25',
          occurredTime: '09:00',
        },
        NOW,
      ),
    );
    const old = {
      ...first,
      incident: { ...first.incident, injuryTime: '08:40' },
    };
    const form = assessmentToForm(old);
    expect(form).toMatchObject({ occurredTime: '09:00', injuryTime: '08:40' });
    expect(saved(validateAssessment(form, NOW)).incident.injuryTime).toBe(
      '08:40',
    );
  });
});
