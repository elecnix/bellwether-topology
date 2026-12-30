// The frame policy, held to the promise the kiosk depends on: a steady page
// never hands itself to a still state, and a paint becomes due from the drift
// the wander piles up, not from one tick's tiny step.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cadenceFor, driftSince, paintedPlaces } from '../src/web/cadence.ts';
import { STEADY_FRAME_MS, STEADY_PAINT_UNITS, liveScene, syncScene } from '../src/web/scene.ts';
import { recordedSnapshot } from './helpers.ts';

test('a steady page asks for a frame, and only reduced motion holds still', () => {
  assert.equal(cadenceFor({ hot: true, reducedMotion: false }), 'frame', 'a running settle left the animation frame');
  assert.equal(cadenceFor({ hot: false, reducedMotion: false }), 'steady', 'a steady page stopped asking for frames');
  assert.equal(cadenceFor({ hot: false, reducedMotion: true }), 'still', 'a reduced-motion client past its settle should hold');
  assert.equal(cadenceFor({ hot: true, reducedMotion: true }), 'frame', 'a reduced-motion settle never finished');
});

test('the steady drift makes a repaint due within a second of ticks', async () => {
  const { scene, layout } = liveScene(await recordedSnapshot());
  while (layout.hot) {
    layout.tick();
    layout.apply();
  }
  layout.pack();
  layout.apply();
  syncScene(scene);
  const painted = paintedPlaces(scene.nodes);
  const ticksPerSecond = Math.round(1000 / STEADY_FRAME_MS);
  let firstDueAt = 0;
  for (let second = 1; second <= 5 && firstDueAt === 0; second += 1) {
    for (let tick = 0; tick < ticksPerSecond; tick += 1) {
      layout.tick();
      layout.apply();
      syncScene(scene);
      if (driftSince(scene.nodes, painted) >= STEADY_PAINT_UNITS) {
        firstDueAt = second;
        break;
      }
    }
  }
  console.log(`a steady paint came due in the ${firstDueAt} s of ticks after the last paint`);
  assert.ok(firstDueAt > 0, `the drift never reached the ${STEADY_PAINT_UNITS}-unit paint threshold in five seconds`);
  assert.ok(firstDueAt <= 1, `the first steady paint came due only after ${firstDueAt} s, so a reader waits that long for a frame`);
});
