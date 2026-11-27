/**
 * More than one tourniquet, and the same medicine given more than once:
 * each gets its own time. Records and drafts from earlier builds (one time
 * each) still read, and the first time stays where older tablets look.
 */
import { interventionsToForm } from '../src/services/evacuation/editing';
import {
  emptyInterventions,
  normaliseInterventions,
  summariseInterventions,
  validateInterventions,
  type InterventionsForm,
} from '../src/services/evacuation/interventions';

const base = (patch: Partial<InterventionsForm>): InterventionsForm => ({
  ...emptyInterventions('RED'),
  ...patch,
});

const saved = (form: InterventionsForm) => {
  const r = validateInterventions(form);
  if (!r.ok) {
    throw new Error(JSON.stringify(r.errors));
  }
  return {
    id: 'INT-1',
    assessmentId: 'ASM-1',
    patientKeys: [],
    patientLabel: '',
    recordedAt: '',
    recordedBy: '',
    ...r.value,
    triage: { initialStatus: null, ...r.value.triage },
  };
};

test('two tourniquets keep both times; the first is kept for older tablets', () => {
  const r = saved(
    base({
      bleedingControl: 'YES',
      bleedingMethods: ['Tourniquet'],
      tourniquetTimes: ['09:30', '09:42'],
    }),
  );
  expect(r.interventions).toMatchObject({
    tourniquetTimes: ['09:30', '09:42'],
    tourniquetTime: '09:30',
  });
  expect(summariseInterventions(r)).toContain(
    '2 tourniquets (9:30 AM, 9:42 AM)',
  );
  expect(interventionsToForm(r).tourniquetTimes).toEqual(['09:30', '09:42']);
});

test('a tourniquet added without a time still counts', () => {
  const r = saved(
    base({
      bleedingControl: 'YES',
      bleedingMethods: ['Tourniquet'],
      tourniquetTimes: ['09:30', null],
    }),
  );
  expect(r.interventions.tourniquetTimes).toEqual(['09:30', null]);
  expect(summariseInterventions(r)).toContain('2 tourniquets (9:30 AM)');
});

test('no tourniquet chosen saves no tourniquet times', () => {
  const r = saved(
    base({
      bleedingControl: 'YES',
      bleedingMethods: ['Direct pressure'],
      tourniquetTimes: ['09:30'],
    }),
  );
  expect(r.interventions).toMatchObject({
    tourniquetTimes: [],
    tourniquetTime: null,
  });
});

test('a medicine given more than once keeps every time', () => {
  const r = saved(
    base({
      medication: 'YES',
      medications: [
        { name: 'Morphine', dose: '10 mg IM', times: ['09:35', null, '13:35'] },
      ],
    }),
  );
  expect(r.interventions.medications).toEqual([
    {
      name: 'Morphine',
      dose: '10 mg IM',
      times: ['09:35', '13:35'],
      time: '09:35',
    },
  ]);
  expect(summariseInterventions(r)).toContain('Morphine 10 mg IM ×2');
  expect(interventionsToForm(r).medications[0].times).toEqual([
    '09:35',
    '13:35',
  ]);
});

test('times without a medicine name still ask for the name', () => {
  const r = validateInterventions(
    base({
      medication: 'YES',
      medications: [{ name: '', dose: '', times: [null, '10:00'] }],
    }),
  );
  expect(!r.ok && r.errors.medicationRows).toEqual({
    0: 'Enter the medicine name.',
  });
});

test('records from earlier builds (one time each) still read', () => {
  const r = normaliseInterventions({
    id: 'INT-OLD',
    triage: { category: 'RED' },
    interventions: {
      bleedingControl: true,
      bleedingMethods: ['Tourniquet'],
      tourniquetTime: '08:50',
      medicationGiven: true,
      medications: [{ name: 'Inj TT', dose: '0.5 ml', time: '09:00' }],
    },
  })!;
  expect(r.interventions.tourniquetTimes).toEqual(['08:50']);
  expect(r.interventions.medications[0]).toMatchObject({
    times: ['09:00'],
    time: '09:00',
  });
  // A tourniquet saved with no time is still one tourniquet.
  const noTime = normaliseInterventions({
    id: 'INT-OLD-2',
    triage: { category: 'RED' },
    interventions: { bleedingMethods: ['Tourniquet'], tourniquetTime: null },
  })!;
  expect(noTime.interventions.tourniquetTimes).toEqual([null]);
});

test('drafts from earlier builds (one time each) still save', () => {
  const oldDraft = {
    ...emptyInterventions('RED'),
    bleedingControl: 'YES',
    bleedingMethods: ['Tourniquet'],
    tourniquetTime: '08:50',
    medication: 'YES',
    medications: [{ name: 'Inj TT', dose: '0.5 ml', time: '09:00' }],
  } as unknown as InterventionsForm;
  delete (oldDraft as Partial<InterventionsForm>).tourniquetTimes;
  const r = saved(oldDraft);
  expect(r.interventions.tourniquetTimes).toEqual(['08:50']);
  expect(r.interventions.medications[0].times).toEqual(['09:00']);
});
