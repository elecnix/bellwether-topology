// Writes a registry fixture back out in the layout the source reads, with the
// fields this view never shows removed. A token, a message body, a transcript
// path and a brief are not part of a topology, so they never reach the repo.

import fs from 'node:fs/promises';
import path from 'node:path';
import type { RawChild, RawFreed, RawParent, RawPeerBook, RawRegistry, RawRelayChild } from '../src/topology/source.ts';

/** A child, keeping the fields the snapshot builder reads and no other. */
export function fixtureChild(child: RawChild): Record<string, unknown> {
  return {
    id: child.id,
    name: child.name,
    agentName: child.agentName,
    kind: child.kind,
    harness: child.harness,
    host: child.host,
    paneId: child.paneId,
    workspaceId: child.workspaceId,
    origin: child.origin,
    startedAt: child.startedAt,
    lastStatus: child.lastStatus,
    statusChangedAt: child.statusChangedAt,
    exitedAt: child.exitedAt,
    depth: child.depth,
    retiredAt: child.retiredAt,
    session: child.sessionId ? { kind: 'id', value: child.sessionId } : undefined,
  };
}

export function fixtureFreed(freed: RawFreed): Record<string, unknown> {
  return {
    id: freed.id,
    name: freed.name,
    kind: freed.kind,
    harness: freed.harness,
    host: freed.host,
    paneId: freed.paneId,
    startedAt: freed.startedAt,
    freedAt: freed.freedAt,
    freedBy: freed.freedBy,
  };
}

export function fixtureParent(parent: RawParent): Record<string, unknown> {
  return {
    schema: 2,
    id: parent.id,
    harness: parent.harness,
    session: parent.session,
    host: parent.host,
    agentName: parent.agentName,
    label: parent.label,
    machineId: parent.machineId,
    paneId: parent.paneId,
    workspaceId: parent.workspaceId,
    depth: parent.depth,
    childId: parent.childId,
    children: parent.children.map(fixtureChild),
    freed: parent.freed.map(fixtureFreed),
    disconnectedAt: parent.disconnectedAt,
    updatedAt: parent.updatedAt,
  };
}

export function fixturePeerBook(book: RawPeerBook): Record<string, unknown> {
  return {
    schema: 1,
    address: book.address,
    name: book.name,
    peers: book.peers.map((peer) => ({
      address: peer.address,
      name: peer.name,
      relation: peer.relation,
      since: peer.since,
      host: peer.host,
      kind: peer.kind,
      registryId: peer.registryId,
    })),
    freed: book.freed,
  };
}

export function fixtureRelayChild(child: RawRelayChild): Record<string, unknown> {
  return {
    childId: child.childId,
    parentId: child.parentId,
    name: child.name,
    kind: child.kind,
    paneId: child.paneId,
    registeredAt: child.registeredAt,
    retiredAt: child.retiredAt,
    adopted: child.adopted,
  };
}

function safeName(id: string): string {
  return id.replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 120);
}

async function writeJson(file: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

/** Writes the raw registry as a fixture directory. Nothing secret is copied. */
export async function writeRegistryFixture(out: string, raw: RawRegistry): Promise<void> {
  await fs.rm(out, { recursive: true, force: true });
  await fs.mkdir(out, { recursive: true });
  await fs.writeFile(path.join(out, 'machine-id'), `${raw.machineId}\n`, 'utf8');
  for (const parent of raw.parents) await writeJson(path.join(out, 'parents', `${safeName(parent.id)}.json`), fixtureParent(parent));
  for (const book of raw.peerBooks) await writeJson(path.join(out, 'peers', `${safeName(book.address)}.json`), fixturePeerBook(book));
  for (const child of raw.relayChildren) await writeJson(path.join(out, 'relay', 'children', `${safeName(child.childId)}.json`), fixtureRelayChild(child));
  await writeJson(path.join(out, 'relay', 'hosts.json'), raw.relayMemory);
}

/** The relay-status answer as a fixture, keeping only what the view reads. */
export async function writeRelayStatusFixture(file: string, raw: RawRegistry): Promise<void> {
  await writeJson(file, {
    type: 'relay-status',
    id: 'fixture',
    hosts: (raw.relayLinks ?? []).map((link) => ({
      host: link.host,
      status: link.status,
      since: link.since,
      target: link.target,
      lastConnectedAt: link.lastConnectedAt,
      lastDrainAt: link.lastDrainAt,
      lastError: link.lastError,
      farVersion: link.farVersion,
      children: link.children,
    })),
  });
}
