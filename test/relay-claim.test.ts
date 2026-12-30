// A relay child record is the far machine's note that it holds a child here. It
// can name no pane while a claim is in flight, so the view draws one that has
// not named a pane for a short while. A claim that names no pane and has gone
// quiet describes a child nobody runs here: the pane travels with the claim that
// writes the record, so a record that has none after the grace has none coming.
// A record that resolves to a node this machine already names a pane for keeps
// that node, so the claim's silence never removes a live agent.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildSnapshot } from '../src/topology/snapshot.ts';
import type { RawChild, RawParent, RawRegistry, RawRelayChild } from '../src/topology/source.ts';
import type { LivePane } from '../src/topology/source.ts';

const AT = '2026-11-30T06:00:00.000Z';

function parent(overrides: Partial<RawParent> = {}): RawParent {
  return { id: 'session-live', harness: 'pi', session: 'live', host: 'birch', depth: 0, paneId: 'w1:p1', children: [], freed: [], ...overrides };
}

function child(overrides: Partial<RawChild> = {}): RawChild {
  return { id: 'child-live', name: 'child-live', kind: 'pi', harness: 'pi', host: 'local', paneId: 'w1:p2', lastStatus: 'working', ...overrides };
}

function claim(overrides: Partial<RawRelayChild> = {}): RawRelayChild {
  return { childId: 'msg-a', parentId: 'parent-elsewhere', name: 'msg-a', kind: 'claude', registeredAt: '2026-11-27T07:24:09.649Z', ...overrides };
}

function registry(overrides: Partial<RawRegistry> = {}): RawRegistry {
  return {
    readAt: AT,
    home: '/tmp/bellwether',
    machineId: 'machine-id',
    self: 'birch',
    parents: [],
    peerBooks: [],
    relayChildren: [],
    relayMemory: {},
    relayLinks: [],
    unreadable: [],
    livePanes: [],
    ...overrides,
  };
}

const panes: LivePane[] = [{ paneId: 'w1:p1', status: 'working' }, { paneId: 'w1:p2', status: 'working' }, { paneId: 'w1:p3', status: 'idle' }];

test('a relay claim that names no pane and has gone quiet is not drawn', () => {
  const snapshot = buildSnapshot(registry({ relayChildren: [claim({ lastForwardedAt: '2026-11-27T07:25:27.433Z' })], livePanes: panes }));
  assert.equal(snapshot.source.paneCheck, 'herdr');
  assert.deepEqual(snapshot.agents, [], 'a child claimed three days ago, with no pane and no forward since, is not running here');
});

test('--include-exited draws a quiet relay claim as gone', () => {
  const snapshot = buildSnapshot(registry({ relayChildren: [claim({ lastForwardedAt: '2026-11-27T07:25:27.433Z' })], livePanes: panes, }), { includeExited: true });
  assert.deepEqual(snapshot.agents.map((agent) => [agent.name, agent.state]), [['msg-a', 'gone']]);
});

test('a relay claim that names no pane is drawn while the claim can still arrive', () => {
  const snapshot = buildSnapshot(registry({ relayChildren: [claim({ registeredAt: '2026-11-30T05:58:00.000Z' })], livePanes: panes }));
  assert.deepEqual(snapshot.agents.map((agent) => [agent.name, agent.state, agent.role]), [['msg-a', 'unknown', 'child']], 'a claim two minutes old is drawn');
});

test('a relay claim is drawn when the node it names already has a pane', () => {
  const snapshot = buildSnapshot(
    registry({
      parents: [parent({ children: [child({ id: 'msg-a', name: 'msg-a', paneId: 'w1:p3', lastStatus: 'idle' })] })],
      relayChildren: [claim({ lastForwardedAt: '2026-11-27T07:25:27.433Z' })],
      livePanes: panes,
    }),
  );
  const agent = snapshot.agents.find((entry) => entry.id === 'msg-a');
  assert.ok(agent, 'the claim never removes a node this machine names a pane for');
  assert.equal(agent.paneId, 'w1:p3');
  assert.equal(agent.state, 'idle', 'herdr status fills the node');
});

test('an unavailable pane list leaves a quiet relay claim alone', () => {
  const snapshot = buildSnapshot(registry({ relayChildren: [claim({ lastForwardedAt: '2026-11-27T07:25:27.433Z' })], livePanes: null }));
  assert.equal(snapshot.source.paneCheck, 'unavailable');
  assert.equal(snapshot.agents.length, 1, 'a machine whose herdr is unreachable must not lose its agents');
  assert.ok(!snapshot.agents.some((agent) => agent.state === 'gone'));
});

test('a relay claim whose retired record says so is gone, recent or not', () => {
  const snapshot = buildSnapshot(
    registry({ relayChildren: [claim({ registeredAt: '2026-11-30T05:58:00.000Z', retiredAt: '2026-11-30T05:59:00.000Z' })], livePanes: panes }),
  );
  assert.deepEqual(snapshot.agents, [], 'a retired claim is not drawn');
});
