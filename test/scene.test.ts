import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ALPHA_REST,
  buildScene,
  fitScene,
  liveScene,
  nodeAt,
  syncScene,
  LABEL_HEIGHT,
  HEADER_HEIGHT,
  LABEL_TEXT_HEIGHT,
  LABEL_WIDTH,
  NODE_RADIUS,
} from '../src/web/scene.ts';
import type { Scene } from '../src/web/scene.ts';
import type { Agent, Edge, Machine } from '../src/topology/types.ts';
import { recordedSnapshot } from './helpers.ts';
import type { TopologySnapshot } from '../src/topology/types.ts';

function within(node: { x: number; y: number }, machine: { x: number; y: number; width: number; height: number }): boolean {
  return node.x >= machine.x && node.x <= machine.x + machine.width && node.y >= machine.y && node.y <= machine.y + machine.height;
}

function assertBoxesApart(scene: Scene): void {
  for (const [index, first] of scene.machines.entries()) {
    for (const second of scene.machines.slice(index + 1)) {
      const apart =
        first.x + first.width <= second.x ||
        second.x + second.width <= first.x ||
        first.y + first.height <= second.y ||
        second.y + second.height <= first.y;
      assert.ok(apart, `${first.display} and ${second.display} overlap`);
    }
  }
}

test('the scene holds one box per machine and one node per agent', async () => {
  const snapshot = await recordedSnapshot();
  const scene = buildScene(snapshot);
  assert.equal(scene.machines.length, snapshot.machines.length);
  assert.equal(scene.nodes.length, snapshot.agents.length);
  assert.equal(scene.edges.length, snapshot.edges.length, 'no edge lost its endpoint');
  assert.equal(scene.machines[0]?.self, true, 'the registry machine comes first');
});

test('every node sits inside the box of the machine it runs on', async () => {
  const scene = buildScene(await recordedSnapshot());
  const boxes = new Map(scene.machines.map((machine) => [machine.id, machine]));
  for (const node of scene.nodes) {
    const machine = boxes.get(node.machineId);
    assert.ok(machine, `${node.name} names a machine that has no box`);
    assert.ok(within(node, machine), `${node.name} at ${node.x},${node.y} is outside ${machine.display} (${machine.x},${machine.y} ${machine.width}x${machine.height})`);
    assert.ok(node.name.length > 0, 'a node is labelled with a name');
    assert.ok(node.kind.length > 0, 'a node carries its kind');
  }
});

test('machine boxes never overlap', async () => {
  assertBoxesApart(buildScene(await recordedSnapshot()));
});

test('a parent edge is directed, and a peer edge is dashed and undirected', async () => {
  const snapshot = await recordedSnapshot();
  const scene = buildScene(snapshot);
  const agents = new Map(snapshot.agents.map((agent) => [agent.id, agent]));
  let parents = 0;
  let peers = 0;
  for (const edge of scene.edges) {
    assert.equal(edge.path.length, 4);
    assert.ok(edge.path[0].x !== edge.path[3].x || edge.path[0].y !== edge.path[3].y);
    if (edge.kind === 'parent') {
      parents += 1;
      assert.equal(edge.arrow, true);
      assert.equal(edge.dashed, false);
      assert.notEqual(agents.get(edge.from)?.role, 'freed', 'a freed agent is not drawn as a child');
    } else {
      peers += 1;
      assert.equal(edge.arrow, false);
      assert.equal(edge.dashed, true);
    }
  }
  assert.equal(parents, snapshot.edges.filter((edge) => edge.kind === 'parent').length);
  assert.equal(peers, snapshot.edges.filter((edge) => edge.kind === 'peer').length);
});

test('the freeing in the recorded fleet is drawn as a peer of its former parent', async () => {
  const snapshot = await recordedSnapshot();
  const scene = buildScene(snapshot);
  const freed = snapshot.agents.find((agent) => agent.name === 'lib-throwaway');
  assert.ok(freed);
  const node = scene.nodes.find((entry) => entry.id === freed.id);
  assert.ok(node);
  assert.equal(node.role, 'freed');
  const peer = scene.edges.find((edge) => edge.kind === 'peer' && [edge.from, edge.to].includes(freed.id));
  assert.ok(peer);
  const other = peer.from === freed.id ? peer.to : peer.from;
  assert.equal(snapshot.agents.find((agent) => agent.id === other)?.name, 'pi 9031ca79');
});

test('a hash-shaped machine label is drawn with its ssh target', async () => {
  const snapshot = await recordedSnapshot();
  const scene = buildScene(snapshot);
  const machine = scene.machines.find((entry) => entry.label.startsWith('46f67d2'));
  assert.ok(machine);
  assert.equal(machine.display, 'mac');
});

test('the fitted scene lands inside the viewport, and a click finds its node', async () => {
  const snapshot: TopologySnapshot = await recordedSnapshot();
  const scene: Scene = buildScene(snapshot);
  const viewport = { width: 1600, height: 1000 };
  const fit = fitScene(scene, viewport);
  assert.ok(fit.scale > 0 && fit.scale <= 1.6);
  for (const node of scene.nodes) {
    const x = fit.x + node.x * fit.scale;
    const y = fit.y + node.y * fit.scale;
    assert.ok(x >= 0 && x <= viewport.width && y >= 0 && y <= viewport.height, `${node.name} falls outside the fitted viewport`);
  }
  const target = scene.nodes[Math.min(42, scene.nodes.length - 1)];
  assert.ok(target);
  const found = nodeAt(scene, fit, 1, { x: 0, y: 0 }, { x: fit.x + target.x * fit.scale, y: fit.y + target.y * fit.scale });
  assert.equal(found?.id, target.id);
});

test('the same snapshot lays out the same scene', async () => {
  const snapshot = await recordedSnapshot();
  assert.deepEqual(buildScene(snapshot), buildScene(snapshot));
});

test('an edge inside a panel is shorter than the distance between unrelated nodes there', async () => {
  const snapshot = await recordedSnapshot();
  const scene = buildScene(snapshot);
  const byId = new Map(scene.nodes.map((node) => [node.id, node]));
  let edgeSum = 0;
  let edgeCount = 0;
  for (const edge of snapshot.edges) {
    const from = byId.get(edge.from);
    const to = byId.get(edge.to);
    // A panel is fixed, so an edge that crosses between two cards is a gap the
    // panel plan decides and no spring can shorten.
    if (!from || !to || from.machineId !== to.machineId) continue;
    edgeSum += Math.hypot(from.x - to.x, from.y - to.y);
    edgeCount += 1;
  }
  let pairSum = 0;
  let pairCount = 0;
  for (let first = 0; first < scene.nodes.length; first += 1) {
    for (let second = first + 1; second < scene.nodes.length; second += 1) {
      const a = scene.nodes[first];
      const b = scene.nodes[second];
      if (!a || !b || a.machineId !== b.machineId) continue;
      pairSum += Math.hypot(a.x - b.x, a.y - b.y);
      pairCount += 1;
    }
  }
  const edgeMean = edgeSum / edgeCount;
  const pairMean = pairSum / pairCount;
  console.log(`within a panel: edges average ${edgeMean.toFixed(1)}, unrelated pairs ${pairMean.toFixed(1)}`);
  assert.ok(edgeMean < pairMean * 0.85, 'edges pull their ends together inside their panel');
});

test('a machine is a region: its own nodes are closer to each other', async () => {
  const scene = buildScene(await recordedSnapshot());
  let within = 0;
  let withinCount = 0;
  let between = 0;
  let betweenCount = 0;
  for (let first = 0; first < scene.nodes.length; first += 1) {
    for (let second = first + 1; second < scene.nodes.length; second += 1) {
      const a = scene.nodes[first];
      const b = scene.nodes[second];
      if (!a || !b) continue;
      const distance = Math.hypot(a.x - b.x, a.y - b.y);
      if (a.machineId === b.machineId) {
        within += distance;
        withinCount += 1;
      } else {
        between += distance;
        betweenCount += 1;
      }
    }
  }
  assert.ok(within / withinCount < (between / betweenCount) * 0.6, 'a machine holds its agents together');
});

test('labels do not pile up', async () => {
  const scene = buildScene(await recordedSnapshot());
  for (let first = 0; first < scene.nodes.length; first += 1) {
    for (let second = first + 1; second < scene.nodes.length; second += 1) {
      const a = scene.nodes[first];
      const b = scene.nodes[second];
      if (!a || !b) continue;
      const clear = Math.abs(a.x - b.x) >= LABEL_WIDTH - 0.5 || Math.abs(a.y - b.y) >= LABEL_HEIGHT - 0.5;
      assert.ok(clear, `${a.name} and ${b.name} overlap their labels`);
    }
  }
});

test('a page polled again with nothing changed fits the same picture, even when a machine holds no agent', async () => {
  const snapshot = await recordedSnapshot();
  // A federated page can carry a machine that a provisional node left behind:
  // a region with no agent in it. Its box must not become the corner the rest
  // of the scene is measured from, or the fleet slides away and the fit shrinks
  // on every poll, which is what the kiosk showed.
  const empty = { id: 'machine:unknown machine', label: 'unknown machine', self: false, relay: { state: 'unknown' as const } };
  const polled: TopologySnapshot = { ...snapshot, machines: [...snapshot.machines, empty] };
  const viewport = { width: 1588, height: 1002 };
  let scene: Scene = buildScene(polled);
  const size = { width: scene.width, height: scene.height };
  const fit = fitScene(scene, viewport);
  assertBoxesApart(scene);
  for (let poll = 2; poll <= 8; poll += 1) {
    scene = buildScene(structuredClone(polled), scene);
    assert.equal(scene.edges.length, snapshot.edges.length, `an edge was lost on poll ${poll}`);
    assert.ok(
      Math.abs(scene.width - size.width) < 1e-6 && Math.abs(scene.height - size.height) < 1e-6,
      `the scene grew on poll ${poll}: ${size.width}x${size.height} became ${scene.width}x${scene.height}`,
    );
    const again = fitScene(scene, viewport);
    assert.ok(
      Math.abs(again.scale - fit.scale) < 1e-9 && Math.abs(again.x - fit.x) < 1e-6 && Math.abs(again.y - fit.y) < 1e-6,
      `the fitted picture moved on poll ${poll}: scale ${fit.scale} became ${again.scale}`,
    );
    assertBoxesApart(scene);
  }
});

test('a poll that changes only a status keeps every node exactly where it was', async () => {
  const snapshot = await recordedSnapshot();
  const first = buildScene(snapshot);
  const changed = structuredClone(snapshot);
  const agent = changed.agents[0];
  assert.ok(agent);
  agent.state = agent.state === 'working' ? 'idle' : 'working';
  const second = buildScene(changed, first);
  for (const node of first.nodes) {
    const moved = second.nodes.find((entry) => entry.id === node.id);
    assert.ok(moved);
    assert.deepEqual([moved.x, moved.y], [node.x, node.y], `${node.name} jumped on a status change`);
  }
  assert.equal(liveScene(changed, first).layout.alpha, ALPHA_REST, 'a status change changed the steady temperature');
});

test('a new node starts near its parent', async () => {
  const snapshot = await recordedSnapshot();
  const first = buildScene(snapshot);
  const parent = snapshot.agents.reduce((best, entry) => ((entry.children ?? 0) > (best.children ?? 0) ? entry : best));
  const added = structuredClone(snapshot);
  added.agents.push({
    ...parent,
    id: 'ffeeddccbbaa9988',
    name: 'new-child',
    role: 'child',
    depth: parent.depth + 1,
    parentId: parent.id,
    state: 'working',
  });
  added.edges.push({ id: `parent:${parent.id}>ffeeddccbbaa9988`, kind: 'parent', from: parent.id, to: 'ffeeddccbbaa9988' });
  const second = buildScene(added, first);
  const child = second.nodes.find((node) => node.id === 'ffeeddccbbaa9988');
  const parentNode = second.nodes.find((node) => node.id === parent.id);
  assert.ok(child);
  assert.ok(parentNode);
  assert.ok(Math.hypot(child.x - parentNode.x, child.y - parentNode.y) < LABEL_WIDTH * 3, 'a new node starts beside its parent');
});

test('a delta that adds a node leaves every existing node exactly where it was', async () => {
  // A delta carries the bodies that are already on screen; it does not lay the
  // fleet out again. Today a structural delta starts a 79-tick warm settle, so
  // every node drifts and a dragged node loses the place the reader put it.
  const snapshot = await recordedSnapshot();
  const first = buildScene(snapshot);
  const parent = snapshot.agents.reduce((best, entry) => ((entry.children ?? 0) > (best.children ?? 0) ? entry : best));
  const added = structuredClone(snapshot);
  added.agents.push({
    ...parent,
    id: '0011223344556677',
    name: 'delta-child',
    role: 'child',
    depth: parent.depth + 1,
    parentId: parent.id,
  });
  added.edges.push({ id: `parent:${parent.id}>0011223344556677`, kind: 'parent', from: parent.id, to: '0011223344556677' });

  const { scene: second, layout } = liveScene(added, first);
  assert.equal(layout.alpha, ALPHA_REST, 'a delta did not build at the steady temperature, so the fleet is free to move');
  assert.equal(layout.hot, false, 'a delta left the layout hot');
  for (const node of first.nodes) {
    const moved = second.nodes.find((entry) => entry.id === node.id);
    assert.ok(moved);
    assert.deepEqual([moved.x, moved.y], [node.x, node.y], `${node.name} moved on a delta that only added a node`);
  }
  const child = second.nodes.find((node) => node.id === '0011223344556677');
  const parentNode = second.nodes.find((node) => node.id === parent.id);
  assert.ok(child && parentNode, 'the added node is not in the scene');
  assert.ok(
    Math.hypot(child.x - parentNode.x, child.y - parentNode.y) < LABEL_WIDTH * 3,
    'the new node did not start beside its parent',
  );
  const box = second.machines.find((machine) => machine.id === parent.machine);
  assert.ok(box, 'the machine that holds the new node has no box');
  assert.ok(
    child.x >= box.x && child.x <= box.x + box.width && child.y >= box.y && child.y <= box.y + box.height,
    'the new node landed outside the box of the machine that runs it',
  );
});

test('a delta after a release leaves the children where the release put them', async () => {
  // The operator drags a node, lets go, and the fleet cools around it. Every
  // later delta must leave that placement alone: it is a fact about the picture,
  // not a cache a poll may rebuild.
  const snapshot = await recordedSnapshot();
  const { scene, layout } = liveScene(snapshot);
  layout.settle();
  layout.pack();
  layout.apply();
  syncScene(scene, snapshot);
  const parentEdge = snapshot.edges.find((edge) => edge.kind === 'parent');
  assert.ok(parentEdge);
  const parent = scene.nodes.find((node) => node.id === parentEdge.from);
  const children = snapshot.edges
    .filter((edge) => edge.kind === 'parent' && edge.from === parentEdge.from)
    .flatMap((edge) => {
      const node = scene.nodes.find((entry) => entry.id === edge.to);
      return node ? [node] : [];
    });
  assert.ok(parent);
  assert.ok(children.length > 0, 'the fixture parent holds no child');

  layout.pin(parent.id, { x: parent.x + 30, y: parent.y + 20 });
  for (let step = 0; step < 20; step += 1) {
    layout.tick();
    layout.apply();
  }
  layout.release();
  layout.settle();
  layout.apply();
  syncScene(scene, snapshot);
  layout.pack();
  layout.apply();
  syncScene(scene, snapshot);
  const placed = new Map(scene.nodes.map((node) => [node.id, { x: node.x, y: node.y }]));

  const changed = structuredClone(snapshot);
  const subject = changed.agents.find((agent) => agent.id === parent.id);
  assert.ok(subject);
  subject.state = subject.state === 'working' ? 'idle' : 'working';
  changed.agents.push({ ...subject, id: '8899776655443322', name: 'after-release', role: 'child', depth: subject.depth + 1, parentId: subject.id });

  const { scene: second, layout: next } = liveScene(changed, scene);
  assert.equal(next.alpha, ALPHA_REST, 'a delta did not build at the steady temperature after a release');
  assert.ok(next.alphaTarget > 0, 'a delta after a release cooled the fleet to a stop');
  for (const [id, spot] of placed) {
    const node = second.nodes.find((entry) => entry.id === id);
    assert.ok(node);
    assert.deepEqual([node.x, node.y], [spot.x, spot.y], `${id} left the place the release gave it (${spot.x.toFixed(1)},${spot.y.toFixed(1)})`);
  }
  for (const child of children) {
    const after = second.nodes.find((node) => node.id === child.id);
    const before = placed.get(child.id);
    assert.ok(after && before);
    assert.deepEqual([after.x, after.y], [before.x, before.y], `${child.name} did not stay where the release left it`);
  }
});

test('the order of the snapshot arrays does not decide positions', async () => {
  const snapshot = await recordedSnapshot();
  const forward = buildScene(snapshot);
  const reversed = buildScene({
    ...snapshot,
    machines: [...snapshot.machines].reverse(),
    agents: [...snapshot.agents].reverse(),
    edges: [...snapshot.edges].reverse(),
  });
  for (const node of forward.nodes) {
    const other = reversed.nodes.find((entry) => entry.id === node.id);
    assert.ok(other);
    assert.ok(Math.hypot(node.x - other.x, node.y - other.y) < 0.001, `${node.name} moved when the arrays were reversed`);
  }
});

test('the fitted transform keeps every machine box and label inside the viewport', async () => {
  const scene = buildScene(await recordedSnapshot());
  const boxes = new Map(scene.machines.map((machine) => [machine.id, machine]));
  for (const viewport of [{ width: 1588, height: 1002 }, { width: 1280, height: 642 }, { width: 800, height: 600 }]) {
    const fit = fitScene(scene, viewport);
    const sx = (x: number): number => fit.x + x * fit.scale;
    const sy = (y: number): number => fit.y + y * fit.scale;
    const inside = (x: number, y: number, label: string): void => {
      assert.ok(x >= -0.5 && x <= viewport.width + 0.5, `${label} leaves the viewport at x ${x}`);
      assert.ok(y >= -0.5 && y <= viewport.height + 0.5, `${label} leaves the viewport at y ${y}`);
    };
    for (const machine of scene.machines) {
      for (const [x, y] of [
        [machine.x, machine.y],
        [machine.x + machine.width, machine.y],
        [machine.x, machine.y + machine.height],
        [machine.x + machine.width, machine.y + machine.height],
        [machine.x + machine.width / 2, machine.y + machine.height / 2],
      ]) {
        inside(sx(x as number), sy(y as number), `${machine.display} box`);
      }
    }
    for (const node of scene.nodes) {
      const box = boxes.get(node.machineId);
      assert.ok(box);
      const labelTop = node.y + NODE_RADIUS + 3;
      for (const [x, y] of [
        [node.x - LABEL_WIDTH / 2, node.y - NODE_RADIUS],
        [node.x + LABEL_WIDTH / 2, node.y - NODE_RADIUS],
        [node.x - LABEL_WIDTH / 2, labelTop + LABEL_TEXT_HEIGHT],
        [node.x + LABEL_WIDTH / 2, labelTop + LABEL_TEXT_HEIGHT],
      ]) {
        inside(sx(x as number), sy(y as number), `${node.name} label`);
      }
    }
    assert.deepEqual(fitScene(scene, viewport), fit, 'a second fit at the same size is idempotent');
  }
});

test('a machine box contains the labels of its nodes', async () => {
  const scene = buildScene(await recordedSnapshot());
  const boxes = new Map(scene.machines.map((machine) => [machine.id, machine]));
  for (const node of scene.nodes) {
    const box = boxes.get(node.machineId);
    assert.ok(box);
    assert.ok(node.x - LABEL_WIDTH / 2 >= box.x, `${node.name} label leaves the left of ${box.display}`);
    assert.ok(node.x + LABEL_WIDTH / 2 <= box.x + box.width, `${node.name} label leaves the right of ${box.display}`);
    assert.ok(node.y - NODE_RADIUS >= box.y + HEADER_HEIGHT, `${node.name} circle enters the header of ${box.display}`);
    assert.ok(node.y + NODE_RADIUS + 3 + LABEL_TEXT_HEIGHT <= box.y + box.height, `${node.name} label leaves the bottom of ${box.display}`);
  }
});

function twoMachines(peers?: TopologySnapshot['source']['peers']): TopologySnapshot {
  return {
    schema: 1,
    at: '2026-11-30T18:00:00.000Z',
    source: { kind: 'federated', machineId: 'a', self: 'birch', relay: 'socket', ...(peers ? { peers } : {}) },
    machines: [
      { id: 'machine:birch', label: 'birch', self: true, relay: { state: 'local' } },
      { id: 'machine:laptop', label: 'Laptop', self: false, relay: { state: 'connected' } },
    ],
    agents: [
      {
        id: 'freed-mac',
        name: 'peer-proof-mac',
        kind: 'pi',
        harness: 'pi',
        machine: 'machine:laptop',
        machineLabel: 'Laptop',
        state: 'unknown',
        role: 'freed',
        depth: 1,
      },
    ],
    edges: [],
  };
}

test('a machine that pushes or relays has a link of its own, whatever its agents do', () => {
  const pushed = buildScene(twoMachines([
    { url: 'push:Laptop', ok: true, at: '2026-11-30T17:59:59.000Z' },
  ]));
  const link = pushed.links.find((entry) => entry.kind === 'push');
  assert.ok(link, 'a push every five seconds is a live link between the two machines');
  assert.deepEqual([link.from, link.to].sort(), ['machine:birch', 'machine:laptop']);

  const relayed = buildScene(twoMachines());
  const relay = relayed.links.find((entry) => entry.kind === 'relay');
  assert.ok(relay, 'a relay the daemon holds open is a live link even with no agent edge');
  assert.deepEqual([relay.from, relay.to].sort(), ['machine:birch', 'machine:laptop']);

  const empty = twoMachines([{ url: 'push:Laptop', ok: true }]);
  empty.agents = [];
  const stillLinked = buildScene(empty);
  assert.ok(
    stillLinked.links.some((entry) => entry.kind === 'push'),
    'the freed peer was the only agent edge, and the machine link does not depend on it',
  );
});

test('a machine link runs from one box to the other, and stops at their edges', () => {
  const scene = buildScene(twoMachines([{ url: 'push:Laptop', ok: true }]));
  const link = scene.links.find((entry) => entry.kind === 'push');
  assert.ok(link);
  const boxes = new Map(scene.machines.map((machine) => [machine.id, machine]));
  const from = boxes.get(link.from);
  const to = boxes.get(link.to);
  assert.ok(from && to);
  const inside = (point: { x: number; y: number }, box: { x: number; y: number; width: number; height: number }): boolean =>
    point.x > box.x + 0.01 && point.x < box.x + box.width - 0.01 && point.y > box.y + 0.01 && point.y < box.y + box.height - 0.01;
  const onEdge = (point: { x: number; y: number }, box: { x: number; y: number; width: number; height: number }): boolean =>
    !inside(point, box) &&
    point.x >= box.x - 0.01 &&
    point.x <= box.x + box.width + 0.01 &&
    point.y >= box.y - 0.01 &&
    point.y <= box.y + box.height + 0.01;
  const [start, , , end] = link.path;
  assert.ok(onEdge(start, from), 'the line starts on the edge of the machine it leaves');
  assert.ok(onEdge(end, to), 'the line ends on the edge of the machine it reaches');
  assert.ok(!inside(start, to) && !inside(end, from), 'the line crosses neither box');
});

function metricMachine(overrides: Partial<Machine['metrics']> = {}): TopologySnapshot {
  const metrics = {
    load1: 33.4,
    load5: 30.1,
    load15: 20,
    cores: 18,
    memUsed: 16 * 1024 ** 3,
    memTotal: 24 * 1024 ** 3,
    swapUsed: 0,
    swapTotal: 8 * 1024 ** 3,
    ioStall: 0,
    at: '2026-11-30T18:53:00.000Z',
    ...overrides,
  };
  const machine: Machine = { id: 'machine:laptop', label: 'Laptop', self: true, relay: { state: 'local' }, metrics };
  return {
    schema: 1,
    at: metrics.at,
    source: { kind: 'registry', machineId: 'a', self: 'Laptop', relay: 'socket' },
    machines: [machine],
    agents: [],
    edges: [],
  };
}

test('a machine reading becomes one bar per sample, coloured by its share of capacity', () => {
  const scene = buildScene(metricMachine(), undefined, Date.parse('2026-11-30T18:53:05.000Z'));
  const bars = scene.machines[0]?.bars ?? [];
  assert.deepEqual(bars.map((bar) => bar.key), ['load1', 'load5', 'load15', 'mem', 'swap', 'io']);
  const load = bars[0];
  assert.ok(load);
  assert.equal(load.tone, 'red', '33.4 on 18 cores is 185 per cent of capacity');
  assert.ok(load.ratio > 1, 'the bar runs past the whole slot');
  assert.equal(Math.round(load.percent), 186);
  assert.equal(bars[1]?.tone, 'red');
  assert.equal(bars[3]?.tone, 'amber', '16 of 24 GiB is 66 per cent, and the tone reads the share');
  assert.equal(bars[5]?.tone, 'green');

  const idle = buildScene(metricMachine({ load1: 0.02, load5: 0.02, load15: 0.02, cores: 12 }), undefined, Date.parse('2026-11-30T18:53:05.000Z'));
  assert.equal(idle.machines[0]?.bars[0]?.tone, 'green');
  assert.ok((idle.machines[0]?.bars[0]?.ratio ?? 99) < 0.01, 'an idle bar is a hairline, not a full slot');
});

test('a reading older than half a minute is drawn dim, and says how old it is', () => {
  const scene = buildScene(metricMachine(), undefined, Date.parse('2026-11-30T18:53:41.000Z'));
  const machine = scene.machines[0];
  assert.equal(machine?.metricsStale, true);
  assert.equal(machine?.metricsAgeMs, 41_000);
  assert.equal(buildScene(metricMachine(), undefined, Date.parse('2026-11-30T18:53:10.000Z')).machines[0]?.metricsStale, false);
});

/** One machine that runs two herdr sessions, with two agents in each. */
function sessionSnapshot(): TopologySnapshot {
  const machine: Machine = {
    id: 'machine:birch',
    label: 'birch',
    machineId: 'birch-id',
    self: true,
    relay: { state: 'local' },
    herdrSessions: [
      { name: 'default', panes: 2 },
      { name: 'hosttest', panes: 2 },
    ],
  };
  const rows = [
    ['default-a', 'w1M:p2', 'default'],
    ['default-b', 'w1M:p6', 'default'],
    ['hosttest-a', 'w2:p9', 'hosttest'],
    ['hosttest-b', 'w2:pZ', 'hosttest'],
  ] as const;
  return {
    schema: 1,
    at: '2026-11-30T20:00:00.000Z',
    source: { kind: 'registry', machineId: 'birch-id', self: 'birch', relay: 'socket', paneCheck: 'herdr' },
    machines: [machine],
    agents: rows.map(([id, paneId, session]) => ({
      id,
      name: id,
      kind: 'pi',
      harness: 'pi',
      machine: machine.id,
      machineLabel: machine.label,
      state: 'working' as const,
      role: 'session' as const,
      depth: 0,
      paneId,
      herdrSession: session,
    })),
    edges: [],
  };
}

test('a machine that runs two herdr sessions draws a labelled group per session', () => {
  const snapshot = sessionSnapshot();
  const scene = buildScene(snapshot);
  const machine = scene.machines[0];
  assert.ok(machine);
  assert.deepEqual(
    machine.sessions?.map((session) => [session.name, session.agentCount]),
    [
      ['default', 2],
      ['hosttest', 2],
    ],
    'each session names the agents whose pane its server listed',
  );
  const [first, second] = machine.sessions ?? [];
  assert.ok(first && second);
  for (const group of [first, second]) {
    assert.ok(group.x >= machine.x && group.y >= machine.y, `${group.name} starts inside the machine`);
    assert.ok(group.x + group.width <= machine.x + machine.width + 1e-6, `${group.name} ends inside the machine's width`);
    assert.ok(group.y + group.height <= machine.y + machine.height + 1e-6, `${group.name} ends inside the machine's height`);
  }
  const apart =
    first.x + first.width <= second.x ||
    second.x + second.width <= first.x ||
    first.y + first.height <= second.y ||
    second.y + second.height <= first.y;
  assert.ok(apart, 'the two session groups never overlap');
  for (const node of scene.nodes) {
    const session = snapshot.agents.find((agent) => agent.id === node.id)?.herdrSession;
    const group = machine.sessions?.find((entry) => entry.name === session);
    assert.ok(group, `${node.name} is in the group of its session`);
    assert.ok(node.x > group.x && node.x < group.x + group.width, `${node.name} sits inside its session's width`);
    assert.ok(node.y > group.y && node.y < group.y + group.height, `${node.name} sits inside its session's height`);
  }
});

test('a machine with one herdr session draws exactly the box it drew before', () => {
  const snapshot = sessionSnapshot();
  const only = snapshot.machines[0];
  assert.ok(only);
  only.herdrSessions = [{ name: 'default', panes: 4 }];
  for (const agent of snapshot.agents) agent.herdrSession = 'default';
  const one = buildScene(snapshot);
  const bare = structuredClone(snapshot);
  delete bare.machines[0]?.herdrSessions;
  for (const agent of bare.agents) delete agent.herdrSession;
  const none = buildScene(bare);
  assert.equal(one.machines[0]?.sessions, undefined, 'one session needs no group outline');
  assert.deepEqual(one.machines, none.machines, 'the card is the same box, with the same header');
  assert.deepEqual(
    one.nodes.map((node) => [node.id, node.x, node.y, node.r]),
    none.nodes.map((node) => [node.id, node.x, node.y, node.r]),
    'and every agent sits exactly where it sat',
  );
  assert.equal(one.width, none.width);
  assert.equal(one.height, none.height);
});

/** One machine holding two families and `extra` agents related to nobody. */
function familyBox(extra: number, childrenPerParent = 3): TopologySnapshot {
  const machine: Machine = { id: 'machine:laptop', label: 'Laptop', self: true, relay: { state: 'local' } };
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
  for (let index = 0; index < extra; index += 1) agents.push(agent(`extra-${String(index).padStart(3, '0')}`));
  for (const parent of ['parent-one', 'parent-two']) {
    agents.push(agent(parent));
    for (let index = 0; index < childrenPerParent; index += 1) {
      const id = `${parent}-child-${index}`;
      agents.push(agent(id, parent));
      edges.push({ id: `parent:${parent}>${id}`, kind: 'parent', from: parent, to: id });
    }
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

function pairDistance(scene: Scene, from: string, to: string): number {
  const a = scene.nodes.find((node) => node.id === from);
  const b = scene.nodes.find((node) => node.id === to);
  assert.ok(a && b, `${from} or ${to} is not in the scene`);
  return Math.hypot(a.x - b.x, a.y - b.y);
}

const mean = (values: number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length;

test('a parent sits closer to its children than to an unrelated agent on the same machine', () => {
  const snapshot = familyBox(76);
  const scene = buildScene(snapshot);
  const edges = snapshot.edges;
  const linked = new Set(edges.map((edge) => [edge.from, edge.to].sort().join('|')));
  const parentChild = edges.map((edge) => pairDistance(scene, edge.from, edge.to));
  const unrelated: number[] = [];
  const nearest: number[] = [];
  for (const edge of edges) {
    for (const end of [edge.from, edge.to]) {
      let closest = Number.POSITIVE_INFINITY;
      for (const other of scene.nodes) {
        if (other.id === end || linked.has([end, other.id].sort().join('|'))) continue;
        closest = Math.min(closest, pairDistance(scene, end, other.id));
      }
      nearest.push(closest);
    }
  }
  for (let first = 0; first < scene.nodes.length; first += 1) {
    for (let second = first + 1; second < scene.nodes.length; second += 1) {
      const a = scene.nodes[first];
      const b = scene.nodes[second];
      if (!a || !b || linked.has([a.id, b.id].sort().join('|'))) continue;
      unrelated.push(Math.hypot(a.x - b.x, a.y - b.y));
    }
  }
  // The plain reading of the rule, over every unrelated pair in the box.
  assert.ok(
    mean(parentChild) < mean(unrelated),
    `a parent-child pair averages ${mean(parentChild).toFixed(1)} against ${mean(unrelated).toFixed(1)} for two unrelated agents`,
  );
  // The reading the operator's picture needs: a parent against an agent that
  // sits next to it, not against the far side of the box.
  console.log(
    `a parent-child pair averages ${mean(parentChild).toFixed(1)}; the nearest unrelated agent is ${mean(nearest).toFixed(1)} away`,
  );
  assert.ok(
    mean(parentChild) < mean(nearest),
    `a parent-child pair averages ${mean(parentChild).toFixed(1)} while the nearest unrelated agent is ${mean(nearest).toFixed(1)} away`,
  );
});

test('a parent with more children pulls each of them closer', () => {
  const one = familyBox(78, 1);
  const six = familyBox(66, 6);
  const oneScene = buildScene(one);
  const sixScene = buildScene(six);
  const family = (scene: Scene, edges: Edge[]): number => mean(edges.map((edge) => pairDistance(scene, edge.from, edge.to)));
  const lone = family(oneScene, one.edges);
  const many = family(sixScene, six.edges);
  // Six children at the 34-unit rest cannot all hold a 56 by 46 footprint, so
  // their mean lands near 62 against a lone child's 74; the spring still
  // shortens, and the 0.75 of the old 56 by 34 cell is no longer reachable.
  assert.ok(many < lone * 0.9, `six siblings average ${many.toFixed(1)} against ${lone.toFixed(1)} for one child: the spring does not shorten with the number of shared children`);
});

test('the same snapshot lays the same fleet out twice, and a rebuild keeps its places', () => {
  const snapshot = familyBox(30);
  const first = buildScene(snapshot);
  const second = buildScene(snapshot);
  assert.deepEqual(
    second.nodes.map((node) => [node.id, node.x, node.y]),
    first.nodes.map((node) => [node.id, node.x, node.y]),
    'the same snapshot drew a different picture',
  );
  assert.deepEqual(second.machines, first.machines, 'the machine boxes moved between two builds of one snapshot');
  const warm = buildScene(snapshot, first);
  assert.deepEqual(
    warm.nodes.map((node) => [node.id, node.x, node.y]),
    first.nodes.map((node) => [node.id, node.x, node.y]),
    'a rebuild of an unchanged snapshot moved the fleet',
  );
});

test('a machine the fleet never reported is not drawn as a machine', () => {
  const machine: Machine = { id: 'machine:unknown machine', label: 'unknown machine', self: false, relay: { state: 'unknown' }, placeholder: true };
  const snapshot: TopologySnapshot = {
    schema: 1,
    at: '2026-12-01T00:00:00.000Z',
    source: { kind: 'registry', machineId: 'a', self: 'birch', relay: 'socket' },
    machines: [{ id: 'machine:birch', label: 'birch', self: true, relay: { state: 'local' } }, machine],
    agents: [
      {
        id: 'lib-throwaway',
        name: 'lib-throwaway',
        kind: 'pi',
        harness: 'pi',
        machine: machine.id,
        machineLabel: machine.label,
        state: 'unknown',
        role: 'freed',
        depth: 0,
        provisional: true,
      },
    ],
    edges: [],
  };
  const scene: Scene = buildScene(snapshot);
  assert.deepEqual(
    scene.machines.map((entry) => entry.display),
    ['birch'],
    'the page counted a machine the fleet does not have',
  );
  const node = scene.nodes.find((entry) => entry.id === 'lib-throwaway');
  assert.equal(node, undefined, 'an agent whose machine no fleet reports has nowhere to sit, so it is not drawn');
  assert.deepEqual(scene.nodes.map((entry) => entry.id), [], 'and the page draws no node for it either');
});
