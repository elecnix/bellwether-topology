// The local herdr pane list, read once per poll at most. A pane that no longer
// exists is how the view tells a dead session from a record that simply carries
// no status. Nothing here writes to herdr or to the registry.
//
// herdr reaches its server through HERDR_SOCKET_PATH, and a service that starts
// without the operator's shell does not carry it. A host can run one server or
// several, and `herdr session list` names every running one with its socket. A
// pane belongs to the server that listed it, so this asks each of them and
// unions the answers, tagging every pane with its session. A union missing one
// server is not this machine's picture: it says null rather than let an
// unreadable session's agents look gone.

import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { LivePane, LivePanes, LiveSession } from './source.ts';

const run = promisify(execFile);

const SESSION_ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** One herdr server on this machine: the session it serves and its socket. */
export interface HerdrSession {
  name: string;
  socket: string;
}

/**
 * The harness session a pane runs, when herdr names one. herdr reports the
 * session file path for pi and for claude, and the id is the name of that file.
 * A path, or a bare id, both yield the id; anything else yields nothing.
 */
export function sessionIdOf(value: unknown): string | undefined {
  const text = typeof value === 'string' ? value : (value as { value?: unknown } | null)?.value;
  if (typeof text !== 'string') return undefined;
  return SESSION_ID.exec(text)?.[0]?.toLowerCase();
}

/**
 * Every running session `herdr session list --json` names, with the socket of
 * its server. A stopped session keeps a directory but answers nothing, so it is
 * not a server to ask.
 */
export function parseHerdrSessions(stdout: string): HerdrSession[] {
  const body = JSON.parse(stdout) as {
    sessions?: { name?: unknown; running?: unknown; socket_path?: unknown }[];
  };
  const sessions: HerdrSession[] = [];
  for (const session of body.sessions ?? []) {
    if (typeof session?.name !== 'string' || session.running !== true || typeof session.socket_path !== 'string') continue;
    sessions.push({ name: session.name, socket: session.socket_path });
  }
  return sessions;
}

/**
 * The session sockets this host keeps, for a herdr too old to list its sessions.
 * The default session keeps its socket beside the sessions directory rather than
 * in a directory of its own, and a host can run it as well as a named session, so
 * both are counted.
 */
async function sessionSockets(sessionsDir: string): Promise<HerdrSession[]> {
  const sessions: HerdrSession[] = [];
  const fallback = path.join(path.dirname(sessionsDir), 'herdr.sock');
  try {
    const stat = await fs.stat(fallback);
    if (stat.isSocket()) sessions.push({ name: 'default', socket: fallback });
  } catch {
    // This host runs no default session.
  }
  let names: string[];
  try {
    names = await fs.readdir(sessionsDir);
  } catch {
    return sessions;
  }
  for (const name of names.sort()) {
    const socket = path.join(sessionsDir, name, 'herdr.sock');
    try {
      const stat = await fs.stat(socket);
      if (stat.isSocket()) sessions.push({ name, socket });
    } catch {
      // A session directory with no running server is not a socket to ask.
    }
  }
  return sessions;
}

/** The herdr binaries a service with no login PATH may still find. */
function binaries(options: HerdrOptions, env: NodeJS.ProcessEnv): string[] {
  const home = env['HOME'] ?? os.homedir();
  return [options.binary ?? env['HERDR_BIN'] ?? env['HERDR_BIN_PATH'], 'herdr', path.join(home, '.local/bin/herdr')].filter(
    (candidate): candidate is string => typeof candidate === 'string' && candidate.length > 0,
  );
}

/** The sessions on this host, and the binary that named them when one did. */
interface SessionListing {
  sessions: HerdrSession[];
  /** The herdr that listed them, which is the one to ask for their panes. */
  binary?: string;
}

/** Every running session, from herdr's own list, or from the sockets on disk. */
async function runningSessions(sessionsDir: string, candidates: string[], env: NodeJS.ProcessEnv): Promise<SessionListing> {
  for (const binary of candidates) {
    try {
      const { stdout } = await run(binary, ['session', 'list', '--json'], { timeout: 1500, maxBuffer: 1024 * 1024, env });
      return { binary, sessions: parseHerdrSessions(stdout) };
    } catch {
      // This binary cannot list sessions, so try the next one.
    }
  }
  return { sessions: await sessionSockets(sessionsDir) };
}

/** One session's panes, tagged with the session whose server listed them. */
async function sessionPanes(session: HerdrSession, candidates: string[], env: NodeJS.ProcessEnv): Promise<LivePane[]> {
  let lastError: unknown;
  for (const binary of candidates) {
    try {
      const { stdout } = await run(binary, ['api', 'snapshot'], {
        timeout: 1500,
        maxBuffer: 4 * 1024 * 1024,
        env: { ...env, HERDR_SOCKET_PATH: session.socket },
      });
      return parseHerdrPanes(stdout).map((pane) => (pane.server ? pane : { ...pane, server: session.name }));
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(`herdr did not answer in session ${session.name}`);
}

export interface HerdrOptions {
  /** The herdr binary to run, when a caller names one. */
  binary?: string;
  /** The directory of named herdr sessions, when a caller names one. */
  sessionsDir?: string;
  /** The environment the command runs with, for a test. */
  env?: NodeJS.ProcessEnv;
}

/**
 * Asks every herdr server on this machine which panes exist, and unions the
 * answers under the session each server serves. A configured socket is the
 * answer only when herdr cannot list its sessions itself. A session that cannot
 * be read makes the whole answer null:
 * null says herdr was asked and could not describe this machine, which is not
 * the same as an empty fleet and must not mark another session's agents gone.
 */
export async function herdrPanesAt(options: HerdrOptions = {}): Promise<LivePanes | null> {
  const env = options.env ?? process.env;
  const sessionsDir = options.sessionsDir ?? path.join(os.homedir(), '.config', 'herdr', 'sessions');
  const candidates = binaries(options, env);
  const configured = env['HERDR_SOCKET_PATH']?.trim();
  const listing = await runningSessions(sessionsDir, candidates, env);
  // One binary named the sessions, so it is the one that answers for their
  // sockets. A different build would describe another server, or none.
  const asked = listing.binary ? [listing.binary] : candidates;
  // A session list is the whole answer. A configured socket narrows the answer
  // only when no herdr could name its sessions, which is how an older herdr is
  // asked; a shell's HERDR_SOCKET_PATH must never hide another running server.
  const sessions: HerdrSession[] =
    listing.binary !== undefined
      ? listing.sessions
      : configured
        ? [{ name: sessionName(configured, listing.sessions, sessionsDir), socket: configured }]
        : listing.sessions;

  // A host with no running session has no panes of its own, but a bare herdr
  // invocation may still answer from a default server the session directory does
  // not name. Keep that answer rather than invent an empty fleet.
  if (sessions.length === 0) {
    for (const binary of asked) {
      try {
        const { stdout } = await run(binary, ['api', 'snapshot'], { timeout: 1500, maxBuffer: 4 * 1024 * 1024, env });
        return { panes: parseHerdrPanes(stdout), sessions: [] };
      } catch {
        // Try the next binary, then say herdr could not answer.
      }
    }
    return null;
  }

  try {
    const answers = await Promise.all(
      sessions.map(async (session) => ({ session, panes: await sessionPanes(session, asked, env) })),
    );
    const panes = answers.flatMap((answer) => answer.panes);
    const readings: LiveSession[] = answers.map((answer) => ({ name: answer.session.name, panes: answer.panes.length }));
    return { panes, sessions: readings };
  } catch {
    return null;
  }
}

/**
 * The session a configured socket belongs to: the name herdr gives it, else the
 * directory that holds it, and `default` for the socket beside the sessions
 * directory.
 */
function sessionName(socket: string, listed: HerdrSession[], sessionsDir: string): string {
  const known = listed.find((session) => session.socket === socket);
  if (known) return known.name;
  if (socket === path.join(path.dirname(sessionsDir), 'herdr.sock')) return 'default';
  const directory = path.basename(path.dirname(socket));
  return directory.length > 0 ? directory : 'default';
}

/** The panes and live agent states in a `herdr api snapshot` answer. */
export function parseHerdrPanes(stdout: string): LivePane[] {
  const body = JSON.parse(stdout) as {
    result?: {
      snapshot?: {
        panes?: { pane_id?: unknown; name?: unknown }[];
        agents?: { pane_id?: unknown; agent_status?: unknown; agent_session?: unknown; name?: unknown }[];
      };
    };
  };
  const snapshot = body.result?.snapshot;
  const byPane = new Map<string, LivePane>();
  for (const pane of snapshot?.panes ?? []) {
    if (typeof pane?.pane_id !== 'string') continue;
    const entry: LivePane = { paneId: pane.pane_id };
    // A pane can hold a named agent before the agents list is read.
    if (typeof pane.name === 'string' && pane.name.trim().length > 0) entry.name = pane.name.trim();
    byPane.set(pane.pane_id, entry);
  }
  for (const agent of snapshot?.agents ?? []) {
    if (typeof agent?.pane_id !== 'string') continue;
    const word = agent.agent_status;
    const status = word === 'working' || word === 'idle' || word === 'blocked' ? word : word === 'done' ? 'idle' : undefined;
    const session = sessionIdOf(agent.agent_session);
    const pane: LivePane = { paneId: agent.pane_id };
    if (status) pane.status = status;
    if (session) pane.sessionId = session;
    // `name` is the name herdr gives the agent, which is what a person chose
    // for the pane. `terminal_title` is not: it is the harness's own window
    // title, which this view never reads as a name.
    if (typeof agent.name === 'string' && agent.name.trim().length > 0) pane.name = agent.name.trim();
    byPane.set(agent.pane_id, pane);
  }
  return [...byPane.values()];
}

/** Asks this host's herdr, with the socket its session directory names. */
export function herdrPanes(): Promise<LivePanes | null> {
  return herdrPanesAt();
}
