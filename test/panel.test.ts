import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentPanel, barValue, machinePanel, machineState, readingAge, verdictOf } from '../src/web/panel.ts';
import type { SceneBar, SceneMachine } from '../src/web/scene.ts';
import type { Agent } from '../src/topology/types.ts';

const GIB = 1024 ** 3;

function bar(key: SceneBar['key'], label: string, value: number, capacity: number): SceneBar {
  const ratio = capacity > 0 ? value / capacity : 0;
  return { key, label, value, capacity, ratio, percent: ratio * 100, tone: ratio > 0.85 ? 'red' : ratio >= 0.6 ? 'amber' : 'green', at: '2026-03-01T12:00:00.000Z' };
}

function machine(bars: SceneBar[], overrides: Partial<SceneMachine> = {}): SceneMachine {
  return { id: 'machine:atlas', label: 'atlas', display: 'atlas', self: true, relayState: 'local', x: 0, y: 0, width: 240, height: 160, agentCount: 7, bars, ...overrides };
}

function agent(overrides: Partial<Agent> = {}): Agent {
  return {
    id: 'agent:rusty',
    name: 'rusty-hawk-93',
    kind: 'claude',
    harness: 'claude-code',
    machine: 'machine:atlas',
    machineLabel: 'atlas',
    state: 'working',
    role: 'child',
    depth: 1,
    ...overrides,
  };
}

const readings = [
  bar('load1', 'load 1 min', 14.2, 8),
  bar('load5', 'load 5 min', 9.6, 8),
  bar('load15', 'load 15 min', 6.1, 8),
  bar('mem', 'memory', 28 * GIB, 32 * GIB),
  bar('swap', 'swap', 0.4 * GIB, 8 * GIB),
  bar('io', 'I/O stall', 3.2, 100),
];

test('the verdict comes from the worst reading, on the bands the bars colour by', () => {
  assert.deepEqual(verdictOf(0.2), { word: 'comfortable', tone: 'green' });
  assert.deepEqual(verdictOf(0.6), { word: 'busy', tone: 'amber' });
  assert.deepEqual(verdictOf(0.86), { word: 'heavy', tone: 'red' });
  assert.equal(machinePanel(machine(readings), 0).verdict.word, 'heavy', '14.2 on 8 cores is the worst share');
  assert.equal(machinePanel(machine([bar('load1', 'load 1 min', 1, 8), bar('load5', 'load 5 min', 5.2, 8)]), 0).verdict.word, 'busy');
  assert.equal(machinePanel(machine([bar('load1', 'load 1 min', 1, 8), bar('load5', 'load 5 min', 2, 8)]), 0).verdict.word, 'comfortable');
});

test('every reading the machine reports gets a row, with its value, its capacity and its share', () => {
  const panel = machinePanel(machine(readings), 0);
  assert.equal(panel.title, 'atlas');
  assert.deepEqual(panel.rows.map((row) => row.label), ['load 1 min', 'load 5 min', 'load 15 min', 'memory', 'swap', 'I/O stall']);
  assert.deepEqual(panel.rows[0], { label: 'load 1 min', value: '14.20', capacity: '8 cores', percent: 178 });
  assert.deepEqual(panel.rows[3], { label: 'memory', value: '28.0 GiB', capacity: '32.0 GiB', percent: 88 });
  assert.deepEqual(panel.rows[4], { label: 'swap', value: '0.4 GiB', capacity: '8.0 GiB', percent: 5 });
  assert.deepEqual(panel.rows[5], { label: 'I/O stall', value: '3.2%', capacity: '100%', percent: 3 });
});

test('a machine that reports one metric gets one row, and the last line gives the age', () => {
  const panel = machinePanel(machine([bar('load1', 'load 1 min', 3, 4)]), 0);
  assert.equal(panel.rows.length, 1);
  assert.equal(panel.verdict.word, 'busy', 'three of four cores is busy');
  assert.equal(panel.age, 'just now');
  assert.equal(machinePanel(machine(readings), 41_000).age, '41 s old');
  assert.equal(machinePanel(machine(readings), 90_000).age, '2 min old');
  assert.equal(machinePanel(machine(readings), 3_600_000 * 27).age, '27 h old');
  assert.equal(machinePanel(machine(readings), undefined).age, 'age unknown');
});

test('the panel reads each metric in the units a person uses for it', () => {
  assert.deepEqual(barValue(bar('load1', 'load 1 min', 1.234, 8)), { value: '1.23', capacity: '8 cores' });
  assert.deepEqual(barValue(bar('mem', 'memory', 2 * GIB, 16 * GIB)), { value: '2.0 GiB', capacity: '16.0 GiB' });
  assert.deepEqual(barValue(bar('io', 'I/O stall', 0, 100)), { value: '0.0%', capacity: '100%' });
  assert.equal(readingAge(0), 'just now');
  assert.equal(readingAge(Number.POSITIVE_INFINITY), 'age unknown');
});

test('the machine panel gives the machine its own state word next to its size', () => {
  assert.equal(machinePanel(machine(readings), 0).state, 'this machine · 7 agents');
  assert.equal(machinePanel(machine(readings, { self: false, relayState: 'connected' }), 0).state, 'connected · 7 agents');
  assert.equal(machinePanel(machine(readings, { self: false, relayState: 'reconnecting' }), 0).state, 'reconnecting · 7 agents');
  assert.equal(machinePanel(machine(readings, { self: false, relayState: 'unknown' }), 0).state, 'no link · 7 agents');
  assert.equal(machinePanel(machine(readings, { self: false, relayState: 'connected', stale: true }), 0).state, 'stale · 7 agents');
  assert.equal(machinePanel(machine(readings, { self: false, relayState: 'connected', agentCount: 1 }), 0).state, 'connected · 1 agent');
  assert.equal(machineState(machine([])), 'this machine');
});

test('an agent\'s hover gives its record in short rows, never a paragraph', () => {
  const shown = agentPanel(agent({ paneId: 'w3:p2' }), { machine: 'birch', parentName: 'orchestrator', children: 2, peers: [] });
  assert.equal(shown.title, 'rusty-hawk-93');
  assert.equal(shown.state, 'working');
  assert.equal(shown.stateClass, 'state working');
  assert.deepEqual(shown.rows.map((row) => row.label), ['kind', 'id', 'role', 'machine', 'parent', 'children', 'pane']);
  assert.deepEqual(shown.rows[0], { label: 'kind', value: 'claude' });
  assert.deepEqual(shown.rows[1], { label: 'id', value: 'agent:rusty', mono: true }, 'the record names the id a click copies, beside the pane it is not');
  assert.deepEqual(shown.rows[4], { label: 'parent', value: 'orchestrator' });
  assert.deepEqual(shown.rows[6], { label: 'pane', value: 'w3:p2', mono: true });
  for (const row of shown.rows) assert.ok(row.value.length <= 24, `${row.label} stays a few words`);
});

test('a stale agent with no parent and no children says so in the same handful of rows', () => {
  const shown = agentPanel(agent({ state: 'unknown', stale: true, role: 'freed', freedAt: '2026-03-01T12:00:00.000Z' }), { machine: 'birch', children: 0, peers: [] });
  assert.equal(shown.state, 'unknown · stale');
  assert.deepEqual(shown.rows.map((row) => row.label), ['kind', 'id', 'role', 'machine', 'parent']);
  assert.equal(shown.rows[4]!.value, 'none');
  const outside = agentPanel(agent({ parentUnresolved: 'agent:elsewhere' }), { machine: 'birch', children: 0, peers: ['quiet-heron-12'] });
  assert.equal(outside.rows[4]!.value, 'outside this registry');
  assert.deepEqual(outside.rows[5], { label: 'peers', value: 'quiet-heron-12' });
});

test('an agent two machines name says the other one beside the machine it is drawn on', () => {
  const shown = agentPanel(agent({ machineClaims: ['Laptop', 'alder'] }), { machine: 'birch', children: 0, peers: [] });
  assert.deepEqual(shown.rows.map((row) => row.label), ['kind', 'id', 'role', 'machine', 'also named on', 'parent']);
  assert.deepEqual(shown.rows[4], { label: 'also named on', value: 'Laptop, alder' });
  const agreed = agentPanel(agent(), { machine: 'birch', children: 0, peers: [] });
  assert.deepEqual(agreed.rows.map((row) => row.label), ['kind', 'id', 'role', 'machine', 'parent'], 'one machine, no row about a claim');
});
