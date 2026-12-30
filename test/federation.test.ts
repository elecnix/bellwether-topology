import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from '../src/server.ts';
import { FederatedSource, mergeSnapshots } from '../src/topology/federated-source.ts';
import { buildSnapshot } from '../src/topology/snapshot.ts';
import type { LivePanes, SnapshotSource } from '../src/topology/source.ts';
import type { Agent, Machine, TopologySnapshot } from '../src/topology/types.ts';
import { readSnapshotCase } from './helpers.ts';

function machine(id: string, label: string, self = false): Machine {
  return { id, label, self, relay: { state: self ? 'local' : 'unknown' } };
}

function agent(id: string, name: string, machineEntry: Machine, extra: Partial<Agent> = {}): Agent {
  return {
    id,
    name,
    kind: 'pi',
    harness: 'pi',
    machine: machineEntry.id,
    machineLabel: machineEntry.label,
    state: 'unknown',
    role: 'session',
    depth: 0,
    ...extra,
  };
}

function localFleet(): TopologySnapshot {
  const birch = machine('machine:birch', 'birch', true);
  return {
    schema: 1,
    at: '2026-11-30T03:40:00.000Z',
    source: { kind: 'registry', machineId: '96f67f5d-3e4c-4ce7-b9b6-b2e1b2760fb8', self: 'birch', relay: 'socket' },
    machines: [birch],
    agents: [agent('c0ffee0000000001', 'local-child', birch, { role: 'child', parentUnresolved: 'pi-9031ca79-f82c-70ce-b63f-e23bd809a598' })],
    edges: [],
  };
}

function staticSource(name: string, snapshot: TopologySnapshot, panes?: LivePanes | null): SnapshotSource {
  return {
    name,
    async readSnapshot() {
      return structuredClone(snapshot);
    },
    ...(panes === undefined ? {} : { panes: async () => panes }),
  };
}

test('a peer record that claims this machine with a pane herdr has closed is not drawn, and a freeing keeps its place', async () => {
  const birch = machine('machine:birch', 'birch');
  const elsewhere = machine('machine:dogwood', 'dogwood');
  const peer: TopologySnapshot = {
    schema: 1,
    at: '2026-11-30T03:40:01.000Z',
    source: { kind: 'registry', machineId: 'b', self: 'dogwood', relay: 'socket' },
    machines: [birch, elsewhere],
    agents: [
      agent('freed0000000001', 'lib-throwaway', birch, { role: 'freed', paneId: 'w2E:p1', freedAt: '2026-11-29T20:00:00.000Z' }),
      agent('live0000000001', 'pi 01a22a6e', birch, { paneId: 'w2Y:p1', state: 'working' }),
      agent('closed0000000001', 'pi closed', birch, { paneId: 'w9:p9', state: 'working' }),
      agent('other0000000001', 'elsewhere', elsewhere, { paneId: 'w9:p9' }),
    ],
    edges: [
      { id: 'peer:closed0000000001|other0000000001', kind: 'peer', from: 'closed0000000001', to: 'other0000000001' },
      { id: 'peer:freed0000000001|other0000000001', kind: 'peer', from: 'freed0000000001', to: 'other0000000001' },
    ],
  };
  const peerServer = createServer({ source: staticSource('peer', peer), port: 0 });
  const { port } = await peerServer.listen();
  const source = new FederatedSource(staticSource('local', localFleet(), { panes: [{ paneId: 'w2Y:p1', status: 'working' }], sessions: [] }), [`http://127.0.0.1:${port}`], {
    timeoutMs: 1000,
  });
  try {
    const snapshot = await source.readSnapshot();
    const byName = new Map(snapshot.agents.map((entry) => [entry.name, entry]));
    assert.ok(byName.has('pi 01a22a6e'), 'a pane herdr lists keeps its agent');
    assert.ok(!byName.has('pi closed'), 'a live record that names a pane herdr does not list is not drawn here');
    assert.ok(byName.has('elsewhere'), 'another machine is not checked here');
    // The freeing is what says the peer stopped, and the pane it named closed
    // with it: the record still knows where it ran, so the node keeps its place.
    assert.equal(byName.get('lib-throwaway')?.machine, 'machine:birch', 'a closed pane does not erase where an agent ran');
    assert.equal(byName.get('lib-throwaway')?.stale, true, 'and nothing that can see it vouches for it, so it is history');
    assert.ok(
      snapshot.edges.some((edge) => edge.id === 'peer:freed0000000001|other0000000001'),
      'a freeing keeps the edge to an agent that is still drawn',
    );
    assert.ok(
      !snapshot.edges.some((edge) => edge.id === 'peer:closed0000000001|other0000000001'),
      'the edge that hung on a live record herdr cannot see goes with it',
    );
  } finally {
    await peerServer.close();
  }
});

test('a peer snapshot brings in a machine two relay hops away, with its agents', async () => {
  const local = localFleet();
  const peer = await readSnapshotCase('peer-session');
  const merged = mergeSnapshots(local, [peer]);

  const mac = merged.machines.find((entry) => entry.target === 'mac');
  assert.ok(mac, 'the Mac the peer reaches through its relay is a machine on the page');
  assert.equal(mac.label, 'Laptop');
  assert.ok(merged.agents.some((entry) => entry.name === 'zitaf-puga' && entry.machine === mac.id), 'zitaf-puga is on the Mac');
  assert.ok(merged.agents.some((entry) => entry.name === 'manev-lori-kodozokoz' && entry.machine === mac.id));
  assert.ok(merged.machines.some((entry) => entry.label === 'birch'), 'the local machine is still there');
});

test('a peer book whose other end is a session leaves an edge in the merged snapshot', async () => {
  const peer = await readSnapshotCase('peer-session');
  const merged = mergeSnapshots(localFleet(), [peer]);
  const firstMate = merged.agents.find((entry) => entry.id === '940f6a69d3cbe479');
  const chief = merged.agents.find((entry) => entry.id === 'd7b1e84e0a666655');
  assert.ok(firstMate);
  assert.ok(chief);
  const edge = merged.edges.find(
    (entry) => entry.kind === 'peer' && [entry.from, entry.to].includes(firstMate.id) && [entry.from, entry.to].includes(chief.id),
  );
  assert.ok(edge, 'the freeing that made them peers is drawn');
  assert.equal(edge.relation, 'former-parent');
});

test('merging is stable and does not duplicate an id or a machine', async () => {
  const local = localFleet();
  const peer = await readSnapshotCase('peer-session');
  const first = mergeSnapshots(local, [peer]);
  const second = mergeSnapshots(local, [peer]);
  assert.deepEqual(first, second);

  const agentIds = first.agents.map((entry) => entry.id);
  const machineIds = first.machines.map((entry) => entry.id);
  assert.equal(new Set(agentIds).size, agentIds.length, 'one agent per id');
  assert.equal(new Set(machineIds).size, machineIds.length, 'one machine per id');
  for (const edge of first.edges) {
    assert.ok(agentIds.includes(edge.from), `${edge.id} starts at a missing agent`);
    assert.ok(agentIds.includes(edge.to), `${edge.id} ends at a missing agent`);
  }
});

test('the local spelling of a machine wins over a peer spelling', () => {
  const localMachine = machine('machine:dogwood', 'Dogwood', true);
  const peerMachine = machine('machine:dogwood', 'dogwood');
  const local: TopologySnapshot = {
    schema: 1,
    at: '2026-11-30T03:40:00.000Z',
    source: { kind: 'registry', machineId: 'a', self: 'Dogwood', relay: 'socket' },
    machines: [localMachine],
    agents: [agent('a1', 'chief', localMachine)],
    edges: [],
  };
  const peer: TopologySnapshot = {
    schema: 1,
    at: '2026-11-30T03:40:01.000Z',
    source: { kind: 'registry', machineId: 'b', self: 'dogwood', relay: 'socket' },
    machines: [peerMachine],
    agents: [agent('a1', 'chief', peerMachine)],
    edges: [],
  };
  const merged = mergeSnapshots(local, [peer]);
  assert.equal(merged.machines.length, 1);
  assert.equal(merged.machines[0]?.label, 'Dogwood');
});

test('an edge only one side reports still appears', () => {
  const left = machine('machine:left', 'left', true);
  const right = machine('machine:right', 'right');
  const local: TopologySnapshot = {
    schema: 1,
    at: '2026-11-30T03:40:00.000Z',
    source: { kind: 'registry', machineId: 'a', self: 'left', relay: 'socket' },
    machines: [left],
    agents: [agent('a1', 'alpha', left)],
    edges: [],
  };
  const peer: TopologySnapshot = {
    schema: 1,
    at: '2026-11-30T03:40:01.000Z',
    source: { kind: 'registry', machineId: 'b', self: 'right', relay: 'socket' },
    machines: [right, left],
    agents: [agent('a1', 'alpha', left), agent('b1', 'beta', right)],
    edges: [{ id: 'parent:a1>b1', kind: 'parent', from: 'a1', to: 'b1' }],
  };
  const merged = mergeSnapshots(local, [peer]);
  assert.ok(merged.edges.some((edge) => edge.id === 'parent:a1>b1'));
  assert.equal(merged.machines.length, 2);
});

test('a federated source fetches a peer over HTTP and caches it when the peer goes away', async () => {
  const peerSnapshot = await readSnapshotCase('peer-session');
  const peerServer = createServer({ source: staticSource('fixture', peerSnapshot), port: 0 });
  const { port } = await peerServer.listen();
  const source = new FederatedSource(staticSource('local', localFleet()), [`http://127.0.0.1:${port}`], { timeoutMs: 1000 });
  try {
    const first = await source.readSnapshot();
    assert.ok(first.machines.some((entry) => entry.target === 'mac'), 'the Mac arrived over HTTP');
    assert.ok(first.agents.some((entry) => entry.name === 'zitaf-puga'));

    await peerServer.close();
    const second = await source.readSnapshot();
    assert.ok(second.machines.some((entry) => entry.target === 'mac'), 'a lost peer keeps its last good picture');
    assert.ok(second.source.peers?.some((entry) => entry.ok === false), 'the loss is visible in the source health');
  } finally {
    await peerServer.close();
  }
});

test('a peer that never answers leaves the local fleet and reports the error', async () => {
  const source = new FederatedSource(staticSource('local', localFleet()), ['http://127.0.0.1:1'], { timeoutMs: 200 });
  const snapshot = await source.readSnapshot();
  assert.equal(snapshot.machines.length, 1);
  assert.equal(snapshot.machines[0]?.label, 'birch');
  assert.ok(snapshot.source.peers?.some((entry) => entry.ok === false && entry.error));
});

test('a peer that knows the relay state is not masked by a local unknown', () => {
  const localMachine = machine('machine:alder', 'alder');
  const peerMachine = { ...machine('machine:alder', 'alder'), relay: { state: 'connected' as const, since: '2026-11-29T22:20:40.370Z' } };
  const local: TopologySnapshot = {
    schema: 1,
    at: '2026-11-30T03:40:00.000Z',
    source: { kind: 'registry', machineId: 'a', self: 'birch', relay: 'socket' },
    machines: [localMachine],
    agents: [agent('a1', 'child', localMachine)],
    edges: [],
  };
  const peer: TopologySnapshot = {
    schema: 1,
    at: '2026-11-30T03:40:01.000Z',
    source: { kind: 'registry', machineId: 'b', self: 'dogwood', relay: 'socket' },
    machines: [peerMachine],
    agents: [agent('a1', 'child', peerMachine)],
    edges: [],
  };
  const merged = mergeSnapshots(local, [peer]);
  assert.equal(merged.machines[0]?.label, 'alder', 'the local spelling still wins');
  assert.equal(merged.machines[0]?.relay.state, 'connected', 'the peer knows the relay is up');
});

test('a placeholder machine is gone once a peer snapshot names the nodes it held', () => {
  const local = buildSnapshot({
    readAt: '2026-11-30T06:00:00.000Z',
    home: '/tmp/bellwether',
    machineId: 'local-machine-id',
    self: 'birch',
    parents: [],
    peerBooks: [{ address: 'pi-far-session', name: 'far session', peers: [{ address: 'far-peer', name: 'far peer' }] }],
    relayChildren: [],
    relayMemory: {},
    relayLinks: [],
    unreadable: [],
    livePanes: [],
  });
  assert.equal(
    local.machines.some((entry) => entry.label === 'unknown machine'),
    false,
    'the local read invents no machine for a provisional node',
  );

  const dogwood = machine('machine:dogwood', 'dogwood');
  const peer: TopologySnapshot = {
    schema: 1,
    at: '2026-11-30T06:00:01.000Z',
    source: { kind: 'registry', machineId: 'peer-machine-id', self: 'dogwood', relay: 'socket' },
    machines: [dogwood],
    agents: [agent('pi-far-session', 'far session', dogwood), agent('far-peer', 'far peer', dogwood)],
    edges: [],
  };
  const merged = mergeSnapshots(local, [peer]);
  assert.deepEqual(
    merged.machines.map((entry) => entry.label),
    ['dogwood'],
    'a machine no agent holds is not a place on the page',
  );
});

test('a provisional node a peer still reports under an invented machine holds nothing', () => {
  // An older collector on the far machine still invents "unknown machine" for
  // the books it cannot place. This collector draws only the machines the fleet
  // reports, so the invented one holds nothing and the agents on it are gone.
  const unknown: Machine = { id: 'machine:unknown machine', label: 'unknown machine', self: false, relay: { state: 'unknown' }, placeholder: true };
  const far = machine('machine:birch', 'birch', true);
  const peer: TopologySnapshot = {
    schema: 1,
    at: '2026-11-30T03:40:01.000Z',
    source: { kind: 'registry', machineId: 'b', self: 'birch', relay: 'socket' },
    machines: [far, unknown],
    agents: [
      agent('e6da9f252b9c0574', 'chief-workspace', unknown, { role: 'freed', provisional: true }),
      agent('pi-1a143c4d-268d-7884-bafb-925e85364218', 'pi session 1a143c4d', unknown, { provisional: true }),
      agent('live0000000001', 'pi 01a22a6e', far, { paneId: 'w2Y:p1', state: 'working' }),
    ],
    edges: [
      { id: 'peer:e6da9f252b9c0574|pi-1a143c4d-268d-7884-bafb-925e85364218', kind: 'peer', from: 'e6da9f252b9c0574', to: 'pi-1a143c4d-268d-7884-bafb-925e85364218' },
      { id: 'peer:e6da9f252b9c0574|live0000000001', kind: 'peer', from: 'e6da9f252b9c0574', to: 'live0000000001' },
    ],
  };
  const merged = mergeSnapshots(localFleet(), [peer]);
  assert.deepEqual(
    merged.agents.map((entry) => entry.id).filter((id) => id === 'e6da9f252b9c0574' || id === 'pi-1a143c4d-268d-7884-bafb-925e85364218'),
    [],
    'an address only an invented machine can hold is left out',
  );
  assert.equal(merged.machines.some((entry) => entry.placeholder === true), false, 'the invented machine is not drawn');
  assert.equal(
    merged.edges.some((edge) => edge.from === 'e6da9f252b9c0574' || edge.to === 'e6da9f252b9c0574'),
    false,
    'and no edge hangs on it',
  );
  assert.ok(merged.agents.some((entry) => entry.id === 'live0000000001'), 'the agents the far machine reports stay');
});

test('a freeing a day old that nothing current confirms is left out of the merge', () => {
  // The far collector keeps a freed book and marks it history: no pane of its
  // own vouches for the agent. Past the day, the page stops drawing it.
  const far = machine('machine:birch', 'birch', true);
  const peer: TopologySnapshot = {
    schema: 1,
    at: '2026-11-30T03:40:01.000Z',
    source: { kind: 'registry', machineId: 'b', self: 'birch', relay: 'socket' },
    machines: [far],
    agents: [
      agent('8792a08809442168', 'cli-doctor-design', far, {
        role: 'freed',
        paneId: 'w2:p17',
        freedAt: '2026-11-28T19:57:53.541Z',
        stale: true,
      }),
    ],
    edges: [],
  };
  const merged = mergeSnapshots(localFleet(), [peer]);
  assert.equal(merged.agents.some((entry) => entry.id === '8792a08809442168'), false, 'a day-old book with nothing running behind it is history');
});

test('a freeing inside the day is drawn even when nothing current confirms it', () => {
  const far = machine('machine:birch', 'birch', true);
  const peer: TopologySnapshot = {
    schema: 1,
    at: '2026-11-30T03:40:01.000Z',
    source: { kind: 'registry', machineId: 'b', self: 'birch', relay: 'socket' },
    machines: [far],
    agents: [
      agent('8792a08809442168', 'cli-doctor-design', far, {
        role: 'freed',
        paneId: 'w2:p17',
        freedAt: '2026-11-29T20:00:00.000Z',
        stale: true,
      }),
    ],
    edges: [],
  };
  const merged = mergeSnapshots(localFleet(), [peer]);
  const drawn = merged.agents.find((entry) => entry.id === '8792a08809442168');
  assert.ok(drawn, 'eight hours old is still a peer the page draws');
  assert.equal(drawn.stale, true, 'and it is drawn as the history it is');
});

test('a child keeps its parent when that parent survives under another id', () => {
  const birch = machine('machine:birch', 'birch', true);
  const local: TopologySnapshot = {
    schema: 1,
    at: '2026-11-30T18:00:00.000Z',
    source: { kind: 'registry', machineId: 'a', self: 'birch', relay: 'socket' },
    machines: [birch],
    agents: [agent('record-id', 'parent session', birch, { sessionId: 'a-session' })],
    edges: [],
  };
  const dogwood = machine('machine:dogwood', 'dogwood');
  const peer: TopologySnapshot = {
    schema: 1,
    at: '2026-11-30T18:00:01.000Z',
    source: { kind: 'registry', machineId: 'b', self: 'dogwood', relay: 'socket' },
    machines: [dogwood],
    agents: [
      agent('child-id', 'parent child', dogwood, { role: 'child', parentId: 'peer-record-id' }),
      agent('peer-record-id', 'parent session', dogwood, { sessionId: 'a-session' }),
    ],
    edges: [{ id: 'parent:peer-record-id>child-id', kind: 'parent', from: 'peer-record-id', to: 'child-id' }],
  };
  const merged = mergeSnapshots(local, [peer]);
  const child = merged.agents.find((entry) => entry.id === 'child-id');
  assert.equal(child?.parentId, 'record-id', 'the child points at the node its parent is drawn as');
  assert.equal(child?.parentUnresolved, undefined);
});

test('a child whose parent is not in the merged fleet keeps the unresolved marker', () => {
  const birch = machine('machine:birch', 'birch', true);
  const local: TopologySnapshot = {
    schema: 1,
    at: '2026-11-30T18:00:00.000Z',
    source: { kind: 'registry', machineId: 'a', self: 'birch', relay: 'socket' },
    machines: [birch],
    agents: [agent('child-id', 'orphan', birch, { role: 'child', parentId: 'gone-parent-id' })],
    edges: [],
  };
  const merged = mergeSnapshots(local, []);
  const child = merged.agents.find((entry) => entry.id === 'child-id');
  assert.equal(child?.parentId, undefined, 'a parent id no node answers to is not left on the node');
  assert.equal(child?.parentUnresolved, 'gone-parent-id', 'the child says which parent it could not find');
  assert.equal(child?.role, 'child', 'an orphan is not flattened into a session');
});

test('a record its own builder kept as history stays history after the merge', () => {
  const birch = machine('machine:birch', 'birch', true);
  const local: TopologySnapshot = {
    schema: 1,
    at: '2026-11-30T18:00:00.000Z',
    source: { kind: 'registry', machineId: 'a', self: 'birch', relay: 'socket' },
    machines: [birch],
    agents: [agent('gone-pane', 'session whose pane closed', birch, { stale: true })],
    edges: [],
  };
  const merged = mergeSnapshots(local, []);
  const session = merged.agents.find((entry) => entry.id === 'gone-pane');
  assert.equal(session?.stale, true, 'the collector that read the record said it is history, and the merge agrees');
});

test('a machine keeps the sessions its own collector reported, even when this home keeps a row for it', () => {
  const birch = machine('machine:birch', 'birch', true);
  birch.herdrSessions = [
    { name: 'default', panes: 2 },
    { name: 'hosttest', panes: 8 },
  ];
  const dogwoodHere = machine('machine:dogwood', 'dogwood');
  const local: TopologySnapshot = {
    schema: 1,
    at: '2026-11-30T22:00:00.000Z',
    source: { kind: 'registry', machineId: 'birch-id', self: 'birch', relay: 'socket', paneCheck: 'herdr' },
    machines: [birch, dogwoodHere],
    agents: [agent('local00000000001', 'local', birch)],
    edges: [],
  };
  const dogwood = machine('machine:dogwood', 'dogwood', true);
  dogwood.herdrSessions = [{ name: 'default', panes: 12 }];
  // The peer's copy of birch is older and must not replace the reading the
  // collector on birch just made.
  const birchThere = machine('machine:birch', 'birch');
  birchThere.herdrSessions = [{ name: 'default', panes: 1 }];
  const peer: TopologySnapshot = {
    schema: 1,
    at: '2026-11-30T22:00:01.000Z',
    source: { kind: 'registry', machineId: 'dogwood-id', self: 'dogwood', relay: 'socket', paneCheck: 'herdr' },
    machines: [dogwood, birchThere],
    agents: [],
    edges: [],
  };
  const merged = mergeSnapshots(local, [peer]);
  assert.deepEqual(merged.machines.find((entry) => entry.label === 'dogwood')?.herdrSessions, [{ name: 'default', panes: 12 }]);
  assert.deepEqual(merged.machines.find((entry) => entry.label === 'birch')?.herdrSessions, [
    { name: 'default', panes: 2 },
    { name: 'hosttest', panes: 8 },
  ]);
});
