// The collector's source, as Bellwether exists today: the registry files under
// ~/.bellwether read once per poll, plus the daemon's read-only `relay-status`
// request for live link state. Nothing here writes, and no request this file
// sends can change an agent.
//
// Cost: one poll stats a few dozen files and re-parses only those that changed,
// which measured 6 ms cold and under 1 ms warm on a fleet of 27 sessions and
// 311 children, plus about 1 ms for the relay-status answer. That is why it
// polls at 1 Hz without loading the machine.

import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { LivePanes, RawChild, RawFreed, RawParent, RawPeerBook, RawRegistry, RawRelayChild, RawRelayLink, RawRelayMemory, TopologySource } from './source.ts';
import type { MachineMetrics } from './metrics.ts';
import { buildSnapshot } from './snapshot.ts';
import { sampleMetrics } from './metrics.ts';
import type { TopologySnapshot } from './types.ts';

export type PaneSource = () => Promise<LivePanes | null>;

export interface RegistrySourceOptions {
  /** The Bellwether home to read. Defaults to $BELLWETHER_HOME, then ~/.bellwether. */
  home?: string;
  /** The daemon socket. Defaults to <home>/daemon.sock. */
  socketPath?: string;
  /** How long the relay-status request may take. */
  relayTimeoutMs?: number;
  /**
   * How long a last good relay-status answer survives a missed socket poll.
   * Without this, a busy daemon makes a machine fall back to `unknown` for one
   * poll and turns the change feed into a flap.
   */
  relayGraceMs?: number;
  /** Keep exited agents and disconnected sessions instead of dropping them. */
  includeExited?: boolean;
  /** Ask this machine's herdr for its live panes. Unset means no pane check. */
  paneSource?: PaneSource;
  /** How long one pane answer is reused, so a 1 Hz poll does not spawn herdr every second. */
  paneCacheMs?: number;
  /**
   * A recorded relay-status answer, for tests and for a page served from a
   * captured registry. Live use leaves it unset and asks the socket.
   */
  relayStatusFile?: string;
  /**
   * Where this machine's Claude Code sessions keep the handle their identity
   * tooling minted, one file per session id. Unset means this collector claims
   * no handle, which is what a replay of a recording needs. The plugin writes
   * it under $CLAUDE_AGENT_IDENTITY_DIR, then ~/.claude/handles.
   */
  identityDir?: string;
  /**
   * The label this machine answers to on the page, when the view it serves is
   * one a machine pushes to another. A laptop's hostname follows its DHCP
   * lease, so the machine that needs a stable name says it here rather than
   * the collector guessing from a record.
   */
  label?: string;
  /**
   * Where this machine's own load, memory and swap reading comes from. A
   * recorded fixture passes a source that answers nothing, so a replay does not
   * pick up the numbers of the machine running the test.
   */
  metrics?: () => Promise<MachineMetrics | undefined>;
}

interface CachedFile {
  mtimeMs: number;
  size: number;
  value: unknown;
}

function bellwetherHome(explicit?: string): string {
  return explicit ?? process.env['BELLWETHER_HOME'] ?? path.join(os.homedir(), '.bellwether');
}

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;

const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const str = (value: unknown): string | undefined => (typeof value === 'string' && value.length > 0 ? value : undefined);
/** The shape the agent-identity plugin mints: cc-<adjective>-<noun>-<two digits>. */
const HANDLE = /^cc-[a-z]+-[a-z]+-\d{1,3}$/;
const num = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
const bool = (value: unknown): boolean | undefined => (typeof value === 'boolean' ? value : undefined);

function sessionIdOf(value: unknown): string | undefined {
  const record = asRecord(value);
  if (record) return str(record['kind']) === 'id' ? str(record['value']) : undefined;
  return str(value);
}

function toChild(value: unknown): RawChild | undefined {
  const record = asRecord(value);
  const id = str(record?.['id']);
  if (!record || !id) return undefined;
  return {
    id,
    name: str(record['name']) ?? id,
    agentName: str(record['agentName']),
    kind: str(record['kind']) ?? 'unknown',
    harness: str(record['harness']),
    host: str(record['host']),
    paneId: str(record['paneId']),
    workspaceId: str(record['workspaceId']),
    origin: str(record['origin']),
    startedAt: str(record['startedAt']),
    lastStatus: str(record['lastStatus']),
    statusChangedAt: str(record['statusChangedAt']),
    exitedAt: str(record['exitedAt']),
    depth: num(record['depth']),
    retiredAt: str(record['retiredAt']),
    sessionId: sessionIdOf(record['session']),
  };
}

function toFreed(value: unknown): RawFreed | undefined {
  const record = asRecord(value);
  const id = str(record?.['id']);
  const freedAt = str(record?.['freedAt']);
  if (!record || !id || !freedAt) return undefined;
  return {
    id,
    name: str(record['name']) ?? id,
    kind: str(record['kind']) ?? 'unknown',
    harness: str(record['harness']),
    host: str(record['host']),
    paneId: str(record['paneId']),
    startedAt: str(record['startedAt']),
    freedAt,
    freedBy: str(record['freedBy']) ?? 'unknown',
  };
}

function toParent(value: unknown): RawParent | undefined {
  const record = asRecord(value);
  const id = str(record?.['id']);
  if (!record || !id) return undefined;
  return {
    id,
    harness: str(record['harness']) ?? 'unknown',
    session: str(record['session']) ?? id,
    host: str(record['host']) ?? '',
    agentName: str(record['agentName']),
    label: str(record['label']),
    machineId: str(record['machineId']),
    paneId: str(record['paneId']),
    workspaceId: str(record['workspaceId']),
    depth: num(record['depth']) ?? 0,
    childId: str(record['childId']),
    children: asArray(record['children']).flatMap((child) => toChild(child) ?? []),
    freed: asArray(record['freed']).flatMap((freed) => toFreed(freed) ?? []),
    disconnectedAt: str(record['disconnectedAt']),
    updatedAt: str(record['updatedAt']),
  };
}

function toPeerBook(value: unknown): RawPeerBook | undefined {
  const record = asRecord(value);
  const address = str(record?.['address']);
  if (!record || !address) return undefined;
  const freed = asRecord(record['freed']);
  return {
    address,
    name: str(record['name']) ?? address,
    peers: asArray(record['peers']).flatMap((peer) => {
      const entry = asRecord(peer);
      const peerAddress = str(entry?.['address']);
      if (!entry || !peerAddress) return [];
      return [
        {
          address: peerAddress,
          name: str(entry['name']),
          relation: str(entry['relation']),
          since: str(entry['since']),
          host: str(entry['host']),
          kind: str(entry['kind']),
          registryId: str(entry['registryId']),
        },
      ];
    }),
    freed: freed
      ? {
          at: str(freed['at']),
          by: str(freed['by']),
          byName: str(freed['byName']),
          name: str(freed['name']),
          kind: str(freed['kind']),
          host: str(freed['host']),
        }
      : undefined,
  };
}

function toRelayChild(value: unknown): RawRelayChild | undefined {
  const record = asRecord(value);
  const childId = str(record?.['childId']);
  const parentId = str(record?.['parentId']);
  if (!record || !childId || !parentId) return undefined;
  return {
    childId,
    parentId,
    name: str(record['name']) ?? childId,
    kind: str(record['kind']) ?? 'unknown',
    paneId: str(record['paneId']),
    registeredAt: str(record['registeredAt']) ?? '',
    parentHost: str(record['parentHost']),
    lastForwardedAt: str(record['lastForwardedAt']),
    retiredAt: str(record['retiredAt']),
    adopted: bool(record['adopted']),
  };
}

function toRelayMemory(value: unknown): Record<string, RawRelayMemory> {
  const record = asRecord(value);
  const memory: Record<string, RawRelayMemory> = {};
  if (!record) return memory;
  for (const [host, entry] of Object.entries(record)) {
    const state = asRecord(entry);
    if (!state) continue;
    memory[host] = {
      target: str(state['target']),
      lastDrainAt: str(state['lastDrainAt']),
      lastConnectedAt: str(state['lastConnectedAt']),
      lastError: str(state['lastError']),
    };
  }
  return memory;
}

function toRelayLink(value: unknown): RawRelayLink | undefined {
  const record = asRecord(value);
  const host = str(record?.['host']);
  const status = str(record?.['status']);
  if (!record || !host || !status) return undefined;
  if (status !== 'connecting' && status !== 'connected' && status !== 'reconnecting') return undefined;
  return {
    host,
    status,
    since: str(record['since']),
    target: str(record['target']),
    attempts: num(record['attempts']),
    lastConnectedAt: str(record['lastConnectedAt']),
    lastDrainAt: str(record['lastDrainAt']),
    lastError: str(record['lastError']),
    farVersion: str(record['farVersion']),
    children: asArray(record['children']).flatMap((id) => str(id) ?? []),
  };
}

export class RegistrySource implements TopologySource {
  readonly name = 'registry';
  private readonly home: string;
  private readonly socketPath: string;
  private readonly relayTimeoutMs: number;
  private readonly relayGraceMs: number;
  private readonly relayStatusFile?: string;
  private readonly includeExited: boolean;
  private readonly paneSource?: PaneSource;
  private readonly paneCacheMs: number;
  private readonly identityDir?: string;
  private readonly metricsSource: () => Promise<MachineMetrics | undefined>;
  private readonly label?: string;
  private relayLinks: RawRelayLink[] | null = null;
  private relayLinksAt = 0;
  private paneCache?: { answer: LivePanes | null; at: number; error?: string };
  private readonly cache = new Map<string, CachedFile>();
  /** Handles already read, kept for the session's life: the plugin writes a session's handle once. */
  private readonly handles = new Map<string, string>();

  constructor(options: RegistrySourceOptions = {}) {
    this.home = bellwetherHome(options.home);
    this.socketPath = options.socketPath ?? path.join(this.home, 'daemon.sock');
    this.relayTimeoutMs = options.relayTimeoutMs ?? 500;
    this.relayGraceMs = options.relayGraceMs ?? 10_000;
    this.relayStatusFile = options.relayStatusFile;
    this.includeExited = options.includeExited ?? false;
    this.paneSource = options.paneSource;
    this.paneCacheMs = options.paneCacheMs ?? 3000;
    this.identityDir = options.identityDir;
    this.metricsSource = options.metrics ?? sampleMetrics;
    this.label = options.label;
  }

  async read(): Promise<RawRegistry> {
    const unreadable: string[] = [];
    const readAt = new Date().toISOString();

    const [parents, peerBooks, relayChildren, relayMemory, machineId] = await Promise.all([
      this.readDir(path.join(this.home, 'parents'), unreadable, toParent),
      this.readDir(path.join(this.home, 'peers'), unreadable, toPeerBook),
      this.readDir(path.join(this.home, 'relay', 'children'), unreadable, toRelayChild),
      this.readJson(path.join(this.home, 'relay', 'hosts.json'), unreadable).then(toRelayMemory),
      this.readText(path.join(this.home, 'machine-id'), unreadable),
    ]);

    const self = this.selfLabel(parents, machineId);

    const handles = await this.readIdentityHandles(parents);

    // A machine's own reading, once per poll. A failure is no reading, not a zero.
    const [relay, panes, metrics] = await Promise.all([
      this.readRelayLinks(unreadable),
      this.readPanes(),
      this.metricsSource().catch(() => undefined),
    ]);

    return {
      readAt,
      home: this.home,
      machineId: machineId?.trim() ?? '',
      self,
      parents,
      peerBooks,
      relayChildren,
      relayMemory,
      relayLinks: relay.links,
      relayLinksError: relay.error,
      livePanes: panes.answer === null ? null : panes.answer?.panes,
      ...(panes.answer?.sessions ? { liveSessions: panes.answer.sessions } : {}),
      livePanesError: panes.error,
      ...(Object.keys(handles).length > 0 ? { identityHandles: handles } : {}),
      unreadable,
      ...(metrics ? { metrics } : {}),
    };
  }

  /** The same read, turned into the fleet one collector serves. */
  async readSnapshot(): Promise<TopologySnapshot> {
    return buildSnapshot(await this.read(), { includeExited: this.includeExited });
  }


  /** The pane answer the next read uses, from the same cache, so a federated read can judge a peer's record that claims this machine. */
  async panes(): Promise<LivePanes | null | undefined> {
    return (await this.readPanes()).answer;
  }

  /**
   * The label this machine carries now, preferring a label given on the command
   * line, then the host of the newest record that carries this home's machine
   * id. A home that has not recorded an id, or has no record yet, falls back to
   * the most common host and then to the hostname.
   */
  private selfLabel(parents: RawParent[], machineId: string | undefined): string {
    if (this.label) return this.label;
    const own = this.ownRecords(parents, machineId);
    const newest = [...own].sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))[0];
    const named = newest?.host.trim();
    if (named) return named;
    return mostCommon(parents.map((parent) => parent.host).filter((host) => host.length > 0)) ?? os.hostname().toLowerCase();
  }

  /**
   * Records that belong to this machine. A record that carries the home's
   * machine id answers by that id, so a hostname that followed its DHCP lease
   * changes nothing. A record an older release wrote carries no id and answers
   * by the hostname it was written under.
   */
  private ownRecords(parents: RawParent[], machineId: string | undefined): RawParent[] {
    const id = machineId?.trim();
    const here = os.hostname().trim().toLowerCase();
    return parents.filter((parent) =>
      id && parent.machineId ? parent.machineId === id : parent.host.trim().toLowerCase() === here,
    );
  }

  /**
   * The handle each Claude Code session on this machine signs with, by session
   * id. The agent-identity plugin writes one file per session id, named by the
   * id and holding the handle, and Claude Code keeps that id across a resume,
   * so the file outlives the process that drew it. Only a file whose first line
   * is a handle counts: a store can hold other files beside them.
   */
  private async readIdentityHandles(parents: RawParent[]): Promise<Record<string, string>> {
    const dir = this.identityDir;
    const found: Record<string, string> = {};
    if (!dir) return found;
    for (const parent of parents) {
      // Claude Code is spelled either way by the records this view reads, and
      // only a Claude Code session has a handle in this store.
      if (parent.harness.replace(/[-_]/g, '').toLowerCase() !== 'claudecode') continue;
      const session = parent.session.trim();
      if (session.length === 0) continue;
      const known = this.handles.get(session);
      if (known) {
        found[session] = known;
        continue;
      }
      let text: string;
      try {
        text = await fs.readFile(path.join(dir, session), 'utf8');
      } catch {
        // A session whose plugin wrote no handle, or no store at all, is not an error.
        continue;
      }
      const handle = (text.split('\n', 1)[0] ?? '').trim();
      if (!HANDLE.test(handle)) continue;
      this.handles.set(session, handle);
      found[session] = handle;
    }
    return found;
  }

  private async readDir<T>(dir: string, unreadable: string[], parse: (value: unknown) => T | undefined): Promise<T[]> {
    let names: string[];
    try {
      names = (await fs.readdir(dir)).filter((name) => name.endsWith('.json'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') unreadable.push(`${dir}: ${(error as Error).message}`);
      return [];
    }
    names.sort();
    const values: T[] = [];
    for (const name of names) {
      const file = path.join(dir, name);
      const value = await this.readJson(file);
      if (value === undefined) continue;
      const parsed = parse(value);
      if (parsed === undefined) unreadable.push(`${file}: not a record this view reads`);
      else values.push(parsed);
    }
    return values;
  }

  private async readText(file: string, unreadable?: string[]): Promise<string | undefined> {
    try {
      return await fs.readFile(file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') unreadable?.push(`${file}: ${(error as Error).message}`);
      return undefined;
    }
  }

  /** Parses a file once and reuses the value while its mtime and size hold. */
  private async readJson(file: string, unreadable?: string[]): Promise<unknown> {
    let stat;
    try {
      stat = await fs.stat(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') unreadable?.push(`${file}: ${(error as Error).message}`);
      this.cache.delete(file);
      return undefined;
    }
    const cached = this.cache.get(file);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.value;
    try {
      const value = JSON.parse(await fs.readFile(file, 'utf8')) as unknown;
      this.cache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, value });
      return value;
    } catch (error) {
      unreadable?.push(`${file}: ${(error as Error).message}`);
      return undefined;
    }
  }

  /** One pane answer per cache window; null means herdr could not be asked. */
  private async readPanes(): Promise<{ answer: LivePanes | null | undefined; error?: string }> {
    if (!this.paneSource) return { answer: undefined };
    const now = Date.now();
    if (this.paneCache && now - this.paneCache.at < this.paneCacheMs) {
      return { answer: this.paneCache.answer, error: this.paneCache.error };
    }
    try {
      const answer = await this.paneSource();
      this.paneCache = { answer, at: now };
      return { answer };
    } catch (error) {
      const message = (error as Error).message;
      this.paneCache = { answer: null, at: now, error: message };
      return { answer: null, error: message };
    }
  }

  private async readRelayLinks(unreadable: string[]): Promise<{ links: RawRelayLink[] | null; error?: string }> {
    if (this.relayStatusFile) {
      const value = await this.readJson(this.relayStatusFile, unreadable);
      const record = asRecord(value);
      const hosts = asArray(record?.['hosts']).flatMap((host) => toRelayLink(host) ?? []);
      return { links: hosts };
    }
    try {
      const answer = await this.askRelayStatus();
      this.relayLinks = answer;
      this.relayLinksAt = Date.now();
      return { links: answer };
    } catch (error) {
      const message = (error as Error).message;
      // A missed poll is not a machine going away. Keep the last good answer
      // for a short grace period; after that, memory describes the links.
      if (this.relayLinks && Date.now() - this.relayLinksAt <= this.relayGraceMs) {
        return { links: this.relayLinks, error: message };
      }
      return { links: null, error: message };
    }
  }

  /**
   * The daemon's `relay-status` request: one JSON line, one JSON line back,
   * no hello and no side effect. An older daemon that does not serve it
   * answers `unknown_type`, and the view falls back to the memory file.
   */
  private askRelayStatus(): Promise<RawRelayLink[]> {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection(this.socketPath);
      let buffer = '';
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error(`the daemon did not answer relay-status within ${this.relayTimeoutMs} ms`));
      }, this.relayTimeoutMs);
      timer.unref?.();
      socket.setEncoding('utf8');
      socket.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      socket.on('data', (chunk: string) => {
        buffer += chunk;
        const index = buffer.indexOf('\n');
        if (index < 0) return;
        clearTimeout(timer);
        socket.end();
        try {
          const reply = asRecord(JSON.parse(buffer.slice(0, index)));
          if (reply?.['type'] === 'relay-status') {
            resolve(asArray(reply['hosts']).flatMap((host) => toRelayLink(host) ?? []));
          } else if (reply?.['type'] === 'error') {
            reject(new Error(`the daemon answered ${String(reply['code'])}: ${String(reply['message'])}`));
          } else {
            reject(new Error(`the daemon answered ${String(reply?.['type'])} to relay-status`));
          }
        } catch (error) {
          reject(error as Error);
        }
      });
      socket.write(`${JSON.stringify({ type: 'relay-status', id: 'topology' })}\n`);
    });
  }
}

function mostCommon(values: string[]): string | undefined {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  let best: string | undefined;
  let bestCount = 0;
  for (const [value, count] of counts) {
    if (count > bestCount) {
      best = value;
      bestCount = count;
    }
  }
  return best;
}
