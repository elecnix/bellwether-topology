// A child that runs on another machine, seen from the machine that keeps its
// parent's record. The parent's row is memory: it names the child, it carries
// the last status the parent heard, and this machine's herdr can see neither the
// pane nor the session. The machine that runs the child is the only one that can
// say where it is and what it is doing.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeSnapshots } from '../src/topology/federated-source.ts';
import { buildSnapshot } from '../src/topology/snapshot.ts';
import type { LivePane, RawChild, RawParent, RawRegistry } from '../src/topology/source.ts';
import type { Agent, Machine, TopologySnapshot } from '../src/topology/types.ts';

const CHILD = '576a3dee4688bb49';
const SESSION = '01a22de4-650f-772e-a7a7-7b11ea85af76';

/** The row a parent on dogwood keeps for a child that left for birch. */
const frost: RawChild = {
  id: CHILD,
  name: 'mossy-otter-14',
  kind: 'pi',
  harness: 'pi',
  host: 'birch',
  paneId: 'w1M:p2',
  workspaceId: 'w1M',
  lastStatus: 'done',
  statusChangedAt: '2026-11-30T19:33:42.932Z',
  depth: 1,
};

/** A session record another machine wrote into this home, so this home knows birch by id. */
const fromBirch: RawParent = {
  id: 'pi-01a22033-afa9-7314-b7e2-a7d66b83082b',
  harness: 'pi',
  session: '01a22033-afa9-7314-b7e2-a7d66b83082b',
  host: 'birch',
  machineId: 'haw-machine-id',
  childId: 'c0ffee0000000002',
  agentName: 'another-birch-session',
  depth: 0,
  children: [],
  freed: [],
  updatedAt: '2026-11-30T19:00:00.000Z',
};

function parentRecord(children: RawChild[] = [frost]): RawParent {
  return {
    id: 'pi-9031ca79-f82c-70ce-b63f-e23bd809a598',
    harness: 'pi',
    session: '9031ca79-f82c-70ce-b63f-e23bd809a598',
    host: 'dogwood',
    machineId: 'vdb-machine-id',
    childId: 'd7b1e84e0a666655',
    agentName: 'lides-tuvafud-56b',
    paneId: 'w9:p1',
    depth: 0,
    children,
    freed: [],
    updatedAt: '2026-11-30T19:52:37.713Z',
  };
}

/** This machine's home: dogwood, whose herdr lists only its own panes. */
function registry(overrides: Partial<RawRegistry> = {}): RawRegistry {
  return {
    readAt: '2026-11-30T19:53:00.000Z',
    home: '/home/operator/.bellwether',
    machineId: 'vdb-machine-id',
    self: 'dogwood',
    parents: [parentRecord(), fromBirch],
    peerBooks: [],
    relayChildren: [],
    relayMemory: {},
    relayLinks: [],
    unreadable: [],
    ...overrides,
  };
}

const ownPanes: LivePane[] = [{ paneId: 'w9:p1', status: 'idle' }];

test('a row that names another machine is drawn there, not judged by this herdr', () => {
  const snapshot = buildSnapshot(registry({ livePanes: ownPanes }));
  const child = snapshot.agents.find((agent) => agent.id === CHILD);
  assert.ok(child, 'herdr here cannot see a pane on birch, so the row must not be dropped');
  assert.equal(child.machineLabel, 'birch', 'the record names the machine the child runs on');
  assert.equal(child.stale, undefined, 'nothing on this machine has looked at that child');
});

test('a record that names another machine is not history because this herdr cannot find its pane', () => {
  const elsewhere: RawParent = {
    // A record written before machines carried ids, kept in this home.
    id: 'pi-01a22de4-650f-772e-a7a7-7b11ea85af76',
    harness: 'pi',
    session: '01a22de4-650f-772e-a7a7-7b11ea85af76',
    host: 'birch',
    childId: CHILD,
    agentName: 'mossy-otter-14',
    paneId: 'w1M:p2',
    depth: 1,
    children: [],
    freed: [],
    updatedAt: '2026-11-30T19:52:23.822Z',
  };
  const snapshot = buildSnapshot(registry({ parents: [parentRecord([]), elsewhere], livePanes: ownPanes }));
  const agent = snapshot.agents.find((entry) => entry.id === CHILD);
  assert.ok(agent, 'the record is on the page');
  assert.equal(agent.stale, undefined, 'herdr here never looked at a pane on birch, so its silence is a gap, not a history flag');
});

test('a merged child takes its reading from the machine that runs it', () => {
  const dogwood = machine('machine:dogwood', 'dogwood', true);
  const birch = machine('machine:birch', 'birch');
  const birchHere = machine('machine:birch', 'birch', true);
  const local: TopologySnapshot = {
    schema: 1,
    at: '2026-11-30T19:53:00.000Z',
    source: { kind: 'registry', machineId: 'vdb', self: 'dogwood', relay: 'socket' },
    machines: [dogwood, birch],
    agents: [
      agent('parent-node', 'lides-tuvafud-56b', dogwood, { role: 'session', sessionId: '9031ca79-f82c-70ce-b63f-e23bd809a598' }),
      // What the parent's machine kept: the child's name and pane, and a status
      // it heard once. Its herdr could not see the pane, so it called it history.
      agent(CHILD, 'mossy-otter-14', birch, { role: 'child', state: 'unknown', stale: true, paneId: 'w1M:p2', parentId: 'parent-node' }),
    ],
    edges: [{ id: `parent:parent-node>${CHILD}`, kind: 'parent', from: 'parent-node', to: CHILD }],
  };
  const peer: TopologySnapshot = {
    schema: 1,
    at: '2026-11-30T19:53:01.000Z',
    source: { kind: 'registry', machineId: 'haw', self: 'birch', relay: 'socket' },
    machines: [birchHere],
    agents: [
      agent(CHILD, 'mossy-otter-14', birchHere, {
        state: 'working',
        status: 'working',
        paneId: 'w1M:p5',
        workspaceId: 'w1M',
        sessionId: SESSION,
      }),
    ],
    edges: [],
  };
  const merged = mergeSnapshots(local, [peer]);
  const child = merged.agents.find((entry) => entry.id === CHILD);
  assert.ok(child);
  assert.equal(child.machine, 'machine:birch');
  assert.equal(child.state, 'working', 'the machine that runs the child says what it is doing');
  assert.equal(child.status, 'working');
  assert.equal(child.paneId, 'w1M:p5', 'the pane that machine lists now, not the one the parent last heard');
  assert.equal(child.sessionId, SESSION, 'the row gains the session the machine reports');
  assert.equal(child.stale, undefined, 'a machine that can see the child is reporting it now');
  assert.equal(child.parentId, 'parent-node', 'the parent edge survives the row that lost its reading');
});

test('a child recorded by its parent is drawn where it runs, with that machine\'s state', () => {
  // This collector asked its own herdr and got no answer, so nothing here can
  // drop the row: it is kept as the parent wrote it.
  const local = buildSnapshot(registry({ livePanes: null }));
  const birchHere = machine('machine:birch', 'birch', true);
  const peer: TopologySnapshot = {
    schema: 1,
    at: '2026-11-30T19:53:01.000Z',
    source: { kind: 'registry', machineId: 'haw', self: 'birch', relay: 'socket' },
    machines: [birchHere],
    agents: [
      agent(CHILD, 'mossy-otter-14', birchHere, {
        state: 'working',
        status: 'working',
        paneId: 'w1M:p2',
        sessionId: SESSION,
      }),
    ],
    edges: [],
  };
  const merged = mergeSnapshots(local, [peer]);
  const parent = merged.agents.find((entry) => entry.id === 'd7b1e84e0a666655');
  assert.ok(parent, 'the parent session is on the page');
  const child = merged.agents.find((entry) => entry.id === CHILD);
  assert.ok(child, 'the child the parent records is on the page');
  assert.equal(child.machineLabel, 'birch', 'the child is on the machine its record names');
  assert.equal(child.state, 'working', 'the machine that runs it is saying so');
  assert.equal(child.stale, undefined);
  assert.equal(child.parentId, parent.id, 'and it is still the parent\'s child');
});

function machine(id: string, label: string, self = false): Machine {
  return { id, label, self, relay: { state: self ? 'local' : 'unknown' } };
}

function agent(id: string, name: string, on: Machine, extra: Partial<Agent> = {}): Agent {
  return {
    id,
    name,
    kind: 'pi',
    harness: 'pi',
    machine: on.id,
    machineLabel: on.label,
    state: 'unknown',
    role: 'session',
    depth: 0,
    ...extra,
  };
}
