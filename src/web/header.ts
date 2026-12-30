// Where a machine card's header puts things. The header is a strip of fixed
// screen size pinned to the card's top-right corner, so a name, a count and a
// relay dot stay legible and pointable at every zoom, while the card and its
// contents scale around them. One function decides every offset in that space,
// and the painter and the pointer both read it, so a count can never drift from
// its own bars.
//
// The card itself is laid out in scene units; cardBox converts it once.

import { HEADER_HEIGHT } from './scene.ts';
import type { Fit, Point, SceneBar, SceneMachine } from './scene.ts';

/** The card header's left and right margins, and the smallest name it keeps. */
export const HEADER_LABEL_LEFT = 12;
export const HEADER_LABEL_GAP = 8;
export const HEADER_MIN_LABEL = 24;
/** The agent count's right edge, and the relay dot's centre and radius. */
export const HEADER_COUNT_FROM_RIGHT = 24;
export const HEADER_DOT_FROM_RIGHT = 12;
export const HEADER_DOT_RADIUS = 3.2;

/** The slot a machine's metric bars may use, and its floor before they drop out. */
export const HEADER_BARS_WIDTH = 32;
export const HEADER_BARS_MIN = 28;
export const HEADER_BARS_GAP = 6;

/** The name's size in CSS pixels, and the count's. Neither follows the zoom. */
export const HEADER_NAME_SIZE = 13;
export const HEADER_COUNT_SIZE = 11;
/** The strip's middle line under the card's top edge, and its floor as the card shrinks. */
export const HEADER_TEXT_MIDDLE = 17;
export const HEADER_TEXT_MIDDLE_MIN = 7;
/** One bar is this tall, with this much air between two of them. */
export const HEADER_BAR_HEIGHT = 2;
export const HEADER_BAR_GAP = 2;
/** How far past the bars the pointer may land and still count as on them. */
export const HEADER_BAR_SLACK = 2;

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface HeaderLayout {
  /** The width the name may use before it is truncated. */
  labelWidth: number;
  /** The left edge of the count, and its right edge. */
  countX: number;
  countRight: number;
  /** The centre of the relay dot. */
  dotCx: number;
  /** The width of the metric-bar slot, zero when the bars drop out. */
  barsWidth: number;
  /** The right edge the metric bars align to. */
  barsRight: number;
}

/** How wide a text measures in the face the header draws it in. */
export type Measure = (text: string, font: string) => number;

/** The face the header draws its name and its count in, at one size. */
export function headerFont(size: number, mono = false): string {
  return mono
    ? `200 ${size}px "JetBrains Mono", ui-monospace, monospace`
    : `300 ${size}px "Gill Sans Nova", "Gill Sans MT", "Gill Sans", sans-serif`;
}

/** One bar as the header draws it: its reading, and its place on the screen. */
export interface HeaderBar extends SceneBar {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface HeaderGeometry {
  /** The card's box in CSS pixels. */
  box: Box;
  /** The strip's middle line, in CSS pixels. */
  middle: number;
  layout: HeaderLayout;
  count: { text: string; x: number; width: number };
  name: { x: number; width: number };
  dot: { cx: number; cy: number; r: number };
  bars: HeaderBar[];
  /** The rectangle the whole stack occupies, padded for the pointer, when it has bars. */
  lane?: { x: number; y: number; width: number; height: number };
}

/** The card's box in CSS pixels, from its place in the scene and the view. */
export function cardBox(fit: Fit, zoom: number, pan: Point, machine: SceneMachine): Box {
  const k = fit.scale * zoom;
  return {
    left: fit.x + (machine.x + pan.x) * k,
    top: fit.y + (machine.y + pan.y) * k,
    width: machine.width * k,
    height: machine.height * k,
  };
}

/**
 * The header's places, all measured from the card's own box. `countWidth` is
 * the width the count measured in its face, so a wide count takes its room from
 * the name and never from the relay dot.
 */
export function headerLayout(width: number, countWidth: number, barsWidth = 0): HeaderLayout {
  const dotCx = width - HEADER_DOT_FROM_RIGHT;
  const countRight = Math.min(width - HEADER_COUNT_FROM_RIGHT, dotCx - HEADER_DOT_RADIUS - 4);
  const countX = countRight - countWidth;
  const slotRight = countX - HEADER_BARS_GAP;
  const room = slotRight - HEADER_LABEL_LEFT - HEADER_MIN_LABEL - HEADER_LABEL_GAP;
  const bars = barsWidth > 0 && room >= HEADER_BARS_MIN ? Math.min(barsWidth, room) : 0;
  // The name takes the room that is left, and goes rather than run into the
  // count when a card has shrunk past the point where a name fits at all.
  const labelWidth = Math.max(0, (bars > 0 ? slotRight : countX) - HEADER_LABEL_GAP - HEADER_LABEL_LEFT);
  return { labelWidth, countX, countRight, dotCx, barsWidth: bars, barsRight: slotRight };
}

/**
 * The header's geometry for one card at one view. Every horizontal offset comes
 * from the card's right edge in CSS pixels, so it holds still at every zoom.
 * The middle line sits part way into the band the card reserved for it, which
 * keeps the strip inside a card that the zoom has shrunk.
 */
export function headerGeometry(box: Box, machine: SceneMachine, measure: Measure, scale = 1): HeaderGeometry {
  const count = String(machine.agentCount);
  const countWidth = measure(count, headerFont(HEADER_COUNT_SIZE, true));
  const layout = headerLayout(box.width, countWidth, machine.bars.length > 0 ? HEADER_BARS_WIDTH : 0);
  const middle = box.top + Math.max(HEADER_TEXT_MIDDLE_MIN, HEADER_TEXT_MIDDLE * Math.min(1, scale));
  const bars: HeaderBar[] = [];
  let lane: HeaderGeometry['lane'];
  if (layout.barsWidth > 0) {
    const height = HEADER_BAR_HEIGHT;
    const gap = HEADER_BAR_GAP;
    const stack = machine.bars.length * height + Math.max(0, machine.bars.length - 1) * gap;
    const top = middle - stack / 2;
    machine.bars.forEach((bar, index) => {
      const width = Math.max(2, Math.min(layout.barsWidth, Math.round(bar.ratio * layout.barsWidth)));
      bars.push({ ...bar, x: box.left + layout.barsRight - width, y: top + index * (height + gap), width, height });
    });
    lane = {
      x: box.left + layout.barsRight - layout.barsWidth - HEADER_BAR_SLACK,
      y: top - HEADER_BAR_SLACK,
      width: layout.barsWidth + HEADER_BAR_SLACK * 2,
      height: stack + HEADER_BAR_SLACK * 2,
    };
  }
  return {
    box,
    middle,
    layout,
    count: { text: count, x: box.left + layout.countX, width: countWidth },
    name: { x: box.left + HEADER_LABEL_LEFT, width: layout.labelWidth },
    dot: { cx: box.left + layout.dotCx, cy: middle, r: HEADER_DOT_RADIUS },
    bars,
    ...(lane ? { lane } : {}),
  };
}

/** How far the pointer may sit from the header's middle line and still be on the header, in CSS pixels. */
export const HEADER_BAND_HALF = 9;

/**
 * The machine whose header holds a point in CSS pixels. The whole strip answers,
 * not only the bars, so pointing anywhere on a machine's name gives that
 * machine's state, and the padded lane keeps answering even when its stack is
 * taller than the band.
 */
export function headerAt(
  scene: { machines: SceneMachine[] },
  fit: Fit,
  zoom: number,
  pan: Point,
  point: Point,
  measure: Measure,
): { machine: SceneMachine; geometry: HeaderGeometry } | undefined {
  for (const machine of scene.machines) {
    const geometry = headerGeometry(cardBox(fit, zoom, pan, machine), machine, measure, fit.scale * zoom);
    const { box, middle } = geometry;
    if (point.x < box.left || point.x > box.left + box.width) continue;
    const onBand = point.y >= middle - HEADER_BAND_HALF && point.y <= middle + HEADER_BAND_HALF;
    const lane = geometry.lane;
    const onLane =
      lane !== undefined && point.x >= lane.x && point.x <= lane.x + lane.width && point.y >= lane.y && point.y <= lane.y + lane.height;
    if (onBand || onLane) return { machine, geometry };
  }
  return undefined;
}

