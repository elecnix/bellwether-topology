// The live force layout: a fixed panel per machine, a velocity Verlet tick with
// d3's alpha model, a soft rectangle collision every tick, and a hard packing
// pass when a settle arrives. The simulation never stops: the alpha target
// never falls below `ALPHA_REST`, and the wander force keeps every node moving
// on its own. The design in docs/design/layout.md is the authority for every
// constant here; the tick count comes from alpha alone, so a slow frame makes a
// reader wait without changing where the nodes end up.

import type { Edge, TopologySnapshot } from '../topology/types.ts';

export const NODE_RADIUS = 9;
/** One node's footprint: the circle and the two label lines under it. */
export const FOOTPRINT_WIDTH = 56;
export const FOOTPRINT_HEIGHT = 46;
/** The footprint is centred this far under the circle's centre. */
export const FOOTPRINT_DROP = 13;
export const HEADER_HEIGHT = 34;
export const MACHINE_PADDING = 24;
export const SESSION_PADDING = 14;
export const SESSION_HEADER = 20;
export const SESSION_GAP = 14;
export const MIN_MACHINE_WIDTH = 132;
export const PANEL_ASPECT = 1.3;
export const PANEL_FILL = 0.5;

export const ALPHA_MIN = 0.001;
export const ALPHA_DECAY = 0.07;
export const ALPHA_COLD = 1;
export const ALPHA_DRAG = 1;
/**
 * The steady temperature the fleet never falls below. A settle ends here, a
 * release returns here, and a data update rebuilds here. The operator asked for
 * a picture always subject to physics, so no force is ever switched off: a
 * settle cools the springs from a full strength to this small steady fraction
 * of one, and the simulation keeps integrating at it for as long as the page is
 * open.
 */
export const ALPHA_REST = 0.005;
/** The gap under which a settle counts as arrived at its target. */
export const ALPHA_SETTLE_GAP = 0.001;
/** The damping a settle uses, and the lighter one a held node's neighbourhood gets. */
export const VELOCITY_DECAY = 0.45;
/** A reader's hand is not a cooling settle: the neighbours must follow at once. */
export const DRAG_VELOCITY_DECAY = 0.2;
/**
 * The wander: two slow sines per node, seeded by its id and driven by the tick
 * count, applied as a small velocity in each axis every tick. A damped force
 * system converges to a fixed point at whatever temperature it holds, and a
 * fixed point is a frozen picture, so the fleet carries this endless motion of
 * its own. It is deterministic: two untouched pages show the same dance, and
 * the loop still reads no clock and no random source.
 */
export const WANDER_FORCE = 0.12;
/** The wander's two periods in ticks, about 10 and 16 seconds at the steady cadence. */
export const WANDER_PERIOD_X = 300;
export const WANDER_PERIOD_Y = 480;
/** How often a steady page advances the simulation, and how far a node must drift before it repaints. */
export const STEADY_FRAME_MS = 33;
export const STEADY_PAINT_UNITS = 1;

export const PARENT_REST = 74;
export const PARENT_REST_PER_SIBLING = 8;
/**
 * The floor a parent spring can rest at: one footprint's width, the distance at
 * which a child clears its parent along the axis of their ring. A spring that
 * asked for 34 asked for a place the 56 by 46 footprint makes impossible, so it
 * fought the collision force and the packing pass all day. The footprint, not
 * the spring, decides how tight a family can be.
 */
export const PARENT_REST_FLOOR = 56;
export const PEER_REST = 96;
/**
 * A peer spring is half a parent spring, and the parent's pull is twice it.
 * The pair is written once, here, so the ratio cannot drift: a reader who
 * changes `PEER_STRENGTH` alone changes both forces in the relation the person
 * asked for, and a test pins the ratio and the floor beneath it.
 */
export const PEER_STRENGTH = 0.3;
export const PARENT_STRENGTH = 2 * PEER_STRENGTH;

/** The distance a parent's spring rests at, for the number of children it holds. */
export function parentRest(children: number): number {
  if (children <= 1) return PARENT_REST;
  return Math.max(PARENT_REST_FLOOR, PARENT_REST - PARENT_REST_PER_SIBLING * (children - 1));
}

export const CHARGE = 2400;
export const CHARGE_MIN_DISTANCE = 12;
export const CHARGE_MAX_DISTANCE = 600;
export const CHARGE_RELATED = 0.3;
export const CHARGE_CAP = 18;

export const PANEL_PULL = 0.002;
export const WALL_STRENGTH = 0.6;
export const WALL_MARGIN = 2;
export const COLLISION_STRENGTH = 1;
export const COLLISION_ITERATIONS = 2;
export const MAX_PACK_PASSES = 200;

/** The ticks a settle takes from `alpha` to within `ALPHA_SETTLE_GAP` of the target, fixed by the decay alone. */
export function settleTicks(alpha: number): number {
  const gap = alpha - ALPHA_REST;
  if (!(gap > ALPHA_SETTLE_GAP)) return 0;
  return Math.ceil(Math.log(ALPHA_SETTLE_GAP / gap) / Math.log(1 - ALPHA_DECAY));
}

function hash(text: string): number {
  let value = 0;
  for (let index = 0; index < text.length; index += 1) value = (value * 31 + text.charCodeAt(index)) >>> 0;
  return value;
}

/** A deterministic jitter of up to eight units, derived from the node id. */
function jitter(id: string, axis: string): number {
  return ((hash(`${id}:${axis}`) % 2001) / 2000 - 0.5) * 16;
}

function clamp(value: number, low: number, high: number): number {
  if (!(high >= low)) return (low + high) / 2;
  return Math.max(low, Math.min(high, value));
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A panel's usable area, where node footprints live. */
export interface PanelBox extends Box {
  /** The session whose agents sit here, when the machine runs several. */
  session?: string;
  /** The agents in id order. */
  agents: string[];
}

export interface PlannedCard extends Box {
  machineId: string;
  unheld: boolean;
  panels: PanelBox[];
}

/** The outer size of a card whose usable area holds `count` footprints at half filling. */
export function cardSizeFor(count: number): { width: number; height: number } {
  if (count <= 0) return { width: MIN_MACHINE_WIDTH, height: HEADER_HEIGHT + MACHINE_PADDING * 2 };
  const area = (count * FOOTPRINT_WIDTH * FOOTPRINT_HEIGHT) / PANEL_FILL;
  const insetX = MACHINE_PADDING * 2;
  const insetY = HEADER_HEIGHT + MACHINE_PADDING * 2;
  const b = PANEL_ASPECT * insetY + insetX;
  const c = insetX * insetY - area;
  const height = Math.max(
    insetY + FOOTPRINT_HEIGHT + WALL_MARGIN * 2,
    (b + Math.sqrt(b * b - 4 * PANEL_ASPECT * c)) / (2 * PANEL_ASPECT),
  );
  const width = Math.max(insetX + FOOTPRINT_WIDTH + WALL_MARGIN * 2, PANEL_ASPECT * height);
  return { width, height };
}

/** A usable panel inside a card, inset by the header and the padding. */
function innerPanel(card: { width: number; height: number }, originX: number, originY: number): Box {
  return {
    x: originX + MACHINE_PADDING,
    y: originY + HEADER_HEIGHT + MACHINE_PADDING,
    width: Math.max(FOOTPRINT_WIDTH + WALL_MARGIN * 2, card.width - MACHINE_PADDING * 2),
    height: Math.max(FOOTPRINT_HEIGHT + WALL_MARGIN * 2, card.height - HEADER_HEIGHT - MACHINE_PADDING * 2),
  };
}

interface RawPanel {
  session?: string;
  agents: string[];
}

/** What a card holds: a plain panel, or one sub-panel per herdr session. */
function rawPanels(
  agentIds: string[],
  machine: TopologySnapshot['machines'][number] | undefined,
  sessionOf: Map<string, string | undefined>,
): RawPanel[] {
  const names = new Set<string>();
  for (const session of machine?.herdrSessions ?? []) names.add(session.name);
  for (const id of agentIds) {
    const session = sessionOf.get(id);
    if (session) names.add(session);
  }
  const ordered = [...names].sort((a, b) => a.localeCompare(b));
  if (ordered.length < 2) return [{ agents: agentIds }];
  const groups: RawPanel[] = ordered
    .map((session) => ({ session, agents: agentIds.filter((id) => sessionOf.get(id) === session) }))
    .filter((group) => group.agents.length > 0);
  if (groups.length < 2) return [{ agents: agentIds }];
  const ungrouped = agentIds.filter((id) => !sessionOf.get(id));
  if (ungrouped.length > 0) groups.push({ agents: ungrouped });
  return groups;
}

/**
 * Sizes and places every card before any node moves. The card follows the
 * counts, never the layout: a machine with 85 agents gets the same box on every
 * load, and a status poll cannot make a card breathe.
 */
export function planCards(snapshot: TopologySnapshot): Map<string, PlannedCard> {
  const agentById = new Map(snapshot.agents.map((agent) => [agent.id, agent]));
  const byMachine = new Map<string, string[]>();
  for (const agent of snapshot.agents) {
    const list = byMachine.get(agent.machine) ?? [];
    list.push(agent.id);
    byMachine.set(agent.machine, list);
  }
  for (const list of byMachine.values()) list.sort((a, b) => a.localeCompare(b));
  const sessionOf = new Map(snapshot.agents.map((agent) => [agent.id, agent.herdrSession]));

  const cards = new Map<string, PlannedCard>();
  for (const machine of snapshot.machines) {
    // A machine the fleet never reported gets no card: the page draws only the
    // machines the fleet has.
    if (machine.placeholder) continue;
    const held = byMachine.get(machine.id) ?? [];
    if (held.length === 0) {
      cards.set(machine.id, {
        machineId: machine.id,
        unheld: true,
        x: 0,
        y: 0,
        width: MIN_MACHINE_WIDTH,
        height: HEADER_HEIGHT + MACHINE_PADDING * 2,
        panels: [],
      });
      continue;
    }
    const raw = rawPanels(held, machine, sessionOf);
    const panels: PanelBox[] = [];
    let width = 0;
    let height = 0;
    const only = raw[0];
    if (raw.length === 1 && only && only.session === undefined) {
      const size = cardSizeFor(only.agents.length);
      width = size.width;
      height = size.height;
      const inner = innerPanel(size, 0, 0);
      panels.push({ ...inner, agents: only.agents });
    } else {
      // One sub-panel per session, in session-name order, each sized like a
      // plain card and separated by the session padding and header.
      let cursor = 0;
      let tallest = 0;
      for (const group of raw) {
        const size = cardSizeFor(group.agents.length);
        const outlineWidth = size.width + SESSION_PADDING * 2;
        const outlineHeight = SESSION_HEADER + size.height + SESSION_PADDING * 2;
        const inner = innerPanel(size, 0, 0);
        panels.push({
          x: inner.x + cursor + SESSION_PADDING,
          y: inner.y + SESSION_HEADER + SESSION_PADDING,
          width: inner.width,
          height: inner.height,
          ...(group.session ? { session: group.session } : {}),
          agents: group.agents,
        });
        cursor += outlineWidth + SESSION_GAP;
        tallest = Math.max(tallest, outlineHeight);
      }
      width = cursor - SESSION_GAP + MACHINE_PADDING * 2;
      height = tallest + HEADER_HEIGHT + MACHINE_PADDING * 2;
    }
    cards.set(machine.id, {
      machineId: machine.id,
      unheld: false,
      x: 0,
      y: 0,
      width,
      height,
      panels,
    });
  }
  return cards;
}

interface Centre {
  x: number;
  y: number;
}

/** The machine cards' starting centres: a ring, pulled along edges and kept apart by their own size. */
function cardCentres(snapshot: TopologySnapshot, cards: Map<string, PlannedCard>): Map<string, Centre> {
  const ordered = [...snapshot.machines].sort((a, b) => Number(b.self) - Number(a.self) || a.id.localeCompare(b.id));
  const centres = new Map<string, Centre>();
  if (ordered.length === 0) return centres;
  if (ordered.length === 1) {
    const only = ordered[0];
    if (only) centres.set(only.id, { x: 0, y: 0 });
    return centres;
  }
  const radiusOf = (id: string): number => {
    const card = cards.get(id);
    return card ? Math.max(40, Math.hypot(card.width, card.height) / 2) : 40;
  };
  const radii = new Map(ordered.map((machine) => [machine.id, radiusOf(machine.id)]));
  const circumference = [...radii.values()].reduce((sum, radius) => sum + 2 * radius, 0);
  const ring = Math.max(260, (circumference / (2 * Math.PI)) * 0.95);
  ordered.forEach((machine, index) => {
    const jitterAngle = ((hash(machine.id) % 1000) / 1000 - 0.5) * 0.16;
    const angle = -Math.PI / 2 + (2 * Math.PI * index) / ordered.length + jitterAngle;
    centres.set(machine.id, { x: Math.cos(angle) * ring, y: Math.sin(angle) * ring * 0.55 });
  });

  const machineOf = new Map(snapshot.agents.map((agent) => [agent.id, agent.machine]));
  const links = new Map<string, { a: string; b: string; count: number }>();
  for (const edge of snapshot.edges) {
    const a = machineOf.get(edge.from);
    const b = machineOf.get(edge.to);
    if (!a || !b || a === b) continue;
    const key = [a, b].sort().join('|');
    const link = links.get(key);
    if (link) link.count += 1;
    else links.set(key, { a, b, count: 1 });
  }

  const moves = new Map<string, Centre>();
  for (let step = 0; step < 160; step += 1) {
    for (const machine of ordered) moves.set(machine.id, { x: 0, y: 0 });
    const add = (id: string, x: number, y: number): void => {
      const move = moves.get(id);
      if (move) {
        move.x += x;
        move.y += y;
      }
    };
    for (let first = 0; first < ordered.length; first += 1) {
      const a = ordered[first];
      if (!a) continue;
      const aPoint = centres.get(a.id);
      if (!aPoint) continue;
      for (let second = first + 1; second < ordered.length; second += 1) {
        const b = ordered[second];
        if (!b) continue;
        const bPoint = centres.get(b.id);
        if (!bPoint) continue;
        const dx = bPoint.x - aPoint.x;
        const dy = bPoint.y - aPoint.y;
        const distance = Math.hypot(dx, dy) || 1;
        const rest = (radii.get(a.id) ?? 0) + (radii.get(b.id) ?? 0) + MACHINE_PADDING;
        const force = distance < rest ? (rest - distance) * 0.3 : 0;
        add(a.id, (-dx / distance) * force, (-dy / distance) * force);
        add(b.id, (dx / distance) * force, (dy / distance) * force);
      }
    }
    for (const link of links.values()) {
      const aPoint = centres.get(link.a);
      const bPoint = centres.get(link.b);
      if (!aPoint || !bPoint) continue;
      const dx = bPoint.x - aPoint.x;
      const dy = bPoint.y - aPoint.y;
      const distance = Math.hypot(dx, dy) || 1;
      const rest = (radii.get(link.a) ?? 0) + (radii.get(link.b) ?? 0) + 40;
      const force = (distance - rest) * 0.022 * Math.min(4, link.count);
      add(link.a, (dx / distance) * force, (dy / distance) * force);
      add(link.b, (-dx / distance) * force, (-dy / distance) * force);
    }
    for (const machine of ordered) {
      const point = centres.get(machine.id);
      if (point) add(machine.id, -point.x * 0.0016, -point.y * 0.0016);
    }
    for (const machine of ordered) {
      const point = centres.get(machine.id);
      const move = moves.get(machine.id);
      if (!point || !move) continue;
      const magnitude = Math.hypot(move.x, move.y);
      const scale = magnitude > 10 ? 10 / magnitude : 1;
      point.x += move.x * scale * 0.85;
      point.y += move.y * scale * 0.85;
    }
  }
  return centres;
}

/** Moves whole cards apart so no two overlap, then shifts the fleet into positive space. */
export function placeCards(snapshot: TopologySnapshot, cards: Map<string, PlannedCard>): void {
  const centres = cardCentres(snapshot, cards);
  for (const [id, card] of cards) {
    if (card.unheld) continue;
    const centre = centres.get(id) ?? { x: 0, y: 0 };
    card.x = centre.x - card.width / 2;
    card.y = centre.y - card.height / 2;
  }
  separateCards(cards, 'outer-margin');
}

/**
 * Moves cards apart until no two overlap. A cold fleet is then shifted so its
 * corner sits on the outer margin; a warm one only comes back when a card has
 * left the positive space, because a card that still fits keeps its place. A
 * card named in `gives` steps aside before its neighbour does, so a box that
 * grew never shoves a box that did not.
 */
export function separateCards(
  cards: Map<string, PlannedCard>,
  margin: 'outer-margin' | 'keep-place',
  gives?: ReadonlySet<string>,
): void {
  const placed = [...cards.values()].filter((card) => !card.unheld);
  if (placed.length === 0) return;
  for (let pass = 0; pass < 32; pass += 1) {
    let moved = false;
    for (let first = 0; first < placed.length; first += 1) {
      const a = placed[first];
      if (!a) continue;
      for (let second = first + 1; second < placed.length; second += 1) {
        const b = placed[second];
        if (!b) continue;
        const overlapX = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
        const overlapY = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
        if (overlapX <= 0 || overlapY <= 0) continue;
        const moving = gives?.has(a.machineId) && !gives.has(b.machineId) ? a : b;
        const other = moving === a ? b : a;
        if (overlapX < overlapY) {
          const direction = moving.x + moving.width / 2 >= other.x + other.width / 2 ? 1 : -1;
          moving.x += direction * (overlapX + MACHINE_PADDING / 2);
        } else {
          const direction = moving.y + moving.height / 2 >= other.y + other.height / 2 ? 1 : -1;
          moving.y += direction * (overlapY + MACHINE_PADDING / 2);
        }
        moved = true;
      }
    }
    if (!moved) break;
  }
  const minX = Math.min(...placed.map((card) => card.x));
  const minY = Math.min(...placed.map((card) => card.y));
  const shiftX = margin === 'outer-margin' ? OUTER_MARGIN - minX : Math.min(0, OUTER_MARGIN - minX);
  const shiftY = margin === 'outer-margin' ? OUTER_MARGIN - minY : Math.min(0, OUTER_MARGIN - minY);
  if (shiftX === 0 && shiftY === 0) return;
  for (const card of cards.values()) {
    if (card.unheld) continue;
    card.x += shiftX;
    card.y += shiftY;
  }
}

export const OUTER_MARGIN = 24;

/** Where a node's circle sits in a cold lattice: one footprint per cell, jittered by its id. */
export function latticePosition(panel: PanelBox, index: number, id: string, jitterUnits = 8): { x: number; y: number } {
  const lowX = panel.x + WALL_MARGIN + FOOTPRINT_WIDTH / 2;
  const highX = panel.x + panel.width - WALL_MARGIN - FOOTPRINT_WIDTH / 2;
  const lowY = panel.y + WALL_MARGIN + (FOOTPRINT_HEIGHT / 2 - FOOTPRINT_DROP);
  const highY = panel.y + panel.height - WALL_MARGIN - (FOOTPRINT_HEIGHT / 2 + FOOTPRINT_DROP);
  const columns = Math.max(1, Math.floor((highX - lowX) / FOOTPRINT_WIDTH) + 1);
  const rows = Math.max(1, Math.floor((highY - lowY) / FOOTPRINT_HEIGHT) + 1);
  const cells = Math.max(1, columns * rows);
  const cell = index % cells;
  const column = cell % columns;
  const row = Math.floor(cell / columns);
  const x = lowX + column * FOOTPRINT_WIDTH + (jitterUnits === 0 ? 0 : jitter(id, 'x') * (jitterUnits / 8));
  const y = lowY + row * FOOTPRINT_HEIGHT + (jitterUnits === 0 ? 0 : jitter(id, 'y') * (jitterUnits / 8));
  return { x: clamp(x, lowX, Math.max(lowX, highX)), y: clamp(y, lowY, Math.max(lowY, highY)) };
}

/** Every footprint-sized cell of a panel, in row-major order. */
export function panelCells(panel: PanelBox): { x: number; y: number }[] {
  const lowX = panel.x + WALL_MARGIN + FOOTPRINT_WIDTH / 2;
  const highX = panel.x + panel.width - WALL_MARGIN - FOOTPRINT_WIDTH / 2;
  const lowY = panel.y + WALL_MARGIN + (FOOTPRINT_HEIGHT / 2 - FOOTPRINT_DROP);
  const highY = panel.y + panel.height - WALL_MARGIN - (FOOTPRINT_HEIGHT / 2 + FOOTPRINT_DROP);
  const columns = Math.max(1, Math.floor((highX - lowX) / FOOTPRINT_WIDTH) + 1);
  const rows = Math.max(1, Math.floor((highY - lowY) / FOOTPRINT_HEIGHT) + 1);
  const cells: { x: number; y: number }[] = [];
  for (let row = 0; row < rows; row += 1) {
    for (let column = 0; column < columns; column += 1) {
      cells.push({ x: lowX + column * FOOTPRINT_WIDTH, y: lowY + row * FOOTPRINT_HEIGHT });
    }
  }
  return cells;
}

export interface BodySeed {
  id: string;
  machineId: string;
  session?: string;
  panel: PanelBox;
  x: number;
  y: number;
}

interface Body extends BodySeed {
  vx: number;
  vy: number;
  fx?: number;
  fy?: number;
  group: string;
  /** The wander's own phase in each axis, from the node's id. */
  wanderX: number;
  wanderY: number;
}

/** The running state a rebuilt layout takes over, so a data update does not stop the motion. */
export interface CarryState {
  alpha: number;
  alphaTarget: number;
  ticks: number;
  velocities: Map<string, { vx: number; vy: number }>;
}

export interface Layout {
  readonly alpha: number;
  readonly alphaTarget: number;
  readonly phase: 'settling' | 'steady';
  readonly hot: boolean;
  readonly ticks: number;
  readonly pinned: string | undefined;
  readonly velocityDecay: number;
  tick(steps?: number): void;
  settle(): void;
  pack(): void;
  carry(): CarryState;
  apply(): void;
  pin(id: string, point: { x: number; y: number }): void;
  release(): void;
}

class ForceLayout implements Layout {
  alpha: number;
  alphaTarget = ALPHA_REST;
  phase: 'settling' | 'steady';
  ticks = 0;
  velocityDecay = VELOCITY_DECAY;
  private readonly bodies: Body[];
  private readonly byId: Map<string, Body>;
  private readonly groups: Map<string, Body[]>;
  private readonly edges: { from: Body; to: Body; kind: Edge['kind']; rest: number; strength: number }[];
  private readonly related = new Set<string>();
  private readonly targetNodes: { id: string; x: number; y: number }[];
  private pinnedId: string | undefined;

  constructor(seeds: BodySeed[], edges: Edge[], options: LayoutOptions) {
    const alpha = Math.max(options.alpha, ALPHA_REST);
    this.alpha = alpha;
    const carry = options.carry;
    if (carry) {
      this.alpha = Math.max(carry.alpha, ALPHA_REST);
      this.alphaTarget = Math.max(carry.alphaTarget, ALPHA_REST);
      this.ticks = carry.ticks;
    }
    this.phase = this.alpha - this.alphaTarget > ALPHA_SETTLE_GAP ? 'settling' : 'steady';
    this.targetNodes = options.targets;
    this.bodies = [...seeds]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((seed) => ({
        ...seed,
        vx: carry?.velocities.get(seed.id)?.vx ?? 0,
        vy: carry?.velocities.get(seed.id)?.vy ?? 0,
        group: `${seed.machineId}|${seed.session ?? ''}`,
        wanderX: ((hash(`${seed.id}:wander-x`) % 3600) / 3600) * Math.PI * 2,
        wanderY: ((hash(`${seed.id}:wander-y`) % 3600) / 3600) * Math.PI * 2,
      }));
    this.byId = new Map(this.bodies.map((body) => [body.id, body]));
    this.groups = new Map();
    for (const body of this.bodies) {
      const list = this.groups.get(body.group) ?? [];
      list.push(body);
      this.groups.set(body.group, list);
    }
    const siblings = new Map<string, number>();
    const childrenOf = new Map<string, string[]>();
    for (const edge of edges) {
      if (edge.kind !== 'parent' || !this.byId.has(edge.from) || !this.byId.has(edge.to)) continue;
      siblings.set(edge.from, (siblings.get(edge.from) ?? 0) + 1);
      const list = childrenOf.get(edge.from) ?? [];
      list.push(edge.to);
      childrenOf.set(edge.from, list);
    }
    // A spring only joins two bodies in one arena. A parent on another machine,
    // or in another herdr session of the same machine, is drawn as an edge but
    // must not press this panel's node against its own wall: a card is a place,
    // and a node cannot leave it for another one.
    this.edges = [...edges]
      .filter((edge) => {
        const from = this.byId.get(edge.from);
        const to = this.byId.get(edge.to);
        return from !== undefined && to !== undefined && from.group === to.group;
      })
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((edge) => {
        const shared = edge.kind === 'parent' ? Math.max(1, siblings.get(edge.from) ?? 1) : 1;
        return {
          from: this.byId.get(edge.from)!,
          to: this.byId.get(edge.to)!,
          kind: edge.kind,
          rest:
            edge.kind === 'peer' ? PEER_REST : parentRest(shared),
          strength: edge.kind === 'peer' ? PEER_STRENGTH : PARENT_STRENGTH,
        };
      });
    for (const edge of this.edges) {
      this.related.add(`${edge.from.id}|${edge.to.id}`);
      this.related.add(`${edge.to.id}|${edge.from.id}`);
    }
    // Siblings are one family, not strangers: a six-child ring should form a
    // cluster around its parent rather than repel itself across the panel.
    for (const children of childrenOf.values()) {
      const ordered = [...children].sort();
      for (let first = 0; first < ordered.length; first += 1) {
        for (let second = first + 1; second < ordered.length; second += 1) {
          this.related.add(`${ordered[first]}|${ordered[second]}`);
          this.related.add(`${ordered[second]}|${ordered[first]}`);
        }
      }
    }
  }

  /** The circle centre limits for one body, from its footprint and its panel. */
  private limits(body: Body): { lowX: number; highX: number; lowY: number; highY: number } {
    return {
      lowX: body.panel.x + WALL_MARGIN + FOOTPRINT_WIDTH / 2,
      highX: body.panel.x + body.panel.width - WALL_MARGIN - FOOTPRINT_WIDTH / 2,
      lowY: body.panel.y + WALL_MARGIN + (FOOTPRINT_HEIGHT / 2 - FOOTPRINT_DROP),
      highY: body.panel.y + body.panel.height - WALL_MARGIN - (FOOTPRINT_HEIGHT / 2 + FOOTPRINT_DROP),
    };
  }

  private clampBody(body: Body): void {
    const limits = this.limits(body);
    const x = clamp(body.x, limits.lowX, limits.highX);
    const y = clamp(body.y, limits.lowY, limits.highY);
    if (x !== body.x) body.vx = 0;
    if (y !== body.y) body.vy = 0;
    body.x = x;
    body.y = y;
  }

  private charge(alpha: number): void {
    for (const bodies of this.groups.values()) {
      for (let first = 0; first < bodies.length; first += 1) {
        const a = bodies[first];
        if (!a) continue;
        for (let second = first + 1; second < bodies.length; second += 1) {
          const b = bodies[second];
          if (!b) continue;
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const distance = Math.hypot(dx, dy);
          if (distance > CHARGE_MAX_DISTANCE) continue;
          const weight = this.related.has(`${a.id}|${b.id}`) ? CHARGE_RELATED : 1;
          if (distance < 0.01) {
            const sign = hash(`${a.id}|${b.id}`) % 2 === 0 ? 1 : -1;
            a.vx -= sign * 2;
            b.vx += sign * 2;
            continue;
          }
          const magnitude = Math.min(CHARGE_CAP, (CHARGE * weight) / Math.max(distance * distance, CHARGE_MIN_DISTANCE ** 2)) * alpha;
          a.vx -= (dx / distance) * magnitude;
          a.vy -= (dy / distance) * magnitude;
          b.vx += (dx / distance) * magnitude;
          b.vy += (dy / distance) * magnitude;
        }
      }
    }
  }

  private springs(alpha: number): void {
    for (const edge of this.edges) {
      const dx = edge.to.x - edge.from.x;
      const dy = edge.to.y - edge.from.y;
      const distance = Math.hypot(dx, dy);
      if (distance < 0.01) {
        const sign = hash(edge.from.id) % 2 === 0 ? 1 : -1;
        edge.from.vx -= sign * 0.5;
        edge.to.vx += sign * 0.5;
        continue;
      }
      const force = ((distance - edge.rest) / distance) * edge.strength * alpha;
      edge.from.vx += (dx / distance) * force;
      edge.from.vy += (dy / distance) * force;
      edge.to.vx -= (dx / distance) * force;
      edge.to.vy -= (dy / distance) * force;
    }
  }

  /**
   * A slow velocity of its own, in each axis, from the tick count and the
   * node's seeded phase. It is the motion a reader sees at the steady
   * temperature: the springs hold the arrangement, and the wander keeps the
   * picture alive instead of letting it converge to a still one.
   */
  private wander(): void {
    for (const body of this.bodies) {
      if (body.fx !== undefined) continue;
      body.vx += WANDER_FORCE * Math.sin((2 * Math.PI * this.ticks) / WANDER_PERIOD_X + body.wanderX);
      body.vy += WANDER_FORCE * Math.sin((2 * Math.PI * this.ticks) / WANDER_PERIOD_Y + body.wanderY);
    }
  }

  private pull(alpha: number): void {
    for (const body of this.bodies) {
      const centreX = body.panel.x + body.panel.width / 2;
      const centreY = body.panel.y + body.panel.height / 2;
      body.vx += (centreX - body.x) * PANEL_PULL * alpha;
      body.vy += (centreY - body.y) * PANEL_PULL * alpha;
    }
  }

  private walls(): void {
    for (const body of this.bodies) {
      const limits = this.limits(body);
      if (body.x < limits.lowX) body.vx += (limits.lowX - body.x) * WALL_STRENGTH;
      else if (body.x > limits.highX) body.vx -= (body.x - limits.highX) * WALL_STRENGTH;
      if (body.y < limits.lowY) body.vy += (limits.lowY - body.y) * WALL_STRENGTH;
      else if (body.y > limits.highY) body.vy -= (body.y - limits.highY) * WALL_STRENGTH;
    }
  }

  private collide(): void {
    const damping = 1 - this.velocityDecay;
    for (let iteration = 0; iteration < COLLISION_ITERATIONS; iteration += 1) {
      for (const bodies of this.groups.values()) {
        for (let first = 0; first < bodies.length; first += 1) {
          const a = bodies[first];
          if (!a) continue;
          for (let second = first + 1; second < bodies.length; second += 1) {
            const b = bodies[second];
            if (!b) continue;
            const dx = b.x + b.vx * damping - (a.x + a.vx * damping);
            const dy = b.y + b.vy * damping - (a.y + a.vy * damping);
            const overlapX = FOOTPRINT_WIDTH - Math.abs(dx);
            const overlapY = FOOTPRINT_HEIGHT - Math.abs(dy);
            if (overlapX <= 0 || overlapY <= 0) continue;
            const push = COLLISION_STRENGTH / COLLISION_ITERATIONS / 2;
            if (overlapX / FOOTPRINT_WIDTH <= overlapY / FOOTPRINT_HEIGHT) {
              const sign = dx === 0 ? (hash(`${a.id}|${b.id}`) % 2 === 0 ? 1 : -1) : Math.sign(dx);
              const impulse = (overlapX / FOOTPRINT_WIDTH) * push;
              a.vx -= sign * impulse;
              b.vx += sign * impulse;
            } else {
              const sign = dy === 0 ? (hash(`${b.id}|${a.id}`) % 2 === 0 ? 1 : -1) : Math.sign(dy);
              const impulse = (overlapY / FOOTPRINT_HEIGHT) * push;
              a.vy -= sign * impulse;
              b.vy += sign * impulse;
            }
          }
        }
      }
    }
  }

  private step(): void {
    const held = this.pinnedId !== undefined;
    this.alpha += (this.alphaTarget - this.alpha) * ALPHA_DECAY;
    for (const body of this.bodies) {
      if (body.fx !== undefined) {
        body.x = body.fx;
        body.y = body.fy ?? body.y;
        body.vx = 0;
        body.vy = 0;
      }
    }
    this.charge(this.alpha);
    this.springs(this.alpha);
    this.pull(this.alpha);
    // The wander is the steady temperature's own motion: while a settle cools,
    // the springs alone decide where the fleet lands, and the dance starts once
    // it has arrived.
    if (this.phase === 'steady') this.wander();
    this.walls();
    this.collide();
    const damping = 1 - this.velocityDecay;
    for (const body of this.bodies) {
      if (body.fx !== undefined) {
        body.x = body.fx;
        body.y = body.fy ?? body.y;
        body.vx = 0;
        body.vy = 0;
        this.clampBody(body);
        continue;
      }
      body.x += body.vx * damping;
      body.y += body.vy * damping;
      body.vx *= damping;
      body.vy *= damping;
      this.clampBody(body);
    }
    this.ticks += 1;
    // A settle ends within `ALPHA_SETTLE_GAP` of its target, and the steady
    // target then holds the simulation at `ALPHA_REST` for good. A held node
    // keeps the drag temperature and cools only once the hand lets go.
    if (!held && this.phase === 'settling' && this.alpha - this.alphaTarget <= ALPHA_SETTLE_GAP) this.enterRest();
  }

  get pinned(): string | undefined {
    return this.pinnedId;
  }

  get hot(): boolean {
    return this.phase === 'settling';
  }

  /** Arrives at the steady temperature without stopping: the target becomes the temperature it holds. */
  private enterRest(): void {
    this.phase = this.pinnedId === undefined ? 'steady' : 'settling';
    if (this.pinnedId !== undefined) return;
    this.alpha = this.alphaTarget;
    if (this.alphaTarget < ALPHA_REST) this.alphaTarget = ALPHA_REST;
  }

  tick(steps = 1): void {
    const count = Math.max(1, Math.floor(steps));
    for (let index = 0; index < count; index += 1) this.step();
  }

  settle(): void {
    const count = settleTicks(this.alpha);
    for (let index = 0; index < count; index += 1) this.step();
    this.enterRest();
  }

  /** The running state, for a rebuilt layout that continues this one. */
  carry(): CarryState {
    return {
      alpha: this.alpha,
      alphaTarget: this.alphaTarget,
      ticks: this.ticks,
      velocities: new Map(this.bodies.map((body) => [body.id, { vx: body.vx, vy: body.vy }])),
    };
  }

  pin(id: string, point: { x: number; y: number }): void {
    const body = this.byId.get(id);
    if (!body) return;
    // A press heats the panel at once and lightens the hand's damping, so the
    // neighbours answer within a frame instead of lagging behind a heavy one.
    this.alpha = Math.max(this.alpha, ALPHA_DRAG);
    this.alphaTarget = ALPHA_DRAG;
    this.velocityDecay = DRAG_VELOCITY_DECAY;
    this.phase = 'settling';
    body.fx = point.x;
    body.fy = point.y;
    body.x = point.x;
    body.y = point.y;
    body.vx = 0;
    body.vy = 0;
    this.clampBody(body);
    this.pinnedId = id;
  }

  release(): void {
    const body = this.pinnedId ? this.byId.get(this.pinnedId) : undefined;
    if (body) {
      delete body.fx;
      delete body.fy;
      body.vx = 0;
      body.vy = 0;
    }
    this.pinnedId = undefined;
    // A release cools to the steady temperature and never below it: the fleet
    // the reader let go of keeps moving.
    this.alphaTarget = ALPHA_REST;
    this.velocityDecay = VELOCITY_DECAY;
    this.phase = this.alpha - this.alphaTarget > ALPHA_SETTLE_GAP ? 'settling' : 'steady';
  }

  apply(): void {
    for (const body of this.bodies) {
      body.x = clamp(body.x, this.limits(body).lowX, this.limits(body).highX);
      body.y = clamp(body.y, this.limits(body).lowY, this.limits(body).highY);
    }
    for (const target of this.targetNodes) {
      const body = this.byId.get(target.id);
      if (!body) continue;
      target.x = body.x;
      target.y = body.y;
    }
  }

  /** The two footprints have no room left between them on this axis. */
  private penetrates(a: Body, b: Body, axis: 'x' | 'y'): number {
    return axis === 'x' ? FOOTPRINT_WIDTH - Math.abs(b.x - a.x) : FOOTPRINT_HEIGHT - Math.abs(b.y - a.y);
  }

  private overlap(a: { x: number; y: number }, b: { x: number; y: number }): boolean {
    return Math.abs(a.x - b.x) < FOOTPRINT_WIDTH && Math.abs(a.y - b.y) < FOOTPRINT_HEIGHT;
  }

  private overlapsAny(bodies: Body[], body: Body): boolean {
    return bodies.some((other) => other !== body && this.overlap(body, other));
  }

  /** Slides one body along an axis, as far as its panel allows, and says how far it went. */
  private slide(body: Body, axis: 'x' | 'y', amount: number): number {
    const limits = this.limits(body);
    if (axis === 'x') {
      const next = clamp(body.x + amount, limits.lowX, limits.highX);
      const moved = next - body.x;
      body.x = next;
      return moved;
    }
    const next = clamp(body.y + amount, limits.lowY, limits.highY);
    const moved = next - body.y;
    body.y = next;
    return moved;
  }

  /**
   * Moves two overlapping bodies apart along one axis, by the least that clears
   * them. A fixed body takes no correction; the other one takes all of it, and a
   * body pressed against a wall passes its share the same way.
   */
  private separate(a: Body, b: Body, axis: 'x' | 'y', fixed: Set<Body>): void {
    const penetration = this.penetrates(a, b, axis);
    if (penetration <= 0) return;
    const delta = axis === 'x' ? b.x - a.x : b.y - a.y;
    const sign = delta === 0 ? (hash(a.id) % 2 === 0 ? 1 : -1) : Math.sign(delta);
    const need = penetration + 0.5;
    const movableA = !fixed.has(a);
    const movableB = !fixed.has(b);
    if (!movableA && !movableB) return;
    let movedA = movableA ? Math.abs(this.slide(a, axis, (-sign * need) / 2)) : 0;
    let movedB = movableB ? Math.abs(this.slide(b, axis, (sign * need) / 2)) : 0;
    let short = need - movedA - movedB;
    if (short > 1e-9 && movableA) {
      movedA += Math.abs(this.slide(a, axis, -sign * short));
      short = need - movedA - movedB;
    }
    if (short > 1e-9 && movableB) this.slide(b, axis, sign * short);
  }

  /**
   * Separates every footprint that overlaps another, and moves nothing else. A
   * body that overlapped nothing when the pass began keeps its place exactly, so
   * the arrangement the springs reached, a reader's drag included, is the one the
   * next frame paints. This is not a re-layout: the place a body already holds is
   * a fact about the picture, not a cache to rebuild.
   */
  pack(): void {
    for (const bodies of this.groups.values()) {
      const ordered = [...bodies].sort((a, b) => a.id.localeCompare(b.id));
      if (ordered.length < 2) continue;
      const fixed = new Set<Body>();
      for (const body of ordered) if (!this.overlapsAny(ordered, body)) fixed.add(body);
      if (fixed.size === ordered.length) continue;
      for (let pass = 0; pass < MAX_PACK_PASSES; pass += 1) {
        let touched = false;
        for (let first = 0; first < ordered.length; first += 1) {
          const a = ordered[first];
          if (!a || fixed.has(a)) continue;
          for (let second = first + 1; second < ordered.length; second += 1) {
            const b = ordered[second];
            if (!b || !this.overlap(a, b)) continue;
            touched = true;
            const alongX = this.penetrates(a, b, 'x') / FOOTPRINT_WIDTH <= this.penetrates(a, b, 'y') / FOOTPRINT_HEIGHT;
            this.separate(a, b, alongX ? 'x' : 'y', fixed);
            if (this.overlap(a, b)) this.separate(a, b, alongX ? 'y' : 'x', fixed);
          }
        }
        if (!touched) break;
      }
      // A crowd wedged between a wall and a body that must not move keeps its
      // residual overlap; the soft collision force separates it on the next ticks.
      // Packing never teleports a body to a free cell, because a place a body had
      // is a fact about the picture, and a family would be scattered by it.
    }
  }
}

export interface LayoutOptions {
  alpha: number;
  targets: { id: string; x: number; y: number }[];
  /** The layout this one replaces, whose temperature, tick count and velocities it continues. */
  carry?: CarryState;
}

export function createLayout(seeds: BodySeed[], edges: Edge[], options: LayoutOptions): Layout {
  return new ForceLayout(seeds, edges, options);
}

/** Clamps a circle centre so its footprint stays inside a panel. */
export function clampToPanel(panel: PanelBox, point: { x: number; y: number }): { x: number; y: number } {
  return {
    x: clamp(point.x, panel.x + WALL_MARGIN + FOOTPRINT_WIDTH / 2, panel.x + panel.width - WALL_MARGIN - FOOTPRINT_WIDTH / 2),
    y: clamp(
      point.y,
      panel.y + WALL_MARGIN + (FOOTPRINT_HEIGHT / 2 - FOOTPRINT_DROP),
      panel.y + panel.height - WALL_MARGIN - (FOOTPRINT_HEIGHT / 2 + FOOTPRINT_DROP),
    ),
  };
}

/** The panel a node belongs to on a card, by its session. */
export function panelOf(card: PlannedCard, session: string | undefined): PanelBox | undefined {
  if (card.panels.length === 1) return card.panels[0];
  return card.panels.find((panel) => panel.session === session) ?? card.panels[0];
}

export { hash as layoutHash, jitter as seededJitter };
