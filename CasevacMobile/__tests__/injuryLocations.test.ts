import {
  BODY_REGIONS,
  describeInjuryCode,
  injuryLine,
  isInjuryCode,
  isOnBody,
  markAt,
  markPosition,
  normaliseInjuryMarks,
  parseInjuryMark,
  zoneAt,
  type BodyView,
  type PatientSide,
  type RegionCode,
} from '../src/services/evacuation/injuryLocations';
import {
  emptyInterventions,
  normaliseInterventions,
  validateInterventions,
} from '../src/services/evacuation/interventions';

describe('location of injury marks', () => {
  test('a spot on the figure becomes a code with its position and a meaning', () => {
    const mark = markAt('F', 195, 545);
    expect(mark).toBe('THR-F:390,556');
    expect(describeInjuryCode(mark)).toBe('Right thigh, upper third (front)');
    expect(injuryLine(mark)).toBe('THR-F — Right thigh, upper third (front)');
    expect(describeInjuryCode(markAt('F', 215, 360))).toBe(
      'Right upper abdomen (front)',
    );
    expect(describeInjuryCode(markAt('F', 400, 420))).toBe(
      'Left forearm, middle third (front)',
    );
    expect(describeInjuryCode(markAt('B', 290, 400))).toBe(
      'Right lower back (back)',
    );
    expect(describeInjuryCode(markAt('F', 250, 60))).toBe('Head (front)');
  });

  test('front: the screen’s left is the casualty’s RIGHT; back: their LEFT', () => {
    expect(markAt('F', 195, 545)).toMatch(/^THR-F:/);
    expect(markAt('F', 305, 545)).toMatch(/^THL-F:/);
    expect(markAt('B', 195, 545)).toMatch(/^THL-B:/);
    expect(markAt('B', 305, 545)).toMatch(/^THR-B:/);
  });

  test('region-only codes (older records, demo data) still read and draw', () => {
    expect(describeInjuryCode('THR-F')).toBe('Right thigh (front)');
    expect(describeInjuryCode('LLL-F')).toBe('Left lower leg (front)');
    expect(describeInjuryCode('HD-B')).toBe('Head (back)');
    expect(markPosition('THR-F')).toEqual({ view: 'F', x: 195, y: 590 });
    expect(markPosition('THR-B')).toEqual({ view: 'B', x: 305, y: 590 });
  });

  test('impossible or unknown codes get no meaning, but shaped ones are kept', () => {
    expect(describeInjuryCode('TH-F')).toBeNull(); // thigh needs a side
    expect(describeInjuryCode('HDR-F')).toBeNull(); // head has none
    expect(describeInjuryCode('CHR-B')).toBeNull(); // no chest on the back
    expect(describeInjuryCode('ZZR-F:100,100')).toBeNull();
    expect(isInjuryCode('ZZR-F:100,100')).toBe(true);
    expect(isInjuryCode('thigh')).toBe(false);
    expect(isInjuryCode('THR-F:1000,5')).toBe(false);
    expect(injuryLine('ZZR-F:100,100')).toBe(
      'ZZR-F — location code not recognised on this tablet',
    );
  });

  test('a position that does not match its code keeps only the code’s meaning', () => {
    // Says right thigh, but the spot is on the head: no "upper third" etc.
    expect(describeInjuryCode('THR-F:500,30')).toBe('Right thigh (front)');
  });

  test('every area’s centre is on the body and inside that same area', () => {
    for (const [region, def] of Object.entries(BODY_REGIONS)) {
      for (const view of def.views as BodyView[]) {
        const sides: (PatientSide | null)[] = def.sided ? ['R', 'L'] : [null];
        for (const side of sides) {
          const code = `${region}${side ?? ''}-${view}`;
          const at = markPosition(code)!;
          expect([code, isOnBody(view, at.x, at.y)]).toEqual([code, true]);
          const zone = zoneAt(view, at.x, at.y);
          expect([code, zone.region, zone.side]).toEqual([
            code,
            region as RegionCode,
            side,
          ]);
        }
      }
    }
  });

  test('the body outline: on the figure or not', () => {
    expect(isOnBody('F', 250, 60)).toBe(true);
    expect(isOnBody('F', 10, 10)).toBe(false);
    expect(isOnBody('F', 250, 975)).toBe(false); // between the feet
    expect(isOnBody('B', 250, 300)).toBe(true);
  });

  test('marks keep the order they were made in, without repeats', () => {
    expect(
      normaliseInjuryMarks(['THR-F:390,556', 7, 'HD-B', 'THR-F:390,556', 'x']),
    ).toEqual(['THR-F:390,556', 'HD-B']);
    expect(parseInjuryMark('THR-F:390,556')).toMatchObject({
      code: 'THR-F',
      region: 'TH',
      side: 'R',
      view: 'F',
    });
  });
});

describe('interventions record keeps the marks', () => {
  test('saved from the form and read back from storage or a transfer', () => {
    const form = {
      ...emptyInterventions('RED'),
      injuryLocations: ['THL-F:610,556', 'HD-B', 'junk'],
    };
    const result = validateInterventions(form);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.value.injuryLocations).toEqual(['THL-F:610,556', 'HD-B']);

    const stored = normaliseInterventions({
      id: 'INT-1',
      triage: { category: 'RED' },
      injuryLocations: ['ABL-F', 42, 'THR-F:390,556'],
    });
    expect(stored?.injuryLocations).toEqual(['ABL-F', 'THR-F:390,556']);
  });

  test('records and drafts from before this field load with no marks', () => {
    expect(
      normaliseInterventions({ id: 'INT-0', triage: { category: 'GREEN' } })
        ?.injuryLocations,
    ).toEqual([]);
    const oldDraft: Partial<ReturnType<typeof emptyInterventions>> =
      emptyInterventions('RED');
    delete oldDraft.injuryLocations;
    const result = validateInterventions(oldDraft as never);
    expect(result.ok && result.value.injuryLocations).toEqual([]);
  });
});
