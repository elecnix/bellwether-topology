import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildSnapshot } from '../src/topology/snapshot.ts';
import { applyDeltas } from '../src/topology/apply.ts';
import { describeDeltas, diffSnapshots } from '../src/topology/delta.ts';
import { readCase, readRaw } from './helpers.ts';

async function baseline() {
  return buildSnapshot(await readRaw());
}

test('an unchanged fleet produces no update at all', async () => {
  const snapshot = await baseline();
  assert.deepEqual(diffSnapshots(snapshot, buildSnapshot(await readRaw())), []);
});

test('a child appears as a child of its session, with a parent edge', async () => {
  const before = await baseline();
  const after = buildSnapshot((await readCase('child-added')).raw);
  const deltas = diffSnapshots(before, after);

  const added = deltas.filter((delta) => delta.kind === 'agent-added');
  assert.equal(added.length, 1, 'exactly one agent appeared');
  const agent = added[0]?.kind === 'agent-added' ? added[0].agent : undefined;
  assert.ok(agent);
  assert.equal(agent.name, 'delta-probe');
  assert.equal(agent.role, 'child');
  assert.equal(agent.state, 'working');
  const parent = after.agents.find((entry) => entry.id === agent.parentId);
  assert.equal(parent?.name, 'pi 9031ca79');

  const edge = deltas.find((delta) => delta.kind === 'edge-added' && delta.edge.kind === 'parent');
  assert.ok(edge, 'the parent-child edge is part of the update');
  assert.deepEqual(
    deltas.map((delta) => delta.kind).sort(),
    ['agent-added', 'agent-changed', 'edge-added'],
    'the session child count also moved, and nothing else',
  );

  const events = describeDeltas(deltas, before, after);
  assert.ok(events.some((line) => line.includes('delta-probe') && line.includes('child of')), events.join('\n'));
  assert.deepEqual(applyDeltas(before, { at: after.at, deltas }), after);
});

test('a child freed by its parent becomes a peer, and the parent edge goes', async () => {
  // The recording holds a real freeing: `pre-free` is the fleet with that child
  // back in the tree, so this diff is that event and not an invented one.
  const before = buildSnapshot((await readCase('pre-free')).raw);
  const after = await baseline();
  const freedId = '6ad3281a05dade39';
  assert.equal(before.agents.find((agent) => agent.id === freedId)?.role, 'child');
  assert.equal(after.agents.find((agent) => agent.id === freedId)?.role, 'freed');

  const deltas = diffSnapshots(before, after);
  const changed = deltas.find((delta) => delta.kind === 'agent-changed' && delta.agent.id === freedId);
  assert.ok(changed && changed.kind === 'agent-changed');
  assert.ok(changed.changes.some((change) => change.field === 'role' && change.from === 'child' && change.to === 'freed'));

  const removed = deltas.find((delta) => delta.kind === 'edge-removed' && delta.edge.to === freedId);
  assert.ok(removed && removed.kind === 'edge-removed' && removed.edge.kind === 'parent');
  const added = deltas.find((delta) => delta.kind === 'edge-added' && delta.edge.kind === 'peer');
  assert.ok(added && added.kind === 'edge-added');
  assert.ok([added.edge.from, added.edge.to].includes(freedId));

  const events = describeDeltas(deltas, before, after);
  assert.ok(events.some((line) => line.includes('relay') && line.includes('was freed by')), events.join('\n'));
  assert.ok(events.some((line) => line.includes('are now peers')), events.join('\n'));
  assert.deepEqual(applyDeltas(before, { at: after.at, deltas }), after);
});

test('a machine losing its relay is a delta that names the machine and the error', async () => {
  const before = await baseline();
  const after = buildSnapshot((await readCase('relay-lost')).raw);
  const deltas = diffSnapshots(before, after);

  assert.deepEqual(deltas.map((delta) => delta.kind), ['machine-changed']);
  const machine = deltas[0];
  assert.ok(machine && machine.kind === 'machine-changed');
  assert.equal(machine.machine.label, 'birch');
  const state = machine.changes.find((change) => change.field === 'relay.state');
  assert.deepEqual(state, { field: 'relay.state', from: 'connected', to: 'reconnecting' });
  assert.equal(machine.machine.relay.lastError, 'ssh birch: connect to host birch port 22: Connection timed out');

  const events = describeDeltas(deltas, before, after);
  assert.ok(events.some((line) => line.includes('relay to birch is down') && line.includes('Connection timed out')), events.join('\n'));
  assert.deepEqual(applyDeltas(before, { at: after.at, deltas }), after);
});

test('an agent moving machine keeps its id and changes its box', async () => {
  const before = await baseline();
  const after = buildSnapshot((await readCase('moved')).raw);
  const deltas = diffSnapshots(before, after);

  const changed = deltas.filter((delta) => delta.kind === 'agent-changed');
  assert.equal(changed.length, 1, `one agent moved, not ${changed.length}`);
  const delta = changed[0];
  assert.ok(delta && delta.kind === 'agent-changed');
  const id = delta.agent.id;
  assert.equal(before.agents.find((agent) => agent.id === id)?.machineLabel, 'birch');
  assert.equal(delta.agent.machineLabel, 'alder');
  const moved = delta.changes.find((change) => change.field === 'machineLabel');
  assert.deepEqual(moved, { field: 'machineLabel', from: 'birch', to: 'alder' });
  assert.ok(delta.changes.some((change) => change.field === 'paneId'));

  const events = describeDeltas(deltas, before, after);
  assert.ok(events.some((line) => line.includes('moved from birch to alder')), events.join('\n'));
  assert.deepEqual(applyDeltas(before, { at: after.at, deltas }), after);
});

test('every case is one delta away from the fleet it came from', async () => {
  const base = await baseline();
  for (const name of ['child-added', 'relay-lost', 'moved']) {
    const next = buildSnapshot((await readCase(name)).raw);
    const deltas = diffSnapshots(base, next);
    assert.ok(deltas.length > 0, `${name} should change something`);
    assert.deepEqual(applyDeltas(base, { at: next.at, deltas }), next, `${name} does not round-trip`);
    const back = diffSnapshots(next, base);
    assert.deepEqual(applyDeltas(next, { at: base.at, deltas: back }), base, `${name} cannot be undone`);
  }
});

test('a pane that moves to another herdr session, and a machine whose sessions answer, are updates', async () => {
  const before = await baseline();
  const after = structuredClone(before);
  const self = after.machines.find((machine) => machine.self);
  assert.ok(self);
  self.herdrSessions = [
    { name: 'default', panes: 2 },
    { name: 'hosttest', panes: 9 },
  ];
  const agent = after.agents[0];
  assert.ok(agent);
  agent.herdrSession = 'default';

  const deltas = diffSnapshots(before, after);
  const machineDelta = deltas.find((delta) => delta.kind === 'machine-changed' && delta.machine.id === self.id);
  assert.ok(machineDelta && machineDelta.kind === 'machine-changed');
  assert.deepEqual(
    machineDelta.changes.find((change) => change.field === 'herdrSessions'),
    { field: 'herdrSessions', from: '', to: 'default:2,hosttest:9' },
  );
  const agentDelta = deltas.find((delta) => delta.kind === 'agent-changed' && delta.agent.id === agent.id);
  assert.ok(agentDelta && agentDelta.kind === 'agent-changed');
  assert.deepEqual(agentDelta.changes.find((change) => change.field === 'herdrSession'), {
    field: 'herdrSession',
    from: null,
    to: 'default',
  });
  assert.deepEqual(applyDeltas(before, { at: after.at, deltas }), after);
});

test('a machine that starts naming an agent somewhere else is an update, and the ticker says both places', async () => {
  const before = await baseline();
  const after = structuredClone(before);
  const agent = after.agents[0];
  assert.ok(agent);
  agent.machineClaims = ['Laptop', 'alder'];

  const deltas = diffSnapshots(before, after);
  const delta = deltas.find((entry) => entry.kind === 'agent-changed' && entry.agent.id === agent.id);
  assert.ok(delta && delta.kind === 'agent-changed');
  assert.deepEqual(delta.changes.find((change) => change.field === 'machineClaims'), {
    field: 'machineClaims',
    from: '',
    to: 'Laptop, alder',
  });
  const lines = describeDeltas(deltas, before, after);
  assert.ok(
    lines.some((line) => line.includes(agent.name) && line.includes('Laptop, alder')),
    lines.join('\n'),
  );

  const agreed = structuredClone(after);
  const settled = agreed.agents[0];
  assert.ok(settled);
  delete settled.machineClaims;
  assert.ok(describeDeltas(diffSnapshots(after, agreed), after, agreed).some((line) => line.includes(`the fleet agrees where ${agent.name} is`)));
});
