// The order a snapshot is held in, shared by the collector and the page so a
// delta applied in the browser lands in the same array order the server used.

import type { Agent, Edge, Machine } from './types.ts';

export function machineId(label: string): string {
  return `machine:${label.trim().toLowerCase()}`;
}

export function agentOrder(a: Agent, b: Agent): number {
  return (
    a.machineLabel.localeCompare(b.machineLabel) ||
    (a.startedAt ?? '').localeCompare(b.startedAt ?? '') ||
    a.name.localeCompare(b.name) ||
    a.id.localeCompare(b.id)
  );
}

export function machineOrder(a: Machine, b: Machine): number {
  return Number(b.self) - Number(a.self) || a.label.localeCompare(b.label);
}

export function edgeOrder(a: Edge, b: Edge): number {
  return a.kind.localeCompare(b.kind) || a.from.localeCompare(b.from) || a.to.localeCompare(b.to);
}

export function sortSnapshot<T extends { machines: Machine[]; agents: Agent[]; edges: Edge[] }>(snapshot: T): T {
  snapshot.machines.sort(machineOrder);
  snapshot.agents.sort(agentOrder);
  snapshot.edges.sort(edgeOrder);
  return snapshot;
}
