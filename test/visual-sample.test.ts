import test from 'node:test';
import assert from 'node:assert/strict';
import { SAMPLE_AT, SAMPLE_STALE_AT, sampleJson, sampleSnapshot } from '../tools/visual/sample.ts';

test('the visual sample is byte for byte the same from one run to the next', () => {
  assert.equal(sampleJson(), sampleJson());
  assert.equal(sampleJson(), sampleJson(SAMPLE_AT));
});

test('the visual sample holds every state the page draws', () => {
  const snapshot = sampleSnapshot();
  const states = new Set(snapshot.agents.map((agent) => agent.state));
  for (const state of ['working', 'idle', 'blocked'] as const) assert.ok(states.has(state), `the sample has no ${state} agent`);
  assert.ok(snapshot.agents.some((agent) => agent.role === 'freed'), 'the sample has no freed agent');
  assert.ok(snapshot.machines.some((machine) => machine.stale === true), 'the sample has no stale machine');
  assert.ok(snapshot.machines.some((machine) => machine.metrics === undefined), 'the sample has no machine without a reading');
  assert.ok(snapshot.machines.some((machine) => !snapshot.agents.some((agent) => agent.machine === machine.id)), 'the sample has no empty machine');
  assert.ok(snapshot.agents.some((agent) => agent.stale === true), 'the sample has no stale agent');

  const byId = new Map(snapshot.agents.map((agent) => [agent.id, agent]));
  const deep = snapshot.agents.find((agent) => agent.depth === 3);
  assert.ok(deep, 'the sample has no child three levels down');
  let walk: typeof deep | undefined = deep;
  let levels = 0;
  while (walk?.parentId) {
    walk = byId.get(walk.parentId);
    assert.ok(walk, 'a parent edge points at an agent the sample does not hold');
    levels += 1;
  }
  assert.equal(levels, 3, 'the deepest child is three parent edges below its root');
});

test('the sample dates every reading, so no screenshot depends on the clock', () => {
  const snapshot = sampleSnapshot();
  assert.equal(snapshot.at, SAMPLE_AT);
  for (const machine of snapshot.machines) {
    if (!machine.metrics) continue;
    assert.ok([SAMPLE_AT, SAMPLE_STALE_AT].includes(machine.metrics.at), `${machine.label} carries a reading with an unpinned age`);
  }
});
