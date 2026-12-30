// Applies a delta batch to the snapshot the page already holds. The page never
// asks for a new snapshot on every change, so this has to land on exactly the
// snapshot the collector had: sorting included.

import type { DeltaBatch, TopologyDelta, TopologySnapshot } from './types.ts';
import { sortSnapshot } from './order.ts';

export function applyDeltas(snapshot: TopologySnapshot, batch: Pick<DeltaBatch, 'at' | 'deltas'>): TopologySnapshot {
  const machines = new Map(snapshot.machines.map((machine) => [machine.id, machine]));
  const agents = new Map(snapshot.agents.map((agent) => [agent.id, agent]));
  const edges = new Map(snapshot.edges.map((edge) => [edge.id, edge]));

  for (const delta of batch.deltas as TopologyDelta[]) {
    switch (delta.kind) {
      case 'machine-added':
      case 'machine-changed':
        machines.set(delta.machine.id, delta.machine);
        break;
      case 'machine-removed':
        machines.delete(delta.machine.id);
        break;
      case 'agent-added':
      case 'agent-changed':
        agents.set(delta.agent.id, delta.agent);
        break;
      case 'agent-removed':
        agents.delete(delta.agent.id);
        break;
      case 'edge-added':
        edges.set(delta.edge.id, delta.edge);
        break;
      case 'edge-removed':
        edges.delete(delta.edge.id);
        break;
    }
  }

  return sortSnapshot({
    ...snapshot,
    at: batch.at,
    machines: [...machines.values()],
    agents: [...agents.values()],
    edges: [...edges.values()],
  });
}
