// A machine is the Bellwether machine id its records carry, not the hostname a
// record was written under. A laptop's hostname follows its DHCP lease, so one
// box can appear under several names in one home.

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { mergeSnapshots } from '../src/topology/federated-source.ts';
import { RegistrySource } from '../src/topology/registry-source.ts';
import type { RawChild, RawParent, RawRegistry } from '../src/topology/source.ts';
import type { Machine, TopologySnapshot } from '../src/topology/types.ts';
import { buildSnapshot } from '../src/topology/snapshot.ts';

const HOME_ID = 'e361bf1d-0000-4000-8000-000000000001';

function parent(id: string, host: string, machineId: string | undefined, extra: Partial<RawParent> = {}): RawParent {
  return {
    id,
    harness: 'pi',
    session: id,
    host,
    ...(machineId ? { machineId } : {}),
    depth: 0,
    children: [],
    freed: [],
    ...extra,
  };
}

function child(id: string, extra: Partial<RawChild> = {}): RawChild {
  return { id, name: id, kind: 'pi', host: 'local', lastStatus: 'idle', ...extra };
}

function registry(parents: RawParent[], extra: Partial<RawRegistry> = {}): RawRegistry {
  return {
    readAt: '2026-11-30T18:40:00.000Z',
    home: '/tmp/fixture',
    machineId: HOME_ID,
    self: 'Laptop',
    parents,
    peerBooks: [],
    relayChildren: [],
    relayMemory: {},
    relayLinks: [],
    unreadable: [],
    ...extra,
  };
}

test('one machine across two hostnames is drawn once, by the id its records carry', () => {
  const snapshot = buildSnapshot(
    registry(
      [
        parent('pi-now', 'macbook-1848.local', HOME_ID, { paneId: 'w1:p1', children: [child('kid-now', { paneId: 'w1:p2' })] }),
        parent('pi-then', 'macbook-1656.local', HOME_ID, { paneId: 'w1:p3' }),
      ],
      { livePanes: [{ paneId: 'w1:p1', status: 'working' }, { paneId: 'w1:p2' }, { paneId: 'w1:p3', status: 'idle' }] },
    ),
  );
  assert.deepEqual(
    snapshot.machines.map((machine) => machine.label),
    ['Laptop'],
    'both leases are this machine, under the label it carries now',
  );
  const byId = new Map(snapshot.agents.map((agent) => [agent.id, agent]));
  assert.equal(byId.get('pi-then')?.machine, 'machine:laptop');
  // A record on this machine is judged by this machine's herdr, whatever lease it names.
  assert.equal(byId.get('pi-now')?.state, 'working');
  assert.equal(byId.get('pi-then')?.state, 'idle');
  assert.equal(byId.get('kid-now')?.machine, 'machine:laptop');
});

test('another machine id is one machine, labelled by its newest record', () => {
  const snapshot = buildSnapshot(
    registry([
      parent('pi-mine', 'Laptop', HOME_ID),
      parent('pi-old', 'lease-1001.local', 'other-id', { updatedAt: '2026-11-20T00:00:00.000Z' }),
      parent('pi-new', 'lease-1002.local', 'other-id', { updatedAt: '2026-11-29T00:00:00.000Z' }),
    ]),
  );
  const other = snapshot.machines.filter((machine) => !machine.self);
  assert.deepEqual(other.map((machine) => machine.label), ['lease-1002.local']);
  const byId = new Map(snapshot.agents.map((agent) => [agent.id, agent]));
  assert.equal(byId.get('pi-old')?.machine, other[0]?.id);
  assert.equal(byId.get('pi-new')?.machine, other[0]?.id);
});

test('a local record with no machine id belongs to the machine that took the snapshot', () => {
  // Regression: the Mac's record for pi 01a1fc6f predates the machine id. The
  // pusher knows this home's id, so the record takes it, and the Mac is one row.
  const snapshot = buildSnapshot(
    registry(
      [
        parent('pi-now', 'macbook-1848.local', HOME_ID, { paneId: 'w56:p1' }),
        parent('pi-01a1fc6f', 'macbook-1647.local', undefined, {
          paneId: 'w56:p5J',
          children: [child('steer-live', { paneId: 'w56:p5S', lastStatus: 'working' })],
        }),
      ],
      { livePanes: [{ paneId: 'w56:p1' }, { paneId: 'w56:p5J' }, { paneId: 'w56:p5S', status: 'working' }] },
    ),
  );
  assert.deepEqual(snapshot.machines.map((machine) => machine.label), ['Laptop'], 'one machine, not one per lease');
  assert.equal(snapshot.machines[0]?.machineId, HOME_ID, 'the row names the id the snapshot was taken under');
  assert.deepEqual(snapshot.agents.map((agent) => agent.machine), ['machine:laptop', 'machine:laptop', 'machine:laptop']);
  assert.deepEqual(snapshot.agents.map((agent) => agent.id).sort(), ['pi-01a1fc6f', 'pi-now', 'steer-live']);
  const old = snapshot.agents.find((agent) => agent.id === 'pi-01a1fc6f');
  assert.equal(old?.stale, undefined, 'the machine can see it, so it is not history');
  assert.equal(old?.state, 'unknown', 'and herdr fills what the record leaves empty');
});

test('a record with no machine id and no host is still the machine reading it', () => {
  const snapshot = buildSnapshot(registry([parent('cli-main', '', undefined)]));
  assert.equal(snapshot.agents[0]?.machine, 'machine:laptop');
  assert.equal(snapshot.agents[0]?.stale, undefined);
});

test('without a label, this machine is named by its newest record', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'topology-label-'));
  try {
    const home = path.join(dir, 'registry');
    await fs.mkdir(path.join(home, 'parents'), { recursive: true });
    await fs.writeFile(path.join(home, 'machine-id'), `${HOME_ID}\n`);
    const records = [
      parent('pi-a', 'lease-1001.local', HOME_ID, { updatedAt: '2026-11-20T00:00:00.000Z' }),
      parent('pi-b', 'lease-1001.local', HOME_ID, { updatedAt: '2026-11-21T00:00:00.000Z' }),
      parent('pi-c', 'lease-1002.local', HOME_ID, { updatedAt: '2026-11-30T00:00:00.000Z' }),
    ];
    for (const record of records) await fs.writeFile(path.join(home, 'parents', `${record.id}.json`), JSON.stringify(record));
    const source = new RegistrySource({ home, relayStatusFile: path.join(home, 'no-relay-status.json') });
    const snapshot = await source.readSnapshot();
    assert.equal(snapshot.source.self, 'lease-1002.local');
    assert.deepEqual(snapshot.machines.map((machine) => machine.label), ['lease-1002.local']);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('a machine entry that names no id is one row per host in the merge, and says so', () => {
  const mac: Machine = { id: 'machine:laptop', label: 'Laptop', self: false, relay: { state: 'connected' }, machineId: 'mac-id' };
  const local: TopologySnapshot = {
    schema: 1,
    at: '2026-11-30T18:59:00.000Z',
    source: { kind: 'registry', machineId: 'home-id', self: 'birch', relay: 'socket' },
    machines: [{ id: 'machine:birch', label: 'birch', self: true, relay: { state: 'local' }, machineId: 'home-id' }, mac],
    agents: [],
    edges: [],
  };
  // An older collector names the Mac only by its host, with no id on the row.
  const older: Machine = { id: 'machine:laptop', label: 'Laptop', self: true, relay: { state: 'local' } };
  const peer: TopologySnapshot = {
    schema: 1,
    at: '2026-11-30T18:59:01.000Z',
    source: { kind: 'registry', machineId: 'mac-id', self: 'Laptop', relay: 'socket' },
    machines: [older],
    agents: [
      {
        id: 'far-agent',
        name: 'far agent',
        kind: 'pi',
        harness: 'pi',
        machine: older.id,
        machineLabel: older.label,
        state: 'working',
        role: 'session',
        depth: 0,
      },
    ],
    edges: [],
  };
  const merged = mergeSnapshots(local, [peer]);
  const rows = merged.machines.filter((machine) => machine.label.toLowerCase() === 'laptop');
  assert.equal(rows.length, 1, 'two entries for one host are one row');
  assert.equal(rows[0]?.machineId, 'mac-id');
  assert.equal(rows[0]?.resolvedByHost, true, 'the merge says the row was resolved by host, not by id');
  assert.equal(merged.agents.find((agent) => agent.id === 'far-agent')?.machine, rows[0]?.id);
});
