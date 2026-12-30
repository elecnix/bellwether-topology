import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { RegistrySource } from '../src/topology/registry-source.ts';
import { buildSnapshot } from '../src/topology/snapshot.ts';
import type { RawRegistry } from '../src/topology/source.ts';
import type { TopologySnapshot } from '../src/topology/types.ts';
import { herdrPanesAt, parseHerdrPanes, parseHerdrSessions } from '../src/topology/herdr-panes.ts';
import type { LivePane, LivePanes } from '../src/topology/source.ts';
import { FIXTURES } from './helpers.ts';

const home = path.join(FIXTURES, 'cases', 'pane', 'registry');
const relayStatusFile = path.join(FIXTURES, 'cases', 'pane', 'relay-status.json');

function source(panes: () => Promise<LivePanes | null>, includeExited = false): RegistrySource {
  return new RegistrySource({ home, relayStatusFile, paneSource: panes, includeExited });
}

/** The clock this recording replays at, so its freeings are judged by its own moment. */
const RECORDED_AT = '2026-11-29T06:00:00.000Z';

async function snapshotOf(panes: (() => Promise<LivePanes | null>) | undefined, includeExited = false): Promise<TopologySnapshot> {
  const registry = new RegistrySource({ home, relayStatusFile, ...(panes ? { paneSource: panes } : {}), includeExited });
  return buildSnapshot({ ...(await registry.read()), readAt: RECORDED_AT }, { includeExited });
}

/** A pane answer for a test that does not care which herdr session listed it. */
function panesOf(...panes: LivePane[]): LivePanes {
  return { panes, sessions: [] };
}

test('a local record whose pane is gone is not drawn, while a remote record stays', async () => {
  const snapshot = await snapshotOf(async () => panesOf({ paneId: 'w1:p1', status: 'working' as const }, { paneId: 'w1:p2', status: 'idle' as const }));
  assert.equal(snapshot.source.paneCheck, 'herdr');
  const ids = snapshot.agents.map((agent) => agent.id).sort();
  assert.deepEqual(ids, ['child-live', 'child-remote', 'peer-unpanned', 'pi-gone', 'pi-live', 'pi-remote']);
  assert.equal(snapshot.agents.find((agent) => agent.id === 'peer-unpanned')?.role, 'freed', 'a freed peer that names no pane stays');
  assert.ok(!ids.includes('peer-stale'), 'a freed peer that named a pane herdr no longer lists is gone once the closing has had its grace');
  const session = snapshot.agents.find((agent) => agent.id === 'pi-gone');
  assert.ok(session, 'a session herdr no longer sees stays on the page, for the children that still name it');
  assert.equal(session.state, 'gone', 'this machine looked, and the pane is not there: a fact, said as the state it is');
  assert.equal(session.stale, undefined, 'stale is for a record no machine could check, and this one was checked');
  assert.equal(session.paneId, 'w9:p1', 'the pane the record named is kept on the record');
  assert.ok(!ids.includes('child-vi-vugi'));
  assert.ok(!ids.includes('child-vugi'));
  assert.equal(snapshot.agents.find((agent) => agent.id === 'pi-live')?.state, 'working', 'herdr status fills a record with no status');
  assert.equal(snapshot.agents.find((agent) => agent.id === 'child-live')?.state, 'idle');
  assert.deepEqual(
    snapshot.edges.map((edge) => edge.id).sort(),
    ['parent:pi-live>child-live', 'parent:pi-remote>child-remote', 'peer:peer-unpanned|pi-live'],
  );
});

test('--include-exited keeps gone records and marks them gone', async () => {
  const snapshot = await snapshotOf(async () => panesOf({ paneId: 'w1:p1', status: 'working' as const }, { paneId: 'w1:p2', status: 'idle' as const }), true);
  const gone = snapshot.agents.filter((agent) => agent.state === 'gone').map((agent) => agent.id).sort();
  assert.deepEqual(gone, ['child-vi-vugi', 'child-vugi', 'peer-stale', 'pi-gone']);
});

test('an unavailable pane list marks nothing gone, because herdr did not answer', async () => {
  const snapshot = await snapshotOf(async () => null);
  assert.equal(snapshot.source.paneCheck, 'unavailable');
  const ids = snapshot.agents.map((agent) => agent.id).sort();
  assert.deepEqual(ids, ['child-live', 'child-remote', 'child-vi-vugi', 'child-vugi', 'peer-stale', 'peer-unpanned', 'pi-gone', 'pi-live', 'pi-remote'], 'a machine whose herdr is unreachable must not lose its agents');
  assert.equal(snapshot.agents.find((agent) => agent.id === 'pi-remote')?.state, 'unknown', 'a remote record is not checked here');
  assert.ok(!snapshot.agents.some((agent) => agent.state === 'gone'), 'nothing is gone when herdr did not answer');
});

test('without a pane source nothing is dropped', async () => {
  const snapshot = await snapshotOf(undefined);
  assert.equal(snapshot.source.paneCheck, 'none');
  assert.equal(snapshot.agents.length, 9);
});

test('a herdr snapshot yields the pane ids', () => {
  const stdout = JSON.stringify({
    result: {
      snapshot: {
        panes: [{ pane_id: 'w1:p1' }, { pane_id: 'w2:p3' }, {}],
        agents: [{ pane_id: 'w1:p1', agent_status: 'working' }, { pane_id: 'w3:p1', agent_status: 'done' }],
      },
    },
  });
  assert.deepEqual(parseHerdrPanes(stdout), [
    { paneId: 'w1:p1', status: 'working' },
    { paneId: 'w2:p3' },
    { paneId: 'w3:p1', status: 'idle' },
  ]);
});

test('a herdr snapshot names the harness session behind a pane', () => {
  const stdout = JSON.stringify({
    result: {
      snapshot: {
        panes: [{ pane_id: 'w1:p1' }],
        agents: [
          {
            pane_id: 'w32:p9M',
            agent_status: 'idle',
            agent_session: { agent: 'claude', kind: 'path', source: 'herdr:claude', value: '/Users/n/.claude/projects/x/404ef265-db60-4e96-b935-bb922a772818.jsonl' },
          },
          { pane_id: 'w1:p2', agent_status: 'working', agent_session: { value: 'not-a-session' } },
        ],
      },
    },
  });
  assert.deepEqual(parseHerdrPanes(stdout), [
    { paneId: 'w1:p1' },
    { paneId: 'w32:p9M', status: 'idle', sessionId: '404ef265-db60-4e96-b935-bb922a772818' },
    { paneId: 'w1:p2', status: 'working' },
  ]);
});

function oneSession(paneId: string, session: string): RawRegistry {
  return {
    readAt: '2026-11-30T18:00:00.000Z',
    home: '/tmp/bellwether',
    machineId: 'mac-id',
    self: 'Laptop',
    parents: [
      {
        id: `claude-code-${session}`,
        harness: 'claude-code',
        session,
        host: 'macbook-1848.local',
        machineId: 'mac-id',
        paneId,
        depth: 0,
        children: [{ id: 'child-1', name: 'child-1', kind: 'pi', host: 'local', paneId: 'w32:p2', lastStatus: 'working' }],
        freed: [],
      },
    ],
    peerBooks: [],
    relayChildren: [],
    relayMemory: {},
    relayLinks: [],
    unreadable: [],
    livePanes: [
      { paneId: 'w32:p9M', status: 'idle', sessionId: session },
      { paneId: 'w32:p2', status: 'working' },
    ],
  };
}

test('a session herdr lists in another pane is drawn where herdr says, with its children', () => {
  const snapshot = buildSnapshot(oneSession('w9F:p1', '404ef265-db60-4e96-b935-bb922a772818'));
  const parent = snapshot.agents.find((agent) => agent.id === 'claude-code-404ef265-db60-4e96-b935-bb922a772818');
  assert.ok(parent, 'the session herdr reports is not dropped for the pane its record still names');
  assert.equal(parent.paneId, 'w32:p9M');
  assert.equal(parent.state, 'idle');
  assert.equal(parent.stale, undefined);
  assert.ok(parent.sessionId?.endsWith('404ef265-db60-4e96-b935-bb922a772818'), 'the node carries the session it runs');
  assert.ok(snapshot.edges.some((edge) => edge.id === 'parent:claude-code-404ef265-db60-4e96-b935-bb922a772818>child-1'));
});

test('a session whose pane is gone stays, as gone rather than stale', () => {
  const registry = oneSession('w9F:p1', '404ef265-db60-4e96-b935-bb922a772818');
  const snapshot = buildSnapshot({ ...registry, livePanes: [{ paneId: 'w32:p2', status: 'working' }] });
  const parent = snapshot.agents.find((agent) => agent.id === 'claude-code-404ef265-db60-4e96-b935-bb922a772818');
  assert.ok(parent, 'herdr answered, so the node stays for the children it holds');
  assert.equal(parent.paneId, 'w9F:p1', 'the record keeps the pane it named');
  assert.equal(parent.state, 'gone', 'this machine looked and found no such pane');
  assert.equal(parent.stale, undefined, 'that is a fact about this herdr, not a feed nobody heard from');
  assert.ok(snapshot.edges.some((edge) => edge.id.endsWith('>child-1')), 'its children still name the parent they lost');
});

test('herdr session list names every running session and its socket', () => {
  const stdout = JSON.stringify({
    sessions: [
      { default: true, name: 'default', running: true, socket_path: '/home/n/.config/herdr/herdr.sock' },
      { default: false, name: 'hosttest', running: true, socket_path: '/home/n/.config/herdr/sessions/hosttest/herdr.sock' },
      { default: false, name: 'stopped', running: false, socket_path: '/home/n/.config/herdr/sessions/stopped/herdr.sock' },
      { name: 42 },
    ],
  });
  assert.deepEqual(parseHerdrSessions(stdout), [
    { name: 'default', socket: '/home/n/.config/herdr/herdr.sock' },
    { name: 'hosttest', socket: '/home/n/.config/herdr/sessions/hosttest/herdr.sock' },
  ]);
});

test('the collector asks every running session and unions their panes', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'herdr-union-'));
  const sessions = path.join(dir, 'sessions');
  const servers = [net.createServer(), net.createServer()];
  try {
    const defaultSocket = path.join(dir, 'herdr.sock');
    const hosttestSocket = path.join(sessions, 'hosttest', 'herdr.sock');
    await fs.mkdir(path.dirname(hosttestSocket), { recursive: true });
    for (const [index, socket] of [defaultSocket, hosttestSocket].entries()) {
      await new Promise<void>((resolve, reject) => servers[index]?.listen(socket, resolve).once('error', reject));
    }
    const fake = await fakeHerdr(dir, [
      { name: 'default', socket: defaultSocket, answer: '{"result":{"snapshot":{"panes":[{"pane_id":"w1M:p2"}],"agents":[{"pane_id":"w1M:p2","agent_status":"idle"}]}}}' },
      { name: 'hosttest', socket: hosttestSocket, answer: '{"result":{"snapshot":{"agents":[{"pane_id":"w2:pZ","agent_status":"working"}]}}}' },
    ]);
    assert.deepEqual(await herdrPanesAt({ binary: fake, sessionsDir: sessions, env: { PATH: '/usr/bin:/bin' } }), {
      panes: [
        { paneId: 'w1M:p2', status: 'idle', server: 'default' },
        { paneId: 'w2:pZ', status: 'working', server: 'hosttest' },
      ],
      sessions: [
        { name: 'default', panes: 1 },
        { name: 'hosttest', panes: 1 },
      ],
    });
    assert.deepEqual(
      (await fs.readFile(path.join(dir, 'seen'), 'utf8')).trim().split('\n').sort(),
      [defaultSocket, hosttestSocket].sort(),
      'each server is asked over its own socket',
    );
  } finally {
    for (const server of servers) await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('a session that lists no pane still appears, contributing none', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'herdr-empty-'));
  const sessions = path.join(dir, 'sessions');
  const servers = [net.createServer(), net.createServer()];
  try {
    const defaultSocket = path.join(dir, 'herdr.sock');
    const hosttestSocket = path.join(sessions, 'hosttest', 'herdr.sock');
    await fs.mkdir(path.dirname(hosttestSocket), { recursive: true });
    for (const [index, socket] of [defaultSocket, hosttestSocket].entries()) {
      await new Promise<void>((resolve, reject) => servers[index]?.listen(socket, resolve).once('error', reject));
    }
    const fake = await fakeHerdr(dir, [
      { name: 'default', socket: defaultSocket, answer: '{"result":{"snapshot":{"agents":[{"pane_id":"w1M:p2","agent_status":"idle"}]}}}' },
      { name: 'hosttest', socket: hosttestSocket, answer: '{"result":{"snapshot":{"panes":[],"agents":[]}}}' },
    ]);
    assert.deepEqual(await herdrPanesAt({ binary: fake, sessionsDir: sessions, env: { PATH: '/usr/bin:/bin' } }), {
      panes: [{ paneId: 'w1M:p2', status: 'idle', server: 'default' }],
      sessions: [
        { name: 'default', panes: 1 },
        { name: 'hosttest', panes: 0 },
      ],
    });
  } finally {
    for (const server of servers) await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('one session that answers nothing leaves the machine with no pane list', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'herdr-one-fails-'));
  const sessions = path.join(dir, 'sessions');
  const servers = [net.createServer(), net.createServer()];
  try {
    const defaultSocket = path.join(dir, 'herdr.sock');
    const hosttestSocket = path.join(sessions, 'hosttest', 'herdr.sock');
    await fs.mkdir(path.dirname(hosttestSocket), { recursive: true });
    for (const [index, socket] of [defaultSocket, hosttestSocket].entries()) {
      await new Promise<void>((resolve, reject) => servers[index]?.listen(socket, resolve).once('error', reject));
    }
    const fake = await fakeHerdr(dir, [
      { name: 'default', socket: defaultSocket, answer: '{"result":{"snapshot":{"agents":[{"pane_id":"w1M:p2","agent_status":"idle"}]}}}' },
      { name: 'hosttest', socket: hosttestSocket, answer: 'fail' },
    ]);
    assert.equal(
      await herdrPanesAt({ binary: fake, sessionsDir: sessions, env: { PATH: '/usr/bin:/bin' } }),
      null,
      'a union missing one server is not this machine\u2019s pane list',
    );
  } finally {
    for (const server of servers) await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('a host with one session answers as it did, now naming the session', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'herdr-one-'));
  const sessions = path.join(dir, 'sessions');
  const server = net.createServer();
  try {
    const socket = path.join(sessions, 'hosttest', 'herdr.sock');
    await fs.mkdir(path.dirname(socket), { recursive: true });
    await new Promise<void>((resolve, reject) => server.listen(socket, resolve).once('error', reject));
    const fake = await fakeHerdr(dir, [
      { name: 'hosttest', socket, answer: '{"result":{"snapshot":{"agents":[{"pane_id":"w1:p1","agent_status":"working"}]}}}' },
    ]);
    assert.deepEqual(await herdrPanesAt({ binary: fake, sessionsDir: sessions, env: { PATH: '/usr/bin:/bin' } }), {
      panes: [{ paneId: 'w1:p1', status: 'working', server: 'hosttest' }],
      sessions: [{ name: 'hosttest', panes: 1 }],
    });
    assert.equal((await fs.readFile(path.join(dir, 'seen'), 'utf8')).trim(), socket, 'herdr reads the session socket, without the unit knowing its name');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('a shell socket does not narrow a machine that lists two sessions', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'herdr-shell-socket-'));
  const sessions = path.join(dir, 'sessions');
  const servers = [net.createServer(), net.createServer()];
  try {
    const defaultSocket = path.join(dir, 'herdr.sock');
    const hosttestSocket = path.join(sessions, 'hosttest', 'herdr.sock');
    await fs.mkdir(path.dirname(hosttestSocket), { recursive: true });
    for (const [index, socket] of [defaultSocket, hosttestSocket].entries()) {
      await new Promise<void>((resolve, reject) => servers[index]?.listen(socket, resolve).once('error', reject));
    }
    const fake = await fakeHerdr(dir, [
      { name: 'default', socket: defaultSocket, answer: '{"result":{"snapshot":{"agents":[{"pane_id":"w1M:p2","agent_status":"idle"}]}}}' },
      { name: 'hosttest', socket: hosttestSocket, answer: '{"result":{"snapshot":{"agents":[{"pane_id":"w2:pZ","agent_status":"working"}]}}}' },
    ]);
    // A developer's shell names the session it runs in. It must not hide the
    // other server, which is exactly how birch lost its default session.
    assert.deepEqual(
      await herdrPanesAt({ binary: fake, sessionsDir: sessions, env: { PATH: '/usr/bin:/bin', HERDR_SOCKET_PATH: defaultSocket } }),
      {
        panes: [
          { paneId: 'w1M:p2', status: 'idle', server: 'default' },
          { paneId: 'w2:pZ', status: 'working', server: 'hosttest' },
        ],
        sessions: [
          { name: 'default', panes: 1 },
          { name: 'hosttest', panes: 1 },
        ],
      },
    );
  } finally {
    for (const server of servers) await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('with no session list, the configured socket is the one asked and named from its path', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'herdr-configured-'));
  const sessions = path.join(dir, 'sessions');
  try {
    const socket = path.join(sessions, 'hosttest', 'herdr.sock');
    await fs.mkdir(path.dirname(socket), { recursive: true });
    const fake = path.join(dir, 'herdr');
    await fs.writeFile(
      fake,
      [
        '#!/bin/sh',
        'if [ "$1" = "session" ]; then exit 1; fi',
        `printf '%s' '{"result":{"snapshot":{"agents":[{"pane_id":"w7:p1","agent_status":"blocked"}]}}}'`,
        '',
      ].join('\n'),
    );
    await fs.chmod(fake, 0o755);
    assert.deepEqual(
      await herdrPanesAt({ binary: fake, sessionsDir: sessions, env: { PATH: '/usr/bin:/bin', HOME: dir, HERDR_SOCKET_PATH: socket } }),
      { panes: [{ paneId: 'w7:p1', status: 'blocked', server: 'hosttest' }], sessions: [{ name: 'hosttest', panes: 1 }] },
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('the default socket is named default when no session list can be read', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'herdr-scan-'));
  const sessions = path.join(dir, 'sessions');
  const servers = [net.createServer(), net.createServer()];
  try {
    const defaultSocket = path.join(dir, 'herdr.sock');
    const hosttestSocket = path.join(sessions, 'hosttest', 'herdr.sock');
    await fs.mkdir(path.dirname(hosttestSocket), { recursive: true });
    for (const [index, socket] of [defaultSocket, hosttestSocket].entries()) {
      await new Promise<void>((resolve, reject) => servers[index]?.listen(socket, resolve).once('error', reject));
    }
    // An older herdr cannot list sessions, so the scan of the socket files is
    // the answer, and each socket still needs a name of its own.
    const fake = path.join(dir, 'herdr');
    await fs.writeFile(
      fake,
      [
        '#!/bin/sh',
        'if [ "$1" = "session" ]; then exit 1; fi',
        `printf '%s\\n' "$HERDR_SOCKET_PATH" >> "${path.join(dir, 'seen')}"`,
        'case "$HERDR_SOCKET_PATH" in',
        `  '${hosttestSocket}') printf '%s' '{"result":{"snapshot":{"agents":[{"pane_id":"w2:pZ"}]}}}' ;;`,
        `  *) printf '%s' '{"result":{"snapshot":{"agents":[{"pane_id":"w1M:p2"}]}}}' ;;`,
        'esac',
        '',
      ].join('\n'),
    );
    await fs.chmod(fake, 0o755);
    // No herdr on this PATH or in this HOME, so the scan is the only answer.
    assert.deepEqual(await herdrPanesAt({ binary: fake, sessionsDir: sessions, env: { PATH: '/usr/bin:/bin', HOME: dir } }), {
      panes: [
        { paneId: 'w1M:p2', server: 'default' },
        { paneId: 'w2:pZ', server: 'hosttest' },
      ],
      sessions: [
        { name: 'default', panes: 1 },
        { name: 'hosttest', panes: 1 },
      ],
    });
  } finally {
    for (const server of servers) await new Promise<void>((resolve) => server.close(() => resolve()));
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('two sessions are unioned into one machine and every pane keeps its session', () => {
  const raw: RawRegistry = {
    readAt: '2026-11-30T20:00:00.000Z',
    home: '/tmp/bellwether',
    machineId: 'birch-id',
    self: 'birch',
    parents: [
      { id: 'pi-default', harness: 'pi', session: 'default-session', host: 'birch', machineId: 'birch-id', paneId: 'w1M:p2', depth: 0, children: [], freed: [] },
      { id: 'pi-hosttest', harness: 'pi', session: 'hosttest-session', host: 'birch', machineId: 'birch-id', paneId: 'w2:pZ', depth: 0, children: [], freed: [] },
    ],
    peerBooks: [],
    relayChildren: [],
    relayMemory: {}, relayLinks: [], unreadable: [],
    livePanes: [
      { paneId: 'w1M:p2', status: 'idle', server: 'default' },
      { paneId: 'w2:pZ', status: 'working', server: 'hosttest' },
    ],
    liveSessions: [
      { name: 'default', panes: 1 },
      { name: 'hosttest', panes: 1 },
    ],
  };
  const snapshot = buildSnapshot(raw);
  assert.equal(snapshot.source.paneCheck, 'herdr', 'both sessions answered, so herdr judged the machine');
  const self = snapshot.machines.find((machine) => machine.self);
  assert.deepEqual(self?.herdrSessions, [
    { name: 'default', panes: 1 },
    { name: 'hosttest', panes: 1 },
  ]);
  assert.equal(snapshot.agents.find((agent) => agent.id === 'pi-default')?.state, 'idle');
  assert.equal(snapshot.agents.find((agent) => agent.id === 'pi-default')?.herdrSession, 'default');
  assert.equal(snapshot.agents.find((agent) => agent.id === 'pi-hosttest')?.state, 'working');
  assert.equal(snapshot.agents.find((agent) => agent.id === 'pi-hosttest')?.herdrSession, 'hosttest');
});

test('an unreadable session leaves the machine unavailable and drops nothing', () => {
  const raw: RawRegistry = {
    readAt: '2026-11-30T20:00:00.000Z',
    home: '/tmp/bellwether',
    machineId: 'birch-id',
    self: 'birch',
    parents: [
      { id: 'pi-default', harness: 'pi', session: 'default-session', host: 'birch', machineId: 'birch-id', paneId: 'w1M:p2', depth: 0, children: [], freed: [] },
    ],
    peerBooks: [],
    relayChildren: [],
    relayMemory: {}, relayLinks: [], unreadable: [],
    livePanes: null,
  };
  const snapshot = buildSnapshot(raw);
  assert.equal(snapshot.source.paneCheck, 'unavailable');
  assert.equal(snapshot.machines.find((machine) => machine.self)?.herdrSessions, undefined);
  assert.equal(snapshot.agents.find((agent) => agent.id === 'pi-default')?.state, 'unknown', 'a server that could not be read says nothing about the agent');
  assert.equal(snapshot.agents.find((agent) => agent.id === 'pi-default')?.herdrSession, undefined);
});

/** A herdr binary that lists the given sessions and answers each socket with its own snapshot. */
async function fakeHerdr(dir: string, sessions: { name: string; socket: string; answer: string }[]): Promise<string> {
  const file = path.join(dir, 'herdr');
  const listing = JSON.stringify({ sessions: sessions.map((session) => ({ name: session.name, running: true, socket_path: session.socket })) });
  const cases = sessions
    .map((session) => `  '${session.socket}') ${session.answer === 'fail' ? 'exit 1' : `printf '%s' '${session.answer}'`} ;;`)
    .join('\n');
  await fs.writeFile(
    file,
    [
      '#!/bin/sh',
      'if [ "$1" = "session" ]; then',
      `  printf '%s' '${listing}'`,
      '  exit 0',
      'fi',
      `printf '%s\\n' "$HERDR_SOCKET_PATH" >> "${path.join(dir, 'seen')}"`,
      'case "$HERDR_SOCKET_PATH" in',
      cases,
      '  *) exit 2 ;;',
      'esac',
      '',
    ].join('\n'),
  );
  await fs.chmod(file, 0o755);
  return file;
}

test('a herdr snapshot carries the name herdr gives the agent in a pane', () => {
  const stdout = JSON.stringify({
    result: {
      snapshot: {
        panes: [{ pane_id: 'w32:p9M', terminal_title: 'Claude Code' }],
        agents: [
          // The terminal title is the harness's own window title, never the agent name.
          { pane_id: 'w32:p9M', agent_status: 'working', name: 'zitaf-puga', terminal_title: 'Claude Code' },
          { pane_id: 'w1:p2', agent_status: 'idle', name: '', terminal_title: 'π - amber-minnow-30 - operator' },
        ],
      },
    },
  });
  assert.deepEqual(parseHerdrPanes(stdout), [
    { paneId: 'w32:p9M', status: 'working', name: 'zitaf-puga' },
    { paneId: 'w1:p2', status: 'idle' },
  ]);
});
