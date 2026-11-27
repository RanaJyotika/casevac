/**
 * Location of injury — front and back body chart with marks.
 *
 * Editable (onChange given), with a magnifying lens:
 *   - touch the body: a round lens appears just above the finger, showing
 *     the area under it enlarged, with a crosshair and the area's name
 *   - slide: the lens follows the finger and updates live
 *   - lift: a numbered ✕ is dropped at the crosshair and the lens goes away
 *   - tap an existing ✕: it opens in a panel with Remove / Done
 *   - press and slide an existing ✕: it moves, with the same lens
 *
 * Marks are saved relative to the figure itself (normalised across / down,
 * see injuryLocations.ts), never to the screen or the lens, so they land on
 * the same spot on any screen size and in both views.
 *
 * Read only (no onChange): the same figures with the marks, e.g. in the
 * report and on the receiving tablet after a QR / Bluetooth handover.
 *
 * Each mark is listed below with its code and meaning
 * ("THR-F — Right thigh, upper third (front)"). R / L beside each figure
 * are the casualty's own right and left.
 */
import React, { memo, useRef, useState } from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
} from 'react-native';
import Svg, {
  Circle,
  G,
  Line,
  Path,
  Rect,
  Text as SvgText,
} from 'react-native-svg';
import { FIGURE_PATHS } from './bodyChart/figurePaths';
import {
  FIGURE_FRAME,
  describeInjuryCode,
  describeZone,
  isOnBody,
  markAt,
  markPosition,
  shortCode,
  zoneAt,
  type BodyView,
} from '../services/evacuation/injuryLocations';
import { colors, radius, spacing, typography } from '../theme/tokens';

interface BodyDiagramProps {
  /** Saved marks, e.g. ["THR-F:390,556", "HD-B"]. */
  value: readonly string[];
  /** Omit for a read-only chart. */
  onChange?: (marks: string[]) => void;
}

const W = FIGURE_FRAME.width;
const H = FIGURE_FRAME.height;
const VIEWS: BodyView[] = ['F', 'B'];
const MARK = colors.error;
const INK = '#161C22';
/** Frame units shown across the mark panel's zoomed view. */
const ZOOM_SPAN = 120;
const LENS_SIZE = 200;
/** Magnifying lens: diameter (dp) and how much it enlarges. */
const LOUPE = 150;
const MAGNIFY = 3;
/** Space between the lens and the touch point, so the finger never hides it. */
const LOUPE_GAP = 36;
/** Width of the lens with its label above it. */
const LOUPE_BOX = 250;
const LOUPE_LABEL = 30;
/** A press this close to a mark (frame units) picks the mark up. */
const HIT_RADIUS = 28;
/** Movement (frame units) that turns a press into a slide. */
const SLIDE = 8;

/* ------------------------------- Drawing ------------------------------- */

/** The figure's drawing; heavy, so drawn once per view and memoised. */
const FigureArt = memo(function FigureDrawing({ view }: { view: BodyView }) {
  return (
    <G>
      <Path d={FIGURE_PATHS[view].body} fill="#FFFFFF" />
      <Path d={FIGURE_PATHS[view].lines} fill={INK} fillRule="evenodd" />
    </G>
  );
});

interface PinSpec {
  index: number;
  x: number;
  y: number;
}

function Pins({
  pins,
  size,
  selected,
}: {
  pins: PinSpec[];
  size: number;
  selected: number | null;
}) {
  const s = size;
  const stroke = s * 0.45;
  return (
    <G>
      {pins.map(p => (
        <G key={p.index} transform={`translate(${p.x} ${p.y})`}>
          {selected === p.index ? (
            <Circle
              r={s * 1.9}
              fill="none"
              stroke={colors.primary}
              strokeWidth={stroke * 0.7}
            />
          ) : null}
          <Line
            x1={-s}
            y1={-s}
            x2={s}
            y2={s}
            stroke="#FFFFFF"
            strokeWidth={stroke * 2.2}
            strokeLinecap="round"
          />
          <Line
            x1={-s}
            y1={s}
            x2={s}
            y2={-s}
            stroke="#FFFFFF"
            strokeWidth={stroke * 2.2}
            strokeLinecap="round"
          />
          <Line
            x1={-s}
            y1={-s}
            x2={s}
            y2={s}
            stroke={MARK}
            strokeWidth={stroke}
            strokeLinecap="round"
          />
          <Line
            x1={-s}
            y1={s}
            x2={s}
            y2={-s}
            stroke={MARK}
            strokeWidth={stroke}
            strokeLinecap="round"
          />
          <Circle cx={s * 1.8} cy={-s * 1.8} r={s * 1.1} fill={MARK} />
          <SvgText
            x={s * 1.8}
            y={-s * 1.8 + s * 0.48}
            fontSize={s * 1.35}
            fontWeight="700"
            fill="#FFFFFF"
            textAnchor="middle"
          >
            {String(p.index + 1)}
          </SvgText>
        </G>
      ))}
    </G>
  );
}

function pinsFor(value: readonly string[], view: BodyView): PinSpec[] {
  const out: PinSpec[] = [];
  value.forEach((text, index) => {
    const at = markPosition(text);
    if (at && at.view === view) {
      out.push({ index, x: at.x, y: at.y });
    }
  });
  return out;
}

/* ------------------------------- Diagram ------------------------------- */

interface Drag {
  view: BodyView;
  x: number;
  y: number;
  startX: number;
  startY: number;
  /** Index of the mark picked up by the press, if any. */
  hit: number | null;
  moved: boolean;
}

export function BodyDiagram({ value, onChange }: BodyDiagramProps) {
  const editable = Boolean(onChange);
  const [width, setWidth] = useState(0);
  const [drag, setDragState] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const [selected, setSelected] = useState<number | null>(null);

  const setDrag = (d: Drag | null) => {
    dragRef.current = d;
    setDragState(d);
  };

  // Two figures side by side with their R / L marks.
  const available = (width || 800) / 2 - 56;
  const figW = Math.max(
    120,
    Math.min(editable ? 290 : 220, Math.floor(available)),
  );
  const figH = Math.round((figW * H) / W);
  const scale = W / figW;

  const sel = selected !== null && selected < value.length ? selected : null;

  const nearestMark = (view: BodyView, x: number, y: number) => {
    let best = HIT_RADIUS;
    let index: number | null = null;
    value.forEach((text, i) => {
      const at = markPosition(text);
      if (!at || at.view !== view) {
        return;
      }
      const d = Math.hypot(at.x - x, at.y - y);
      if (d < best) {
        best = d;
        index = i;
      }
    });
    return index;
  };

  const point = (e: GestureResponderEvent) => ({
    x: Math.max(0, Math.min(W - 0.01, e.nativeEvent.locationX * scale)),
    y: Math.max(0, Math.min(H - 0.01, e.nativeEvent.locationY * scale)),
  });

  const responder = (view: BodyView) => ({
    onStartShouldSetResponder: () => true,
    onMoveShouldSetResponder: () => true,
    onResponderTerminationRequest: () => false,
    onResponderGrant: (e: GestureResponderEvent) => {
      const p = point(e);
      setDrag({
        view,
        ...p,
        startX: p.x,
        startY: p.y,
        hit: nearestMark(view, p.x, p.y),
        moved: false,
      });
      setSelected(null);
      // true: keep the enclosing scroll view from taking the gesture.
      return true;
    },
    onResponderMove: (e: GestureResponderEvent) => {
      const d = dragRef.current;
      if (!d) {
        return;
      }
      const p = point(e);
      setDrag({
        ...d,
        ...p,
        moved: d.moved || Math.hypot(p.x - d.startX, p.y - d.startY) > SLIDE,
      });
    },
    onResponderRelease: () => {
      const d = dragRef.current;
      setDrag(null);
      if (!d || !onChange) {
        return;
      }
      if (d.hit !== null && !d.moved) {
        setSelected(d.hit);
        return;
      }
      if (!isOnBody(d.view, d.x, d.y)) {
        return;
      }
      const mark = markAt(d.view, d.x, d.y);
      if (d.hit !== null) {
        onChange(value.map((m, i) => (i === d.hit ? mark : m)));
      } else {
        onChange([...value, mark]);
      }
    },
    onResponderTerminate: () => setDrag(null),
  });

  const remove = (index: number) => {
    onChange?.(value.filter((_, i) => i !== index));
    setSelected(null);
  };

  // A tapped mark opens in the panel (not while a finger is down).
  const selectedAt =
    editable && !drag && sel !== null ? markPosition(value[sel]) : null;

  return (
    <View style={styles.wrap}>
      {editable ? (
        <Text style={styles.hint}>
          Touch the body: a magnifier shows the spot under your finger. Slide to
          the exact place and lift your finger to mark it. Tap a mark to remove
          it. R and L are the casualty’s right and left.
        </Text>
      ) : null}

      <View
        style={styles.chart}
        onLayout={(e: LayoutChangeEvent) =>
          setWidth(e.nativeEvent.layout.width)
        }
      >
        <View style={styles.figures}>
          {VIEWS.map(view => {
            // Front: the casualty faces us, so their right is on our left.
            const [leftMark, rightMark] =
              view === 'F' ? ['R', 'L'] : ['L', 'R'];
            const active = drag !== null && drag.view === view;
            return (
              <View
                key={view}
                style={[styles.figure, active && styles.figureActive]}
              >
                <Text style={styles.viewTitle}>
                  {view === 'F' ? 'FRONT' : 'BACK'}
                </Text>
                <View style={styles.figureRow}>
                  <Text style={styles.sideMark}>{leftMark}</Text>
                  <View style={{ width: figW, height: figH }}>
                    <Svg width={figW} height={figH} viewBox={`0 0 ${W} ${H}`}>
                      <FigureArt view={view} />
                      <Pins
                        pins={pinsFor(value, view)}
                        size={editable ? 10 : 12}
                        selected={sel}
                      />
                    </Svg>
                    {editable ? (
                      <View
                        style={StyleSheet.absoluteFill}
                        accessible
                        accessibilityLabel={`Body chart, ${
                          view === 'F' ? 'front' : 'back'
                        }`}
                        accessibilityHint="Press and slide to choose the injured spot, then lift your finger to mark it"
                        {...responder(view)}
                      />
                    ) : (
                      <View
                        style={StyleSheet.absoluteFill}
                        accessible
                        accessibilityLabel={`Body chart, ${
                          view === 'F' ? 'front' : 'back'
                        }`}
                      />
                    )}
                    {active && drag ? (
                      <Magnifier
                        view={view}
                        x={drag.x}
                        y={drag.y}
                        figW={figW}
                        value={value}
                      />
                    ) : null}
                  </View>
                  <Text style={styles.sideMark}>{rightMark}</Text>
                </View>
              </View>
            );
          })}
        </View>

        {selectedAt && sel !== null ? (
          <MarkPanel
            focus={selectedAt}
            value={value}
            selected={sel}
            onRemove={() => remove(sel)}
            onDone={() => setSelected(null)}
          />
        ) : null}
      </View>

      {value.length ? (
        <View style={styles.list}>
          {value.map((text, i) => {
            const meaning = describeInjuryCode(text);
            const row = (
              <>
                <View style={styles.number}>
                  <Text style={styles.numberText}>{i + 1}</Text>
                </View>
                <Text style={styles.code}>{shortCode(text)}</Text>
                <Text style={[styles.meaning, !meaning && styles.unknown]}>
                  {meaning ?? 'Location code not recognised on this tablet'}
                </Text>
              </>
            );
            return editable ? (
              <View
                key={`${text}-${i}`}
                style={[styles.item, sel === i && styles.itemSelected]}
              >
                <Pressable
                  onPress={() => setSelected(i)}
                  accessibilityRole="button"
                  accessibilityLabel={`Mark ${i + 1}: ${meaning ?? text}`}
                  accessibilityHint="Opens the mark with Remove and Done"
                  style={styles.itemMain}
                >
                  {row}
                </Pressable>
                <Pressable
                  onPress={() => remove(i)}
                  accessibilityRole="button"
                  accessibilityLabel={`Remove ${meaning ?? text}`}
                  hitSlop={8}
                  style={({ pressed }) => [
                    styles.remove,
                    pressed && styles.pressed,
                  ]}
                >
                  <Text style={styles.removeText}>✕</Text>
                </Pressable>
              </View>
            ) : (
              <View
                key={`${text}-${i}`}
                style={styles.item}
                accessible
                accessibilityLabel={`${shortCode(text)}: ${
                  meaning ?? 'not recognised on this tablet'
                }`}
              >
                <View style={styles.itemMain}>{row}</View>
              </View>
            );
          })}
        </View>
      ) : (
        <Text style={styles.empty}>
          {editable ? 'No injury marked yet.' : 'Not recorded'}
        </Text>
      )}
    </View>
  );
}

/* ------------------------------- Magnifier ------------------------------- */

/** Crosshair at (x, y) with arms `c` long and lines `w` wide, in frame units. */
function Crosshair({
  x,
  y,
  c,
  w,
}: {
  x: number;
  y: number;
  c: number;
  w: number;
}) {
  const gap = c * 0.3;
  return (
    <G>
      <Line
        x1={x - c}
        y1={y}
        x2={x - gap}
        y2={y}
        stroke={colors.primary}
        strokeWidth={w}
      />
      <Line
        x1={x + gap}
        y1={y}
        x2={x + c}
        y2={y}
        stroke={colors.primary}
        strokeWidth={w}
      />
      <Line
        x1={x}
        y1={y - c}
        x2={x}
        y2={y - gap}
        stroke={colors.primary}
        strokeWidth={w}
      />
      <Line
        x1={x}
        y1={y + gap}
        x2={x}
        y2={y + c}
        stroke={colors.primary}
        strokeWidth={w}
      />
      <Circle cx={x} cy={y} r={w * 1.2} fill={MARK} />
    </G>
  );
}

/**
 * Round lens floating just above the finger, showing the figure under the
 * touch point enlarged. Near the top of the figure it moves beside the
 * finger instead, so it is never off the chart or under the finger.
 */
function Magnifier({
  view,
  x,
  y,
  figW,
  value,
}: {
  view: BodyView;
  /** Touch point in frame units. */
  x: number;
  y: number;
  /** Width the figure is drawn at (dp). */
  figW: number;
  value: readonly string[];
}) {
  const k = figW / W; // dp per frame unit
  const fx = x * k;
  const fy = y * k;
  const span = LOUPE / (k * MAGNIFY); // frame units across the lens
  const onBody = isOnBody(view, x, y);
  const title = onBody
    ? describeZone(view, zoneAt(view, x, y))
    : 'Outside the body';

  const height = LOUPE_LABEL + LOUPE;
  const above = fy - LOUPE_GAP - height >= -LOUPE_LABEL;
  const inset = (LOUPE_BOX - LOUPE) / 2;
  const left = above
    ? fx - LOUPE_BOX / 2
    : fx < figW / 2
    ? fx + LOUPE_GAP - inset
    : fx - LOUPE_GAP - LOUPE - inset;
  const top = above
    ? fy - LOUPE_GAP - height
    : Math.max(-LOUPE_LABEL, fy - height / 2);

  return (
    <View pointerEvents="none" style={[styles.loupe, { left, top }]}>
      <View style={styles.loupeLabel}>
        <Text
          style={[styles.loupeText, !onBody && styles.unknown]}
          numberOfLines={1}
          accessibilityLiveRegion="polite"
        >
          {title}
        </Text>
      </View>
      <View style={styles.loupeLens}>
        <Svg
          width={LOUPE}
          height={LOUPE}
          viewBox={`${x - span / 2} ${y - span / 2} ${span} ${span}`}
        >
          <Rect
            x={x - span}
            y={y - span}
            width={span * 2}
            height={span * 2}
            fill={colors.surface}
          />
          <FigureArt view={view} />
          <Pins
            pins={pinsFor(value, view)}
            size={10 / MAGNIFY}
            selected={null}
          />
          <Crosshair x={x} y={y} c={span * 0.16} w={span * 0.012} />
        </Svg>
      </View>
    </View>
  );
}

/* ------------------------------ Mark panel ------------------------------ */

/**
 * A tapped mark, enlarged, with Remove / Done. Sits in the corner away from
 * the figure it belongs to.
 */
function MarkPanel({
  focus,
  value,
  selected,
  onRemove,
  onDone,
}: {
  focus: { view: BodyView; x: number; y: number };
  value: readonly string[];
  selected: number;
  onRemove: () => void;
  onDone: () => void;
}) {
  const text = value[selected];
  const box = `${focus.x - ZOOM_SPAN / 2} ${
    focus.y - ZOOM_SPAN / 2
  } ${ZOOM_SPAN} ${ZOOM_SPAN}`;
  return (
    <View
      style={[
        styles.zoom,
        focus.view === 'F' ? styles.zoomRight : styles.zoomLeft,
      ]}
    >
      <View style={styles.zoomHead}>
        <Text style={styles.code}>
          {selected + 1} · {shortCode(text)}
        </Text>
        <Text style={styles.zoomTitle}>
          {describeInjuryCode(text) ?? 'Location code not recognised'}
        </Text>
      </View>
      <View style={styles.lens} pointerEvents="none">
        <Svg width={LENS_SIZE} height={LENS_SIZE} viewBox={box}>
          <Rect
            x={focus.x - ZOOM_SPAN}
            y={focus.y - ZOOM_SPAN}
            width={ZOOM_SPAN * 2}
            height={ZOOM_SPAN * 2}
            fill={colors.surface}
          />
          <FigureArt view={focus.view} />
          <Pins
            pins={pinsFor(value, focus.view)}
            size={4.5}
            selected={selected}
          />
        </Svg>
      </View>
      <View style={styles.zoomActions}>
        <Pressable
          onPress={onRemove}
          accessibilityRole="button"
          accessibilityLabel="Remove this mark"
          style={({ pressed }) => [
            styles.zoomButton,
            styles.zoomRemove,
            pressed && styles.pressed,
          ]}
        >
          <Text style={styles.zoomRemoveText}>Remove</Text>
        </Pressable>
        <Pressable
          onPress={onDone}
          accessibilityRole="button"
          accessibilityLabel="Done"
          style={({ pressed }) => [
            styles.zoomButton,
            styles.zoomDone,
            pressed && { backgroundColor: colors.primaryPressed },
          ]}
        >
          <Text style={styles.zoomDoneText}>Done</Text>
        </Pressable>
      </View>
    </View>
  );
}

/* -------------------------------- Styles -------------------------------- */

const styles = StyleSheet.create({
  wrap: { gap: spacing.md },
  hint: { ...typography.helper, color: colors.textSecondary },
  chart: {
    minHeight: 200,
    paddingVertical: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.divider,
    backgroundColor: colors.background,
  },
  figures: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: spacing.lg,
  },
  figure: { alignItems: 'center', gap: spacing.sm },
  /** The figure being touched draws over its neighbour, lens included. */
  figureActive: { zIndex: 2, elevation: 12 },

  loupe: {
    position: 'absolute',
    width: LOUPE_BOX,
    alignItems: 'center',
  },
  loupeLabel: {
    height: LOUPE_LABEL - 4,
    maxWidth: LOUPE_BOX,
    marginBottom: 4,
    paddingHorizontal: spacing.md,
    justifyContent: 'center',
    borderRadius: radius.pill,
    backgroundColor: colors.textPrimary,
  },
  loupeText: { ...typography.caption, fontWeight: '700', color: '#FFFFFF' },
  loupeLens: {
    width: LOUPE,
    height: LOUPE,
    borderRadius: LOUPE / 2,
    overflow: 'hidden',
    borderWidth: 3,
    borderColor: colors.primary,
    backgroundColor: colors.surface,
    elevation: 12,
    shadowColor: '#000000',
    shadowOpacity: 0.25,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
  },
  figureRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  viewTitle: {
    ...typography.label,
    fontWeight: '800',
    letterSpacing: 1,
    color: colors.textMuted,
  },
  sideMark: {
    width: 24,
    textAlign: 'center',
    fontSize: 18,
    fontWeight: '800',
    color: colors.primary,
  },

  zoom: {
    position: 'absolute',
    top: spacing.sm,
    width: LENS_SIZE + spacing.md * 2,
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 2,
    borderColor: colors.primary,
    backgroundColor: colors.background,
    elevation: 6,
    shadowColor: '#000000',
    shadowOpacity: 0.18,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
  },
  zoomRight: { right: spacing.sm },
  zoomLeft: { left: spacing.sm },
  zoomHead: { gap: 2, minHeight: 44, justifyContent: 'center' },
  zoomTitle: {
    ...typography.label,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  lens: {
    width: LENS_SIZE,
    height: LENS_SIZE,
    borderRadius: radius.sm,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: colors.divider,
  },
  zoomActions: { flexDirection: 'row', gap: spacing.sm },
  zoomButton: {
    flex: 1,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.md,
    borderWidth: 1.5,
  },
  zoomRemove: { borderColor: colors.error, backgroundColor: colors.background },
  zoomRemoveText: {
    ...typography.label,
    fontWeight: '700',
    color: colors.error,
  },
  zoomDone: { borderColor: colors.primary, backgroundColor: colors.primary },
  zoomDoneText: {
    ...typography.label,
    fontWeight: '700',
    color: colors.onPrimary,
  },

  list: { gap: spacing.sm },
  item: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.error,
    backgroundColor: colors.errorSurface,
  },
  itemSelected: { borderWidth: 2, borderColor: colors.primary },
  itemMain: {
    flex: 1,
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingLeft: spacing.md,
  },
  number: {
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.error,
  },
  numberText: { fontSize: 14, fontWeight: '800', color: '#FFFFFF' },
  code: {
    minWidth: 64,
    fontSize: 16,
    fontWeight: '800',
    letterSpacing: 0.5,
    color: colors.error,
  },
  meaning: { ...typography.body, flex: 1, color: colors.textPrimary },
  unknown: { fontStyle: 'italic', color: colors.textSecondary },
  remove: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.md,
  },
  pressed: { backgroundColor: colors.surface },
  removeText: { fontSize: 20, fontWeight: '700', color: colors.error },
  empty: { ...typography.helper, color: colors.textSecondary },
});
