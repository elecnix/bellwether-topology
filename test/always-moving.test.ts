// The fleet is always subject to physics. A first layout, a drag and a data
// update all leave the simulation running at a steady temperature above zero,
// and the nodes still move minutes later: there is no settle that ends in a
// still picture. The operator watches a kiosk for hours, so a check at two and
// five minutes is the shortest one that tells a slow freeze from a live layout.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { liveScene, syncScene } from '../src/web/scene.ts';
import type { Scene } from '../src/web/scene.ts';
import type { Layout } from '../src/web/layout.ts';
import { recordedSnapshot } from './helpers.ts';

/** The steady cadence the page ticks at once the first layout is done. */
const TICKS_PER_SECOND = 20;
/** The least any node must travel in a three-second window for a reader to see the fleet move. */
const VISIBLE_UNITS = 6;
/** The most any node may travel in one second at the steady temperature, so a label stays readable. */
const CALM_UNITS_PER_SECOND = 12;

function run(layout: Layout, scene: Scene, seconds: number): void {
  for (let index = 0; index < seconds * TICKS_PER_SECOND; index += 1) {
    layout.tick();
    layout.apply();
    syncScene(scene);
  }
}

function places(scene: Scene): Map<string, { x: number; y: number }> {
  return new Map(scene.nodes.map((node) => [node.id, { x: node.x, y: node.y }]));
}

/** How far the node that moved most travelled from `before`. */
function furthest(scene: Scene, before: Map<string, { x: number; y: number }>): number {
  let most = 0;
  for (const node of scene.nodes) {
    const was = before.get(node.id);
    if (was) most = Math.max(most, Math.hypot(node.x - was.x, node.y - was.y));
  }
  return most;
}

/** Runs ten seconds and says how far the fleet moved, its quickest second, and its quickest three seconds. */
function window(layout: Layout, scene: Scene): { moved: number; fastest: number; visible: number } {
  const start = places(scene);
  const trail: number[] = [];
  let fastest = 0;
  let visible = 0;
  for (let second = 0; second < 10; second += 1) {
    const before = places(scene);
    run(layout, scene, 1);
    const step = furthest(scene, before);
    fastest = Math.max(fastest, step);
    trail.push(step);
    if (second >= 2) visible = Math.max(visible, Math.max(trail[second - 2] ?? 0, step) + step);
  }
  return { moved: furthest(scene, start), fastest, visible };
}

function assertAlive(layout: Layout, scene: Scene, when: string): void {
  assert.ok(layout.alpha > 0, `alpha is ${layout.alpha} ${when}, so the simulation has stopped`);
  assert.ok(layout.alphaTarget > 0, `the alpha target is ${layout.alphaTarget} ${when}, so the simulation cools to a stop`);
  const { moved, fastest, visible } = window(layout, scene);
  console.log(
    `${when}: the fleet moved ${moved.toFixed(2)} units in ten seconds, at most ${fastest.toFixed(2)} in one, ${visible.toFixed(2)} in three`,
  );
  assert.ok(moved >= VISIBLE_UNITS, `${when} no node moved ${VISIBLE_UNITS} units in ten seconds (the most was ${moved.toFixed(3)}), so the layout settled`);
  assert.ok(visible >= VISIBLE_UNITS, `${when} no node moved ${VISIBLE_UNITS} units in three seconds (the most was ${visible.toFixed(3)}), so the motion is too slow to see`);
  assert.ok(fastest <= CALM_UNITS_PER_SECOND, `${when} a node moved ${fastest.toFixed(2)} units in one second, too fast to read`);
}

/** Ticks a fresh page through its first layout the way the frame loop does, one tick at a time. */
function load(scene: Scene, layout: Layout): void {
  while (layout.hot) {
    layout.tick();
    layout.apply();
  }
  layout.pack();
  layout.apply();
  syncScene(scene);
}

test('the fleet still moves two and five minutes after the first layout', async () => {
  const { scene, layout } = liveScene(await recordedSnapshot());
  load(scene, layout);
  run(layout, scene, 110);
  assertAlive(layout, scene, 'two minutes after load');
  run(layout, scene, 170);
  assertAlive(layout, scene, 'five minutes after load');
});

test('the fleet still moves two and five minutes after a drag', async () => {
  const { scene, layout } = liveScene(await recordedSnapshot());
  load(scene, layout);
  const node = scene.nodes[0];
  assert.ok(node);
  layout.pin(node.id, { x: node.x + 40, y: node.y + 30 });
  run(layout, scene, 1);
  layout.release();
  assert.ok(layout.alphaTarget > 0, 'a release sets the alpha target to zero, so the fleet cools to a stop');
  run(layout, scene, 110);
  assertAlive(layout, scene, 'two minutes after a drag');
  run(layout, scene, 170);
  assertAlive(layout, scene, 'five minutes after a drag');
});

test('a data update keeps every place and keeps the fleet moving', async () => {
  const snapshot = await recordedSnapshot();
  const first = liveScene(snapshot);
  load(first.scene, first.layout);
  run(first.layout, first.scene, 30);
  const before = places(first.scene);
  const changed = structuredClone(snapshot);
  const agent = changed.agents[0];
  assert.ok(agent);
  agent.name = `${agent.name} renamed`;
  const { scene, layout } = liveScene(changed, first.scene, Date.now(), first.layout.carry());
  assert.equal(furthest(scene, before), 0, 'the update moved a node at the moment it applied');
  assert.ok(layout.alpha > 0, `the update rebuilt the layout at alpha ${layout.alpha}, so it starts stopped`);
  run(layout, scene, 120);
  assertAlive(layout, scene, 'two minutes after an update');
  run(layout, scene, 180);
  assertAlive(layout, scene, 'five minutes after an update');
});
