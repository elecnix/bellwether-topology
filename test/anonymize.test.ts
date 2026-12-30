// A recording is committed to a public repository, so the recorder renames
// every machine, agent and id before it writes one.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { anonymize } from '../tools/anonymize.ts';
import type { RawRegistry } from '../src/topology/source.ts';

const SESSION = '12345678-1234-4123-8123-123456789abc';
const CHILD = '0123456789abcdef';

const raw: RawRegistry = {
  readAt: '2026-01-01T00:00:00.000Z',
  home: '/somewhere/private',
  machineId: SESSION,
  self: 'attic-server',
  parents: [
    {
      id: `pi-${SESSION}`, harness: 'pi', session: SESSION, host: 'attic-server', label: 'quarterly-numbers', depth: 0,
      children: [{ id: CHILD, name: 'quarterly-numbers', kind: 'pi', host: 'local' }, { id: 'fedcba9876543210', name: 'payroll', kind: 'pi', host: 'desk-box' }],
      freed: [],
    },
  ],
  peerBooks: [{ address: CHILD, name: 'payroll', peers: [{ address: `pi-${SESSION}`, name: `pi session ${SESSION}` }] }],
  relayChildren: [],
  relayMemory: { 'desk-box': { target: 'desk-box', lastError: 'ssh desk-box: no route to 203.0.113.5' } },
  relayLinks: [{ host: 'desk-box', status: 'connected', children: [CHILD] }],
  unreadable: ['/somewhere/private/bad.json'],
};

test('no recorded name, host, id or error text survives', () => {
  const text = JSON.stringify(anonymize(raw));
  for (const original of ['attic-server', 'desk-box', 'quarterly-numbers', 'payroll', SESSION, CHILD, '/somewhere', '203.0.113.5']) {
    assert.ok(!text.includes(original), `${original} survived`);
  }
});

test('records that named each other still do', () => {
  const out = anonymize(raw);
  const [first, second] = out.parents[0]!.children;
  assert.equal(out.peerBooks[0]!.address, first!.id);
  assert.equal(out.relayLinks![0]!.children![0], first!.id);
  assert.equal(out.peerBooks[0]!.name, second!.name);
  assert.equal(out.peerBooks[0]!.peers[0]!.address, out.parents[0]!.id);
  assert.equal(out.relayLinks![0]!.host, second!.host);
  assert.ok(out.relayMemory[second!.host!]);
  assert.equal(first!.host, 'local');
  assert.equal(out.self, out.parents[0]!.host);
});
