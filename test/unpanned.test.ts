// A record that names no pane, on a machine whose herdr answered with the panes
// that exist there, is a record of nothing that runs on that machine. These
// cases are the ones the kiosk drew as zombie agents: a child record with no
// pane id and one with a null pane id, and a session record with no pane id.
// A remote record and a relay child record name no pane while the agent is
// live, so neither may be dropped for it.

import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { RegistrySource } from '../src/topology/registry-source.ts';
import { buildSnapshot } from '../src/topology/snapshot.ts';
import type { LivePanes } from '../src/topology/source.ts';
import type { TopologySnapshot } from '../src/topology/types.ts';
import { FIXTURES } from './helpers.ts';

const home = path.join(FIXTURES, 'cases', 'unpanned', 'registry');
const relayStatusFile = path.join(FIXTURES, 'cases', 'unpanned', 'relay-status.json');

function source(panes?: () => Promise<LivePanes | null>, includeExited = false): RegistrySource {
  return new RegistrySource({
    home,
    relayStatusFile,
    includeExited,
    ...(panes ? { paneSource: panes } : {}),
  });
}

/** The clock this recording replays at, so its freeings are judged by its own moment. */
const RECORDED_AT = '2026-11-29T06:00:00.000Z';

async function snapshotOf(panes?: () => Promise<LivePanes | null>, includeExited = false): Promise<TopologySnapshot> {
  return buildSnapshot({ ...(await source(panes, includeExited).read()), readAt: RECORDED_AT }, { includeExited });
}

const healthy = async (): Promise<LivePanes> => ({
  panes: [
    { paneId: 'w1:p1', status: 'working' },
    { paneId: 'w1:p2', status: 'working' },
    { paneId: 'w1:p3', status: 'idle' },
  ],
  sessions: [],
});

const everyRecord = ['child-live', 'child-remote', 'child-unpanned', 'msg-a', 'msg-b', 'nest', 'peer-stale', 'peer-unpanned', 'session-live', 'session-remote', 'session-unpanned'];

test('a record that names no pane is not drawn when herdr lists the panes on its machine', async () => {
  const snapshot = await snapshotOf(healthy);
  assert.equal(snapshot.source.paneCheck, 'herdr');
  const names = snapshot.agents.map((agent) => agent.name).sort();
  assert.deepEqual(names, ['child-live', 'child-remote', 'nest', 'peer-unpanned', 'session-live', 'session-remote']);
  assert.ok(!names.includes('child-unpanned'), 'a child record with no pane id is a record of nothing that runs here');
  assert.ok(!names.includes('msg-a'), 'a child record whose pane id is absent is the same absence as a null one');
  assert.ok(!names.includes('msg-b'), 'a child record whose pane id is null is a record of nothing that runs here');
  assert.ok(!names.includes('session-unpanned'), 'a session record with no pane id cannot be live where herdr lists every pane');
  assert.equal(snapshot.agents.find((agent) => agent.name === 'child-live')?.state, 'working');
  assert.equal(snapshot.agents.find((agent) => agent.name === 'child-remote')?.state, 'idle', 'a record on another machine is not checked here');
  assert.equal(snapshot.agents.find((agent) => agent.name === 'nest')?.state, 'idle', 'a relay claim never removes a node this machine already names a pane for');
  assert.equal(snapshot.agents.find((agent) => agent.name === 'peer-unpanned')?.role, 'freed', 'a freed peer that names no pane is kept for its freeing');
  assert.ok(!names.includes('peer-stale'), 'a freed peer that named a pane herdr no longer lists is gone once the closing has had its grace');
});

test('--include-exited draws a record that names no pane as gone', async () => {
  const snapshot = await snapshotOf(healthy, true);
  const gone = snapshot.agents.filter((agent) => agent.state === 'gone').map((agent) => agent.name).sort();
  assert.deepEqual(gone, ['child-unpanned', 'msg-a', 'msg-b', 'peer-stale', 'session-unpanned']);
  const names = snapshot.agents.map((agent) => agent.name).sort();
  assert.deepEqual(names, [...everyRecord].sort());
  assert.ok(!snapshot.agents.some((agent) => agent.name === 'nest' && agent.state === 'gone'), 'a live node with a pane is not gone');
});

test('an unavailable pane list marks nothing gone, because herdr did not answer', async () => {
  const snapshot = await snapshotOf(async () => null);
  assert.equal(snapshot.source.paneCheck, 'unavailable');
  assert.deepEqual(snapshot.agents.map((agent) => agent.name).sort(), [...everyRecord].sort());
  assert.ok(!snapshot.agents.some((agent) => agent.state === 'gone'), 'a machine whose herdr is unreachable must not lose its agents');
  assert.equal(snapshot.agents.find((agent) => agent.name === 'child-live')?.state, 'working', 'the record keeps the status it wrote');
});

test('without a pane source nothing is dropped', async () => {
  const snapshot = await snapshotOf(undefined);
  assert.equal(snapshot.source.paneCheck, 'none');
  assert.deepEqual(snapshot.agents.map((agent) => agent.name).sort(), [...everyRecord].sort());
});
