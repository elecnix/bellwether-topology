import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { FIXTURES, readCase, readRaw, recordedSnapshot } from './helpers.ts';
import { RegistrySource } from '../src/topology/registry-source.ts';
import type { RawRegistry } from '../src/topology/source.ts';
import { buildSnapshot } from '../src/topology/snapshot.ts';

test('the recorded snapshot is what the fixture builds today', async () => {
  const raw = await readRaw();
  const recorded = await recordedSnapshot();
  // `at` is the moment of the read, which differs by nature; everything else must match.
  assert.deepEqual({ ...buildSnapshot(raw), at: '' }, { ...recorded, at: '' });
});

test('every agent sits on a machine, and every edge joins two agents', async () => {
  const snapshot = await recordedSnapshot();
  const machines = new Set(snapshot.machines.map((machine) => machine.id));
  const agents = new Map(snapshot.agents.map((agent) => [agent.id, agent]));
  for (const agent of snapshot.agents) {
    assert.ok(machines.has(agent.machine), `${agent.name} is on ${agent.machine}, which is not a machine`);
    assert.equal(agent.machineLabel.toLowerCase(), agent.machine.replace('machine:', ''));
  }
  for (const edge of snapshot.edges) {
    const from = agents.get(edge.from);
    const to = agents.get(edge.to);
    assert.ok(from, `edge ${edge.id} starts at an agent that is not in the snapshot`);
    assert.ok(to, `edge ${edge.id} ends at an agent that is not in the snapshot`);
    if (edge.kind === 'parent') assert.notEqual(edge.from, edge.to);
  }
  assert.equal(snapshot.agents.length, 39);
  assert.equal(snapshot.machines.length, 5);
});

test('a freeing turns a child edge into a peer edge', async () => {
  const snapshot = await recordedSnapshot();
  const root = 'pi-9031ca79-f82c-70ce-b63f-e23bd809a598';
  const freed = snapshot.agents.find((agent) => agent.name === 'lib-throwaway');
  assert.ok(freed, 'the recorded fleet holds the freed agent');
  assert.equal(freed.role, 'freed');
  assert.equal(freed.freedBy, root);
  assert.equal(freed.machineLabel, 'birch');

  const peer = snapshot.edges.find((edge) => edge.kind === 'peer' && (edge.from === freed.id || edge.to === freed.id));
  assert.ok(peer, 'the freeing left a peer edge');
  assert.equal(peer.relation, 'former-parent');
  assert.ok([peer.from, peer.to].includes(root));

  assert.ok(
    !snapshot.edges.some((edge) => edge.kind === 'parent' && edge.to === freed.id),
    'a freed agent is nobody child, even if a stale record still lists one',
  );
});

test('the root session is on the machine that holds the registry', async () => {
  const snapshot = await recordedSnapshot();
  assert.equal(snapshot.source.self, 'dogwood');
  assert.equal(snapshot.machines[0]?.self, true);
  assert.equal(snapshot.machines[0]?.label, 'dogwood');
  assert.equal(snapshot.machines[0]?.relay.state, 'local');
});

test('a machine the daemon relays to is named by its ssh target when its label is a hash', async () => {
  const snapshot = await recordedSnapshot();
  const machine = snapshot.machines.find((entry) => entry.label.startsWith('46f67d2'));
  assert.ok(machine);
  assert.equal(machine.target, 'mac');
  assert.equal(machine.relay.state, 'connected');
});

test('the snapshot carries nothing private beyond the fleet shape', async () => {
  const text = JSON.stringify(await recordedSnapshot());
  for (const forbidden of ['token', 'secretGrants', 'transcript', 'messages', 'briefs', 'cwd', '/home/operator', 'prompts/']) {
    assert.ok(!text.includes(forbidden), `the snapshot must not carry ${forbidden}`);
  }
});

test('a peer book whose other end is a session draws a peer edge', async () => {
  const { snapshot } = await readCase('peer-session');
  const firstMate = snapshot.agents.find((agent) => agent.id === '940f6a69d3cbe479');
  const chief = snapshot.agents.find((agent) => agent.id === 'd7b1e84e0a666655');
  assert.ok(firstMate, 'the Mac session runs as a child of the registry session');
  assert.ok(chief, 'the registry session is addressed by the id its parent gave it');
  const edge = snapshot.edges.find(
    (entry) =>
      entry.kind === 'peer' &&
      [entry.from, entry.to].includes(firstMate.id) &&
      [entry.from, entry.to].includes(chief.id),
  );
  assert.ok(edge, 'the freeing book names a session, and the edge must not vanish because no child record carries it');
  assert.equal(edge.relation, 'former-parent');
});

test('two labels for one relay target are one machine', async () => {
  const { snapshot } = await readCase('peer-session');
  const mac = snapshot.machines.find((machine) => machine.target === 'mac');
  assert.ok(mac, 'the Mac is one machine, named by its ssh target');
  assert.equal(snapshot.machines.filter((machine) => machine.target === 'mac').length, 1);
  const onMac = snapshot.agents.filter((agent) => agent.machine === mac.id);
  assert.deepEqual(onMac.map((agent) => agent.name).sort(), ['manev-lori-kodozokoz', 'zitaf-puga']);
});

test('an exited child and a disconnected session are not in the live snapshot', async () => {
  const raw = await readRaw('exited');
  const snapshot = buildSnapshot(raw);
  const ids = snapshot.agents.map((agent) => agent.id).sort();
  assert.deepEqual(ids, ['6257049013dc0273', '64a4314655bcaa5d', 'pi-9031ca79-f82c-70ce-b63f-e23bd809a598']);
  assert.equal(snapshot.edges.length, 1, 'only the live parent and its live child keep an edge');
  assert.equal(snapshot.edges[0]?.from, 'pi-9031ca79-f82c-70ce-b63f-e23bd809a598');
  assert.equal(snapshot.edges[0]?.to, '64a4314655bcaa5d');
  for (const agent of snapshot.agents) {
    assert.notEqual(agent.state, 'exited');
    assert.notEqual(agent.state, 'offline');
  }
});

test('--include-exited brings the gone records back', async () => {
  const source = new RegistrySource({
    home: path.join(FIXTURES, 'cases', 'exited', 'registry'),
    relayStatusFile: path.join(FIXTURES, 'cases', 'exited', 'relay-status.json'),
    includeExited: true,
  });
  const snapshot = await source.readSnapshot();
  assert.equal(snapshot.agents.length, 5);
  assert.equal(snapshot.edges.length, 3);
  assert.ok(snapshot.agents.some((agent) => agent.name === 'vugi-child' && agent.state === 'exited'));
  assert.ok(snapshot.agents.some((agent) => agent.name === 'claude 404ef265' && agent.state === 'offline'));
});

test('a session is named by its own agent name before its tab label', async () => {
  const { snapshot } = await readCase('peer-session');
  const chief = snapshot.agents.find((agent) => agent.id === 'd7b1e84e0a666655');
  assert.ok(chief);
  assert.equal(chief.name, 'torizuf-sibug-5', 'the record carries both agentName and a stale label');
});

test('a session without an agent name falls back to its tab label, then harness and id', () => {
  const base: RawRegistry = {
    readAt: '2026-11-30T00:00:00.000Z',
    home: '/tmp/fixture',
    machineId: 'm',
    self: 'birch',
    parents: [
      {
        id: 'pi-9031ca79-f82c-70ce-b63f-e23bd809a598',
        harness: 'pi',
        session: '9031ca79-f82c-70ce-b63f-e23bd809a598',
        host: 'birch',
        depth: 0,
        label: 'torizuf-sibug-5',
        children: [],
        freed: [],
      },
      {
        id: 'pi-01a21bcdd-9012-75b2-a18f-dae3fabb398c',
        harness: 'pi',
        session: '01a21bcdd-9012-75b2-a18f-dae3fabb398c',
        host: 'birch',
        depth: 0,
        children: [],
        freed: [],
      },
    ],
    peerBooks: [],
    relayChildren: [],
    relayMemory: {},
    relayLinks: null,
    unreadable: [],
  };
  const names = buildSnapshot(base).agents.map((agent) => agent.name).sort();
  assert.deepEqual(names, ['pi 01a21bcd', 'torizuf-sibug-5']);
});

test('a machine is one machine by its Bellwether id, whatever its DHCP lease called it', async () => {
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'topology-lease-'));
  const home = path.join(dir, 'registry');
  await fs.mkdir(path.join(home, 'parents'), { recursive: true });
  await fs.writeFile(path.join(home, 'machine-id'), 'mac-machine-id\n');
  await fs.writeFile(
    path.join(home, 'relay', 'hosts.json'),
    JSON.stringify({ birch: { target: 'birch', lastConnectedAt: '2026-11-30T17:39:51.000Z' } }),
  ).catch(async () => {
    await fs.mkdir(path.join(home, 'relay'), { recursive: true });
    await fs.writeFile(
      path.join(home, 'relay', 'hosts.json'),
      JSON.stringify({ birch: { target: 'birch', lastConnectedAt: '2026-11-30T17:39:51.000Z' } }),
    );
  });
  const parent = (id: string, host: string, machineId: string | undefined): Record<string, unknown> => ({
    id,
    harness: 'claudeCode',
    session: id,
    host,
    ...(machineId ? { machineId } : {}),
    paneId: 'w32:p9M',
    depth: 0,
    children: [],
    freed: [],
  });
  const records = [
    parent('claude-code-now', 'macbook-1848.local', 'mac-machine-id'),
    parent('claude-code-then', 'macbook-1656.local', 'mac-machine-id'),
    // An older release wrote no machine id, under a name this machine no longer has.
    parent('claude-code-old', 'macbook-1000.local', undefined),
    // A record that leaves the host empty belongs to the machine reading it.
    parent('claude-code-anon', '', 'mac-machine-id'),
  ];
  for (const record of records) {
    await fs.writeFile(path.join(home, 'parents', `${String(record['id'])}.json`), JSON.stringify(record));
  }
  const source = new RegistrySource({ home, label: 'Laptop', relayStatusFile: path.join(home, 'no-relay-status.json') });
  const snapshot = await source.readSnapshot();

  const self = snapshot.machines.filter((machine) => machine.self);
  assert.equal(self.length, 1, 'one machine this view runs on, not one per lease');
  assert.equal(self[0]?.label, 'Laptop', 'the label the machine gave is the one the page shows');
  assert.equal(snapshot.source.self, 'Laptop');

  assert.deepEqual(
    snapshot.agents.filter((agent) => agent.machine === self[0]?.id).map((agent) => agent.id).sort(),
    ['claude-code-anon', 'claude-code-now', 'claude-code-old', 'claude-code-then'],
    'both leases are one machine, and a record this home wrote before it kept ids is this machine too',
  );
});

// A root session is one no parent records as its child. The kiosk names it, in
// order, by the name herdr gives its live pane, then by the handle the
// session's own identity tooling minted, then by its harness and session id.
const FIRST_MATE = '404ef265-db60-4e96-b935-bb922a772818';

function macWith(parents: RawRegistry['parents'], livePanes: RawRegistry['livePanes'], extra: Partial<RawRegistry> = {}): RawRegistry {
  return {
    readAt: '2026-12-02T17:00:00.000Z',
    home: '/tmp/bellwether',
    machineId: 'mac-id',
    self: 'Laptop',
    parents,
    peerBooks: [],
    relayChildren: [],
    relayMemory: {},
    relayLinks: null,
    unreadable: [],
    livePanes,
    ...extra,
  };
}

function claudeRoot(overrides: Partial<RawRegistry['parents'][number]> = {}): RawRegistry['parents'][number] {
  return {
    id: `claude-code-${FIRST_MATE}`,
    harness: 'claude-code',
    session: FIRST_MATE,
    host: 'Laptop',
    machineId: 'mac-id',
    paneId: 'w32:p9M',
    depth: 0,
    children: [],
    freed: [],
    ...overrides,
  };
}

const nameOf = (raw: RawRegistry, id: string): string | undefined =>
  buildSnapshot(raw, { includeExited: true }).agents.find((agent) => agent.id === id)?.name;

test('a root session takes the name herdr gives its live pane', () => {
  // The record carries no agent name, no tab label and no handle: only the pane can name it.
  const raw = macWith([claudeRoot()], [{ paneId: 'w32:p9M', status: 'working', name: 'zitaf-puga' }]);
  assert.equal(nameOf(raw, `claude-code-${FIRST_MATE}`), 'zitaf-puga');
});

test('a root session whose pane herdr leaves unnamed takes its identity handle', async () => {
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'topology-handles-'));
  const home = path.join(dir, 'home');
  const handles = path.join(dir, 'handles');
  await fs.mkdir(path.join(home, 'parents'), { recursive: true });
  await fs.mkdir(handles, { recursive: true });
  await fs.writeFile(path.join(home, 'machine-id'), 'mac-id\n');
  const { children, freed, ...record } = claudeRoot();
  await fs.writeFile(path.join(home, 'parents', `${record.id}.json`), JSON.stringify({ ...record, children, freed }));
  // The agent-identity plugin keeps one file per Claude Code session id.
  await fs.writeFile(path.join(handles, FIRST_MATE), 'cc-amber-finch-31\n');
  // A file the plugin did not write as a handle is not a name.
  await fs.writeFile(path.join(handles, 'not-a-session'), 'rm -rf /\n');
  const source = new RegistrySource({
    home,
    label: 'Laptop',
    relayStatusFile: path.join(home, 'no-relay-status.json'),
    identityDir: handles,
    metrics: async () => undefined,
    paneSource: async () => ({ panes: [{ paneId: 'w32:p9M', status: 'working', sessionId: FIRST_MATE }], sessions: [] }),
  });
  const raw = await source.read();
  assert.deepEqual(raw.identityHandles, { [FIRST_MATE]: 'cc-amber-finch-31' });
  const snapshot = buildSnapshot(raw);
  assert.equal(snapshot.agents.find((agent) => agent.id === record.id)?.name, 'cc-amber-finch-31');
});

test('a root session with no pane name and no handle keeps a label that names its harness', () => {
  const raw = macWith([claudeRoot()], [{ paneId: 'w32:p9M', status: 'working' }]);
  const name = nameOf(raw, `claude-code-${FIRST_MATE}`);
  assert.equal(name, 'claude 404ef265');
  assert.doesNotMatch(name ?? '', /^[0-9a-f-]+$/, 'a bare hash tells a person nothing');
});

test('a renamed pane wins over the names a stale record still carries', () => {
  const raw = macWith(
    [claudeRoot({ agentName: 'old-handle', label: 'old-tab' })],
    [{ paneId: 'w32:p9M', status: 'working', name: 'zitaf-puga' }],
    { identityHandles: { [FIRST_MATE]: 'cc-amber-finch-31' } },
  );
  assert.equal(nameOf(raw, `claude-code-${FIRST_MATE}`), 'zitaf-puga');
});

test('the identity handle wins over a tab label when the pane has no name', () => {
  const raw = macWith([claudeRoot({ label: 'old-tab' })], [{ paneId: 'w32:p9M', status: 'working' }], {
    identityHandles: { [FIRST_MATE]: 'cc-amber-finch-31' },
  });
  assert.equal(nameOf(raw, `claude-code-${FIRST_MATE}`), 'cc-amber-finch-31');
});

test('a freed agent, which no parent holds, takes the name herdr gives its live pane', () => {
  const raw = macWith(
    [
      claudeRoot({
        freed: [
          {
            id: '1148afdd6d0aab31',
            name: 'w61:pA',
            kind: 'claude',
            harness: 'claude-code',
            paneId: 'w61:pA',
            freedAt: '2026-12-02T16:44:41.573Z',
            freedBy: `claude-code-${FIRST_MATE}`,
          },
        ],
      }),
    ],
    [
      { paneId: 'w32:p9M', status: 'working', name: 'zitaf-puga' },
      { paneId: 'w61:pA', status: 'working', name: 'ctx-police' },
    ],
  );
  assert.equal(nameOf(raw, '1148afdd6d0aab31'), 'ctx-police');
});

test("a child session's label is the one its parent gave it, whatever its pane is called", () => {
  const childSession = '11111111-2222-4333-8444-555555555555';
  const raw = macWith(
    [
      claudeRoot({
        children: [
          { id: '64a4314655bcaa5d', name: 'root-labels', kind: 'pi', harness: 'pi', paneId: 'w32:pB', lastStatus: 'working', sessionId: childSession },
        ],
      }),
      {
        id: `pi-${childSession}`,
        harness: 'pi',
        session: childSession,
        host: 'Laptop',
        machineId: 'mac-id',
        paneId: 'w32:pB',
        depth: 1,
        childId: '64a4314655bcaa5d',
        agentName: 'dusty-marten-27',
        children: [],
        freed: [],
      },
    ],
    [
      { paneId: 'w32:p9M', status: 'working', name: 'zitaf-puga' },
      { paneId: 'w32:pB', status: 'working', sessionId: childSession, name: 'renamed-pane' },
    ],
    { identityHandles: { [childSession]: 'cc-other-handle-01' } },
  );
  assert.equal(nameOf(raw, '64a4314655bcaa5d'), 'root-labels');
});

