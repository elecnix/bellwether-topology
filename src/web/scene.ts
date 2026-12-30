// The scene the page draws, computed without a DOM: fixed machine panels, the
// agent nodes inside them, and the two kinds of edge. A test can assert this
// from a snapshot in Node, and the page calls the same code before it paints.
//
// The layout is physical rather than gridded. Every machine is a fixed arena
// sized from its agent count, and inside it a velocity Verlet simulation runs:
// parent and peer edges are springs, unrelated footprints repel, the panel
// centre pulls gently, and the walls keep every footprint inside. The tick
// count comes from alpha alone, so the arrangement does not depend on the frame
// rate. A cold load seeds each family from its parent's position; a warm rebuild
// continues from where the previous scene left the nodes, and carries the
// running layout's temperature, tick count and velocities. Nothing freezes and
// nothing settles to a stop: a settle cools to `ALPHA_REST`, a steady target
// above zero, and the wander keeps every node moving there.

import type { Agent, Edge, Machine, TopologySnapshot } from '../topology/types.ts';
import {
  ALPHA_COLD,
  ALPHA_DECAY,
  ALPHA_DRAG,
  ALPHA_MIN,
  ALPHA_REST,
  ALPHA_SETTLE_GAP,
  DRAG_VELOCITY_DECAY,
  FOOTPRINT_HEIGHT,
  FOOTPRINT_WIDTH,
  HEADER_HEIGHT,
  MACHINE_PADDING,
  MIN_MACHINE_WIDTH,
  NODE_RADIUS,
  OUTER_MARGIN,
  PARENT_REST,
  SESSION_HEADER,
  SESSION_PADDING,
  STEADY_FRAME_MS,
  STEADY_PAINT_UNITS,
  VELOCITY_DECAY,
  WALL_MARGIN,
  cardSizeFor,
  clampToPanel,
  createLayout,
  latticePosition,
  panelCells,
  panelOf,
  parentRest,
  planCards,
  separateCards,
  settleTicks,
  placeCards as placeCardsForScene,
  type CarryState,
  type Layout,
  type PanelBox,
  type PlannedCard,
} from './layout.ts';

export {
  ALPHA_COLD,
  ALPHA_DECAY,
  ALPHA_DRAG,
  ALPHA_MIN,
  ALPHA_REST,
  ALPHA_SETTLE_GAP,
  DRAG_VELOCITY_DECAY,
  FOOTPRINT_HEIGHT,
  FOOTPRINT_WIDTH,
  HEADER_HEIGHT,
  MACHINE_PADDING,
  MIN_MACHINE_WIDTH,
  NODE_RADIUS,
  OUTER_MARGIN,
  PARENT_REST,
  SESSION_HEADER,
  SESSION_PADDING,
  STEADY_FRAME_MS,
  STEADY_PAINT_UNITS,
  VELOCITY_DECAY,
  cardSizeFor,
  settleTicks,
  type Layout,
};

/** One node's label needs this much room: two short lines under the circle. */
export const LABEL_WIDTH = FOOTPRINT_WIDTH;
export const LABEL_HEIGHT = 34;
/** Two label lines, drawn under the circle, which the box must contain. */
export const LABEL_TEXT_HEIGHT = 24;

export interface Point {
  x: number;
  y: number;
}

export interface SceneNode {
  id: string;
  name: string;
  kind: string;
  machineId: string;
  machineLabel: string;
  state: Agent['state'];
  role: Agent['role'];
  paneId?: string;
  depth: number;
  x: number;
  y: number;
  r: number;
  /**
   * How wide this node's label may be, in scene units. The footprint fixes it,
   * so the label planner, not the neighbour, decides the short form.
   */
  labelWidth: number;
  /** The last machine that could see this agent has stopped reporting it. */
  stale?: boolean;
  /** The herdr session whose server listed this agent's pane. */
  session?: string;
}

/** One herdr session's agents, drawn as a labelled group inside their machine. */
export interface SceneSession {
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  agentCount: number;
}

/** One hairline of a machine's reading: a metric, its share of capacity and its tone. */
export interface SceneBar {
  key: 'load1' | 'load5' | 'load15' | 'mem' | 'swap' | 'io';
  label: string;
  /** The raw value: load in runnable tasks, bytes, or per cent for I/O stall. */
  value: number;
  /** What the value divides by: cores, bytes, or 100 for a percentage. */
  capacity: number;
  ratio: number;
  percent: number;
  tone: 'green' | 'amber' | 'red';
  at: string;
}

export interface SceneMachine {
  id: string;
  label: string;
  target?: string;
  display: string;
  self: boolean;
  relayState: Machine['relay']['state'];
  /** No collector that can see this machine is reporting it any more. */
  stale?: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
  agentCount: number;
  /** One hairline per sample, empty when the machine reports no reading. */
  bars: SceneBar[];
  /** How old the reading is, in milliseconds. */
  metricsAgeMs?: number;
  /** True when the reading is older than the view trusts. */
  metricsStale?: boolean;
  /** One labelled group per herdr session that holds an agent here, when the machine runs more than one. */
  sessions?: SceneSession[];
}

/** A link between two machines, not between two agents: a relay or a push. */
export interface SceneLink {
  id: string;
  kind: 'relay' | 'push';
  from: string;
  to: string;
  state: string;
  /** Four points: start, first control, second control, end. */
  path: [Point, Point, Point, Point];
}

export interface SceneEdge {
  id: string;
  kind: Edge['kind'];
  from: string;
  to: string;
  relation?: string;
  /** Four points: start, first control, second control, end. */
  path: [Point, Point, Point, Point];
  dashed: boolean;
  arrow: boolean;
}

export interface Scene {
  width: number;
  height: number;
  machines: SceneMachine[];
  nodes: SceneNode[];
  edges: SceneEdge[];
  links: SceneLink[];
  /** The structure that decided the positions, so a status-only poll can reuse them. */
  signature?: string;
}

export interface Fit {
  scale: number;
  x: number;
  y: number;
}

/** A hash-shaped label is a saved herdr machine whose human name is its target. */
function displayLabel(machine: Machine): string {
  if (machine.target && /^[0-9a-f]{16,}$/i.test(machine.label)) return machine.target;
  return machine.label;
}

function hash(text: string): number {
  let value = 0;
  for (let index = 0; index < text.length; index += 1) value = (value * 31 + text.charCodeAt(index)) >>> 0;
  return value;
}

/** A deterministic unit vector from an id, so a seed never depends on array order. */
function seededUnit(id: string): Point {
  const value = hash(id);
  const angle = ((value % 100000) / 100000) * Math.PI * 2;
  return { x: Math.cos(angle), y: Math.sin(angle) };
}

function unit(from: Point, to: Point): Point {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const magnitude = Math.hypot(dx, dy) || 1;
  return { x: dx / magnitude, y: dy / magnitude };
}

/** Two footprints overlap unless one axis already clears the other. */
function overlaps(a: Point, b: Point): boolean {
  return Math.abs(a.x - b.x) < FOOTPRINT_WIDTH && Math.abs(a.y - b.y) < FOOTPRINT_HEIGHT;
}

/**
 * `wanted`, or the nearest clear place on a half-footprint grid around it. A node
 * that appears on a live layout takes a place where its label is readable when the
 * card has one, and no existing node moves to make room for it.
 */
function nearestClearSpot(wanted: Point, panel: PanelBox, taken: (spot: Point) => boolean): Point {
  if (!taken(wanted)) return wanted;
  const spots: Point[] = [];
  for (let ring = 1; ring <= 8; ring += 1) {
    for (let row = -ring; row <= ring; row += 1) {
      for (let column = -ring; column <= ring; column += 1) {
        if (Math.max(Math.abs(row), Math.abs(column)) !== ring) continue;
        spots.push(
          clampToPanel(panel, {
            x: wanted.x + column * (FOOTPRINT_WIDTH / 2),
            y: wanted.y + row * (FOOTPRINT_HEIGHT / 2),
          }),
        );
      }
    }
  }
  const distance = (spot: Point): number => (spot.x - wanted.x) ** 2 + (spot.y - wanted.y) ** 2;
  spots.sort((a, b) => distance(a) - distance(b) || a.x - b.x || a.y - b.y);
  for (const spot of spots) if (!taken(spot)) return spot;
  const cells = panelCells(panel).sort((a, b) => distance(a) - distance(b) || a.x - b.x || a.y - b.y);
  for (const cell of cells) if (!taken(cell)) return cell;
  return wanted;
}

function routeEdge(edge: Pick<Edge, 'id' | 'kind'>, from: Point, to: Point, radius: number): [Point, Point, Point, Point] {
  const direction = unit(from, to);
  const start = { x: from.x + direction.x * (radius + 2), y: from.y + direction.y * (radius + 2) };
  const end = { x: to.x - direction.x * (radius + 2), y: to.y - direction.y * (radius + 2) };
  const perpendicular = { x: -direction.y, y: direction.x };
  const distance = Math.hypot(end.x - start.x, end.y - start.y);
  const share = edge.kind === 'peer' ? 0.22 : 0.1;
  const bend = Math.min(90, distance * share) * (hash(edge.id) % 2 === 0 ? 1 : -1);
  const middle = { x: (start.x + end.x) / 2 + perpendicular.x * bend, y: (start.y + end.y) / 2 + perpendicular.y * bend };
  const first = { x: start.x + (middle.x - start.x) * 0.7, y: start.y + (middle.y - start.y) * 0.7 };
  const second = { x: end.x + (middle.x - end.x) * 0.7, y: end.y + (middle.y - end.y) * 0.7 };
  return [start, first, second, end];
}

/** What would move a node: the machine set, the placed agents, and the edges. */
export function sceneSignature(snapshot: TopologySnapshot): string {
  const machines = snapshot.machines.filter((machine) => !machine.placeholder).map((machine) => machine.id).sort();
  const agents = snapshot.agents.map((agent) => `${agent.id}@${agent.machine}#${agent.herdrSession ?? ''}`).sort();
  const edges = snapshot.edges.map((edge) => edge.id).sort();
  return JSON.stringify({ machines, agents, edges });
}

/** Where a line from a box's centre leaves the box, on its way to `towards`. */
function boxEdgePoint(box: { x: number; y: number; width: number; height: number }, towards: Point): Point {
  const centre = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const dx = towards.x - centre.x;
  const dy = towards.y - centre.y;
  if (dx === 0 && dy === 0) return centre;
  const shareX = dx === 0 ? Infinity : box.width / 2 / Math.abs(dx);
  const shareY = dy === 0 ? Infinity : box.height / 2 / Math.abs(dy);
  const share = Math.min(shareX, shareY);
  return { x: centre.x + dx * share, y: centre.y + dy * share };
}

/** A gentle curve between two boxes, starting and ending on their edges. */
function routeLink(from: SceneMachine, to: SceneMachine, id: string): [Point, Point, Point, Point] {
  const start = boxEdgePoint(from, { x: to.x + to.width / 2, y: to.y + to.height / 2 });
  const end = boxEdgePoint(to, { x: from.x + from.width / 2, y: from.y + from.height / 2 });
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const distance = Math.hypot(dx, dy) || 1;
  const bend = Math.min(60, distance * 0.06) * (hash(id) % 2 === 0 ? 1 : -1);
  const middle = {
    x: (start.x + end.x) / 2 + (-dy / distance) * bend,
    y: (start.y + end.y) / 2 + (dx / distance) * bend,
  };
  const first = { x: start.x + (middle.x - start.x) * 0.7, y: start.y + (middle.y - start.y) * 0.7 };
  const second = { x: end.x + (middle.x - end.x) * 0.7, y: end.y + (middle.y - end.y) * 0.7 };
  return [start, first, second, end];
}

/** The live links between this machine and the others. */
function machineLinks(snapshot: TopologySnapshot, machines: SceneMachine[]): SceneLink[] {
  const self = machines.find((machine) => machine.self);
  if (!self) return [];
  const byName = new Map<string, SceneMachine>();
  for (const machine of machines) {
    byName.set(machine.label.trim().toLowerCase(), machine);
    byName.set(machine.display.trim().toLowerCase(), machine);
  }
  const links = new Map<string, SceneLink>();
  const add = (other: SceneMachine, kind: SceneLink['kind'], state: string): void => {
    if (other.id === self.id) return;
    const key = [self.id, other.id].sort().join('|');
    const known = links.get(key);
    if (known && !(kind === 'push' && known.kind === 'relay')) return;
    links.set(key, { id: `link:${kind}:${key}`, kind, from: self.id, to: other.id, state, path: routeLink(self, other, key) });
  };
  for (const machine of machines) {
    const live = machine.relayState === 'connected' || machine.relayState === 'connecting' || machine.relayState === 'reconnecting';
    if (live) add(machine, 'relay', machine.relayState);
  }
  for (const peer of snapshot.source.peers ?? []) {
    if (!peer.url.startsWith('push:') || peer.ok !== true || peer.stale === true) continue;
    const machine = byName.get(peer.url.slice('push:'.length).trim().toLowerCase());
    if (machine) add(machine, 'push', 'pushing');
  }
  return [...links.values()].sort((a, b) => a.id.localeCompare(b.id));
}

/** The previous scene's positions, so a layout relaxes from where it was. */
function previousPositions(previous: Scene | Map<string, Point> | undefined): Map<string, Point> {
  if (!previous) return new Map();
  if (previous instanceof Map) return previous;
  return new Map(previous.nodes.map((node) => [node.id, { x: node.x, y: node.y }]));
}

/**
 * How far each machine's box moved since the previous scene, keyed by machine
 * id. A node rides with its box, so a card that stepped aside for a neighbour
 * carries its agents and nothing else moves.
 */
function cardShifts(previous: Scene | Map<string, Point> | undefined, cards: Map<string, PlannedCard>): Map<string, Point> {
  const shifts = new Map<string, Point>();
  if (!previous || previous instanceof Map) return shifts;
  const held = new Map(previous.machines.map((machine) => [machine.id, machine]));
  for (const [id, card] of cards) {
    const machine = held.get(id);
    if (machine) shifts.set(id, { x: card.x - machine.x, y: card.y - machine.y });
  }
  return shifts;
}

/** How old a reading may be before the page stops treating it as current. */
export const METRICS_STALE_MS = 30_000;

/** Green under 60 per cent of capacity, amber to 85, red above. */
export function metricsTone(ratio: number): 'green' | 'amber' | 'red' {
  if (ratio > 0.85) return 'red';
  if (ratio >= 0.6) return 'amber';
  return 'green';
}

interface Sample {
  key: SceneBar['key'];
  label: string;
  value: number;
  capacity: number;
}

function samplesOf(metrics: NonNullable<Machine['metrics']>): Sample[] {
  const samples: Sample[] = [
    { key: 'load1', label: 'load 1 min', value: metrics.load1, capacity: metrics.cores },
    { key: 'load5', label: 'load 5 min', value: metrics.load5, capacity: metrics.cores },
    { key: 'load15', label: 'load 15 min', value: metrics.load15, capacity: metrics.cores },
  ];
  if (metrics.memUsed !== undefined && metrics.memTotal !== undefined && metrics.memTotal > 0) {
    samples.push({ key: 'mem', label: 'memory used', value: metrics.memUsed, capacity: metrics.memTotal });
  }
  if (metrics.swapUsed !== undefined && metrics.swapTotal !== undefined && metrics.swapTotal > 0) {
    samples.push({ key: 'swap', label: 'swap used', value: metrics.swapUsed, capacity: metrics.swapTotal });
  }
  if (metrics.ioStall !== undefined) {
    samples.push({ key: 'io', label: 'I/O stall', value: metrics.ioStall, capacity: 100 });
  }
  return samples;
}

function barsOf(machine: Machine): SceneBar[] {
  const metrics = machine.metrics;
  if (!metrics) return [];
  return samplesOf(metrics).map((sample) => {
    const ratio = sample.capacity > 0 ? sample.value / sample.capacity : 0;
    return {
      key: sample.key,
      label: sample.label,
      value: sample.value,
      capacity: sample.capacity,
      ratio,
      percent: ratio * 100,
      tone: metricsTone(ratio),
      at: metrics.at,
    };
  });
}

/** A session's outline: its panel, padded, with the strip that names it. */
function sessionBox(panel: PanelBox): SceneSession {
  return {
    name: panel.session ?? '',
    x: panel.x - SESSION_PADDING,
    y: panel.y - SESSION_HEADER - SESSION_PADDING,
    width: panel.width + SESSION_PADDING * 2,
    height: panel.height + SESSION_HEADER + SESSION_PADDING * 2,
    agentCount: panel.agents.length,
  };
}

/** Puts every box-less machine under the fleet, in the order the snapshot lists them. */
function placeUnheld(snapshot: TopologySnapshot, cards: Map<string, PlannedCard>): void {
  const placed = [...cards.values()].filter((card) => !card.unheld);
  const unheld = snapshot.machines.flatMap((machine) => {
    const card = cards.get(machine.id);
    return card?.unheld ? [card] : [];
  });
  if (unheld.length === 0) return;
  const ceiling = placed.length > 0 ? Math.max(...placed.map((card) => card.y + card.height)) + MACHINE_PADDING : OUTER_MARGIN;
  let left = OUTER_MARGIN;
  for (const card of unheld) {
    card.x = left;
    card.y = ceiling;
    left += card.width + MACHINE_PADDING;
  }
}

/** The room one footprint needs on the root rings: its width around, its height between rings. */
const ROOT_SPACING = FOOTPRINT_WIDTH + 2;
const ROOT_RING_STEP = FOOTPRINT_HEIGHT + 2;

/** An ellipse's perimeter, Ramanujan's first formula, for counting places on a ring. */
function ellipsePerimeter(a: number, b: number): number {
  return Math.PI * (3 * (a + b) - Math.sqrt((3 * a + b) * (a + 3 * b)));
}

/**
 * A cold panel's seed. Roots spread on rings around the panel's centre, and
 * every child starts at its parent's position plus a small deterministic offset
 * the length of the spring that joins them, spread around the parent with its
 * siblings. The old id-order lattice started a six-child family 496 units from
 * its parent at arbitrary angles, so the first ticks fought a grid of cancelling
 * forces; a family seed starts the picture already organised, and the settle
 * spends its ticks refining it.
 *
 * The rings follow the card's own width and height rather than a circle, because
 * a card 832 wide and 640 tall throws away a third of itself when its roots sit
 * on a circle of the shorter radius. A family root is placed before a childless
 * one, so the ground its children need is claimed first. Nothing here reads
 * array order: the ids arrive sorted, and every angle comes from an id or from
 * an index in that sorted list.
 */
function seedPanel(
  panel: PanelBox,
  ids: string[],
  parentOf: Map<string, string>,
  childrenOf: Map<string, string[]>,
): Map<string, Point> {
  const points = new Map<string, Point>();
  const inside = new Set(ids);
  const centre = { x: panel.x + panel.width / 2, y: panel.y + panel.height / 2 };
  const roots = ids.filter((id) => {
    const parent = parentOf.get(id);
    return !parent || !inside.has(parent);
  });
  const keepsChildren = (id: string): boolean => (childrenOf.get(id) ?? []).some((child) => inside.has(child));
  const families = roots.filter(keepsChildren);
  const family = new Set(families);
  const lone = roots.filter((id) => !family.has(id));
  const restFor = (id: string): number =>
    parentRest((childrenOf.get(id) ?? []).filter((child) => inside.has(child)).length);

  // Rings of the panel's own shape: half a footprint taller per ring, as wide as
  // the panel's aspect makes them. The set shrinks as one only when the panel is
  // too small for its outermost ring.
  const roomX = Math.max(ROOT_SPACING, panel.width / 2 - WALL_MARGIN - FOOTPRINT_WIDTH / 2);
  const roomY = Math.max(ROOT_RING_STEP, panel.height / 2 - WALL_MARGIN - FOOTPRINT_HEIGHT / 2);
  const stretch = Math.min(2.4, Math.max(1, roomX / roomY));
  const rings: number[] = [];
  for (let offered = 0; offered < roots.length; ) {
    const half = (rings.length + 0.5) * ROOT_RING_STEP;
    const capacity = Math.max(1, Math.floor(ellipsePerimeter(half * stretch, half) / ROOT_SPACING));
    rings.push(capacity);
    offered += capacity;
  }
  const outer = Math.max(ROOT_RING_STEP / 2, (rings.length - 0.5) * ROOT_RING_STEP);
  const scale = Math.min(1, roomY / outer, roomX / (outer * stretch));
  const ringCount = Math.max(1, rings.reduce((sum, capacity) => sum + capacity, 0));
  const rootPlace = (id: string, slot: number): Point => {
    if (roots.length === 1) return centre;
    let ring = 0;
    let at = slot % ringCount;
    while (ring < rings.length - 1 && at >= (rings[ring] ?? 1)) {
      at -= rings[ring] ?? 1;
      ring += 1;
    }
    const half = (ring + 0.5) * ROOT_RING_STEP * Math.max(0.35, scale);
    const capacity = rings[ring] ?? 1;
    const turn = ((hash(`${id}:ring`) % 1000) / 1000 - 0.5) * (Math.PI / capacity);
    const angle = -Math.PI / 2 + (2 * Math.PI * at) / capacity + turn;
    return clampToPanel(panel, {
      x: centre.x + Math.cos(angle) * half * stretch,
      y: centre.y + Math.sin(angle) * half,
    });
  };

  const placed: Point[] = [];
  const taken = (spot: Point): boolean => placed.some((point) => overlaps(point, spot));
  let cursor = 0;
  /** The next ring place that is clear, walking the rings in order. */
  const nextPlace = (id: string, accept: (spot: Point) => boolean): Point => {
    for (let tries = 0; tries < ringCount; tries += 1) {
      const spot = rootPlace(id, cursor % ringCount);
      cursor += 1;
      if (accept(spot)) return spot;
    }
    return rootPlace(id, cursor++ % ringCount);
  };
  const put = (id: string, spot: Point): void => {
    points.set(id, spot);
    placed.push(spot);
  };
  const placeFamily = (id: string, spot: Point): void => {
    put(id, spot);
    const rest = restFor(id);
    const rotation = ((hash(`${id}:children`) % 1000) / 1000) * (Math.PI * 2);
    const kids = (childrenOf.get(id) ?? [])
      .filter((child) => inside.has(child) && !points.has(child))
      .sort((a, b) => a.localeCompare(b));
    kids.forEach((childId, index) => {
      const angle = kids.length === 1 ? rotation : (2 * Math.PI * index) / kids.length + rotation;
      placeFamily(
        childId,
        clampToPanel(panel, { x: spot.x + Math.cos(angle) * rest, y: spot.y + Math.sin(angle) * rest }),
      );
    });
    points.set(id, spot);
  };

  // A family claims the innermost clear place, where its children have room on
  // every side; a childless root sits outside it.
  for (const id of families) placeFamily(id, nextPlace(id, (spot) => !taken(spot)));
  for (const id of lone) put(id, nextPlace(id, (spot) => !taken(spot)));
  // An island or a cycle has no root to hang from; it takes the next free place
  // on the root rings, still by id, so the seed stays a pure function of the set.
  for (const id of ids) {
    if (points.has(id)) continue;
    put(id, nextPlace(id, (spot) => !taken(spot)));
  }
  return points;
}

export interface LiveScene {
  scene: Scene;
  layout: Layout;
}

/**
 * Builds the scene and the live layout that drives it. Positions are seeded
 * from the previous scene when there is one; the caller either settles the
 * layout at once (the synchronous path) or advances it one tick per frame.
 */
export function liveScene(
  snapshot: TopologySnapshot,
  previous?: Scene | Map<string, Point>,
  now = Date.now(),
  /** The layout the page is running, whose temperature, tick count and velocities the rebuild continues. */
  carry?: CarryState,
): LiveScene {
  const signature = sceneSignature(snapshot);
  const before = previousPositions(previous);

  const cards = planCards(snapshot);
  const carried = previous instanceof Map ? undefined : previous;
  if (carried) {
    // A rebuild carries the cards the page already has. A machine's box keeps the
    // corner it was drawn at, a box that grew steps aside before its neighbour
    // does, and a machine the page did not have before takes a place beside the
    // fleet rather than pushing into it. Only a first load arranges the cards.
    const placed = new Map(carried.machines.map((machine) => [machine.id, machine]));
    const grew = new Set<string>();
    let right = OUTER_MARGIN;
    for (const machine of carried.machines) right = Math.max(right, machine.x + machine.width);
    for (const [id, card] of cards) {
      const machine = placed.get(id);
      if (machine) {
        card.x = machine.x;
        card.y = machine.y;
        if (Math.abs(card.width - machine.width) > 1e-9 || Math.abs(card.height - machine.height) > 1e-9) grew.add(id);
        continue;
      }
      grew.add(id);
      card.x = right + MACHINE_PADDING;
      card.y = OUTER_MARGIN;
      right = card.x + card.width;
    }
    separateCards(cards, 'keep-place', grew);
  } else {
    placeCardsForScene(snapshot, cards);
    placeUnheld(snapshot, cards);
  }
  for (const card of cards.values()) {
    for (const panel of card.panels) {
      panel.x += card.x;
      panel.y += card.y;
    }
  }

  // A node sits on a machine of the fleet. An agent whose machine the fleet
  // never reported has nowhere to be drawn, so it is left out rather than put
  // in a corner no card owns.
  const invented = new Set(snapshot.machines.filter((machine) => machine.placeholder).map((machine) => machine.id));
  const nodes: SceneNode[] = snapshot.agents.flatMap((agent) => {
    if (invented.has(agent.machine)) return [];
    const machine = snapshot.machines.find((entry) => entry.id === agent.machine);
    return [{
      id: agent.id,
      name: agent.name,
      kind: agent.kind,
      machineId: agent.machine,
      machineLabel: machine?.label ?? agent.machineLabel,
      state: agent.state,
      role: agent.role,
      ...(agent.paneId ? { paneId: agent.paneId } : {}),
      depth: agent.depth,
      x: 0,
      y: 0,
      r: NODE_RADIUS,
      labelWidth: FOOTPRINT_WIDTH,
      ...(agent.stale ? { stale: true } : {}),
      ...(agent.herdrSession ? { session: agent.herdrSession } : {}),
    }];
  });
  const nodeById = new Map(nodes.map((node) => [node.id, node]));

  // Seed every node: its previous place, moved only by however far its own
  // machine's box moved; its parent's side for a new node on a warm layout; and
  // the panel lattice on a cold one. The lattice visits ids in order, so array
  // order cannot decide it, and nothing here is re-seeded from a live picture.
  const warm = previous !== undefined;
  const seeded = new Set<string>();
  const shifts = cardShifts(previous, cards);
  for (const node of nodes) {
    const card = cards.get(node.machineId);
    const panel = card ? panelOf(card, node.session) : undefined;
    if (!panel) continue;
    const previousPoint = before.get(node.id);
    if (!warm || !previousPoint) continue;
    const shift = shifts.get(node.machineId) ?? { x: 0, y: 0 };
    const point = clampToPanel(panel, { x: previousPoint.x + shift.x, y: previousPoint.y + shift.y });
    node.x = point.x;
    node.y = point.y;
    seeded.add(node.id);
  }

  // A new node on a warm layout starts beside its parent, as it always has.
  const byDepth = [...snapshot.agents].sort((a, b) => a.depth - b.depth || a.id.localeCompare(b.id));
  for (const agent of byDepth) {
    if (seeded.has(agent.id)) continue;
    const node = nodeById.get(agent.id);
    const card = node ? cards.get(node.machineId) : undefined;
    const panel = card && node ? panelOf(card, node.session) : undefined;
    if (!node || !panel) continue;
    const peerNeighbour = snapshot.edges
      .filter((edge) => edge.kind === 'peer' && (edge.from === agent.id || edge.to === agent.id))
      .map((edge) => (edge.from === agent.id ? edge.to : edge.from))
      .sort()[0];
    const neighbour = agent.parentId ? nodeById.get(agent.parentId) : peerNeighbour ? nodeById.get(peerNeighbour) : undefined;
    if (warm && neighbour && seeded.has(neighbour.id)) {
      const direction = seededUnit(`${agent.id}:near`);
      const point = nearestClearSpot(
        clampToPanel(panel, {
          x: neighbour.x + direction.x * (FOOTPRINT_WIDTH + 6),
          y: neighbour.y + direction.y * (FOOTPRINT_HEIGHT + 6),
        }),
        panel,
        (spot) => nodes.some((other) => other.id !== node.id && seeded.has(other.id) && overlaps(other, spot)),
      );
      node.x = point.x;
      node.y = point.y;
      seeded.add(node.id);
    }
  }

  // A cold panel seeds by family, so a parent and its children start within
  // reach of their springs; a warm layout's leftovers take the panel lattice.
  const parentOf = new Map<string, string>();
  const childrenOf = new Map<string, string[]>();
  for (const edge of snapshot.edges) {
    if (edge.kind !== 'parent' || !nodeById.has(edge.from) || !nodeById.has(edge.to)) continue;
    parentOf.set(edge.to, edge.from);
    const list = childrenOf.get(edge.from) ?? [];
    list.push(edge.to);
    childrenOf.set(edge.from, list);
  }
  if (!warm) {
    const panelGroups = new Map<string, { panel: PanelBox; ids: string[] }>();
    for (const node of [...nodes].sort((a, b) => a.id.localeCompare(b.id))) {
      const card = cards.get(node.machineId);
      const panel = card ? panelOf(card, node.session) : undefined;
      if (!panel) continue;
      const key = `${node.machineId}|${panel.session ?? ''}`;
      const group = panelGroups.get(key) ?? { panel, ids: [] };
      group.ids.push(node.id);
      panelGroups.set(key, group);
    }
    for (const group of panelGroups.values()) {
      const points = seedPanel(group.panel, group.ids, parentOf, childrenOf);
      for (const id of group.ids) {
        const node = nodeById.get(id);
        const point = points.get(id);
        if (!node || !point) continue;
        node.x = point.x;
        node.y = point.y;
      }
    }
  } else {
    const panelCounts = new Map<string, number>();
    for (const node of [...nodes].sort((a, b) => a.id.localeCompare(b.id))) {
      if (seeded.has(node.id)) continue;
      const card = cards.get(node.machineId);
      const panel = card ? panelOf(card, node.session) : undefined;
      if (!panel) continue;
      const key = `${node.machineId}|${panel.session ?? ''}`;
      const index = panelCounts.get(key) ?? 0;
      panelCounts.set(key, index + 1);
      const point = latticePosition(panel, index, node.id);
      node.x = point.x;
      node.y = point.y;
      seeded.add(node.id);
    }
  }

  // Only a first load cools from a full strength. A rebuild of an existing
  // scene carries the bodies it already has, so a delta never starts the
  // springs again: positions are keyed by node id, and a reader's drag is part
  // of the picture. A warm rebuild still runs at the steady temperature, so an
  // update changes what is drawn and never stops the motion.
  const alpha = warm ? ALPHA_REST : ALPHA_COLD;
  const seeds = nodes.flatMap((node) => {
    const card = cards.get(node.machineId);
    const panel = card ? panelOf(card, node.session) : undefined;
    if (!panel) return [];
    return [{ id: node.id, machineId: node.machineId, ...(node.session ? { session: node.session } : {}), panel, x: node.x, y: node.y }];
  });
  const layout = createLayout(seeds, snapshot.edges, { alpha, targets: nodes, ...(carry ? { carry } : {}) });
  layout.apply();

  const machines: SceneMachine[] = [];
  for (const machine of snapshot.machines) {
    // A machine no fleet reports has no card, and the page does not draw it.
    const card = cards.get(machine.id);
    if (!card) continue;
    const entry: SceneMachine = {
      id: machine.id,
      label: machine.label,
      display: displayLabel(machine),
      self: machine.self,
      relayState: machine.relay.state,
      x: card.x,
      y: card.y,
      width: card.width,
      height: card.height,
      agentCount: card.panels.reduce((sum, panel) => sum + panel.agents.length, 0),
      bars: barsOf(machine),
    };
    if (machine.metrics) {
      const age = Math.max(0, now - Date.parse(machine.metrics.at));
      entry.metricsAgeMs = Number.isFinite(age) ? age : Number.POSITIVE_INFINITY;
      entry.metricsStale = !Number.isFinite(age) || age > METRICS_STALE_MS;
    }
    if (machine.target) entry.target = machine.target;
    if (machine.stale) entry.stale = true;
    const sessionPanels = card.panels.filter((panel) => panel.session !== undefined);
    if (sessionPanels.length > 1) entry.sessions = sessionPanels.map(sessionBox);
    machines.push(entry);
  }

  const scene: Scene = {
    width: 0,
    height: 0,
    machines,
    nodes,
    edges: [],
    links: [],
    signature,
  };
  const nodeByIdForEdges = new Map(nodes.map((node) => [node.id, node]));
  for (const edge of snapshot.edges) {
    const from = nodeByIdForEdges.get(edge.from);
    const to = nodeByIdForEdges.get(edge.to);
    if (!from || !to) continue;
    scene.edges.push({
      id: edge.id,
      kind: edge.kind,
      from: edge.from,
      to: edge.to,
      ...(edge.relation ? { relation: edge.relation } : {}),
      path: routeEdge(edge, from, to, NODE_RADIUS),
      dashed: edge.kind === 'peer',
      arrow: edge.kind === 'parent',
    });
  }
  syncScene(scene, snapshot);
  scene.links = machineLinks(snapshot, machines);
  const rights = machines.map((machine) => machine.x + machine.width);
  const floors = machines.map((machine) => machine.y + machine.height);
  scene.width = Math.max(0, ...rights) + OUTER_MARGIN;
  scene.height = Math.max(0, ...floors) + OUTER_MARGIN;
  return { scene, layout };
}

/** Re-routes every edge from the nodes' current positions, after a tick or a drag. */
export function syncScene(scene: Scene, _snapshot?: TopologySnapshot): void {
  const byId = new Map(scene.nodes.map((node) => [node.id, node]));
  for (const edge of scene.edges) {
    const from = byId.get(edge.from);
    const to = byId.get(edge.to);
    if (!from || !to) continue;
    edge.path = routeEdge(edge, from, to, NODE_RADIUS);
  }
}

/** The synchronous path: build the scene and run its layout to the steady temperature before returning. */
export function buildScene(snapshot: TopologySnapshot, previous?: Scene | Map<string, Point>, now = Date.now()): Scene {
  const built = liveScene(snapshot, previous, now);
  if (built.layout.hot) {
    built.layout.settle();
    built.layout.pack();
    built.layout.apply();
    syncScene(built.scene, snapshot);
  }
  return built.scene;
}

/** The scale and offset that put a whole scene in a viewport, never magnified past 1.6. */
export function fitScene(scene: Scene, viewport: { width: number; height: number }): Fit {
  if (scene.width <= 0 || scene.height <= 0) return { scale: 1, x: 0, y: 0 };
  const scale = Math.min(1.6, Math.max(0.05, Math.min(viewport.width / scene.width, viewport.height / scene.height) * 0.98));
  return {
    scale,
    x: (viewport.width - scene.width * scale) / 2,
    y: (viewport.height - scene.height * scale) / 2,
  };
}

/** A point in screen space, for hit-testing a click against a node. */
export function screenPoint(fit: Fit, zoom: number, pan: Point, point: Point): Point {
  return { x: fit.x + (point.x + pan.x) * fit.scale * zoom, y: fit.y + (point.y + pan.y) * fit.scale * zoom };
}

/** The node under a screen point, if one is close enough to count as a hit. */
export function nodeAt(scene: Scene, fit: Fit, zoom: number, pan: Point, point: Point, slack = 6): SceneNode | undefined {
  let best: SceneNode | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const node of scene.nodes) {
    const centre = screenPoint(fit, zoom, pan, node);
    const distance = Math.hypot(centre.x - point.x, centre.y - point.y);
    const radius = Math.max(node.r * fit.scale * zoom, 4) + slack;
    if (distance <= radius && distance < bestDistance) {
      best = node;
      bestDistance = distance;
    }
  }
  return best;
}
