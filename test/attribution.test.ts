// A freed peer outlives the machine that ran it: the machine that freed it
// keeps the freeing, with the host the child ran on, while the machine that ran
// it keeps only its book, which names an address and no machine. The page must
// draw the agent where its host ran it, from either collector's point of view.
// A book that names no machine draws nothing on its own; the host its freeing
// names is what places the node, and a node no machine names anywhere is left
// out rather than given a machine the fleet does not have.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from '../src/server.ts';
import { FederatedSource, mergeSnapshots } from '../src/topology/federated-source.ts';
import { buildSnapshot } from '../src/topology/snapshot.ts';
import type { LivePane, RawPeerBook, RawRegistry, SnapshotSource } from '../src/topology/source.ts';
import type { Agent, Machine, TopologySnapshot } from '../src/topology/types.ts';

const AT = '2026-12-01T19:20:00.000Z';
// A freeing the page still draws: inside the day a stale book may stay.
const FREED_AT = '2026-12-01T17:57:53.541Z';
const FREED_ID = '6b1c23646b60d410';
const FREED_NAME = 'lib-throwaway';
const PARENT_ID = 'pi-9031ca79-f82c-70ce-b63f-e23bd809a598';
/** The pane this machine's herdr lists, which is not the pane the freed peer ran in. */
const HERE_PANE = 'w1:p1';
/** The pane the freed peer ran in, closed since its freeing. */
const FREED_PANE = 'w2E:p1';

function base(overrides: Partial<RawRegistry>): RawRegistry {
  return {
    readAt: AT,
    home: '/tmp/bellwether',
    machineId: 'machine-id',
    self: 'birch',
    parents: [],
    peerBooks: [],
    relayChildren: [],
    relayMemory: {},
    relayLinks: [],
    unreadable: [],
    livePanes: [{ paneId: HERE_PANE, status: 'working' }],
    ...overrides,
  };
}

/** This machine's own parent session, the one whose book lists the freed peer. */
function hereParent(): RawRegistry['parents'][number] {
  return {
    id: PARENT_ID,
    harness: 'pi',
    session: PARENT_ID,
    host: 'birch',
    machineId: 'birch-id',
    paneId: HERE_PANE,
    depth: 0,
    children: [],
    freed: [],
  };
}

/** The book this home keeps for the freed peer, naming an address and no machine. */
const book: RawPeerBook = {
  address: FREED_ID,
  name: FREED_NAME,
  peers: [{ address: PARENT_ID, name: 'pi session', relation: 'former-parent', registryId: PARENT_ID }],
  freed: { at: FREED_AT, by: PARENT_ID },
};

/** birch's home: it ran the freed peer, and after the housekeeping keeps only the book. */
function here(): TopologySnapshot {
  return buildSnapshot(
    base({
      machineId: 'birch-id',
      parents: [hereParent()],
      peerBooks: [book],
      relayLinks: [{ host: 'dogwood', target: 'dogwood', status: 'connected', since: '2026-11-29T00:00:00.000Z' }],
    }),
  );
}

/** dogwood's home: the parent record, with the freeing and the host the child ran on. */
function there(): TopologySnapshot {
  return buildSnapshot(
    base({
      self: 'dogwood',
      machineId: 'dogwood-id',
      parents: [
        {
          id: PARENT_ID,
          harness: 'pi',
          session: PARENT_ID,
          host: 'dogwood',
          machineId: 'dogwood-id',
          paneId: 'w39:p1',
          depth: 0,
          children: [],
          freed: [
            {
              id: FREED_ID,
              name: FREED_NAME,
              kind: 'pi',
              harness: 'pi',
              host: 'birch',
              paneId: FREED_PANE,
              startedAt: '2026-11-28T19:57:37.104Z',
              freedAt: FREED_AT,
              freedBy: PARENT_ID,
            },
          ],
        },
      ],
      livePanes: [{ paneId: 'w39:p1', status: 'idle' }],
      relayLinks: [{ host: 'birch', target: 'birch', status: 'connected', since: '2026-11-29T00:00:00.000Z' }],
    }),
  );
}

function staticSource(name: string, snapshot: TopologySnapshot, panes: LivePane[] | null): SnapshotSource {
  return {
    name,
    async readSnapshot() {
      return structuredClone(snapshot);
    },
    async panes() {
      return panes === null ? null : { panes: structuredClone(panes), sessions: [] };
    },
  };
}

function machine(id: string, label: string, self: boolean, placeholder = false): Machine {
  const entry: Machine = { id, label, self, relay: { state: self ? 'local' : 'unknown' } };
  if (placeholder) entry.placeholder = true;
  return entry;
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
    role: 'freed',
    depth: 1,
    ...extra,
  };
}

function fleet(self: Machine, name: string, agents: Agent[]): TopologySnapshot {
  return {
    schema: 1,
    at: AT,
    source: { kind: 'registry', machineId: `${name}-id`, self: name, relay: 'socket' },
    machines: [self],
    agents,
    edges: [],
  };
}

test('a freed peer whose pane closed here is still drawn where it ran, from the freeing machine\'s side', async () => {
  const local = here();
  const peer = there();
  const freedHere = local.agents.find((entry) => entry.id === FREED_ID);
  assert.equal(freedHere, undefined, 'this home keeps the book and no record, and the book names no machine, so it draws nothing');
  assert.equal(peer.agents.find((entry) => entry.id === FREED_ID)?.machineLabel, 'birch', 'the freeing names the host it ran on');

  const peerServer = createServer({ source: staticSource('peer', peer, null), port: 0 });
  const { port } = await peerServer.listen();
  const source = new FederatedSource(staticSource('local', local, [{ paneId: HERE_PANE, status: 'working' }]), [`http://127.0.0.1:${port}`], {
    timeoutMs: 1000,
  });
  try {
    const merged = await source.readSnapshot();
    const drawn = merged.agents.find((entry) => entry.id === FREED_ID);
    assert.ok(drawn, 'the freed peer is on the page');
    assert.equal(drawn.machineLabel, 'birch', `the host the freeing names places the node, not ${drawn.machineLabel}`);
    assert.equal(drawn.machine, 'machine:birch');
    assert.equal(drawn.provisional, undefined, 'a record replaced the address');
    assert.ok(!merged.machines.some((entry) => entry.placeholder), 'no machine is invented for an address the fleet has answered');
    assert.equal(drawn.stale, true, 'its pane closed when it was freed, so it is history and not a live agent');
    assert.ok(
      merged.edges.some((edge) => edge.kind === 'peer' && [edge.from, edge.to].includes(FREED_ID)),
      'the freeing keeps both ends',
    );
    assert.ok(
      merged.edges.some((edge) => edge.kind === 'peer' && [edge.from, edge.to].includes(PARENT_ID)),
      'the edge the freeing machine reports survives the merge',
    );
  } finally {
    await peerServer.close();
  }
});

test('the same merge on the collector that keeps the freeing names the host too', async () => {
  const peerServer = createServer({ source: staticSource('peer', here(), null), port: 0 });
  const { port } = await peerServer.listen();
  const source = new FederatedSource(staticSource('local', there(), [{ paneId: 'w39:p1', status: 'idle' }]), [`http://127.0.0.1:${port}`], {
    timeoutMs: 1000,
  });
  try {
    const merged = await source.readSnapshot();
    const drawn = merged.agents.find((entry) => entry.id === FREED_ID);
    assert.equal(drawn?.machineLabel, 'birch', 'both collectors say the same, whichever one asks');
    assert.equal(drawn?.machine, 'machine:birch');
    assert.ok(!merged.machines.some((entry) => entry.placeholder));
  } finally {
    await peerServer.close();
  }
});

test('a placeholder machine never beats a machine a snapshot names, whichever side this collector is', () => {
  const unknown = machine('machine:unknown machine', 'unknown machine', false, true);
  const birch = machine('machine:birch', 'birch', false);
  for (const provisional of [true, false]) {
    const claim: Partial<Agent> = provisional ? { provisional: true } : {};
    const hereUnknown = fleet(machine('machine:birch', 'birch', true), 'birch', [
      agent(FREED_ID, FREED_NAME, unknown, { sessionId: FREED_ID, ...claim }),
    ]);
    hereUnknown.machines.push(unknown);
    const thereBirch = fleet(machine('machine:dogwood', 'dogwood', true), 'dogwood', [agent(FREED_ID, FREED_NAME, birch)]);
    thereBirch.machines.push(birch);
    const hereBirch = fleet(machine('machine:birch', 'birch', true), 'birch', [agent(FREED_ID, FREED_NAME, birch)]);
    const thereUnknown = fleet(machine('machine:dogwood', 'dogwood', true), 'dogwood', [
      agent(FREED_ID, FREED_NAME, unknown, { sessionId: FREED_ID, ...claim }),
    ]);
    thereUnknown.machines.push(unknown);

    const directions = [
      { merged: mergeSnapshots(hereUnknown, [thereBirch]), side: 'the placeholder is this collector\'s own node' },
      { merged: mergeSnapshots(hereBirch, [thereUnknown]), side: 'the placeholder is the peer\'s node' },
    ];
    for (const { merged, side } of directions) {
      const drawn = merged.agents.find((entry) => entry.id === FREED_ID);
      assert.equal(drawn?.machine, 'machine:birch', `a named machine wins when ${side} (provisional ${String(provisional)})`);
      assert.equal(drawn?.machineLabel, 'birch');
      assert.ok(!merged.machines.some((entry) => entry.placeholder), `no invented machine survives when ${side}`);
    }
  }
});

test('a collector that runs on the machine it names outranks a fresher memory of it held elsewhere', () => {
  const birch = machine('machine:birch', 'birch', true);
  const alder = machine('machine:alder', 'alder', true);
  const mac = machine('machine:laptop', 'Laptop', true);
  // alder's own collector names its own machine; the Mac's newer snapshot
  // remembers the agent on birch, which is a place it can see no pane on.
  const ownWord = fleet(alder, 'alder', [agent(FREED_ID, FREED_NAME, alder)]);
  ownWord.at = '2026-12-01T19:18:00.000Z';
  const memory = fleet(mac, 'macbook-pro', [agent(FREED_ID, FREED_NAME, birch)]);
  memory.at = '2026-12-01T19:20:00.000Z';
  memory.machines.push(birch, alder);

  const drawn = mergeSnapshots(fleet(birch, 'birch', []), [memory, ownWord]).agents.find((entry) => entry.id === FREED_ID);
  assert.equal(drawn?.machineLabel, 'alder', 'the machine that runs the agent is the one that can say where it is');
  assert.deepEqual(drawn?.machineClaims, ['birch'], 'the word it outranks is said, not dropped');
});

test('two hosts that both claim an agent draw it once, by a rule the order of the peers does not decide', () => {
  const birch = machine('machine:birch', 'birch', true);
  const alder = machine('machine:alder', 'alder', true);
  const mac = machine('machine:laptop', 'Laptop', true);
  const alderWord = fleet(alder, 'alder', [agent(FREED_ID, FREED_NAME, alder)]);
  const macWord = fleet(mac, 'macbook-pro', [agent(FREED_ID, FREED_NAME, mac)]);

  // One moment, two hosts: neither is fresher, so a stable word decides.
  const one = mergeSnapshots(fleet(birch, 'birch', []), [alderWord, macWord]);
  const other = mergeSnapshots(fleet(birch, 'birch', []), [macWord, alderWord]);
  const drawn = one.agents.find((entry) => entry.id === FREED_ID);
  assert.equal(drawn?.machineLabel, 'alder', 'the same answer whichever order the peers arrive in');
  assert.deepEqual(other.agents.find((entry) => entry.id === FREED_ID), drawn);
  assert.deepEqual(drawn?.machineClaims, ['Laptop'], 'the disagreement is on the record');

  // The newer word wins when the two hosts disagree in time, and the older
  // claim is still said out loud.
  const later = structuredClone(macWord);
  later.at = '2026-12-01T19:21:00.000Z';
  const fresher = mergeSnapshots(fleet(birch, 'birch', []), [alderWord, later]).agents.find((entry) => entry.id === FREED_ID);
  assert.equal(fresher?.machineLabel, 'Laptop', 'the freshest word draws the agent');
  assert.deepEqual(fresher?.machineClaims, ['alder']);
});

test('an agent no snapshot names a machine for is left out, not drawn under an invented one', () => {
  const local = here();
  const peer = there();
  const without = mergeSnapshots(local, [
    {
      ...peer,
      agents: peer.agents.filter((entry) => entry.id !== FREED_ID),
      edges: peer.edges.filter((edge) => edge.from !== FREED_ID && edge.to !== FREED_ID),
    },
  ]);
  const drawn = without.agents.find((entry) => entry.id === FREED_ID);
  assert.equal(drawn, undefined, 'nothing named a machine, so the page has nowhere to draw the agent');
  assert.equal(without.machines.some((entry) => entry.placeholder === true), false, 'and it invents no machine to hold it');
  assert.equal(
    without.edges.some((edge) => edge.from === FREED_ID || edge.to === FREED_ID),
    false,
    'no edge hangs on an address the page does not draw',
  );
});

test('a peer whose feed stopped does not decide where an agent is, even with a newer last word', () => {
  const birch = machine('machine:birch', 'birch', true);
  const alder = machine('machine:alder', 'alder', true);
  const mac = machine('machine:laptop', 'Laptop', true);
  const live = fleet(alder, 'alder', [agent(FREED_ID, FREED_NAME, alder)]);
  live.at = '2026-12-01T19:18:00.000Z';
  const stopped = fleet(mac, 'macbook-pro', [agent(FREED_ID, FREED_NAME, mac)]);
  stopped.at = '2026-12-01T19:20:00.000Z';
  stopped.machines.push(alder);

  // The second peer's feed stopped, so its last word is a picture, not a report.
  const drew = mergeSnapshots(fleet(birch, 'birch', []), [live, stopped], undefined, { stale: [false, true] }).agents.find(
    (entry) => entry.id === FREED_ID,
  );
  assert.equal(drew?.machineLabel, 'alder', 'the collector that still answers draws the agent');
  assert.deepEqual(drew?.machineClaims, ['Laptop'], 'the stopped peer is said, not obeyed');
});
