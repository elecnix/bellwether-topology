// Derives the delta cases from the recorded fixture. Three are one change
// applied to a recorded fleet; the fourth is the reverse of a freeing the
// recording actually holds, so its "after" is the real baseline.
//
//   node tools/make-cases.ts
//
// The files it writes are committed, so the tests read recorded JSON and never
// build their own input.

import fs from 'node:fs/promises';
import path from 'node:path';
import { RegistrySource } from '../src/topology/registry-source.ts';
import type { RawChild, RawParent, RawRegistry } from '../src/topology/source.ts';
import { writeRegistryFixture, writeRelayStatusFixture } from './fixture-io.ts';

const FIXTURES = 'test/fixtures';
const CASES = path.join(FIXTURES, 'cases');
const AT = '2026-11-28T20:15:00.000Z';

const source = new RegistrySource({ home: path.join(FIXTURES, 'registry'), relayStatusFile: path.join(FIXTURES, 'relay-status.json') });
const baseline = await source.read();

function clone(raw: RawRegistry): RawRegistry {
  return structuredClone(raw);
}

function write(caseName: string, raw: RawRegistry): Promise<void> {
  const dir = path.join(CASES, caseName);
  return Promise.all([
    writeRegistryFixture(path.join(dir, 'registry'), raw),
    writeRelayStatusFixture(path.join(dir, 'relay-status.json'), raw),
  ]).then(() => undefined);
}

function rootSession(raw: RawRegistry): RawParent {
  const parent = [...raw.parents].sort((a, b) => b.children.length - a.children.length)[0];
  if (!parent) throw new Error('the fixture holds no parent record');
  return parent;
}

function sessionIds(raw: RawRegistry): Set<string> {
  return new Set(raw.parents.flatMap((parent) => (parent.childId ? [parent.childId] : [])));
}

// 1. A child appears under the largest session.
{
  const raw = clone(baseline);
  const parent = rootSession(raw);
  const child: RawChild = {
    id: 'aa11bb22cc33dd44',
    name: 'delta-probe',
    kind: 'pi',
    harness: 'pi',
    host: 'local',
    paneId: 'w99:p1',
    workspaceId: 'w99',
    origin: 'spawn',
    startedAt: AT,
    lastStatus: 'working',
    statusChangedAt: AT,
    depth: parent.depth + 1,
  };
  parent.children.push(child);
  await write('child-added', raw);
}

// 2. The reverse of a recorded freeing: the freed child is back in the tree,
//    with its peer book gone, so diffing this case against the baseline yields
//    the freeing that the recording holds.
{
  const raw = clone(baseline);
  const parent = rootSession(raw);
  const index = raw.parents.findIndex((entry) => entry.id === parent.id);
  const freed = parent.freed.find((entry) => entry.name === 'relay') ?? parent.freed[0];
  if (!freed) throw new Error('this baseline records no freeing to reverse');
  parent.freed = parent.freed.filter((entry) => entry.id !== freed.id);
  parent.children.push({
    id: freed.id,
    name: freed.name,
    kind: freed.kind,
    harness: freed.harness ?? freed.kind,
    host: freed.host ?? 'local',
    paneId: freed.paneId,
    startedAt: freed.startedAt,
    lastStatus: 'working',
    statusChangedAt: freed.freedAt,
    depth: parent.depth + 1,
  });
  // The freeing left a token book on the freed agent's machine, and a peer
  // entry in the former parent's own book. Neither exists before the freeing.
  raw.peerBooks = raw.peerBooks.filter((book) => book.address !== freed.id);
  for (const book of raw.peerBooks) book.peers = book.peers.filter((peer) => peer.address !== freed.id);
  raw.parents[index] = parent;
  await write('pre-free', raw);
}

// 3. One machine's relay drops.
{
  const raw = clone(baseline);
  const link = raw.relayLinks?.find((entry) => entry.host === 'birch');
  if (!link) throw new Error('the recorded relay status names no birch link');
  link.status = 'reconnecting';
  link.since = AT;
  link.attempts = 4;
  link.lastError = 'ssh birch: connect to host birch port 22: Connection timed out';
  if (raw.relayMemory['birch']) raw.relayMemory['birch'].lastError = link.lastError;
  await write('relay-lost', raw);
}

// 4. A child moves to another machine, under the same id.
{
  const raw = clone(baseline);
  const parent = rootSession(raw);
  const sessions = sessionIds(raw);
  const child = parent.children.find((entry) => entry.host === 'birch' && !entry.exitedAt && !sessions.has(entry.id));
  if (!child) throw new Error('the recorded fleet has no birch child to move');
  child.host = 'alder';
  child.paneId = 'w88:p4';
  child.workspaceId = 'w88';
  const link = raw.relayLinks?.find((entry) => entry.host === 'alder');
  if (link?.children) link.children.push(child.id);
  await write('moved', raw);
}

await fs.writeFile(
  path.join(CASES, 'README.md'),
  [
    '# Delta cases',
    '',
    'These registries are the recorded fixture with one change each, written by `tools/make-cases.ts`.',
    '',
    '- `child-added`: a child named `delta-probe` appears under the largest session.',
    '- `pre-free`: the reverse of a freeing the recording holds, so `pre-free → registry` is that freeing.',
    '- `relay-lost`: the birch link is `reconnecting`, with an ssh error.',
    '- `moved`: a birch child is recorded on alder instead.',
    '',
    'Only the fields this view reads are present; tokens, message bodies, transcripts and briefs are never copied.',
    'Every machine, agent name and id in these files is invented.',
    '',
  ].join('\n'),
  'utf8',
);

process.stdout.write(`wrote cases under ${CASES}\n`);
