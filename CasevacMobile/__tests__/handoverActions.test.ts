/**
 * Handover — next course of action follows the medical unit the medic is
 * logged in at, while stored values stay the same for other tablets.
 */
import {
  NEXT_ACTION_LABEL,
  nextActionsFor,
  normaliseHandover,
  summariseHandover,
} from '../src/services/evacuation/handover';

const labels = (
  unit: 'RAP' | 'ADS',
  current: Parameters<typeof nextActionsFor>[1] = null,
) => nextActionsFor(unit, current).map(a => a.label);

test('logged in at RAP: continue treatment at RAP', () => {
  expect(labels('RAP')).toEqual([
    'Continue Treatment at RAP',
    'Evacuate to Next Higher Facility',
    'Other (Specify)',
  ]);
});

test('logged in at ADS: continue treatment at ADS', () => {
  expect(labels('ADS')).toEqual([
    'Continue Treatment at ADS',
    'Evacuate to Next Higher Facility',
    'Other (Specify)',
  ]);
});

test('a saved answer from another unit stays visible when reopened', () => {
  expect(labels('ADS', 'CONTINUE_AT_RAP')[0]).toBe('Continue Treatment at RAP');
});

test('no MOS in any wording, and no Handover to Next Echelon', () => {
  const all = Object.values(NEXT_ACTION_LABEL).join(' ');
  expect(all).not.toMatch(/MOS/);
  expect(all).not.toMatch(/Next Echelon/);
});

test('records keep reading, including ones saved before (RAP / MOS)', () => {
  const base = {
    id: 'HND-1',
    assessmentId: 'ASM-1',
    interventionsId: null,
    patientKeys: ['PAT-1'],
    patientLabel: 'P (PAT-1)',
    recordedAt: '2026-11-25T10:00:00.000Z',
    recordedBy: 'MED-1',
    place: 'ADS',
    initiatedAt: '2026-11-25T09:55:00.000Z',
    officer: { source: 'MANUAL', fullName: 'Asha Rao', rank: 'Capt' },
    nextActionOther: '',
  };
  const ads = normaliseHandover({ ...base, nextAction: 'CONTINUE_AT_ADS' });
  expect(ads && summariseHandover(ads)).toMatch(/· Continue Treatment at ADS$/);
  const old = normaliseHandover({ ...base, nextAction: 'CONTINUE_AT_RAP' });
  expect(old && summariseHandover(old)).toMatch(/· Continue Treatment at RAP$/);
});

test('records saved as "Handover to Next Echelon" open as Evacuate to Next Higher Facility', () => {
  const r = normaliseHandover({
    id: 'HND-2',
    assessmentId: 'ASM-2',
    place: 'RAP',
    officer: { source: 'MANUAL', fullName: 'Asha Rao' },
    nextAction: 'NEXT_ECHELON',
    nextActionOther: '',
  });
  expect(r).toMatchObject({ nextAction: 'EVACUATE_HIGHER' });
  expect(summariseHandover(r!)).toMatch(/· Evacuate to Next Higher Facility$/);
});
