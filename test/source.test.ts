import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { RegistrySource } from '../src/topology/registry-source.ts';
import { FIXTURES, readRaw } from './helpers.ts';

test('reads the recorded registry', async () => {
  const raw = await readRaw();
  assert.equal(raw.parents.length, 26);
  assert.equal(raw.machineId, '18830943-ebb1-4a45-818b-94c4e481f693');
  assert.equal(raw.self, 'dogwood');
  assert.equal(raw.relayChildren.length, 3);
  assert.equal(raw.peerBooks.length, 2);
  assert.equal(raw.relayLinks?.length, 4);
  assert.deepEqual(raw.unreadable, []);
  assert.ok(raw.parents.some((parent) => parent.children.length > 100), 'the recorded fleet holds the large session');
});

test('a second read parses nothing again and answers the same fleet', async () => {
  const source = new RegistrySource({ home: path.join(FIXTURES, 'registry'), relayStatusFile: path.join(FIXTURES, 'relay-status.json') });
  const first = await source.read();
  const started = performance.now();
  const second = await source.read();
  const elapsed = performance.now() - started;
  assert.deepEqual(second.parents, first.parents);
  assert.deepEqual(second.relayLinks, first.relayLinks);
  // Unchanged files are stat'ed, not parsed: 26 sessions and 311 children in a few milliseconds.
  assert.ok(elapsed < 50, `a warm read took ${elapsed.toFixed(1)} ms`);
});

test('a missing home is an empty fleet, not a crash', async () => {
  const raw = await new RegistrySource({ home: path.join(os.tmpdir(), `bellwether-none-${process.pid}`) }).read();
  assert.deepEqual(raw.parents, []);
  assert.equal(raw.relayLinks, null);
  assert.ok(raw.relayLinksError, 'the missing daemon is reported rather than hidden');
});

test('reads the registry without changing a byte of it', async () => {
  const before = await digest(FIXTURES);
  await readRaw();
  const after = await digest(FIXTURES);
  assert.deepEqual(after, before);
});

async function digest(dir: string): Promise<Record<string, string>> {
  const files = await fs.readdir(dir, { recursive: true, withFileTypes: true });
  const entries: Record<string, string> = {};
  for (const entry of files) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    const stat = await fs.stat(file);
    entries[path.relative(dir, file)] = `${stat.size}:${stat.mtimeMs}`;
  }
  return entries;
}
