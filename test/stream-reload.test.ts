import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from '../src/server.ts';
import { createStreamWatchdog } from '../src/web/watchdog.ts';
import { buildSnapshot } from '../src/topology/snapshot.ts';
import type { RawRegistry, SnapshotSource } from '../src/topology/source.ts';
import { readRaw } from './helpers.ts';

/** A source the test can read through the real collector, frozen at a fixture. */
class FixtureSource implements SnapshotSource {
  readonly name = 'fixture';
  private readonly raw: RawRegistry;
  constructor(raw: RawRegistry) {
    this.raw = raw;
  }
  async readSnapshot() {
    return buildSnapshot(structuredClone(this.raw));
  }
}

/** The events of one real stream, split into `event:` and `data:` pairs. */
function readStream(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const pump = async (): Promise<boolean> => {
    const chunk = await reader.read();
    if (chunk.done) return false;
    buffer += decoder.decode(chunk.value, { stream: true });
    return true;
  };
  return {
    /** The next named event, skipping the stream's comment heartbeats. */
    async next(): Promise<{ event: string; data: string }> {
      for (;;) {
        const index = buffer.indexOf('\n\n');
        if (index >= 0) {
          const block = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          const event = /^event: (.+)$/m.exec(block)?.[1];
          const data = /^data: (.+)$/m.exec(block)?.[1];
          if (event && data) return { event, data };
          continue;
        }
        if (!(await pump())) throw new Error('the stream ended before it named an event');
      }
    },
    /** Wait until the server has ended the stream. */
    async closed(): Promise<void> {
      while (await pump()) {
        // Drain the last events; the point is the end of the body.
      }
    },
  };
}

test('a stream the server kills reloads the page after a minute, not before', async () => {
  const source = new FixtureSource(await readRaw());
  const app = createServer({ source, pollMs: 100, port: 0 });
  let closed = false;
  let now = 0;
  let reloads = 0;
  const watchdog = createStreamWatchdog({
    now: () => now,
    reload: () => {
      reloads += 1;
    },
  });
  try {
    const { port } = await app.listen();
    const response = await fetch(`http://127.0.0.1:${port}/api/events`);
    assert.equal(response.status, 200);
    assert.ok(response.body, 'the event stream has a body');
    const stream = readStream(response.body);

    const first = await stream.next();
    assert.equal(first.event, 'snapshot', 'the page hears the current fleet first');
    watchdog.opened();
    watchdog.sawEvent();

    await app.close();
    closed = true;
    await stream.closed();
    watchdog.closed();

    now += 5_000;
    watchdog.tick();
    assert.equal(reloads, 0, 'five seconds after the stream dies the page keeps its snapshot');
    assert.equal(watchdog.status(), 'reconnecting');

    now += 85_000;
    watchdog.tick();
    assert.equal(reloads, 1, 'ninety seconds after the stream dies the kiosk asks for a reload');
    assert.equal(watchdog.status(), 'reloading');
  } finally {
    if (!closed) await app.close();
  }
});
