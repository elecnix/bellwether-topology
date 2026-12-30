// A freeing records a peer, and the view keeps that peer because the freeing is
// what makes it one, not a pane. That is right for a peer on another machine,
// which names no pane at all, and wrong for a record that claims this machine
// and names a pane this machine's herdr no longer lists: the record named the
// pane it ran in, and that pane closed. The closing gets the same quiet grace as
// a relay claim, because a pane outlives its freeing by seconds. Past the quiet
// grace, a freeing with nothing running behind it is history after a day, and
// the page leaves it out.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildSnapshot } from '../src/topology/snapshot.ts';
import type { LivePane, RawChild, RawFreed, RawParent, RawRegistry } from '../src/topology/source.ts';

const AT = '2026-11-30T06:00:00.000Z';

function freed(overrides: Partial<RawFreed> = {}): RawFreed {
  return {
    id: 'lib-throwaway',
    name: 'lib-throwaway',
    kind: 'pi',
    harness: 'pi',
    host: 'local',
    paneId: 'w2E:p1',
    startedAt: '2026-11-30T05:20:37.104Z',
    // Twenty minutes before the read: past the closing's grace, inside the day.
    freedAt: '2026-11-30T05:40:00.000Z',
    freedBy: 'session-live',
    ...overrides,
  };
}

function child(overrides: Partial<RawChild> = {}): RawChild {
  return { id: 'child-1', name: 'child-1', kind: 'pi', harness: 'pi', host: 'local', paneId: 'w1:p2', lastStatus: 'working', ...overrides };
}

function parent(freedEntries: RawFreed[] = [freed()], overrides: Partial<RawParent> = {}): RawParent {
  return { id: 'session-live', harness: 'pi', session: 'live', host: 'birch', depth: 0, paneId: 'w1:p1', children: [], freed: freedEntries, ...overrides };
}

function registry(overrides: Partial<RawRegistry> = {}): RawRegistry {
  return {
    readAt: AT,
    home: '/tmp/bellwether',
    machineId: 'machine-id',
    self: 'birch',
    parents: [parent()],
    peerBooks: [],
    relayChildren: [],
    relayMemory: {},
    relayLinks: [],
    unreadable: [],
    livePanes: [],
    ...overrides,
  };
}

const panes: LivePane[] = [{ paneId: 'w1:p1', status: 'working' }, { paneId: 'w1:p2', status: 'idle' }];

test('a freed record on this machine whose pane is gone is not drawn', () => {
  const snapshot = buildSnapshot(registry({ livePanes: panes }));
  assert.equal(snapshot.source.paneCheck, 'herdr');
  assert.deepEqual(snapshot.agents.map((agent) => agent.name), ['session-live'], 'only the session whose pane herdr lists stays');
});

test('--include-exited draws a freed record whose pane is gone as gone', () => {
  const snapshot = buildSnapshot(registry({ livePanes: panes }), { includeExited: true });
  const gone = snapshot.agents.filter((agent) => agent.state === 'gone').map((agent) => agent.name);
  assert.deepEqual(gone, ['lib-throwaway']);
});

test('a freed record keeps its pane through the closing', () => {
  const snapshot = buildSnapshot(registry({ parents: [parent([freed({ freedAt: '2026-11-30T05:58:00.000Z' })])], livePanes: panes }));
  const agent = snapshot.agents.find((entry) => entry.name === 'lib-throwaway');
  assert.ok(agent, 'a pane closes seconds after its freeing, so two minutes old is still drawn');
  assert.equal(agent.state, 'unknown');
});

test('a freed record that names no pane stays, because a peer elsewhere names none', () => {
  const snapshot = buildSnapshot(registry({ parents: [parent([freed({ paneId: undefined })])], livePanes: panes }));
  const agent = snapshot.agents.find((entry) => entry.name === 'lib-throwaway');
  assert.ok(agent, 'a freed peer on another machine legitimately names no pane');
  assert.equal(agent.role, 'freed');
});

test('a freed record on another machine is not checked here', () => {
  const snapshot = buildSnapshot(registry({ parents: [parent([freed({ host: 'dogwood' })])], livePanes: panes }));
  assert.ok(snapshot.agents.some((agent) => agent.name === 'lib-throwaway'), 'this machine cannot see another machine panes');
});

test('a freeing on another machine is history after the day, even when a pane here has its id', () => {
  // Another machine's pane ids name nothing here: `w1:p2` is a pane this
  // herdr lists, and not the pane that agent ran in. A pane id is the one fact
  // that cannot travel between machines, so it keeps nothing alive.
  const snapshot = buildSnapshot(
    registry({
      self: 'macbook',
      machineId: 'macbook-id',
      relayLinks: [{ host: 'birch', target: 'birch', status: 'connected', since: '2026-11-29T00:00:00.000Z' }],
      parents: [parent([freed({ host: 'birch', paneId: 'w1:p2', freedAt: '2026-11-29T04:00:00.000Z' })])],
      livePanes: panes,
    }),
  );
  assert.equal(snapshot.agents.some((agent) => agent.name === 'lib-throwaway'), false, '26 hours after the freeing, nothing here can see it running');
});

test('a freeing on another machine is still drawn inside the day', () => {
  const snapshot = buildSnapshot(
    registry({
      self: 'macbook',
      machineId: 'macbook-id',
      relayLinks: [{ host: 'birch', target: 'birch', status: 'connected', since: '2026-11-29T00:00:00.000Z' }],
      parents: [parent([freed({ host: 'birch', freedAt: '2026-11-29T22:00:00.000Z' })])],
      livePanes: panes,
    }),
  );
  const agent = snapshot.agents.find((entry) => entry.name === 'lib-throwaway');
  assert.ok(agent, 'eight hours old is still a peer the page draws');
  assert.equal(agent.machineLabel, 'birch', 'where its own record says it ran');
});

test('a freeing on this machine is kept only while herdr lists its session or its pane', () => {
  const live = buildSnapshot(
    registry({
      parents: [parent([freed({ paneId: 'w7:p7', freedAt: '2026-11-29T04:00:00.000Z' })])],
      livePanes: [{ paneId: 'w7:p7', sessionId: 'lib-session', status: 'idle' }],
    }),
  );
  const agent = live.agents.find((entry) => entry.name === 'lib-throwaway');
  assert.ok(agent, 'a pane herdr lists is the agent still here, however old the freeing');
  assert.equal(agent.paneId, 'w7:p7');
});

test('a peer book freed a day ago on a named machine draws nothing', () => {
  const snapshot = buildSnapshot(
    registry({
      self: 'macbook',
      machineId: 'macbook-id',
      relayLinks: [{ host: 'birch', target: 'birch', status: 'connected', since: '2026-11-29T00:00:00.000Z' }],
      peerBooks: [
        {
          address: 'far-peer-0001',
          name: 'far peer',
          freed: { at: '2026-11-29T04:00:00.000Z', by: 'someone', host: 'birch', name: 'far peer', kind: 'pi' },
          peers: [],
        },
      ],
      livePanes: panes,
    }),
  );
  assert.equal(snapshot.agents.some((agent) => agent.id === 'far-peer-0001'), false, 'the book is history after a day');
});

test('an unavailable pane list leaves a freed record alone', () => {
  const snapshot = buildSnapshot(registry({ livePanes: null }));
  assert.equal(snapshot.source.paneCheck, 'unavailable');
  assert.ok(snapshot.agents.some((agent) => agent.name === 'lib-throwaway'));
  assert.ok(!snapshot.agents.some((agent) => agent.state === 'gone'));
});

test('a freed record never removes a node its own session record says is running', () => {
  // One node can carry a live session record, an old freeing of the child it
  // once was, and a relay claim naming the pane that child ran in. The session
  // is what herdr can confirm, so its pane decides, and the older records only
  // fill what it leaves empty.
  const snapshot = buildSnapshot(
    registry({
      parents: [
        parent([freed({ id: 'c0ffee0000000001', paneId: 'w9:p9', name: 'old-child' })], {
          childId: 'c0ffee0000000001',
          children: [child({ id: 'child-1', name: 'child-1', paneId: 'w1:p2' })],
        }),
      ],
      relayChildren: [
        { childId: 'c0ffee0000000001', parentId: 'parent-elsewhere', name: 'rusty', kind: 'pi', paneId: 'w9:p9', registeredAt: '2026-11-28T00:00:00.000Z' },
      ],
      livePanes: panes,
    }),
  );
  const agent = snapshot.agents.find((entry) => entry.id === 'c0ffee0000000001');
  assert.ok(agent, 'a session herdr lists is not removed by an older freeing of the child it once was');
  assert.equal(agent.paneId, 'w1:p1', 'the session pane wins over a relay claim naming a closed one');
  assert.equal(agent.state, 'working');
  assert.ok(
    snapshot.edges.some((edge) => edge.id === 'parent:c0ffee0000000001>child-1'),
    'the children of a running session keep their edges',
  );
});
