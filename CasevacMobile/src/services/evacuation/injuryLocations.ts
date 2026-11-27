/**
 * Location of injury — named body zones, marks and their meaning.
 *
 * The medic drops marks on the front/back body chart (BodyDiagram). Each
 * mark is saved, and sent in the handover QR / Bluetooth package, as text:
 *
 *   <region><side>-<view>:<across>,<down>    THR-F:390,556
 *     region  two letters (TH = thigh), see BODY_REGIONS
 *     side    R / L — the CASUALTY's right or left (none for head, neck)
 *     view    F = front of the body, B = back
 *     across, down  where the mark sits on the figure, in thousandths of
 *                   the figure's width and height (0–999)
 *
 * The receiving tablet reads the same text back: the code gives the area
 * ("Right thigh"), the position gives the exact spot and the finer part
 * ("upper third"), so both teams see the same thing.
 *
 * A region-only code without a position ("THR-F") is also accepted — older
 * records and the demo data use it; it is drawn at the centre of its area.
 *
 * LEFT / RIGHT ARE ALWAYS THE CASUALTY'S. Facing the casualty (front view)
 * the screen's left is the casualty's RIGHT; seen from behind (back view)
 * the screen's left is the casualty's LEFT.
 */
import { BODY_ROWS } from './bodyChartMask';

/** F = front of the body, B = back. */
export type BodyView = 'F' | 'B';
/** The casualty's own right or left. */
export type PatientSide = 'R' | 'L';

/** Size of each figure's drawing frame; positions are in these units. */
export const FIGURE_FRAME = { width: 500, height: 980 } as const;
const W = FIGURE_FRAME.width;
const H = FIGURE_FRAME.height;
const CX = W / 2;

export type RegionCode =
  | 'HD'
  | 'NK'
  | 'SH'
  | 'CH'
  | 'UB'
  | 'AB'
  | 'LB'
  | 'UA'
  | 'FA'
  | 'HN'
  | 'GR'
  | 'BT'
  | 'TH'
  | 'KN'
  | 'LL'
  | 'FT';

interface RegionDef {
  name: string;
  /** Has a right and a left (false for head and neck). */
  sided: boolean;
  views: readonly BodyView[];
  /** Where a mark without a position is drawn: [distance from centre line, y]. */
  centre: readonly [number, number];
}

const BOTH: readonly BodyView[] = ['F', 'B'];

/** In head-to-toe order. */
export const BODY_REGIONS: Readonly<Record<RegionCode, RegionDef>> = {
  HD: { name: 'Head', sided: false, views: BOTH, centre: [0, 60] },
  NK: { name: 'Neck', sided: false, views: BOTH, centre: [0, 148] },
  SH: { name: 'Shoulder', sided: true, views: BOTH, centre: [112, 205] },
  CH: { name: 'Chest', sided: true, views: ['F'], centre: [45, 255] },
  UB: { name: 'Upper back', sided: true, views: ['B'], centre: [45, 260] },
  AB: { name: 'Abdomen', sided: true, views: ['F'], centre: [40, 380] },
  LB: { name: 'Lower back', sided: true, views: ['B'], centre: [40, 395] },
  UA: { name: 'Upper arm', sided: true, views: BOTH, centre: [120, 320] },
  FA: { name: 'Forearm', sided: true, views: BOTH, centre: [150, 420] },
  HN: { name: 'Hand', sided: true, views: BOTH, centre: [195, 535] },
  GR: {
    name: 'Groin / genitals',
    sided: true,
    views: ['F'],
    centre: [18, 525],
  },
  BT: { name: 'Buttock', sided: true, views: ['B'], centre: [45, 490] },
  TH: { name: 'Thigh', sided: true, views: BOTH, centre: [55, 590] },
  KN: { name: 'Knee', sided: true, views: BOTH, centre: [53, 690] },
  LL: { name: 'Lower leg', sided: true, views: BOTH, centre: [62, 800] },
  FT: { name: 'Foot / ankle', sided: true, views: BOTH, centre: [70, 945] },
};

/* ----------------------------- Left / right ----------------------------- */

/** The casualty's side of a point at horizontal position x, in a view. */
export function sideAt(view: BodyView, x: number): PatientSide {
  const screenLeft = x < CX;
  if (view === 'F') {
    return screenLeft ? 'R' : 'L';
  }
  return screenLeft ? 'L' : 'R';
}

/** Which way from the centre line the casualty's side is drawn: -1 or +1. */
function screenSign(view: BodyView, side: PatientSide): -1 | 1 {
  if (view === 'F') {
    return side === 'R' ? -1 : 1;
  }
  return side === 'L' ? -1 : 1;
}

/* --------------------------------- Body --------------------------------- */

let rows: Record<BodyView, number[][]> | null = null;
function bodyRows(view: BodyView): number[][] {
  if (!rows) {
    const parse = (s: string) =>
      s
        .split(';')
        .map(row =>
          row
            ? row.split(',').flatMap(span => span.split('-').map(Number))
            : [],
        );
    rows = { F: parse(BODY_ROWS.F), B: parse(BODY_ROWS.B) };
  }
  return rows[view];
}

/** True when the point (frame units) is on the body in that view. */
export function isOnBody(view: BodyView, x: number, y: number): boolean {
  const spans = bodyRows(view)[Math.floor(y)];
  if (!spans) {
    return false;
  }
  for (let i = 0; i < spans.length; i += 2) {
    if (x >= spans[i] && x < spans[i + 1]) {
      return true;
    }
  }
  return false;
}

/* --------------------------------- Zones --------------------------------- */

/** Landmarks measured on the figure (frame units). */
const L = {
  headEnd: 128,
  neckEnd: 165,
  neckHalf: 42,
  shoulderTop: 190,
  armpit: 315,
  armBoundary: 92,
  deltoidEnd: 250,
  elbow: 365,
  wrist: 478,
  chestEnd: 325,
  navel: 390,
  upperBackEnd: 345,
  lowerBackEnd: 445,
  thighTopFront: 500,
  thighTopBack: 527,
  kneeTop: 655,
  kneeEnd: 725,
  ankle: 902,
} as const;

/** Half-width of the trunk below the armpits, every 10 units from y = 320. */
const TRUNK = [
  87, 85, 83, 80, 79, 80, 81, 83, 83, 82, 84, 87, 89, 91, 92, 94, 96, 97, 99,
  100,
];
function trunkHalf(y: number): number {
  const i = (y - 320) / 10;
  if (i <= 0) {
    return TRUNK[0];
  }
  if (i >= TRUNK.length - 1) {
    return TRUNK[TRUNK.length - 1];
  }
  const k = Math.floor(i);
  return TRUNK[k] + (TRUNK[k + 1] - TRUNK[k]) * (i - k);
}
/** Groin crease on the front: from the hip down to the crotch. */
const groinLine = (a: number) => 516 - 1.5 * Math.min(a, 85);
/** Lower edge of the buttocks on the back. */
const foldLine = (a: number) => 527 - 0.2 * Math.min(a, 100);

export type ZonePart =
  | 'upper third'
  | 'middle third'
  | 'lower third'
  | 'upper'
  | 'lower';

const THIRDS: ZonePart[] = ['upper third', 'middle third', 'lower third'];
function third(y: number, top: number, bottom: number): ZonePart {
  const i = Math.floor((3 * (y - top)) / (bottom - top));
  return THIRDS[Math.max(0, Math.min(2, i))];
}

export interface Zone {
  region: RegionCode;
  side: PatientSide | null;
  /** Thirds of a limb; upper/lower half of the abdomen. */
  part: ZonePart | null;
}

/** The named zone at a point on the figure (frame units). */
export function zoneAt(view: BodyView, x: number, y: number): Zone {
  const a = Math.abs(x - CX);
  const side = sideAt(view, x);
  const z = (region: RegionCode, part: ZonePart | null = null): Zone => ({
    region,
    side: BODY_REGIONS[region].sided ? side : null,
    part,
  });
  if (y < L.headEnd) {
    return z('HD');
  }
  if (y < L.neckEnd && a < L.neckHalf) {
    return z('NK');
  }
  const arm =
    y < L.armpit
      ? a > L.armBoundary
      : y < L.wrist
      ? a > trunkHalf(y) + 3
      : a > 125;
  if (arm || (y < L.shoulderTop && a >= L.neckHalf)) {
    if (y < L.deltoidEnd) {
      return z('SH');
    }
    if (y < L.elbow) {
      return z('UA', third(y, L.deltoidEnd, L.elbow));
    }
    if (y < L.wrist) {
      return z('FA', third(y, L.elbow, L.wrist));
    }
    return z('HN');
  }
  if (view === 'F') {
    const crease = groinLine(a);
    if (y < crease) {
      if (y < L.chestEnd) {
        return z('CH');
      }
      return z('AB', y < L.navel ? 'upper' : 'lower');
    }
    if (a < 38 && y < crease + 45 && y < 560) {
      return z('GR');
    }
  } else {
    if (y < L.upperBackEnd) {
      return z('UB');
    }
    if (y < L.lowerBackEnd) {
      return z('LB');
    }
    if (y < foldLine(a)) {
      return z('BT');
    }
  }
  if (y < L.kneeTop) {
    const top = view === 'F' ? L.thighTopFront : L.thighTopBack;
    return z('TH', third(y, top, L.kneeTop));
  }
  if (y < L.kneeEnd) {
    return z('KN');
  }
  if (y < L.ankle) {
    return z('LL', third(y, L.kneeEnd, L.ankle));
  }
  return z('FT');
}

const VIEW_NAME: Record<BodyView, string> = { F: 'front', B: 'back' };
const SIDE_NAME: Record<PatientSide, string> = { R: 'Right', L: 'Left' };

/** "Right thigh, upper third (front)". */
export function describeZone(view: BodyView, zone: Zone): string {
  const name = BODY_REGIONS[zone.region].name;
  let where: string;
  if (!zone.side) {
    where = name;
  } else if (zone.region === 'AB' && zone.part) {
    where = `${SIDE_NAME[zone.side]} ${zone.part} abdomen`;
  } else {
    where = `${SIDE_NAME[zone.side]} ${name.toLowerCase()}${
      zone.part ? `, ${zone.part}` : ''
    }`;
  }
  return `${where} (${VIEW_NAME[view]})`;
}

/* --------------------------------- Marks --------------------------------- */

/** Shape of a mark — also one a newer tablet may send. */
const MARK_SHAPE = /^([A-Z]{2})([RL])?-([FB])(?::(\d{1,3}),(\d{1,3}))?$/;

export interface InjuryMark {
  /** The text as saved, e.g. "THR-F:390,556". */
  text: string;
  /** Region, side and view, e.g. "THR-F". */
  code: string;
  region: RegionCode;
  side: PatientSide | null;
  view: BodyView;
  /** Exact spot in frame units; null for a region-only code. */
  x: number | null;
  y: number | null;
}

/** Reads a mark this tablet knows; null otherwise. */
export function parseInjuryMark(text: string): InjuryMark | null {
  const m = MARK_SHAPE.exec(text);
  if (!m) {
    return null;
  }
  const region = m[1] as RegionCode;
  const side = (m[2] as PatientSide | undefined) ?? null;
  const view = m[3] as BodyView;
  const def = BODY_REGIONS[region];
  if (!def || def.sided !== Boolean(side) || !def.views.includes(view)) {
    return null;
  }
  const hasSpot = m[4] !== undefined;
  return {
    text,
    code: `${region}${side ?? ''}-${view}`,
    region,
    side,
    view,
    x: hasSpot ? (Number(m[4]) / 1000) * W : null,
    y: hasSpot ? (Number(m[5]) / 1000) * H : null,
  };
}

/**
 * Worth keeping on a record: anything shaped like a mark. One this tablet
 * does not know (sent by a newer app) is kept, not dropped, and shown as
 * not recognised.
 */
export function isInjuryCode(value: unknown): value is string {
  return typeof value === 'string' && MARK_SHAPE.test(value);
}

/** Region, side and view only: "THR-F:390,556" → "THR-F". */
export function shortCode(text: string): string {
  return text.split(':')[0];
}

const perMille = (v: number, size: number) =>
  Math.max(0, Math.min(999, Math.round((v / size) * 1000)));

/** The mark for a spot on the figure (frame units), e.g. "THR-F:390,556". */
export function markAt(view: BodyView, x: number, y: number): string {
  const px = perMille(x, W);
  const py = perMille(y, H);
  const zone = zoneAt(view, (px / 1000) * W, (py / 1000) * H);
  return `${zone.region}${zone.side ?? ''}-${view}:${px},${py}`;
}

/** Where to draw a mark: its own spot, or the centre of its area. */
export function markPosition(
  text: string,
): { view: BodyView; x: number; y: number } | null {
  const mark = parseInjuryMark(text);
  if (!mark) {
    return null;
  }
  if (mark.x !== null && mark.y !== null) {
    return { view: mark.view, x: mark.x, y: mark.y };
  }
  const [a, y] = BODY_REGIONS[mark.region].centre;
  const x = mark.side ? CX + screenSign(mark.view, mark.side) * a : CX;
  return { view: mark.view, x, y };
}

/**
 * "Right thigh, upper third (front)" — null if the mark is not one this
 * tablet knows. The finer part comes from the spot, when there is one.
 */
export function describeInjuryCode(text: string): string | null {
  const mark = parseInjuryMark(text);
  if (!mark) {
    return null;
  }
  let part: ZonePart | null = null;
  if (mark.x !== null && mark.y !== null) {
    const zone = zoneAt(mark.view, mark.x, mark.y);
    if (zone.region === mark.region && zone.side === mark.side) {
      part = zone.part;
    }
  }
  return describeZone(mark.view, {
    region: mark.region,
    side: mark.side,
    part,
  });
}

/** "THR-F — Right thigh, upper third (front)", for reports and the receiver. */
export function injuryLine(text: string): string {
  return `${shortCode(text)} — ${
    describeInjuryCode(text) ?? 'location code not recognised on this tablet'
  }`;
}

/** Marks worth keeping, in the order they were made, without repeats. */
export function normaliseInjuryMarks(values: readonly unknown[]): string[] {
  return Array.from(new Set(values.filter(isInjuryCode)));
}
