// The inbox a machine that nothing may dial pushes its snapshot into. A push
// arrives as one file per sending machine, written under a temporary name and
// renamed, so a reader never sees half a JSON document. The file carries the
// time it arrived here, recorded by the machine that received it: that is the
// only clock this collector can trust for a machine it cannot ask.
//
// Nothing here reads a network, and nothing here writes over an old file: a
// later push replaces the earlier one, and the collector only ever reads.

import fs from 'node:fs/promises';
import path from 'node:path';
import type { Agent, Edge, Machine, TopologySnapshot } from './types.ts';

/** One push as it landed: the snapshot the machine sent, and when it reached this home. */
export interface Received {
  /** ISO instant, from the receiving machine's clock. */
  receivedAt: string;
  snapshot: TopologySnapshot;
  /** The file the push was read from, for a reader that wants to look. */
  file: string;
  /** The sender's label, for the source health line. */
  from: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Whether a value is a snapshot this view can merge: the arrays the page
 * draws, a source that names the machine, and a schema this build reads.
 */
export function isTopologySnapshot(value: unknown): value is TopologySnapshot {
  if (!isRecord(value)) return false;
  if (typeof value['schema'] !== 'number' || typeof value['at'] !== 'string') return false;
  const source = value['source'];
  if (!isRecord(source) || typeof source['self'] !== 'string') return false;
  const arrays: [string, unknown][] = [
    ['machines', value['machines']],
    ['agents', value['agents']],
    ['edges', value['edges']],
  ];
  for (const [name, list] of arrays) {
    if (!Array.isArray(list)) return false;
    for (const entry of list) {
      if (!isRecord(entry) || typeof entry['id'] !== 'string') return false;
      if (name === 'agents' && (typeof entry['machine'] !== 'string' || typeof entry['name'] !== 'string')) return false;
      if (name === 'edges' && (typeof entry['from'] !== 'string' || typeof entry['to'] !== 'string')) return false;
    }
  }
  return true;
}

/** A sender's own name for itself, made safe for a file name. */
export function inboxName(snapshot: TopologySnapshot): string {
  const label = snapshot.source.self.trim().length > 0 ? snapshot.source.self : snapshot.source.machineId;
  const safe = label
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return safe.length > 0 ? safe : 'unknown';
}

/** One machine's push: one file, named for the machine, replaced atomically. */
export async function writeReceived(dir: string, snapshot: TopologySnapshot, receivedAt: Date): Promise<string> {
  if (!isTopologySnapshot(snapshot)) throw new Error('this is not a topology snapshot');
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, `${inboxName(snapshot)}.json`);
  const temporary = path.join(dir, `.${inboxName(snapshot)}.${process.pid}.tmp`);
  const body = `${JSON.stringify({ receivedAt: receivedAt.toISOString(), snapshot })}\n`;
  await fs.writeFile(temporary, body, { mode: 0o644 });
  await fs.rename(temporary, file);
  return file;
}

interface CachedPush {
  mtimeMs: number;
  size: number;
  entry: Received | { error: string; file: string };
}

/**
 * Reads every push in a directory, newest first. A file is parsed once per
 * change: a snapshot of a hundred agents arrives at one hertz, and re-parsing
 * it every poll would spend more than the read is worth.
 */
export class Inbox {
  private readonly dir: string;
  private readonly cache = new Map<string, CachedPush>();

  constructor(dir: string) {
    this.dir = dir;
  }

  get directory(): string {
    return this.dir;
  }

  async read(): Promise<Received[]> {
    let names: string[];
    try {
      names = (await fs.readdir(this.dir)).filter((name) => name.endsWith('.json') && !name.startsWith('.'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    const entries: Received[] = [];
    const seen = new Set<string>();
    for (const name of names.sort()) {
      const file = path.join(this.dir, name);
      seen.add(file);
      let stat;
      try {
        stat = await fs.stat(file);
      } catch {
        continue;
      }
      let cached = this.cache.get(file);
      if (!cached || cached.mtimeMs !== stat.mtimeMs || cached.size !== stat.size) {
        cached = { mtimeMs: stat.mtimeMs, size: stat.size, entry: await this.parse(file) };
        this.cache.set(file, cached);
      }
      if ('error' in cached.entry) {
        process.stderr.write(`bellwether topology: ${cached.entry.file}: ${cached.entry.error}\n`);
        continue;
      }
      entries.push(cached.entry);
    }
    for (const file of [...this.cache.keys()]) if (!seen.has(file)) this.cache.delete(file);
    return entries.sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
  }

  private async parse(file: string): Promise<Received | { error: string; file: string }> {
    try {
      const value = JSON.parse(await fs.readFile(file, 'utf8')) as unknown;
      if (!isRecord(value) || typeof value['receivedAt'] !== 'string' || !isTopologySnapshot(value['snapshot'])) {
        return { error: 'not a received snapshot', file };
      }
      const snapshot = value['snapshot'];
      return { receivedAt: value['receivedAt'], snapshot, file, from: snapshot.source.self };
    } catch (error) {
      return { error: (error as Error).message, file };
    }
  }
}

/** The machines, agents and edges one push carries, for the source health line. */
export function countsOf(snapshot: TopologySnapshot): { machines: number; agents: number; edges: number } {
  const machines: Machine[] = snapshot.machines;
  const agents: Agent[] = snapshot.agents;
  const edges: Edge[] = snapshot.edges;
  return { machines: machines.length, agents: agents.length, edges: edges.length };
}
