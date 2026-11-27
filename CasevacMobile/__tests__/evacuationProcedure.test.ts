/**
 * Evacuation Procedure (Prepare Evacuation, section A): the next action for
 * the casualty, and the mode of evacuation only when the casualty leaves.
 */
import {
  PROCEDURES,
  PROCEDURE_ACTION,
  procedureAction,
  procedureLabel,
  proceduresFor,
  stayUnit,
  normaliseEvacuation,
  summariseEvacuation,
  validateEvacuation,
  type EvacuationForm,
} from '../src/services/evacuation/evacuation';

const NOW = new Date('2026-11-14T10:00:00Z');
const FORM: EvacuationForm = {
  procedure: null,
  date: '2026-11-14',
  time: '09:10',
  assistedByMo: 'YES',
  assistedByNa: 'NO',
  condition: 'RED',
  conditionNotes: '',
  mode: null,
};

test('logged in at RAP: continue at RAP or evacuate to ADS and above', () => {
  expect(proceduresFor('RAP').map(p => p.label)).toEqual([
    'Continue at RAP',
    'Evacuate to ADS',
    'Evacuate to FSC',
    'Evacuate to MH / CH / BH',
  ]);
  expect(PROCEDURE_ACTION.EVACUATE_TO_ADS).toBe('Prepare transfer to ADS');
});

test('logged in at ADS: continue at ADS or evacuate to FSC and above', () => {
  expect(proceduresFor('ADS').map(p => p.label)).toEqual([
    'Continue at ADS',
    'Evacuate to FSC',
    'Evacuate to MH / CH / BH',
  ]);
  expect(PROCEDURE_ACTION.CONTINUE_AT_ADS).toBe('Continue treatment at ADS');
  // Every option the form can offer is a known procedure.
  expect(PROCEDURES.map(p => p.value)).toContain('CONTINUE_AT_ADS');
});

test('a saved answer from another unit stays visible when reopened', () => {
  expect(proceduresFor('ADS', 'EVACUATE_TO_ADS').map(p => p.value)).toContain(
    'EVACUATE_TO_ADS',
  );
});

test('the next action is required', () => {
  const r = validateEvacuation({ ...FORM, mode: 'AMBULANCE' }, NOW);
  expect(r.ok === false && r.errors.procedure).toBeTruthy();
});

test('evacuating needs a mode of evacuation', () => {
  const r = validateEvacuation({ ...FORM, procedure: 'EVACUATE_TO_FSC' }, NOW);
  expect(r.ok === false && r.errors.mode).toBeTruthy();
  const ok = validateEvacuation(
    { ...FORM, procedure: 'EVACUATE_TO_FSC', mode: 'HELICOPTER' },
    NOW,
  );
  expect(ok.ok && ok.value).toMatchObject({
    procedure: 'EVACUATE_TO_FSC',
    mode: 'HELICOPTER',
  });
});

test('continuing at ADS needs no mode and stores none', () => {
  const r = validateEvacuation(
    { ...FORM, procedure: 'CONTINUE_AT_ADS', mode: 'AMBULANCE' },
    NOW,
  );
  expect(r.ok && r.value).toMatchObject({
    procedure: 'CONTINUE_AT_ADS',
    mode: null,
  });
  expect(stayUnit('CONTINUE_AT_ADS')).toBe('ADS');
  expect(stayUnit('EVACUATE_TO_FSC')).toBeNull();
});

test('continuing at RAP needs no mode and stores none', () => {
  const r = validateEvacuation(
    { ...FORM, procedure: 'CONTINUE_AT_RAP', mode: 'AMBULANCE' },
    NOW,
  );
  expect(r.ok && r.value).toMatchObject({
    procedure: 'CONTINUE_AT_RAP',
    mode: null,
  });
});

test('stored records keep the procedure; older records still load', () => {
  const base = {
    id: 'EVC-1',
    assessmentId: 'A-1',
    condition: 'GREEN',
    evacuatedAt: NOW.toISOString(),
  };
  const atRap = normaliseEvacuation({ ...base, procedure: 'CONTINUE_AT_RAP' });
  expect(atRap).toMatchObject({ procedure: 'CONTINUE_AT_RAP', mode: null });
  expect(summariseEvacuation(atRap!)).toMatch(/^Continue at RAP/);

  const legacy = normaliseEvacuation({ ...base, mode: 'STRETCHER' });
  expect(legacy).toMatchObject({ procedure: null, mode: 'STRETCHER' });

  // Evacuated somewhere without a mode: unusable.
  expect(
    normaliseEvacuation({ ...base, procedure: 'EVACUATE_TO_ADS' }),
  ).toBeNull();
});

test('evacuate to MH / CH / BH: which hospital and a note, both optional', () => {
  const toMh = {
    ...FORM,
    procedure: 'EVACUATE_TO_MH' as const,
    mode: 'HELICOPTER' as const,
  };

  // Neither is required.
  const plain = validateEvacuation(toMh, NOW);
  expect(plain.ok && plain.value).toMatchObject({
    hospital: null,
    destinationNote: '',
  });

  const r = validateEvacuation(
    { ...toMh, hospital: 'CH', destinationNote: '  151 BH surgical ward  ' },
    NOW,
  );
  expect(r.ok && r.value).toMatchObject({
    hospital: 'CH',
    destinationNote: '151 BH surgical ward',
  });
  expect(procedureAction('EVACUATE_TO_MH', 'CH')).toBe(
    'Prepare transfer to Command Hospital (CH)',
  );
  expect(procedureAction('EVACUATE_TO_MH', null)).toBe(
    'Prepare transfer to MH / CH / BH',
  );
  expect(procedureLabel('EVACUATE_TO_MH', 'BH')).toBe(
    'Evacuate to Base Hospital (BH)',
  );

  // Changing to another procedure drops them.
  const other = validateEvacuation(
    {
      ...toMh,
      procedure: 'EVACUATE_TO_FSC',
      hospital: 'CH',
      destinationNote: 'x',
    },
    NOW,
  );
  expect(other.ok && other.value).toMatchObject({
    hospital: null,
    destinationNote: '',
  });
});

test('hospital and note are kept on stored and transferred records', () => {
  const base = {
    id: 'EVC-2',
    assessmentId: 'A-2',
    condition: 'YELLOW',
    evacuatedAt: NOW.toISOString(),
    mode: 'AMBULANCE',
  };
  const r = normaliseEvacuation({
    ...base,
    procedure: 'EVACUATE_TO_MH',
    hospital: 'MH',
    destinationNote: 'Bed confirmed',
  });
  expect(r).toMatchObject({ hospital: 'MH', destinationNote: 'Bed confirmed' });
  expect(summariseEvacuation(r!)).toMatch(
    /^Evacuate to Military Hospital \(MH\) · Bed confirmed · /,
  );
  // Unknown values and other procedures carry none.
  expect(
    normaliseEvacuation({
      ...base,
      procedure: 'EVACUATE_TO_MH',
      hospital: 'XX',
    }),
  ).toMatchObject({ hospital: null });
  expect(
    normaliseEvacuation({
      ...base,
      procedure: 'EVACUATE_TO_FSC',
      hospital: 'MH',
      destinationNote: 'x',
    }),
  ).toMatchObject({ hospital: null, destinationNote: '' });
});
