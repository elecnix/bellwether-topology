// Records a real Bellwether registry into test/fixtures, renamed and sanitized. Run it on
// the machine whose daemon holds the registry:
//
//   node tools/record-fixture.ts --home ~/.bellwether
//
// It reads only, and writes only under the output paths.

import fs from 'node:fs/promises';
import path from 'node:path';
import { anonymize } from './anonymize.ts';
import { RegistrySource } from '../src/topology/registry-source.ts';
import { buildSnapshot } from '../src/topology/snapshot.ts';
import { writeRegistryFixture, writeRelayStatusFixture } from './fixture-io.ts';

function value(flag: string): string {
  const index = process.argv.indexOf(flag);
  if (index < 0) throw new Error(`missing ${flag}`);
  const next = process.argv[index + 1];
  if (next === undefined) throw new Error(`${flag} needs a value`);
  return next;
}

function optional(flag: string, fallback: string): string {
  return process.argv.includes(flag) ? value(flag) : fallback;
}

const home = optional('--home', process.env['BELLWETHER_HOME'] ?? path.join(process.env['HOME'] ?? '.', '.bellwether'));
const relayStatusFile = process.argv.includes('--relay-status') ? value('--relay-status') : undefined;
const out = optional('--out', 'test/fixtures/registry');
const snapshotFile = optional('--snapshot', 'test/fixtures/fleet-snapshot.json');

const source = new RegistrySource({
  home,
  ...(relayStatusFile ? { relayStatusFile } : {}),
});
const raw = anonymize(await source.read());
const snapshot = buildSnapshot(raw);

await writeRegistryFixture(out, raw);
await writeRelayStatusFixture('test/fixtures/relay-status.json', raw);
await fs.mkdir(path.dirname(snapshotFile), { recursive: true });
await fs.writeFile(snapshotFile, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');

process.stdout.write(
  [
    `recorded ${raw.parents.length} sessions, ${raw.peerBooks.length} peer books and ${raw.relayChildren.length} relay children`,
    `  registry  ${out}`,
    `  relay     test/fixtures/relay-status.json`,
    `  snapshot  ${snapshotFile} (${snapshot.machines.length} machines, ${snapshot.agents.length} agents, ${snapshot.edges.length} edges)`,
    '',
  ].join('\n'),
);
