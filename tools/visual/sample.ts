// A sample fleet for the visual harness: invented, deterministic, and built to
// hold every state the page can draw. A screenshot taken from this fixture is
// comparable with the next run and with the next machine, because nothing here
// reads the clock, the host or the registry.
//
// The harness serves the JSON this writes, so the file a person opens is the
// record the page drew.

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Agent, Edge, Machine, TopologySnapshot } from '../../src/topology/types.ts';

/** The moment every reading in the fixture is dated to, and the page's clock. */
export const SAMPLE_AT = '2026-03-01T12:00:00.000Z';
/** A reading old enough that the page draws it as history. */
export const SAMPLE_STALE_AT = '2026-02-28T09:00:00.000Z';

const GIB = 1024 ** 3;

function machine(entry: Partial<Machine> & Pick<Machine, 'id' | 'label' | 'self' | 'relay'>): Machine {
  return entry as Machine;
}

function agent(entry: Partial<Agent> & Pick<Agent, 'id' | 'name' | 'machine' | 'machineLabel' | 'state' | 'role' | 'depth'>): Agent {
  return { kind: 'pi', harness: 'pi', ...entry } as Agent;
}

/** A fleet of six machines: one heavy, one busy, one idle, one stale, one blind, one empty. */
export function sampleSnapshot(at = SAMPLE_AT): TopologySnapshot {
  const machines: Machine[] = [
    machine({
      id: 'machine:atlas',
      label: 'atlas',
      machineId: 'sample-atlas',
      self: true,
      relay: { state: 'local' },
      metrics: {
        load1: 14.2,
        load5: 9.6,
        load15: 6.1,
        cores: 8,
        memUsed: 28 * GIB,
        memTotal: 32 * GIB,
        swapUsed: 0.4 * GIB,
        swapTotal: 8 * GIB,
        ioStall: 3.2,
        at,
      },
    }),
    machine({
      id: 'machine:birch',
      label: 'birch',
      machineId: 'sample-birch',
      self: false,
      relay: { state: 'connected' },
      metrics: {
        load1: 2.1,
        load5: 3.2,
        load15: 4.9,
        cores: 8,
        memUsed: 12 * GIB,
        memTotal: 32 * GIB,
        swapUsed: 0,
        swapTotal: 8 * GIB,
        ioStall: 0.4,
        at,
      },
    }),
    machine({
      id: 'machine:cedar',
      label: 'cedar',
      machineId: 'sample-cedar',
      self: false,
      relay: { state: 'reconnecting' },
      stale: true,
      metrics: {
        load1: 0.6,
        load5: 0.8,
        load15: 1.1,
        cores: 4,
        memUsed: 3 * GIB,
        memTotal: 16 * GIB,
        at: SAMPLE_STALE_AT,
      },
    }),
    machine({
      id: 'machine:dogwood',
      label: 'dogwood',
      machineId: 'sample-dogwood',
      self: false,
      relay: { state: 'connected' },
      // No metrics at all: the page draws no bars and promises nothing in their place.
    }),
    machine({
      id: 'machine:elder',
      label: 'elder',
      machineId: 'sample-elder',
      self: false,
      relay: { state: 'unknown' },
      metrics: {
        load1: 0.3,
        load5: 0.5,
        load15: 0.7,
        cores: 16,
        memUsed: 5 * GIB,
        memTotal: 64 * GIB,
        swapUsed: 0,
        swapTotal: 0,
        ioStall: 0,
        at,
      },
    }),
    machine({
      id: 'machine:fir',
      label: 'fir',
      machineId: 'sample-fir',
      self: false,
      relay: { state: 'connected' },
      // A machine that holds nothing, so the page keeps a box for its label alone.
    }),
  ];

  const agents: Agent[] = [
    agent({ id: 'atlas-lead', name: 'atlas-lead', machine: 'machine:atlas', machineLabel: 'atlas', state: 'working', role: 'session', depth: 0, origin: 'registry' }),
    agent({
      id: 'atlas-scout',
      name: 'atlas-scout',
      machine: 'machine:atlas',
      machineLabel: 'atlas',
      state: 'working',
      role: 'child',
      depth: 1,
      parentId: 'atlas-lead',
    }),
    agent({
      id: 'atlas-probe',
      name: 'atlas-probe',
      machine: 'machine:atlas',
      machineLabel: 'atlas',
      state: 'blocked',
      role: 'child',
      depth: 2,
      parentId: 'atlas-scout',
    }),
    agent({
      id: 'atlas-echo',
      name: 'atlas-echo',
      machine: 'machine:atlas',
      machineLabel: 'atlas',
      state: 'idle',
      role: 'child',
      depth: 3,
      parentId: 'atlas-probe',
    }),
    agent({
      id: 'atlas-scribe',
      name: 'atlas-scribe',
      machine: 'machine:atlas',
      machineLabel: 'atlas',
      state: 'working',
      role: 'child',
      depth: 2,
      parentId: 'atlas-lead',
    }),
    agent({
      id: 'atlas-tally',
      name: 'atlas-tally',
      machine: 'machine:atlas',
      machineLabel: 'atlas',
      state: 'idle',
      role: 'child',
      depth: 2,
      parentId: 'atlas-lead',
    }),
    agent({
      id: 'atlas-warden',
      name: 'atlas-warden',
      machine: 'machine:atlas',
      machineLabel: 'atlas',
      state: 'idle',
      role: 'freed',
      depth: 1,
      freedAt: '2026-02-27T18:30:00.000Z',
      freedBy: 'atlas-lead',
    }),
    agent({ id: 'birch-runner', name: 'birch-runner', machine: 'machine:birch', machineLabel: 'birch', state: 'idle', role: 'session', depth: 0 }),
    agent({
      id: 'birch-runner-2',
      name: 'birch-runner-2',
      machine: 'machine:birch',
      machineLabel: 'birch',
      state: 'working',
      role: 'child',
      depth: 1,
      parentId: 'birch-runner',
    }),
    agent({
      id: 'birch-runner-3',
      name: 'birch-runner-3',
      machine: 'machine:birch',
      machineLabel: 'birch',
      state: 'idle',
      role: 'child',
      depth: 1,
      parentId: 'birch-runner',
    }),
    agent({
      id: 'cedar-watcher',
      name: 'cedar-watcher',
      machine: 'machine:cedar',
      machineLabel: 'cedar',
      state: 'working',
      role: 'session',
      depth: 0,
      stale: true,
    }),
    agent({
      id: 'dogwood-blocked',
      name: 'dogwood-blocked',
      machine: 'machine:dogwood',
      machineLabel: 'dogwood',
      state: 'blocked',
      role: 'session',
      depth: 0,
      status: 'needs input',
    }),
    agent({
      id: 'dogwood-helper',
      name: 'dogwood-helper',
      machine: 'machine:dogwood',
      machineLabel: 'dogwood',
      state: 'idle',
      role: 'child',
      depth: 1,
      parentId: 'dogwood-blocked',
    }),
    agent({ id: 'elder-idle', name: 'elder-idle', machine: 'machine:elder', machineLabel: 'elder', state: 'idle', role: 'session', depth: 0 }),
  ];

  const edges: Edge[] = [
    { id: 'parent:atlas-lead:atlas-scout', kind: 'parent', from: 'atlas-lead', to: 'atlas-scout' },
    { id: 'parent:atlas-scout:atlas-probe', kind: 'parent', from: 'atlas-scout', to: 'atlas-probe' },
    { id: 'parent:atlas-probe:atlas-echo', kind: 'parent', from: 'atlas-probe', to: 'atlas-echo' },
    { id: 'parent:birch-runner:birch-runner-2', kind: 'parent', from: 'birch-runner', to: 'birch-runner-2' },
    { id: 'peer:atlas-lead:atlas-warden', kind: 'peer', from: 'atlas-lead', to: 'atlas-warden', relation: 'former-parent' },
  ];

  return {
    schema: 1,
    at,
    source: { kind: 'registry', machineId: 'sample-atlas', self: 'atlas', relay: 'socket', paneCheck: 'none' },
    machines,
    agents,
    edges,
  };
}

/** The file the harness serves, written next to the screenshots it produces. */
export const SAMPLE_FILE = 'fixture.json';

export function sampleJson(at = SAMPLE_AT): string {
  return `${JSON.stringify(sampleSnapshot(at), null, 2)}\n`;
}

export async function writeSample(dir: string, at = SAMPLE_AT): Promise<string> {
  const file = path.join(dir, SAMPLE_FILE);
  await fs.mkdir(dir, { recursive: true });
  const text = sampleJson(at);
  await fs.writeFile(file, text);
  return file;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = process.argv[2] ?? '.visual';
  const file = await writeSample(out);
  console.log(file);
}
