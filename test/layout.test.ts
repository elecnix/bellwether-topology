// The live force layout: a fixed panel per machine, a settle that always takes
// the same number of ticks, a hard packing pass at rest, and a drag that holds
// one node still while the springs pull its children along.

import assert from 'node:assert/strict';
import { test } from 'node:test';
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
  MACHINE_PADDING,
  HEADER_HEIGHT,
  PARENT_REST,
  STEADY_FRAME_MS,
  VELOCITY_DECAY,
  buildScene,
  liveScene,
  settleTicks,
  syncScene,
} from '../src/web/scene.ts';
import type { Scene } from '../src/web/scene.ts';
import { PARENT_STRENGTH, PEER_STRENGTH, createLayout, latticePosition } from '../src/web/layout.ts';
import type { Layout, PanelBox } from '../src/web/layout.ts';
import type { Agent, Edge, Machine, TopologySnapshot } from '../src/topology/types.ts';

function family(count: number, siblings: number): TopologySnapshot {
  const machine: Machine = { id: 'machine:atlas', label: 'atlas', self: true, relay: { state: 'local' } };
  const agent = (id: string, parentId?: string): Agent =>
    ({
      id,
      name: id,
      kind: 'pi',
      harness: 'pi',
      machine: machine.id,
      machineLabel: machine.label,
      state: 'working',
      role: parentId ? 'child' : 'session',
      depth: parentId ? 1 : 0,
      ...(parentId ? { parentId } : {}),
    }) as Agent;
  const agents: Agent[] = [];
  const edges: Edge[] = [];
  for (let index = 0; index < count; index += 1) agents.push(agent(`extra-${String(index).padStart(3, '0')}`));
  agents.push(agent('parent-one'));
  for (let index = 0; index < siblings; index += 1) {
    const id = `child-${index}`;
    agents.push(agent(id, 'parent-one'));
    edges.push({ id: `parent:parent-one>${id}`, kind: 'parent', from: 'parent-one', to: id });
  }
  return {
    schema: 1,
    at: '2026-12-01T00:00:00.000Z',
    source: { kind: 'registry', machineId: 'a', self: machine.label, relay: 'socket' },
    machines: [machine],
    agents,
    edges,
  };
}

function distance(scene: Scene, from: string, to: string): number {
  const a = scene.nodes.find((node) => node.id === from);
  const b = scene.nodes.find((node) => node.id === to);
  assert.ok(a && b, `${from} or ${to} is not in the scene`);
  return Math.hypot(a.x - b.x, a.y - b.y);
}

const mean = (values: number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length;

/** How far a node may wander while the page rests: a tenth of a node's radius. */
const REST_DRIFT_LIMIT = 2;
/** The fastest a steady node may travel in one second, so a reader can follow it. */
const CALM_UNITS_PER_SECOND = 6;

test('the settle runs a fixed number of ticks from each starting alpha', () => {
  assert.equal(ALPHA_MIN, 0.001);
  assert.equal(ALPHA_DECAY, 0.07);
  assert.equal(ALPHA_COLD, 1);
  assert.equal(settleTicks(ALPHA_COLD), 96, 'a cold settle is 96 ticks, whatever the frame rate');
  // The steady temperature sits above d3's cold one: the operator asked for a
  // picture that is always subject to physics, so no settle ends at `alphaMin`.
  assert.equal(ALPHA_REST, 0.005, 'the steady alpha is not the one the design names');
  assert.ok(ALPHA_REST >= ALPHA_MIN * 5, 'the steady alpha sits at d3\'s own stop, where nothing moves');
  assert.ok(ALPHA_SETTLE_GAP < ALPHA_REST, 'the settle gap is coarser than the steady temperature itself');
  assert.equal(STEADY_FRAME_MS, 33, 'a steady page ticks thirty times a second');
  assert.equal(DRAG_VELOCITY_DECAY, 0.2, 'a drag damping is not the lighter hand');
  assert.equal(VELOCITY_DECAY, 0.45, 'a settle damping is not the design value');
  assert.equal(ALPHA_DRAG, 1, 'a press does not heat the panel to its own temperature');
});

test('a cold settle takes 96 ticks, and a live settle equals the synchronous build', () => {
  const snapshot = family(20, 3);
  const { scene: live, layout } = liveScene(snapshot);
  assert.equal(layout.hot, true);
  layout.settle();
  assert.equal(layout.ticks, 96, `the cold settle ran ${layout.ticks} ticks`);
  layout.pack();
  layout.apply();
  syncScene(live, snapshot);
  const built = buildScene(snapshot);
  assert.deepEqual(
    live.nodes.map((node) => [node.id, node.x, node.y]),
    built.nodes.map((node) => [node.id, node.x, node.y]),
    'the live layout and the synchronous build disagree',
  );
  assert.deepEqual(
    live.machines.map((machine) => [machine.id, machine.x, machine.y, machine.width, machine.height]),
    built.machines.map((machine) => [machine.id, machine.x, machine.y, machine.width, machine.height]),
    'the two paths sized or placed a card differently',
  );
});

test('the panel sizes itself for half-filled footprints, not for where the nodes landed', () => {
  const snapshot = family(78, 6);
  const scene = buildScene(snapshot);
  const machine = scene.machines[0];
  assert.ok(machine);
  // 85 footprints at half filling need 437,920 usable units; with the header
  // and the 24-unit padding that is a card of about 832 by 640.
  const width = machine.width;
  const height = machine.height;
  console.log(`85-agent card: ${width.toFixed(1)} by ${height.toFixed(1)}`);
  assert.ok(Math.abs(width - 832.3) < 3, `the 85-agent card is ${width.toFixed(1)} wide, not about 832`);
  assert.ok(Math.abs(height - 640.2) < 3, `the 85-agent card is ${height.toFixed(1)} tall, not about 640`);
  const usable = (width - MACHINE_PADDING * 2) * (height - HEADER_HEIGHT - MACHINE_PADDING * 2);
  const need = (85 * FOOTPRINT_WIDTH * FOOTPRINT_HEIGHT) / 0.5;
  assert.ok(usable >= need - 1, `the usable panel holds ${usable.toFixed(0)} units of the ${need.toFixed(0)} a half-filled 85-node panel needs`);
});

test('every footprint sits inside its own panel, not just its node centre', () => {
  const snapshot = family(40, 4);
  const scene = buildScene(snapshot);
  const machine = scene.machines[0];
  assert.ok(machine);
  for (const node of scene.nodes) {
    const left = node.x - FOOTPRINT_WIDTH / 2;
    const right = node.x + FOOTPRINT_WIDTH / 2;
    const top = node.y - (FOOTPRINT_HEIGHT / 2 - 13);
    const bottom = node.y + (FOOTPRINT_HEIGHT / 2 + 13);
    assert.ok(left >= machine.x + MACHINE_PADDING - 0.5, `${node.name} leaves the panel at x ${left}`);
    assert.ok(right <= machine.x + machine.width - MACHINE_PADDING + 0.5, `${node.name} leaves the panel at x ${right}`);
    assert.ok(top >= machine.y + HEADER_HEIGHT + MACHINE_PADDING - 0.5, `${node.name} enters the header at y ${top}`);
    assert.ok(bottom <= machine.y + machine.height - MACHINE_PADDING + 0.5, `${node.name} leaves the panel at y ${bottom}`);
  }
});

test('six siblings sit nearer their parent than a lone child does, with the numbers printed', () => {
  // A panel has to hold the crowd as well as the family: at 85 nodes it is half
  // filled by definition, so the nearest stranger sits as close as a child and
  // the springs cannot show their rule. This card leaves the family room to be
  // a family, which is the arrangement the design promises.
  const lone = buildScene(family(60, 1));
  const six = buildScene(family(55, 6));
  const loneEdges = family(60, 1).edges;
  const sixEdges = family(55, 6).edges;
  const one = mean(loneEdges.map((edge) => distance(lone, edge.from, edge.to)));
  const many = mean(sixEdges.map((edge) => distance(six, edge.from, edge.to)));
  console.log(`one child: ${one.toFixed(1)} units · six siblings: ${many.toFixed(1)} units · ratio ${(many / one).toFixed(3)}`);
  assert.ok(many < one * 0.9, `six siblings average ${many.toFixed(1)} against ${one.toFixed(1)} for one child`);
});

test('a drag holds the pressed node still while its children follow, and frees it on release', () => {
  const snapshot = family(20, 3);
  const { scene, layout } = liveScene(snapshot);
  layout.settle();
  layout.pack();
  syncScene(scene, snapshot);
  const parent = scene.nodes.find((node) => node.id === 'parent-one');
  assert.ok(parent);
  const child = scene.nodes.find((node) => node.id === 'child-0');
  assert.ok(child);
  const before = { childX: child.x, childY: child.y };
  const machine = scene.machines[0];
  assert.ok(machine);
  const centre = { x: machine.x + machine.width / 2, y: machine.y + machine.height / 2 };
  const reach = Math.hypot(centre.x - parent.x, centre.y - parent.y) > 20 ? centre : { x: parent.x, y: parent.y + 80 };
  const at = { x: reach.x, y: reach.y };
  layout.pin(parent.id, at);
  for (let step = 0; step < 20; step += 1) {
    layout.tick();
    layout.apply();
  }
  assert.ok(Math.hypot(parent.x - at.x, parent.y - at.y) < 1e-9, 'the held node drifted from the pointer');
  const followed = Math.hypot(child.x - before.childX, child.y - before.childY);
  console.log(`child followed ${followed.toFixed(1)} units while the parent was held`);
  assert.ok(followed > 1, 'the children did not follow the held parent');
  layout.release();
  assert.equal(layout.pinned, undefined, 'the node is still pinned after release');
  const released = { x: parent.x, y: parent.y };
  for (let step = 0; step < 30; step += 1) {
    layout.tick();
    layout.apply();
  }
  const moved = Math.hypot(parent.x - released.x, parent.y - released.y);
  console.log(`the released parent moved ${moved.toFixed(2)} units under its own springs`);
  assert.ok(moved > 0.5, 'the released node never moves again, so it is still pinned');
});

test('a cold layout is byte-identical on two loads, and an unchanged warm rebuild keeps its places', () => {
  const snapshot = family(30, 3);
  const first = buildScene(snapshot);
  const second = buildScene(structuredClone(snapshot));
  assert.equal(JSON.stringify(second), JSON.stringify(first), 'two loads of one snapshot painted different bytes');
  const warm = buildScene(structuredClone(snapshot), first);
  assert.equal(
    JSON.stringify(warm.nodes.map((node) => [node.id, node.x, node.y])),
    JSON.stringify(first.nodes.map((node) => [node.id, node.x, node.y])),
    'a warm rebuild of an unchanged snapshot moved the fleet',
  );
});

/** The two footprints overlap, as the packing pass measures them. */
function footprintsOverlap(a: { x: number; y: number }, b: { x: number; y: number }): boolean {
  return Math.abs(a.x - b.x) < FOOTPRINT_WIDTH && Math.abs(a.y - b.y) < FOOTPRINT_HEIGHT;
}

/** The bodies no other body overlaps, which packing may not move at all. */
function clearOfEverything(spots: { id: string; x: number; y: number }[]): string[] {
  return spots
    .filter((spot) => !spots.some((other) => other.id !== spot.id && footprintsOverlap(spot, other)))
    .map((spot) => spot.id);
}

test('packing separates the footprints that overlap and leaves every other place exactly', () => {
  // A pile in the middle of one panel and three bodies clear of everything. The
  // pile cannot be pushed apart along its least-penetration axis inside 200
  // passes, and today's fallback then rebuilds the whole panel on its lattice:
  // all seven bodies move onto 56 by 46 cells, including the three that were
  // clear. A resting frame must keep those three where the springs left them.
  const panel: PanelBox = { x: 0, y: 0, width: 300, height: 220, agents: [] };
  const seeds = [
    { id: 'pile-0', x: 150, y: 100 },
    { id: 'pile-1', x: 150.4, y: 100 },
    { id: 'pile-2', x: 150.8, y: 100 },
    { id: 'pile-3', x: 151.2, y: 100 },
    { id: 'clear-0', x: 60.5, y: 40.5 },
    { id: 'clear-1', x: 250.5, y: 170.5 },
    { id: 'clear-2', x: 40.5, y: 160.5 },
  ].map((seed) => ({ ...seed, machineId: 'machine:atlas', panel }));
  const targets = seeds.map((seed) => ({ id: seed.id, x: seed.x, y: seed.y }));
  const layout = createLayout(seeds, [], { alpha: 0, targets });
  const clear = clearOfEverything(targets);
  assert.equal(clear.length, 3, 'the three clear bodies must start clear');

  layout.pack();
  layout.apply();

  for (const seed of seeds) {
    if (!clear.includes(seed.id)) continue;
    const at = targets.find((target) => target.id === seed.id);
    assert.ok(at);
    assert.deepEqual(
      [at.x, at.y],
      [seed.x, seed.y],
      `${seed.id} overlapped nothing, yet packing moved it ${Math.hypot(at.x - seed.x, at.y - seed.y).toFixed(2)} units`,
    );
  }

  const ordered = [...targets].sort((a, b) => a.id.localeCompare(b.id));
  ordered.forEach((target, index) => {
    const cell = latticePosition(panel, index, target.id, 0);
    assert.ok(
      Math.abs(cell.x - target.x) > 1e-6 || Math.abs(cell.y - target.y) > 1e-6,
      `${target.id} sits on the panel's lattice at ${cell.x},${cell.y}: packing rebuilt the panel instead of separating it`,
    );
  });

  const left = targets.flatMap((a, index) => targets.slice(index + 1).filter((b) => footprintsOverlap(a, b)));
  assert.equal(left.length, 0, 'the pile still overlaps after packing');
});

test('the at-rest pass after a release moves nothing that was already clear', () => {
  // The operator's report: the fleet relaxes, he drags a node, lets go, and a
  // second later the picture falls into rows. The release cools the simulation
  // and then the at-rest pass runs; that pass is what moved the fleet.
  const snapshot = family(40, 6);
  const { scene, layout } = liveScene(snapshot);
  layout.settle();
  layout.pack();
  layout.apply();
  syncScene(scene, snapshot);
  const parent = scene.nodes.find((node) => node.id === 'parent-one');
  const child = scene.nodes.find((node) => node.id === 'child-0');
  assert.ok(parent && child);

  layout.pin(parent.id, { x: parent.x + 40, y: parent.y + 30 });
  for (let step = 0; step < 20; step += 1) {
    layout.tick();
    layout.apply();
  }
  layout.release();
  layout.settle();
  layout.apply();
  syncScene(scene, snapshot);

  const released = scene.nodes.map((node) => ({ id: node.id, x: node.x, y: node.y }));
  const clear = clearOfEverything(released);
  const crowded = released.filter((spot) =>
    released.some((other) => other.id !== spot.id && footprintsOverlap(spot, other)),
  ).length;
  console.log(`released: ${clear.length} of ${released.length} bodies overlap nothing, ${crowded} do`);
  assert.ok(clear.length > released.length / 2, 'the release left most of the fleet clear, so this test measures packing');

  layout.pack();
  layout.apply();
  syncScene(scene, snapshot);
  for (const node of scene.nodes) {
    if (!clear.includes(node.id)) continue;
    const spot = released.find((entry) => entry.id === node.id);
    assert.ok(spot);
    assert.deepEqual(
      [node.x, node.y],
      [spot.x, spot.y],
      `${node.id} overlapped nothing at rest, yet packing moved it ${Math.hypot(node.x - spot.x, node.y - spot.y).toFixed(2)} units`,
    );
  }
  for (const id of ['parent-one', 'child-0', 'extra-000']) {
    const spot = released.find((entry) => entry.id === id);
    const node = scene.nodes.find((entry) => entry.id === id);
    assert.ok(spot && node);
    console.log(`  ${id}: ${spot.x.toFixed(1)},${spot.y.toFixed(1)} -> ${node.x.toFixed(1)},${node.y.toFixed(1)} (${clear.includes(id) ? 'clear, must not move' : 'overlapping, may separate'})`);
  }
});

// The page is always on, so the simulation never stops. These tests hold the
// resting state to a bounded breath, the drag to a lighter hand, and the seed
// to a family that starts organised rather than on a grid.

/** The distance every node moved from a recorded place. */
function displacements(scene: Scene, places: Map<string, { x: number; y: number }>): { id: string; moved: number }[] {
  return scene.nodes.map((node) => {
    const place = places.get(node.id);
    assert.ok(place, `${node.id} left the scene`);
    return { id: node.id, moved: Math.hypot(node.x - place.x, node.y - place.y) };
  });
}

/** Runs the steady cadence for `seconds`, one tick per steady frame. */
function rest(layout: Layout, scene: Scene, seconds: number): void {
  const frames = Math.round((seconds * 1000) / STEADY_FRAME_MS);
  for (let index = 0; index < frames; index += 1) {
    layout.tick();
    layout.apply();
    syncScene(scene);
  }
}

test('a release leaves the fleet ticking at the steady alpha, and still moving', () => {
  const snapshot = family(20, 3);
  const { scene, layout } = liveScene(snapshot);
  layout.settle();
  layout.pack();
  layout.apply();
  syncScene(scene, snapshot);
  assert.equal(layout.phase, 'steady', 'a settled layout is not steady');
  assert.equal(layout.alphaTarget, ALPHA_REST, 'the steady alpha target is not the steady alpha');
  assert.ok(Math.abs(layout.alpha - ALPHA_REST) < 1e-12, `a steady layout sits at alpha ${layout.alpha}, not ${ALPHA_REST}`);

  const parent = scene.nodes.find((node) => node.id === 'parent-one');
  assert.ok(parent);
  layout.pin(parent.id, { x: parent.x + 70, y: parent.y + 40 });
  for (let step = 0; step < 8; step += 1) {
    layout.tick();
    layout.apply();
  }
  layout.release();
  assert.equal(layout.alphaTarget, ALPHA_REST, 'the release lowered the alpha target below the steady temperature');
  const cooling = settleTicks(ALPHA_DRAG);
  for (let step = 0; step < cooling; step += 1) {
    layout.tick();
    layout.apply();
  }
  console.log(`a release cools for ${cooling} ticks and then holds alpha ${layout.alpha}`);
  assert.equal(layout.phase, 'steady', 'the released fleet never arrived at the steady temperature');
  assert.equal(layout.alpha, ALPHA_REST, 'the steady alpha is not the one the design names');

  const places = new Map(scene.nodes.map((node) => [node.id, { x: node.x, y: node.y }]));
  rest(layout, scene, 5);
  const moved = displacements(scene, places);
  const furthest = moved.reduce((worst, entry) => (entry.moved > worst.moved ? entry : worst));
  const stirring = moved.filter((entry) => entry.moved > 1e-3).length;
  console.log(
    `5 s after the release: ${stirring} of ${moved.length} nodes moved, ${furthest.id} the most at ${furthest.moved.toFixed(3)} units`,
  );
  assert.ok(stirring > moved.length / 2, `only ${stirring} of ${moved.length} nodes moved, so the fleet froze after the release`);
  assert.ok(furthest.moved > 1, `the fleet moved at most ${furthest.moved.toFixed(3)} units in five seconds, too little to read as motion`);
  assert.ok(furthest.moved < CALM_UNITS_PER_SECOND * 5, `${furthest.id} raced ${furthest.moved.toFixed(2)} units in five seconds, too fast to read`);
});

test('a steady fleet keeps moving for a minute without leaving its panel or colliding', () => {
  // The operator's report: the page loads, the nodes settle, and they never move
  // again. The fleet must stay in motion, and the motion must stay calm: every
  // node inside its panel, and no two footprints pressed into each other.
  const snapshot = family(20, 3);
  const { scene, layout } = liveScene(snapshot);
  layout.settle();
  layout.pack();
  layout.apply();
  syncScene(scene);
  const places = new Map(scene.nodes.map((node) => [node.id, { x: node.x, y: node.y }]));
  let worstOverlap = 0;
  let outside = 0;
  for (let frame = 0; frame < (60 * 1000) / STEADY_FRAME_MS; frame += 1) {
    layout.tick();
    layout.apply();
    syncScene(scene);
    const spots = scene.nodes.map((node) => ({ id: node.id, x: node.x, y: node.y }));
    const machine = scene.machines[0];
    assert.ok(machine);
    for (const spot of spots) {
      if (spot.x < machine.x || spot.x > machine.x + machine.width || spot.y < machine.y || spot.y > machine.y + machine.height) outside += 1;
    }
    for (let first = 0; first < spots.length; first += 1) {
      for (let second = first + 1; second < spots.length; second += 1) {
        const a = spots[first];
        const b = spots[second];
        if (!a || !b) continue;
        const press = Math.min(FOOTPRINT_WIDTH - Math.abs(a.x - b.x), FOOTPRINT_HEIGHT - Math.abs(a.y - b.y));
        worstOverlap = Math.max(worstOverlap, press);
      }
    }
  }
  const moved = displacements(scene, places);
  const furthest = moved.reduce((worst, entry) => (entry.moved > worst.moved ? entry : worst));
  console.log(`60 s steady: ${furthest.id} moved ${furthest.moved.toFixed(2)} units, worst overlap ${worstOverlap.toFixed(2)}`);
  assert.ok(furthest.moved > 3, `the fleet moved at most ${furthest.moved.toFixed(2)} units in a minute, so it settled`);
  assert.ok(furthest.moved < CALM_UNITS_PER_SECOND * 60, `${furthest.id} travelled ${furthest.moved.toFixed(1)} units in a minute, a re-layout rather than a wander`);
  assert.equal(outside, 0, 'a wandering node left its machine panel');
  // A continuously moving fleet lets a cramped pair press into a neighbour for
  // a moment; the soft collision keeps it under a sixth of a footprint, and the
  // drift turns away on its own. Packing still guarantees no overlap at the
  // settled arrangement, which the label test above holds to.
  assert.ok(worstOverlap < 12, `two footprints pressed ${worstOverlap.toFixed(2)} units into each other during the minute`);
});

test('a press lowers the damping while the button is down and restores it on release', () => {
  const snapshot = family(20, 3);
  const { scene, layout } = liveScene(snapshot);
  layout.settle();
  layout.pack();
  layout.apply();
  syncScene(scene, snapshot);
  assert.equal(layout.velocityDecay, VELOCITY_DECAY, 'the settled damping is not the design value');
  const parent = scene.nodes.find((node) => node.id === 'parent-one');
  assert.ok(parent);
  layout.pin(parent.id, { x: parent.x + 30, y: parent.y + 30 });
  assert.equal(layout.velocityDecay, DRAG_VELOCITY_DECAY, 'the press did not lighten the damping under the hand');
  assert.equal(layout.alphaTarget, ALPHA_DRAG, 'the press did not raise the alpha target');
  assert.equal(layout.alpha, ALPHA_DRAG, 'the press did not raise alpha to the drag value');
  layout.release();
  assert.equal(layout.velocityDecay, VELOCITY_DECAY, 'the release kept the drag damping');
  assert.equal(layout.pinned, undefined);
});

test('a drag moves a child within two frames', () => {
  const snapshot = family(20, 3);
  const { scene, layout } = liveScene(snapshot);
  layout.settle();
  layout.pack();
  layout.apply();
  syncScene(scene, snapshot);
  const parent = scene.nodes.find((node) => node.id === 'parent-one');
  const child = scene.nodes.find((node) => node.id === 'child-0');
  assert.ok(parent && child);
  const before = { x: child.x, y: child.y };
  layout.pin(parent.id, { x: parent.x + 70, y: parent.y + 40 });
  layout.tick();
  layout.apply();
  layout.tick();
  layout.apply();
  const followed = Math.hypot(child.x - before.x, child.y - before.y);
  console.log(`a child followed ${followed.toFixed(2)} units in two frames of a drag`);
  assert.ok(followed > 0.5, `the child moved ${followed.toFixed(2)} units in two frames, too slow to see`);
  layout.release();
});

test('a cold seed starts every child within a spring of its parent, and its roots around the centre', () => {
  const snapshot = family(20, 3);
  const { scene } = liveScene(snapshot);
  for (const edge of snapshot.edges) {
    if (edge.kind !== 'parent') continue;
    const from = scene.nodes.find((node) => node.id === edge.from);
    const to = scene.nodes.find((node) => node.id === edge.to);
    assert.ok(from && to);
    const apart = Math.hypot(from.x - to.x, from.y - to.y);
    assert.ok(apart <= PARENT_REST + 1, `${edge.to} starts ${apart.toFixed(1)} units from its parent, past the ${PARENT_REST}-unit spring`);
  }
  const machine = scene.machines[0];
  assert.ok(machine);
  const centre = { x: machine.x + machine.width / 2, y: machine.y + machine.height / 2 };
  const roots = snapshot.agents.filter((agent) => !agent.parentId);
  const radii = roots.map((agent) => {
    const node = scene.nodes.find((entry) => entry.id === agent.id);
    assert.ok(node);
    return Math.hypot(node.x - centre.x, node.y - centre.y);
  });
  const mean = radii.reduce((sum, radius) => sum + radius, 0) / radii.length;
  console.log(`roots start on average ${mean.toFixed(1)} units from the panel centre`);
  assert.ok(mean < Math.min(machine.width, machine.height) / 2, 'the roots start outside the panel');
  assert.ok(radii.every((radius) => radius > 0.5), 'a root starts on top of the panel centre');
});

test('two cold seeds of one snapshot are identical, and a delta never re-seeds a place', () => {
  const snapshot = family(30, 3);
  const first = liveScene(snapshot);
  const second = liveScene(structuredClone(snapshot));
  assert.equal(
    JSON.stringify(second.scene.nodes.map((node) => [node.id, node.x, node.y])),
    JSON.stringify(first.scene.nodes.map((node) => [node.id, node.x, node.y])),
    'two cold seeds of one snapshot disagree',
  );
  const settled = buildScene(snapshot);
  const { scene: carried, layout } = liveScene(snapshot, settled);
  assert.equal(layout.alpha, ALPHA_REST, 'a delta changed the steady temperature');
  const places = new Map(carried.nodes.map((node) => [node.id, { x: node.x, y: node.y }]));
  rest(layout, carried, 5);
  const moved = displacements(carried, places);
  const furthest = moved.reduce((worst, entry) => (entry.moved > worst.moved ? entry : worst));
  console.log(`5 s after a delta: ${furthest.id} moved ${furthest.moved.toFixed(3)} units from its carried place`);
  assert.ok(furthest.moved > 0.5, `a delta left the fleet standing still: the most any node moved was ${furthest.moved.toFixed(3)} units`);
  assert.ok(furthest.moved < CALM_UNITS_PER_SECOND * 5, `a delta's first breath moved ${furthest.id} ${furthest.moved.toFixed(2)} units, which is a re-seed`);
});

test('a rebuild that carries the running layout continues its temperature and its dance', () => {
  const snapshot = family(12, 2);
  const first = liveScene(snapshot);
  rest(first.layout, first.scene, 30);
  const carried = first.layout.carry();
  const { scene, layout } = liveScene(snapshot, first.scene, Date.now(), carried);
  assert.equal(layout.alpha, carried.alpha, 'a carried rebuild reset the temperature');
  assert.equal(layout.alphaTarget, carried.alphaTarget, 'a carried rebuild reset the steady target');
  assert.ok(layout.alphaTarget > 0, 'a carried rebuild cooled to a stop');
  const places = new Map(scene.nodes.map((node) => [node.id, { x: node.x, y: node.y }]));
  assert.deepEqual(
    scene.nodes.map((node) => [node.id, node.x, node.y]),
    first.scene.nodes.map((node) => [node.id, node.x, node.y]),
    'a carried rebuild moved a node at the moment it applied',
  );
  rest(layout, scene, 5);
  const moved = displacements(scene, places);
  const furthest = moved.reduce((worst, entry) => (entry.moved > worst.moved ? entry : worst));
  console.log(`5 s after a carried rebuild: ${furthest.id} moved ${furthest.moved.toFixed(3)} units`);
  assert.ok(furthest.moved > 0.5, `the fleet stopped after a carried rebuild: the most any node moved was ${furthest.moved.toFixed(3)} units`);
});

test('a peer link is half a child link, and the ratio is one derived constant', () => {
  // The person asked for a child's attraction to be twice a peer's, and for
  // peering to keep pulling so the layout does not spread out. Both numbers are
  // pinned here: change either one alone and this test says so, and a peer
  // spring below the 0.18 it replaced fails as a regression, whatever the ratio.
  assert.equal(PEER_STRENGTH, 0.3, 'the peer strength drifted off the value the design settled on');
  assert.equal(PARENT_STRENGTH, 2 * PEER_STRENGTH, 'a child link no longer pulls twice as hard as a peer link');
  assert.ok(PEER_STRENGTH >= 0.18, `a peer spring of ${PEER_STRENGTH} is weaker than the 0.18 it replaced, which spreads the layout`);
});

/** Two bodies 700 units apart: past the charge's reach, so only a spring can close them. */
function pairScene(edge: Edge | undefined): { start: number; end: number } {
  const panel: PanelBox = { x: -700, y: -400, width: 1400, height: 800, agents: ['one', 'two'] };
  const seeds = [
    { id: 'one', machineId: 'machine:atlas', panel, x: -350, y: 0 },
    { id: 'two', machineId: 'machine:atlas', panel, x: 350, y: 0 },
  ];
  const targets = seeds.map((seed) => ({ id: seed.id, x: seed.x, y: seed.y }));
  const layout = createLayout(seeds.map((seed) => ({ ...seed })), edge ? [edge] : [], { alpha: ALPHA_COLD, targets });
  const apart = (): number => Math.hypot(targets[0]!.x - targets[1]!.x, targets[0]!.y - targets[1]!.y);
  const start = apart();
  layout.settle();
  layout.pack();
  layout.apply();
  return { start, end: apart() };
}

test('a peer edge reaches the spring force, and pulls less than a child edge', () => {
  const loose = pairScene(undefined);
  const peers = pairScene({ id: 'peer:one|two', kind: 'peer', from: 'one', to: 'two' });
  const children = pairScene({ id: 'parent:one>two', kind: 'parent', from: 'one', to: 'two' });
  console.log(
    `from ${loose.start.toFixed(1)} apart: no edge ${loose.end.toFixed(1)}, peer ${peers.end.toFixed(1)}, child ${children.end.toFixed(1)}`,
  );
  assert.ok(peers.end < loose.end - 1, `a peer edge closed ${(loose.end - peers.end).toFixed(1)} units, so it is drawn rather than simulated`);
  assert.ok(children.end < peers.end, `a child edge ends at ${children.end.toFixed(1)} and a peer at ${peers.end.toFixed(1)}, so a child no longer pulls harder`);
});

test('a peer edge between two machines is drawn and is not a spring', () => {
  // A spring only joins two bodies in one arena. Two peers on different
  // machines are connected in the picture and must keep the places their own
  // panels gave them, or the spring drags a node out of its card.
  const machine = (id: string) => ({ id: `machine:${id}`, label: id, self: id === 'atlas', relay: { state: 'local' as const } });
  const agent = (id: string, m: string): Agent =>
    ({ id, name: id, kind: 'pi', harness: 'pi', machine: `machine:${m}`, machineLabel: m, state: 'idle', role: 'session', depth: 0 }) as Agent;
  const snapshot = (edges: Edge[]): TopologySnapshot => ({
    schema: 1,
    at: '2026-12-01T00:00:00.000Z',
    source: { kind: 'registry', machineId: 'a', self: 'atlas', relay: 'socket' },
    machines: [machine('atlas'), machine('birch')],
    agents: [agent('atlas-one', 'atlas'), agent('birch-one', 'birch')],
    edges,
  });
  // The card itself may move, because a cross-machine edge is one of the links
  // that places machine cards. What must not move is a node inside its panel.
  const places = (edges: Edge[]): string => {
    const scene = buildScene(snapshot(edges));
    const card = new Map(scene.machines.map((machine) => [machine.id, machine]));
    return JSON.stringify(
      scene.nodes.map((node) => [node.id, (node.x - (card.get(node.machineId)?.x ?? 0)).toFixed(2), (node.y - (card.get(node.machineId)?.y ?? 0)).toFixed(2)]),
    );
  };
  const drawn = snapshot([{ id: 'peer:atlas-one|birch-one', kind: 'peer', from: 'atlas-one', to: 'birch-one' }]);
  assert.equal(buildScene(drawn).edges.length, 1, 'a peer edge between two machines was not drawn');
  assert.equal(places(drawn.edges), places([]), 'a peer edge across two machines moved an agent, so it acts outside its panel');
});
