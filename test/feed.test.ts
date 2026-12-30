import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Collector } from '../src/server.ts';
import { RegistrySource } from '../src/topology/registry-source.ts';
import type { SnapshotSource } from '../src/topology/source.ts';
import type { Agent, DeltaBatch, Machine, TopologySnapshot } from '../src/topology/types.ts';
import { FIXTURES } from './helpers.ts';

const SOCKET_HOST = '46f67d2b5337dbbb72ee097407c6fa6f';

/** A daemon that answers relay-status once, then drops every later connection. */
async function flakyDaemon(): Promise<{ socketPath: string; close: () => Promise<void> }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bw-relay-'));
  const socketPath = path.join(dir, 'daemon.sock');
  let connections = 0;
  const server = net.createServer((socket) => {
    connections += 1;
    if (connections > 1) {
      socket.destroy();
      return;
    }
    socket.once('data', () => {
      socket.end(
        `${JSON.stringify({
          type: 'relay-status',
          id: 'test',
          hosts: [
            {
              host: SOCKET_HOST,
              status: 'connected',
              target: 'mac',
              since: '2026-11-29T03:37:51.540Z',
              lastConnectedAt: '2026-11-29T03:37:51.540Z',
              lastDrainAt: '2026-11-29T03:37:51.569Z',
              farVersion: '0.1.15',
            },
          ],
        })}\n`,
      );
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, () => resolve());
  });
  return {
    socketPath,
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await fs.rm(dir, { recursive: true, force: true });
    },
  };
}

function machine(id: string, label: string, self: boolean, relay: Machine['relay']): Machine {
  return { id, label, self, relay };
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

/** A source the test moves between polls, so a disappearance can be timed. */
class ScriptedSource implements SnapshotSource {
  readonly name = 'scripted';
  current: TopologySnapshot;
  constructor(snapshot: TopologySnapshot) {
    this.current = snapshot;
  }
  async readSnapshot(): Promise<TopologySnapshot> {
    return structuredClone(this.current);
  }
}

function fleet(withChild: boolean): TopologySnapshot {
  const birch = machine('machine:birch', 'birch', true, { state: 'local' });
  const parent = agent('parent000000001', 'parent', birch, { role: 'session', children: 1 });
  const child = agent('child0000000001', 'child', birch, { role: 'child', parentId: parent.id, depth: 1 });
  return {
    schema: 1,
    at: '2026-11-30T03:00:00.000Z',
    source: { kind: 'registry', machineId: 'm', self: 'birch', relay: 'socket' },
    machines: [birch],
    agents: withChild ? [parent, child] : [parent],
    edges: withChild ? [{ id: `parent:${parent.id}>${child.id}`, kind: 'parent', from: parent.id, to: child.id }] : [],
  };
}

test('a relayed machine does not flip to unknown when the daemon misses one poll', async () => {
  const daemon = await flakyDaemon();
  const source = new RegistrySource({
    home: path.join(FIXTURES, 'cases', 'peer-session', 'registry'),
    socketPath: daemon.socketPath,
    relayTimeoutMs: 100,
    relayGraceMs: 5000,
  });
  const collector = new Collector({ source, pollMs: 100 });
  const batches: DeltaBatch[] = [];
  collector.onChange((batch) => batches.push(batch));
  try {
    await collector.pollOnce();
    assert.equal(batches.length, 1, 'the first poll publishes the fleet once');
    const first = collector.current.snapshot;
    assert.equal(first?.machines.find((entry) => entry.target === 'mac')?.relay.state, 'connected');

    await collector.pollOnce();
    assert.equal(collector.health()['revision'], 1, 'the second identical poll announces nothing');
    assert.equal(batches.length, 1, 'no relay line was published for a missed socket poll');
    const second = collector.current.snapshot;
    assert.equal(second?.machines.find((entry) => entry.target === 'mac')?.relay.state, 'connected');
  } finally {
    await daemon.close();
  }
});

test('a record that disappears for one poll does not produce a removal and an addition', async () => {
  const source = new ScriptedSource(fleet(true));
  const collector = new Collector({ source, pollMs: 100, holdPolls: 3 });
  const batches: DeltaBatch[] = [];
  collector.onChange((batch) => batches.push(batch));
  await collector.pollOnce();
  assert.equal(batches.length, 1, 'the first poll is the snapshot');

  source.current = fleet(false);
  await collector.pollOnce();
  assert.equal(batches.length, 1, 'the first missing poll is held');

  source.current = fleet(true);
  await collector.pollOnce();
  assert.equal(batches.length, 1, 'the record comes back before the hold ends');

  source.current = fleet(true);
  await collector.pollOnce();
  assert.equal(batches.length, 1, 'a quiet poll stays quiet');
});

test('a real disappearance is announced once, after the hold', async () => {
  const source = new ScriptedSource(fleet(true));
  const collector = new Collector({ source, pollMs: 100, holdPolls: 3 });
  const batches: DeltaBatch[] = [];
  collector.onChange((batch) => batches.push(batch));
  await collector.pollOnce();

  source.current = fleet(false);
  for (let poll = 0; poll < 3; poll += 1) await collector.pollOnce();
  assert.equal(batches.length, 1, 'three missing polls are still held');

  await collector.pollOnce();
  assert.equal(batches.length, 2, 'the fourth missing poll announces the removal');
  const removal = batches[1];
  assert.ok(removal?.deltas.some((delta) => delta.kind === 'agent-removed' && delta.agent.id === 'child0000000001'));
  assert.ok(removal?.events.some((line) => line.includes('child')));

  await collector.pollOnce();
  assert.equal(batches.length, 2, 'the removal is not repeated');
});

test('the health line says how many agents a hold is keeping on the page', async () => {
  const source = new ScriptedSource(fleet(true));
  const collector = new Collector({ source, pollMs: 100, holdPolls: 3 });
  const held = (): unknown => collector.health()['held'];
  await collector.pollOnce();
  assert.deepEqual(held(), { machines: 0, agents: 0, edges: 0 }, 'a settled snapshot holds nothing');

  source.current = fleet(false);
  await collector.pollOnce();
  assert.deepEqual(held(), { machines: 0, agents: 1, edges: 1 }, 'the disappearing agent and its edge are held');
  assert.ok(collector.current.snapshot?.agents.some((entry) => entry.id === 'child0000000001'), 'the page still draws it');

  await collector.pollOnce();
  await collector.pollOnce();
  assert.equal((held() as { agents: number }).agents, 1, 'the count stays up while the hold lasts');

  await collector.pollOnce();
  assert.deepEqual(held(), { machines: 0, agents: 0, edges: 0 }, 'after the hold the snapshot is converged');
  assert.ok(!collector.current.snapshot?.agents.some((entry) => entry.id === 'child0000000001'));
});
