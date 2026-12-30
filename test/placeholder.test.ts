// A peer book names an address, not the machine that holds it. When this home
// keeps no record for that address, only a host the book names can place the
// node. A book that names none says nothing about where the address lives, so
// the page leaves the node out: inventing a machine to hold it is how the
// "no machine reported" box came to exist, and putting it on the machine that
// happened to read the book is how a session running on dogwood came to be
// drawn on birch.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildSnapshot } from '../src/topology/snapshot.ts';
import type { RawPeerBook, RawRegistry } from '../src/topology/source.ts';

const AT = '2026-11-30T06:00:00.000Z';

function registry(peerBooks: RawPeerBook[], parents: RawRegistry['parents'] = []): RawRegistry {
  return {
    readAt: AT,
    home: '/tmp/bellwether',
    machineId: 'machine-id',
    self: 'birch',
    parents,
    peerBooks,
    relayChildren: [],
    relayMemory: {},
    relayLinks: [],
    unreadable: [],
    livePanes: [],
  };
}

test('a book whose address this home cannot place draws nothing, and invents no machine', () => {
  const books: RawPeerBook[] = [
    {
      // A live book: its address has no record here, and the book names no host.
      address: 'pi-1a143c4d-268d-7884-bafb-925e85364218',
      name: 'pi session 1a143c4d-268d-7884-bafb-925e85364218',
      peers: [
        { address: 'e6da9f252b9c0574', name: 'chief-workspace', host: 'local', relation: 'freed-child' },
        { address: '9441b6c7f77c38bd', name: 'sample-cli-orchestrator', relation: 'freed-child' },
      ],
    },
    {
      // A freed book, freed today: the day a stale book may draw has not passed,
      // and the book still names no machine to draw it on.
      address: 'a3538af4003f15c4',
      name: 'bellwether-orchestrator',
      freed: { at: AT, by: 'claude-code-404ef265-db60-4e96-b935-bb922a772818', name: 'bellwether-orchestrator', kind: 'pi' },
      peers: [{ address: 'claude-code-404ef265-db60-4e96-b935-bb922a772818', name: 'parent', host: 'local', relation: 'former-parent' }],
    },
  ];
  const snapshot = buildSnapshot(registry(books));
  assert.deepEqual(snapshot.agents.map((agent) => agent.id), [], 'an address nothing can place is left out');
  assert.deepEqual(snapshot.edges, [], 'its edges go with it');
  assert.equal(
    snapshot.machines.some((machine) => machine.placeholder === true),
    false,
    'no machine is invented to hold it',
  );
  assert.equal(
    snapshot.machines.some((machine) => machine.label.toLowerCase() === 'unknown machine'),
    false,
    'and no box claims to be no machine',
  );
});

test('a placeholder end keeps a machine the book does name', () => {
  // This home holds the book's owner and no record of the far end: the far end
  // is drawn on the machine the book names, because that host is a fact.
  const book: RawPeerBook = {
    address: 'pi-00000000-0000-0000-0000-000000000000',
    name: 'far session',
    peers: [{ address: 'peer-address-0001', name: 'far peer', host: 'alder', relation: 'freed-child' }],
  };
  const snapshot = buildSnapshot(registry([book], [
    { id: 'pi-00000000-0000-0000-0000-000000000000', harness: 'pi', session: 'far session', host: 'birch', depth: 0, children: [], freed: [] },
  ]));
  const placeholder = snapshot.agents.find((agent) => agent.id === 'peer-address-0001');
  assert.ok(placeholder, 'the far end of the book is drawn');
  assert.equal(placeholder.machineLabel, 'alder', 'a host the book records is the host to draw');
  assert.equal(placeholder.provisional, true, 'it is an address, not a record');
});

test('a parent record that names the host draws its freed child there, and invents no machine', () => {
  const registryWithFreed = (freedHost: string | undefined): RawRegistry => ({
    readAt: AT,
    home: '/tmp/bellwether',
    machineId: 'machine-id',
    self: 'birch',
    parents: [
      {
        id: 'pi-parent',
        harness: 'pi',
        session: 'pi-parent',
        host: 'birch',
        depth: 0,
        children: [],
        freed: [
          {
            id: 'lib-throwaway',
            name: 'lib-throwaway',
            kind: 'pi',
            freedAt: AT,
            freedBy: 'pi-parent',
            ...(freedHost ? { host: freedHost } : {}),
          },
        ],
      },
    ],
    peerBooks: [],
    relayChildren: [],
    relayMemory: {},
    relayLinks: [],
    unreadable: [],
    livePanes: [],
  });

  // Dogwood's own record of the freeing names the host the child ran on, and
  // that fact is what the page draws: birch, where the child ran.
  const named = buildSnapshot(registryWithFreed('birch'));
  const agent = named.agents.find((entry) => entry.id === 'lib-throwaway');
  assert.ok(agent);
  assert.equal(agent.machineLabel, 'birch', 'the host the record names is the host to draw');
  assert.equal(named.machines.some((machine) => machine.placeholder === true), false, 'a fact that names the host invents no machine');

  // A record that names no host falls back to its parent's machine rather than
  // to a machine the fleet does not have.
  const unnamed = buildSnapshot(registryWithFreed(undefined));
  assert.equal(unnamed.agents.find((entry) => entry.id === 'lib-throwaway')?.machineLabel, 'birch');
  assert.equal(unnamed.machines.some((machine) => machine.placeholder === true), false);
});
