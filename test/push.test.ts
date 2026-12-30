// A machine that nothing may dial pushes its own snapshot over a connection it
// opens, and the collector judges that snapshot by the time it arrived here.
// These tests hold the four promises the push makes: it arrives with this
// machine's clock on it, a dropped link is opened again, a push that stops
// turns stale, and an agent the pushing machine stops listing is gone.

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from '../src/server.ts';
import { FederatedSource } from '../src/topology/federated-source.ts';
import { Inbox, writeReceived } from '../src/topology/inbox.ts';
import { Pusher } from '../src/push.ts';
import type { SnapshotSource } from '../src/topology/source.ts';
import type { Agent, Machine, TopologySnapshot } from '../src/topology/types.ts';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const RECEIVE = path.join(root, 'src', 'receive.ts');

function machine(id: string, label: string, extra: Partial<Machine> = {}): Machine {
  return { id, label, self: false, relay: { state: 'unknown' }, ...extra };
}

function agent(id: string, name: string, on: Machine, extra: Partial<Agent> = {}): Agent {
  return { id, name, kind: 'pi', harness: 'pi', machine: on.id, machineLabel: on.label, state: 'idle', role: 'session', depth: 0, ...extra };
}

const birch = machine('machine:birch', 'birch', { self: true, relay: { state: 'local' } });

function localFleet(): TopologySnapshot {
  return {
    schema: 1,
    at: '2026-11-30T18:20:00.000Z',
    source: { kind: 'registry', machineId: 'birch-id', self: 'birch', relay: 'socket', paneCheck: 'herdr' },
    machines: [birch],
    agents: [agent('h1', 'orchestrator', birch, { paneId: 'w1:p1' })],
    edges: [],
  };
}

/** What the Mac builds of itself: its own machine, and the link it holds to birch. */
function macFleet(agents: (on: Machine) => Agent[]): TopologySnapshot {
  const mac = machine('machine:laptop', 'Laptop', { self: true, relay: { state: 'local' } });
  const link = machine('machine:birch', 'birch', {
    relay: { state: 'connected', since: '2026-11-30T17:39:51.000Z', lastConnectedAt: '2026-11-30T17:39:51.000Z', farVersion: '0.1.21-dev' },
  });
  return {
    schema: 1,
    at: '2026-11-30T18:20:00.000Z',
    source: { kind: 'registry', machineId: 'mac-machine-id', self: 'Laptop', relay: 'socket', paneCheck: 'herdr' },
    machines: [mac, link],
    agents: agents(mac),
    edges: [],
  };
}

const liveMac = (mac: Machine): Agent[] => [
  agent('claude-code-mac-1', 'claude de0c29d8', mac, { kind: 'claude', harness: 'claude-code', paneId: 'w32:p9M', state: 'working' }),
  agent('mac-child-1', 'mac-child', mac, { role: 'child', paneId: 'w32:pA', parentId: 'claude-code-mac-1', depth: 1 }),
];

/** What dogwood says about the Mac: a stale freed record, and a relay it once dialled and lost. */
function dogwoodFleet(): TopologySnapshot {
  const dogwood = machine('machine:dogwood', 'dogwood', { self: true, relay: { state: 'local' } });
  const mac = machine('machine:laptop', 'Laptop', {
    target: 'mac',
    relay: { state: 'unknown', lastConnectedAt: '2026-11-29T03:37:51.540Z', lastError: 'ssh mac exited with 0' },
  });
  return {
    schema: 1,
    at: '2026-11-30T18:20:00.000Z',
    source: { kind: 'registry', machineId: 'dogwood-id', self: 'dogwood', relay: 'socket', paneCheck: 'herdr' },
    machines: [dogwood, mac],
    agents: [
      agent('v1', 'torizuf-sibug-5', dogwood, { paneId: 'w39:p1A', state: 'working' }),
      agent('5817b3200993617f', 'peer-proof-mac', mac, { role: 'freed', state: 'unknown', paneId: 'w8X:p1', freedAt: '2026-11-28T21:54:05.940Z', freedBy: 'v1' }),
    ],
    edges: [{ id: 'peer:5817b3200993617f|v1', kind: 'peer', from: 'v1', to: '5817b3200993617f', relation: 'former-parent' }],
  };
}

function staticSource(snapshot: TopologySnapshot): SnapshotSource {
  return {
    name: 'static',
    async readSnapshot() {
      return structuredClone(snapshot);
    },
  };
}

async function tempDir(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'topology-push-'));
}

/** Waits for a condition the test cannot be told about, within a deadline. */
async function until<T>(read: () => Promise<T | undefined>, what: string, deadlineMs = 10_000): Promise<T> {
  const end = Date.now() + deadlineMs;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function withPeer<T>(snapshot: TopologySnapshot, run: (url: string) => Promise<T>): Promise<T> {
  const server = createServer({ source: staticSource(snapshot), port: 0 });
  const { port } = await server.listen();
  try {
    return await run(`http://127.0.0.1:${port}`);
  } finally {
    await server.close();
  }
}

test('a pushed snapshot carries the time it arrived here, not the time the sender claims', async () => {
  const dir = await tempDir();
  const claimed = { ...macFleet(liveMac), at: '2020-01-01T00:00:00.000Z' };
  const pusher = new Pusher({ source: staticSource(claimed), command: process.execPath, args: [RECEIVE, dir] });
  const before = Date.now();
  try {
    await pusher.pushOnce();
    const [received] = await until(async () => {
      const list = await new Inbox(dir).read();
      return list.length > 0 ? list : undefined;
    }, 'the first push');
    assert.ok(received);
    const at = Date.parse(received.receivedAt);
    assert.ok(at >= before - 1000 && at <= Date.now() + 1000, `receivedAt ${received.receivedAt} is the receiver's clock`);
    assert.equal(received.snapshot.at, '2020-01-01T00:00:00.000Z', 'the sender time travels untouched beside it');
    assert.equal(received.snapshot.source.self, 'Laptop');
  } finally {
    await pusher.stop();
  }
});

test('a push link that drops is opened again by the next push', async () => {
  const dir = await tempDir();
  const pusher = new Pusher({ source: staticSource(macFleet(liveMac)), command: process.execPath, args: [RECEIVE, dir] });
  try {
    await pusher.pushOnce();
    const first = await until(async () => (await new Inbox(dir).read())[0], 'the first push');
    const pid = pusher.pid;
    assert.ok(pid, 'the push holds a link open');
    process.kill(pid, 'SIGTERM');
    await until(async () => (pusher.pid === undefined ? true : undefined), 'the pusher to see the link close');

    await pusher.pushOnce();
    const second = await until(async () => {
      const entry = (await new Inbox(dir).read())[0];
      return entry && entry.receivedAt > first.receivedAt ? entry : undefined;
    }, 'a push over the new link');
    assert.notEqual(pusher.pid, pid, 'a new link carried it');
    assert.ok(second.snapshot.agents.some((entry) => entry.paneId === 'w32:p9M'));
  } finally {
    await pusher.stop();
  }
});

test('a pushed machine is one machine, its live agents are current, and its relay shows the link it holds', async () => {
  const dir = await tempDir();
  const now = Date.parse('2026-11-30T18:20:05.000Z');
  await writeReceived(dir, macFleet(liveMac), new Date(now - 2000));
  await withPeer(dogwoodFleet(), async (url) => {
    const source = new FederatedSource(staticSource(localFleet()), [url], { timeoutMs: 1000, inbox: dir, now: () => now });
    const snapshot = await source.readSnapshot();

    const macs = snapshot.machines.filter((entry) => entry.label.toLowerCase().includes('laptop'));
    assert.equal(macs.length, 1, 'the Mac is one machine');
    const mac = macs[0];
    assert.ok(mac);
    assert.equal(mac.self, false, 'the Mac is not the machine this view runs on');
    assert.equal(mac.relay.state, 'connected', 'the Mac holds a live link to birch, and the page says so');
    assert.equal(mac.relay.since, '2026-11-30T17:39:51.000Z');
    assert.equal(mac.relay.lastError, undefined, "dogwood's failed dial is not the Mac's link to this machine");
    assert.equal(mac.stale, undefined);

    const claude = snapshot.agents.find((entry) => entry.paneId === 'w32:p9M');
    assert.ok(claude, 'the Claude Code pane on the Mac is drawn');
    assert.equal(claude.machine, mac.id);
    assert.equal(claude.stale, undefined, 'a fresh push is current');
    assert.ok(snapshot.agents.some((entry) => entry.id === 'mac-child-1'));
    assert.ok(
      !snapshot.agents.some((entry) => entry.id === '5817b3200993617f'),
      'a record another machine keeps about the Mac does not outlive the Mac saying it has no such agent',
    );

    const push = snapshot.source.peers?.find((entry) => entry.url.startsWith('push:'));
    assert.ok(push, 'the push is in the source health');
    assert.equal(push.ok, true);
    assert.equal(push.at, new Date(now - 2000).toISOString(), 'the health carries the time the push arrived');
  });
});

test('a push that stops arriving turns its machine and its agents stale, then takes them off the page', async () => {
  const dir = await tempDir();
  const arrived = Date.parse('2026-11-30T18:20:00.000Z');
  await writeReceived(dir, macFleet(liveMac), new Date(arrived));
  let now = arrived + 1000;
  const source = new FederatedSource(staticSource(localFleet()), [], { inbox: dir, staleMs: 30_000, expireMs: 600_000, now: () => now });

  const fresh = await source.readSnapshot();
  assert.equal(fresh.agents.find((entry) => entry.paneId === 'w32:p9M')?.stale, undefined);

  now = arrived + 31_000;
  const stale = await source.readSnapshot();
  const mac = stale.machines.find((entry) => entry.id === 'machine:laptop');
  assert.ok(mac);
  assert.equal(mac.stale, true, 'the machine whose pushes stopped is marked stale');
  assert.equal(mac.relay.state, 'unknown', 'a link nobody has reported for 31 s is not called connected');
  assert.equal(mac.relay.lastConnectedAt, '2026-11-30T17:39:51.000Z', 'the last thing it said is kept');
  for (const entry of stale.agents.filter((item) => item.machine === mac.id)) {
    assert.equal(entry.stale, true, `${entry.name} is drawn stale, not current`);
  }
  const push = stale.source.peers?.find((entry) => entry.url.startsWith('push:'));
  assert.equal(push?.ok, false);
  assert.equal(push?.stale, true);

  now = arrived + 601_000;
  const expired = await source.readSnapshot();
  assert.ok(!expired.agents.some((entry) => entry.machine === 'machine:laptop'), 'an expired push draws nothing');
  assert.ok(!expired.machines.some((entry) => entry.id === 'machine:laptop'));
});

test('an agent the pushing machine stops listing is gone with the next push', async () => {
  const dir = await tempDir();
  const now = Date.parse('2026-11-30T18:20:05.000Z');
  await writeReceived(dir, macFleet(liveMac), new Date(now - 4000));
  const source = new FederatedSource(staticSource(localFleet()), [], { inbox: dir, now: () => now });
  assert.ok((await source.readSnapshot()).agents.some((entry) => entry.id === 'mac-child-1'));

  await writeReceived(dir, macFleet((mac) => liveMac(mac).filter((entry) => entry.id !== 'mac-child-1')), new Date(now - 1000));
  const after = await source.readSnapshot();
  assert.ok(!after.agents.some((entry) => entry.id === 'mac-child-1'), 'the child the Mac no longer lists is not drawn');
  assert.ok(after.agents.some((entry) => entry.paneId === 'w32:p9M'));
});

test('agents on a machine nobody vouches for are stale, not current', async () => {
  await withPeer(dogwoodFleet(), async (url) => {
    const source = new FederatedSource(staticSource(localFleet()), [url], { timeoutMs: 1000 });
    const snapshot = await source.readSnapshot();
    const leftover = snapshot.agents.find((entry) => entry.id === '5817b3200993617f');
    assert.ok(leftover, 'with no push, the record dogwood keeps is still drawn');
    assert.equal(leftover.stale, true, 'but drawn stale, because no machine that can see its pane vouches for it');
    const finch = snapshot.agents.find((entry) => entry.id === 'v1');
    assert.equal(finch?.stale, undefined, "dogwood's own agent is current: its collector answered");
  });
});
