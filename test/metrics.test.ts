// A machine samples its own numbers. The view reads them from the snapshot that
// machine serves or pushes, and never asks another machine for them.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeSnapshots } from '../src/topology/federated-source.ts';
import { parseIoPressure, parseLoadAverage, parseMemInfo } from '../src/topology/metrics.ts';
import { buildSnapshot } from '../src/topology/snapshot.ts';
import type { RawRegistry } from '../src/topology/source.ts';
import type { Agent, Machine, TopologySnapshot } from '../src/topology/types.ts';

const AT = '2026-11-30T18:53:00.000Z';

test('the kernel files give load, memory and swap in their own units', () => {
  assert.deepEqual(parseLoadAverage('33.40 30.10 20.00 2/1234 5678\n'), { load1: 33.4, load5: 30.1, load15: 20 });

  const mem = parseMemInfo(
    ['MemTotal:       16384000 kB', 'MemFree:         1000000 kB', 'MemAvailable:    4000000 kB', 'SwapTotal:       8192000 kB', 'SwapFree:        7000000 kB', ''].join('\n'),
  );
  assert.deepEqual(mem, {
    memTotal: 16384000 * 1024,
    memUsed: (16384000 - 4000000) * 1024,
    swapTotal: 8192000 * 1024,
    swapUsed: (8192000 - 7000000) * 1024,
  });
});

test('the I/O pressure line gives the ten second stall share', () => {
  assert.equal(parseIoPressure('some avg10=12.34 avg60=5.00 avg300=1.00 total=12345\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n'), 12.34);
  assert.equal(parseIoPressure('garbage'), undefined);
});

function registry(overrides: Partial<RawRegistry> = {}): RawRegistry {
  return {
    readAt: AT,
    home: '/tmp/bellwether',
    machineId: 'mac-id',
    self: 'Laptop',
    parents: [
      {
        id: 'pi-1',
        harness: 'pi',
        session: 'pi-1',
        host: 'macbook-1848.local',
        machineId: 'mac-id',
        paneId: 'w1:p1',
        depth: 0,
        children: [],
        freed: [],
      },
    ],
    peerBooks: [],
    relayChildren: [],
    relayMemory: {},
    relayLinks: [],
    livePanes: [{ paneId: 'w1:p1', status: 'working' }],
    unreadable: [],
    ...overrides,
  };
}

const reading = {
  load1: 33.4,
  load5: 30.1,
  load15: 20,
  cores: 18,
  memUsed: 12 * 1024 ** 3,
  memTotal: 24 * 1024 ** 3,
  swapUsed: 0,
  swapTotal: 8 * 1024 ** 3,
  ioStall: 0,
  at: AT,
};

test('the machine a collector runs on carries the reading it took', () => {
  const snapshot = buildSnapshot(registry({ metrics: reading }));
  const self = snapshot.machines.find((machine) => machine.self);
  assert.ok(self);
  assert.deepEqual(self.metrics, reading);
  const other = snapshot.machines.find((machine) => !machine.self);
  assert.equal(other, undefined, 'a machine this home holds no record for gets no invented reading');
});

test('a machine keeps its own reading through the merge, and a peer cannot overwrite it', () => {
  const birch = (metrics?: typeof reading): Machine => ({
    id: 'machine:birch',
    label: 'birch',
    self: true,
    relay: { state: 'local' },
    ...(metrics ? { metrics } : {}),
  });
  const agent = (machine: Machine): Agent => ({
    id: 'a',
    name: 'a',
    kind: 'pi',
    harness: 'pi',
    machine: machine.id,
    machineLabel: machine.label,
    state: 'working',
    role: 'session',
    depth: 0,
  });
  const older = { ...reading, at: '2026-11-30T18:52:00.000Z' };
  const local: TopologySnapshot = {
    schema: 1,
    at: AT,
    source: { kind: 'registry', machineId: 'a', self: 'birch', relay: 'socket' },
    machines: [birch(reading)],
    agents: [agent(birch(reading))],
    edges: [],
  };
  const peer: TopologySnapshot = {
    schema: 1,
    at: AT,
    source: { kind: 'registry', machineId: 'b', self: 'dogwood', relay: 'socket' },
    machines: [
      { id: 'machine:dogwood', label: 'dogwood', self: true, relay: { state: 'local' }, metrics: older },
      birch(older),
    ],
    agents: [agent({ id: 'machine:dogwood', label: 'dogwood', self: true, relay: { state: 'local' } })],
    edges: [],
  };
  const merged = mergeSnapshots(local, [peer]);
  assert.deepEqual(merged.machines.find((machine) => machine.id === 'machine:birch')?.metrics, reading, 'the owner reading wins');
  assert.deepEqual(merged.machines.find((machine) => machine.id === 'machine:dogwood')?.metrics, older, 'a peer reading comes along');
});

test('a machine the owner leaves without a reading takes the freshest one a peer kept', () => {
  const bare: Machine = { id: 'machine:birch', label: 'birch', self: true, relay: { state: 'local' } };
  const peerMachine: Machine = { ...bare, self: false, relay: { state: 'connected' }, metrics: reading };
  const local: TopologySnapshot = {
    schema: 1,
    at: AT,
    source: { kind: 'registry', machineId: 'a', self: 'birch', relay: 'socket' },
    machines: [bare],
    agents: [],
    edges: [],
  };
  const peer: TopologySnapshot = {
    schema: 1,
    at: AT,
    source: { kind: 'registry', machineId: 'b', self: 'dogwood', relay: 'socket' },
    machines: [peerMachine],
    agents: [],
    edges: [],
  };
  assert.deepEqual(mergeSnapshots(local, [peer]).machines.find((machine) => machine.id === 'machine:birch')?.metrics, reading);
});
