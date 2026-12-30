import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Collector, createServer } from '../src/server.ts';
import type { SnapshotSource } from '../src/topology/source.ts';
import type { RawRegistry } from '../src/topology/source.ts';
import { buildSnapshot } from '../src/topology/snapshot.ts';
import { readRaw } from './helpers.ts';

/** A source a test can move forward by hand, keeping the real recorded fleet. */
class MovableSource implements SnapshotSource {
  readonly name = 'fixture';
  raw: RawRegistry;
  constructor(raw: RawRegistry) {
    this.raw = raw;
  }
  async readSnapshot() {
    return buildSnapshot(structuredClone(this.raw));
  }
}

async function start() {
  const source = new MovableSource(await readRaw());
  const app = createServer({ source, pollMs: 100, port: 0 });
  const { port } = await app.listen();
  const base = `http://127.0.0.1:${port}`;
  return { app, source, base };
}

test('serves the page, the snapshot and the health line', async () => {
  const { app, base } = await start();
  try {
    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type') ?? '', /text\/html/);
    assert.match(await page.text(), /Bellwether fleet/);

    const script = await fetch(`${base}/build/app.js`);
    assert.equal(script.status, 200, 'the page bundle is built');

    const snapshot = await fetch(`${base}/api/snapshot`);
    assert.equal(snapshot.status, 200);
    const body = (await snapshot.json()) as { revision: number; snapshot: { agents: unknown[]; machines: unknown[] } };
    assert.equal(body.revision, 1);
    assert.equal(body.snapshot.agents.length, 39);
    assert.equal(body.snapshot.machines.length, 5);

    const health = (await (await fetch(`${base}/api/health`)).json()) as Record<string, unknown>;
    assert.equal(health['ok'], true);
    assert.equal(health['source'], 'fixture');
    assert.equal(health['revision'], 1);
  } finally {
    await app.close();
  }
});

test('refuses every act, and every method but GET and HEAD', async () => {
  const { app, base } = await start();
  try {
    for (const act of ['spawn', 'message', 'restart', 'retire', 'free']) {
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
        const response = await fetch(`${base}/api/${act}`, { method, body: '{"child":"x"}' });
        assert.equal(response.status, 405, `${method} /api/${act} must be refused`);
        assert.equal(response.headers.get('allow'), 'GET, HEAD');
      }
      const read = await fetch(`${base}/api/${act}`);
      assert.equal(read.status, 404, `there is no GET /api/${act}`);
    }
    const unknown = await fetch(`${base}/package.json`);
    assert.equal(unknown.status, 404, 'the static surface is an allowlist, not a directory');
  } finally {
    await app.close();
  }
});

test('sends a snapshot on connect, then only deltas as the fleet changes', async () => {
  const { app, source, base } = await start();
  const controller = new AbortController();
  try {
    const response = await fetch(`${base}/api/events`, { signal: controller.signal });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/);
    const reader = response.body?.getReader();
    assert.ok(reader);
    const decoder = new TextDecoder();
    let buffer = '';

    const nextEvent = async (name: string, deadline = Date.now() + 4000): Promise<Record<string, unknown>> => {
      while (Date.now() < deadline) {
        const index = buffer.indexOf('\n\n');
        if (index >= 0) {
          const block = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          const event = /^event: (.+)$/m.exec(block)?.[1];
          const data = /^data: (.+)$/m.exec(block)?.[1];
          if (event === name && data) return JSON.parse(data) as Record<string, unknown>;
          continue;
        }
        const chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
      }
      throw new Error(`no ${name} event within the deadline`);
    };

    const first = await nextEvent('snapshot');
    assert.equal(first['revision'], 1);
    assert.ok(first['snapshot'], 'the first event carries the whole fleet');

    const parent = source.raw.parents.reduce((best, entry) => (entry.children.length > best.children.length ? entry : best));
    parent.children.push({
      id: 'ffeeddccbbaa9988',
      name: 'sse-probe',
      kind: 'pi',
      harness: 'pi',
      host: 'local',
      paneId: 'w98:p1',
      startedAt: '2026-11-28T20:20:00.000Z',
      lastStatus: 'working',
      statusChangedAt: '2026-11-28T20:20:00.000Z',
      depth: parent.depth + 1,
    });

    const delta = await nextEvent('delta');
    assert.equal(delta['revision'], 2);
    assert.ok(Array.isArray(delta['deltas']));
    const events = delta['events'] as string[];
    assert.ok(events.some((line) => line.includes('sse-probe') && line.includes('child of')), events.join('\n'));
    assert.ok(!('snapshot' in delta), 'an update is a delta, not a second copy of the fleet');
  } finally {
    controller.abort();
    await app.close();
  }
});

test('the health line names each herdr session and the panes it contributed', async () => {
  const raw = await readRaw();
  const source = new MovableSource({
    ...raw,
    livePanes: [{ paneId: 'w1M:p2', status: 'idle', server: 'default' }],
    liveSessions: [
      { name: 'default', panes: 1 },
      { name: 'hosttest', panes: 0 },
    ],
  });
  const collector = new Collector({ source });
  await collector.pollOnce();
  const health = collector.health();
  assert.equal(health['paneCheck'], 'herdr');
  assert.deepEqual(health['paneSessions'], [
    { name: 'default', panes: 1 },
    { name: 'hosttest', panes: 0 },
  ]);
});
