// Loading the recorded fleet, for the tests. Every fixture is read through the
// same source the collector uses, so a test failure points at real records.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RegistrySource } from '../src/topology/registry-source.ts';
import { buildSnapshot } from '../src/topology/snapshot.ts';
import type { RawRegistry } from '../src/topology/source.ts';
import type { TopologySnapshot } from '../src/topology/types.ts';

export const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');

/**
 * The clock a recording replays at. A fixture is a moment frozen in time, and
 * the view has one rule that time can move: a freeing with nothing running
 * behind it is history after a day. A replay judges the recording's own moment
 * rather than today, so the same case draws the same picture whichever day the
 * tests run.
 */
export const RECORDED_AT = '2026-11-29T06:00:00.000Z';

export function sourceFor(caseName?: string): RegistrySource {
  const dir = caseName ? path.join(FIXTURES, 'cases', caseName) : FIXTURES;
  return new RegistrySource({
    home: path.join(dir, 'registry'),
    relayStatusFile: path.join(dir, 'relay-status.json'),
    // A fixture is a recording, so the replay takes no fresh reading of this machine.
    metrics: async () => undefined,
  });
}

export async function readRaw(caseName?: string): Promise<RawRegistry> {
  return { ...(await sourceFor(caseName).read()), readAt: RECORDED_AT };
}

export async function readCase(caseName: string): Promise<{ raw: RawRegistry; snapshot: TopologySnapshot }> {
  const raw = await readRaw(caseName);
  return { raw, snapshot: buildSnapshot(raw) };
}

export async function readSnapshotCase(caseName: string): Promise<TopologySnapshot> {
  return buildSnapshot(await readRaw(caseName));
}

/** The recorded baseline, as the recorder wrote it next to the fixture. */
export async function recordedSnapshot(): Promise<TopologySnapshot> {
  const fs = await import('node:fs/promises');
  const text = await fs.readFile(path.join(FIXTURES, 'fleet-snapshot.json'), 'utf8');
  return JSON.parse(text) as TopologySnapshot;
}
