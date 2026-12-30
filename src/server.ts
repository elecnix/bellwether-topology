// The server: one collector loop, one read-only HTTP surface, and an event
// stream the page listens to. There is no route that can spawn, message,
// restart, retire or free anything, and no request body is ever read. A user
// connection that arrives here can look and nothing else.

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SnapshotSource } from './topology/source.ts';
import type { DeltaBatch, TopologySnapshot } from './topology/types.ts';
import { sortSnapshot } from './topology/order.ts';
import { describeDeltas, diffSnapshots } from './topology/delta.ts';

const HEARTBEAT_MS = 15_000;

export interface CollectorOptions {
  source: SnapshotSource;
  pollMs?: number;
  /** How many polls a missing machine, agent or edge is held before it is announced gone. */
  holdPolls?: number;
}

/**
 * Polls the source, diffs each read against the last, and hands the batch to
 * every listener. The first read publishes a full snapshot; after that only
 * deltas travel, so a quiet fleet costs one line per poll at most.
 */
export class Collector {
  private readonly source: SnapshotSource;
  private readonly pollMs: number;
  private readonly holdPolls: number;
  private readonly listeners = new Set<(batch: DeltaBatch) => void>();
  private readonly missingSince = new Map<string, number>();
  private timer?: NodeJS.Timeout;
  private snapshot: TopologySnapshot | undefined;
  private revision = 0;
  private polls = 0;
  /** What the hold kept on the page in the last poll, so a reader can tell a converged snapshot from a changing one. */
  private readonly held = { machines: 0, agents: 0, edges: 0 };
  private lastPollAt?: string;
  private lastPollMs = 0;
  private lastError?: string;
  private running = false;

  constructor(options: CollectorOptions) {
    this.source = options.source;
    this.pollMs = options.pollMs ?? 1000;
    this.holdPolls = Math.max(1, options.holdPolls ?? 3);
  }

  get current(): { revision: number; snapshot: TopologySnapshot | undefined } {
    return { revision: this.revision, snapshot: this.snapshot };
  }

  health(): Record<string, unknown> {
    return {
      ok: this.lastError === undefined,
      source: this.source.name,
      paneCheck: this.snapshot?.source.paneCheck,
      /** Each herdr session on this machine and the panes it contributed. */
      paneSessions: this.snapshot?.machines.find((machine) => machine.self)?.herdrSessions ?? [],
      revision: this.revision,
      machines: this.snapshot?.machines.length ?? 0,
      agents: this.snapshot?.agents.length ?? 0,
      edges: this.snapshot?.edges.length ?? 0,
      held: { ...this.held },
      pollMs: this.pollMs,
      lastPollAt: this.lastPollAt,
      lastPollMs: this.lastPollMs,
      lastError: this.lastError,
      listeners: this.listeners.size,
    };
  }

  onChange(listener: (batch: DeltaBatch) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** One read, one diff, one broadcast when something changed. */
  async pollOnce(): Promise<void> {
    const started = performance.now();
    try {
      const fresh = await this.source.readSnapshot();
      this.polls += 1;
      const next = this.withHeld(fresh);
      const previous = this.snapshot;
      this.lastPollMs = Math.round((performance.now() - started) * 10) / 10;
      this.lastPollAt = next.at;
      this.lastError = undefined;
      if (!previous) {
        this.snapshot = next;
        this.revision += 1;
        this.publish({ revision: this.revision, at: next.at, deltas: [], events: [`collected ${next.machines.length} machines and ${next.agents.length} agents`] });
        return;
      }
      const deltas = diffSnapshots(previous, next);
      if (deltas.length === 0) return;
      this.snapshot = next;
      this.revision += 1;
      this.publish({
        revision: this.revision,
        at: next.at,
        deltas,
        events: describeDeltas(deltas, previous, next),
      });
    } catch (error) {
      this.lastPollMs = Math.round((performance.now() - started) * 10) / 10;
      this.lastPollAt = new Date().toISOString();
      this.lastError = (error as Error).message;
    }
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    const tick = async (): Promise<void> => {
      if (!this.running) return;
      await this.pollOnce();
      if (!this.running) return;
      this.timer = setTimeout(() => void tick(), this.pollMs);
      this.timer.unref?.();
    };
    void tick();
  }

  stop(): void {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private publish(batch: DeltaBatch): void {
    for (const listener of this.listeners) {
      try {
        listener(batch);
      } catch {
        // A listener that went away must not stop the poll.
      }
    }
  }

  /**
   * A record that misses one poll is not gone. Keep the previous copy of a
   * machine, agent or edge until it has been absent for `holdPolls`, so only a
   * real disappearance reaches the feed. A record that returns clears its hold.
   */
  private withHeld(fresh: TopologySnapshot): TopologySnapshot {
    this.held.machines = 0;
    this.held.agents = 0;
    this.held.edges = 0;
    const previous = this.snapshot;
    if (!previous) return fresh;
    const machines = new Map(fresh.machines.map((machine) => [machine.id, machine]));
    const agents = new Map(fresh.agents.map((agent) => [agent.id, agent]));
    const edges = new Map(fresh.edges.map((edge) => [edge.id, edge]));

    /** Keeps one missing record on the page while its window lasts, and counts it. */
    const hold = <T extends { id: string }>(kind: string, entity: T, target: Map<string, T>): number => {
      const key = `${kind}:${entity.id}`;
      if (target.has(entity.id)) {
        this.missingSince.delete(key);
        return 0;
      }
      const since = this.missingSince.get(key) ?? this.polls;
      this.missingSince.set(key, since);
      if (this.polls - since < this.holdPolls) {
        target.set(entity.id, entity);
        return 1;
      }
      this.missingSince.delete(key);
      return 0;
    };

    for (const machine of previous.machines) this.held.machines += hold('machine', machine, machines);
    for (const agent of previous.agents) this.held.agents += hold('agent', agent, agents);
    for (const edge of previous.edges) this.held.edges += hold('edge', edge, edges);

    return sortSnapshot({
      ...fresh,
      machines: [...machines.values()],
      agents: [...agents.values()],
      edges: [...edges.values()],
    });
  }
}

export interface ServerOptions extends CollectorOptions {
  host?: string;
  port?: number;
  /** Where index.html, style.css and build/app.js live. */
  staticDir?: string;
}

export interface TopologyServer {
  readonly collector: Collector;
  readonly server: http.Server;
  listen(): Promise<{ host: string; port: number }>;
  close(): Promise<void>;
}

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
};

/** The whole page surface. Anything not listed answers 404, so no path is a file path. */
const STATIC_ROUTES = new Map([
  ['/', 'index.html'],
  ['/index.html', 'index.html'],
  ['/style.css', 'style.css'],
  ['/build/app.js', 'build/app.js'],
  ['/favicon.svg', 'favicon.svg'],
]);

function sseHeaders(response: http.ServerResponse): void {
  response.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  response.write('retry: 2000\n\n');
}

function send(response: http.ServerResponse, event: string, data: unknown): void {
  response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export function createServer(options: ServerOptions): TopologyServer {
  const collector = new Collector(options);
  const host = options.host ?? '127.0.0.1';
  const staticDir = options.staticDir ?? path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
  const streams = new Set<http.ServerResponse>();
  let heartbeat: NodeJS.Timeout | undefined;

  const unsubscribe = collector.onChange((batch) => {
    for (const stream of streams) {
      try {
        if (batch.deltas.length > 0) send(stream, 'delta', batch);
        else send(stream, 'snapshot', { ...batch, snapshot: collector.current.snapshot });
      } catch {
        streams.delete(stream);
      }
    }
  });

  function staticFile(requestPath: string, response: http.ServerResponse, head: boolean): void {
    const name = STATIC_ROUTES.get(requestPath);
    if (!name) {
      response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      response.end(head ? undefined : 'not found\n');
      return;
    }
    void fs.readFile(path.join(staticDir, name)).then(
      (body) => {
        response.writeHead(200, {
          'Content-Type': CONTENT_TYPES[path.extname(name)] ?? 'application/octet-stream',
          'Content-Length': body.byteLength,
          'Cache-Control': 'no-cache',
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
          'Content-Security-Policy':
            "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        });
        response.end(head ? undefined : body);
      },
      () => {
        response.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        response.end(head ? undefined : `missing ${name}; run npm run build\n`);
      },
    );
  }

  const server = http.createServer((request, response) => {
    // Read-only by construction: every method but GET and HEAD is refused before a route is chosen.
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' });
      response.end(`this view cannot act: ${request.method ?? 'that method'} is not served\n`);
      request.resume();
      return;
    }
    const head = request.method === 'HEAD';
    const url = new URL(request.url ?? '/', 'http://localhost');
    const route = url.pathname;

    if (route === '/api/health') {
      const body = JSON.stringify(collector.health());
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      response.end(head ? undefined : body);
      return;
    }

    if (route === '/api/snapshot') {
      const { revision, snapshot } = collector.current;
      if (!snapshot) {
        response.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        response.end(head ? undefined : JSON.stringify({ error: collector.health()['lastError'] ?? 'no snapshot yet' }));
        return;
      }
      const body = JSON.stringify({ revision, at: snapshot.at, snapshot });
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      response.end(head ? undefined : body);
      return;
    }

    if (route === '/api/events') {
      if (head) {
        response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        response.end();
        return;
      }
      sseHeaders(response);
      streams.add(response);
      const { revision, snapshot } = collector.current;
      if (snapshot) send(response, 'snapshot', { revision, at: snapshot.at, snapshot, deltas: [], events: [] });
      else send(response, 'warning', { message: collector.health()['lastError'] ?? 'the first read has not finished' });
      request.on('close', () => {
        streams.delete(response);
      });
      return;
    }

    staticFile(route, response, head);
  });

  server.on('connection', (socket) => {
    socket.setNoDelay(true);
  });

  return {
    collector,
    server,
    async listen() {
      await collector.pollOnce();
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(options.port ?? 4780, host, () => {
          server.removeListener('error', reject);
          resolve();
        });
      });
      collector.start();
      heartbeat = setInterval(() => {
        // A named event, not a comment: a page that is connected to a quiet
        // fleet can tell a live stream from one that has gone silent.
        const revision = collector.current.revision;
        for (const stream of streams) {
          try {
            send(stream, 'ping', { revision });
          } catch {
            streams.delete(stream);
          }
        }
      }, HEARTBEAT_MS);
      heartbeat.unref?.();
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : (options.port ?? 4780);
      return { host, port };
    },
    async close() {
      collector.stop();
      unsubscribe();
      if (heartbeat) clearInterval(heartbeat);
      for (const stream of streams) stream.end();
      streams.clear();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
