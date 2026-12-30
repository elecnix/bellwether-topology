// The delta layer: compares two snapshots and says what changed, in terms a
// person can read. It is the only place that decides what an "update" is, so
// issue #332's subscription can feed snapshots into the same comparison.

import type { Agent, Edge, FieldChange, Machine, TopologyDelta, TopologySnapshot } from './types.ts';

const AGENT_FIELDS = [
  'name',
  'kind',
  'harness',
  'machine',
  'machineLabel',
  'state',
  'status',
  'role',
  'depth',
  'sessionId',
  'paneId',
  'herdrSession',
  'workspaceId',
  'startedAt',
  'statusChangedAt',
  'exitedAt',
  'disconnectedAt',
  'parentId',
  'parentUnresolved',
  'freedAt',
  'freedBy',
  'origin',
  'adopted',
  'children',
  'stale',
] as const satisfies readonly (keyof Agent)[];

const MACHINE_FIELDS = ['label', 'target', 'self', 'stale', 'relay.state', 'relay.since', 'relay.lastConnectedAt', 'relay.lastError', 'relay.farVersion'] as const;

type Scalar = string | number | boolean | null;

function read(value: unknown): Scalar {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
  if (value === null) return null;
  return null;
}

function readMachineField(machine: Machine, field: string): Scalar {
  switch (field) {
    case 'label':
      return machine.label;
    case 'target':
      return machine.target ?? null;
    case 'self':
      return machine.self;
    case 'stale':
      return machine.stale ?? null;
    case 'relay.state':
      return machine.relay.state;
    case 'relay.since':
      return machine.relay.since ?? null;
    case 'relay.lastConnectedAt':
      return machine.relay.lastConnectedAt ?? null;
    case 'relay.lastError':
      return machine.relay.lastError ?? null;
    case 'relay.farVersion':
      return machine.relay.farVersion ?? null;
    default:
      return null;
  }
}

function changes(before: Record<string, unknown>, after: Record<string, unknown>, fields: readonly string[]): FieldChange[] {
  const list: FieldChange[] = [];
  for (const field of fields) {
    const from = read(field in before ? before[field] : undefined);
    const to = read(field in after ? after[field] : undefined);
    if (from !== to) list.push({ field, from, to });
  }
  return list;
}

export function diffSnapshots(before: TopologySnapshot, after: TopologySnapshot): TopologyDelta[] {
  const deltas: TopologyDelta[] = [];

  const beforeMachines = new Map(before.machines.map((machine) => [machine.id, machine]));
  const afterMachines = new Map(after.machines.map((machine) => [machine.id, machine]));
  for (const machine of after.machines) {
    const known = beforeMachines.get(machine.id);
    if (!known) {
      deltas.push({ kind: 'machine-added', machine });
      continue;
    }
    const list = changes(
      known as unknown as Record<string, unknown>,
      machine as unknown as Record<string, unknown>,
      // The nested relay object is compared by the fields readMachineField names.
      MACHINE_FIELDS.filter((field) => !field.startsWith('relay.')),
    );
    const relayChanges: FieldChange[] = [];
    for (const field of MACHINE_FIELDS) {
      if (!field.startsWith('relay.')) continue;
      const from = readMachineField(known, field);
      const to = readMachineField(machine, field);
      if (from !== to) relayChanges.push({ field, from, to });
    }
    // Which sessions answered, and how many panes each contributed, is a fact
    // about the machine. It rides in the change list as one stable string so a
    // poll that only moves a pane from one server to the other is still an
    // update the page applies.
    const sessions = (entry: Machine): string =>
      (entry.herdrSessions ?? []).map((session) => `${session.name}:${session.panes}`).join(',');
    if (sessions(known) !== sessions(machine)) {
      list.push({ field: 'herdrSessions', from: sessions(known), to: sessions(machine) });
    }
    const all = [...list, ...relayChanges];
    if (all.length > 0) deltas.push({ kind: 'machine-changed', machine, changes: all });
  }
  for (const machine of before.machines) {
    if (!afterMachines.has(machine.id)) deltas.push({ kind: 'machine-removed', machine });
  }

  const beforeAgents = new Map(before.agents.map((agent) => [agent.id, agent]));
  const afterAgents = new Map(after.agents.map((agent) => [agent.id, agent]));
  for (const agent of after.agents) {
    const known = beforeAgents.get(agent.id);
    if (!known) {
      deltas.push({ kind: 'agent-added', agent });
      continue;
    }
    const list = changes(known as unknown as Record<string, unknown>, agent as unknown as Record<string, unknown>, AGENT_FIELDS);
    // Two machine names compare as one string, the way a machine's herdr
    // sessions do, so a claim that appears or goes away is an update.
    const claims = (entry: Agent): string => (entry.machineClaims ?? []).join(', ');
    if (claims(known) !== claims(agent)) list.push({ field: 'machineClaims', from: claims(known), to: claims(agent) });
    if (list.length > 0) deltas.push({ kind: 'agent-changed', agent, changes: list });
  }
  for (const agent of before.agents) {
    if (!afterAgents.has(agent.id)) deltas.push({ kind: 'agent-removed', agent });
  }

  const beforeEdges = new Map(before.edges.map((edge) => [edge.id, edge]));
  const afterEdges = new Map(after.edges.map((edge) => [edge.id, edge]));
  for (const edge of after.edges) if (!beforeEdges.has(edge.id)) deltas.push({ kind: 'edge-added', edge });
  for (const edge of before.edges) if (!afterEdges.has(edge.id)) deltas.push({ kind: 'edge-removed', edge });

  return deltas;
}

function nameOf(snapshot: TopologySnapshot, id: string | undefined): string | undefined {
  if (!id) return undefined;
  return snapshot.agents.find((agent) => agent.id === id)?.name;
}

function pairNames(snapshot: TopologySnapshot, edge: Edge): string {
  return `${nameOf(snapshot, edge.from) ?? edge.from} and ${nameOf(snapshot, edge.to) ?? edge.to}`;
}

/**
 * The same deltas in words. `before` names an agent that is gone, `after`
 * names one that appeared. A line says who is whose child, who is a peer of
 * whom, on which machine, so the ticker reads like the fleet and not like a
 * database changelog.
 */
export function describeDeltas(deltas: TopologyDelta[], before: TopologySnapshot, after: TopologySnapshot): string[] {
  const lines: string[] = [];
  const addedAgents = new Set(deltas.flatMap((delta) => (delta.kind === 'agent-added' ? [delta.agent.id] : [])));

  for (const delta of deltas) {
    switch (delta.kind) {
      case 'machine-added':
        lines.push(`machine ${delta.machine.label} joined the fleet`);
        break;
      case 'machine-removed':
        lines.push(`machine ${delta.machine.label} left the fleet`);
        break;
      case 'machine-changed': {
        const relay = delta.changes.filter((change) => change.field.startsWith('relay.'));
        const rest = delta.changes.filter((change) => !change.field.startsWith('relay.'));
        if (rest.length > 0) lines.push(`machine ${delta.machine.label} changed: ${rest.map((change) => change.field).join(', ')}`);
        const state = relay.find((change) => change.field === 'relay.state');
        if (state) {
          if (state.to === 'connected') lines.push(`relay to ${delta.machine.label} is up again`);
          else if (state.to === 'reconnecting' || state.to === 'connecting') {
            const error = delta.machine.relay.lastError ? `: ${delta.machine.relay.lastError}` : '';
            lines.push(`relay to ${delta.machine.label} is down (${String(state.to)})${error}`);
          } else lines.push(`relay to ${delta.machine.label} is ${String(state.to)}`);
        }
        break;
      }
      case 'agent-added': {
        const agent = delta.agent;
        const parent = nameOf(after, agent.parentId);
        if (agent.role === 'freed') lines.push(`${agent.name} (${agent.kind}) appeared on ${agent.machineLabel}, already freed`);
        else if (parent) lines.push(`${agent.name} (${agent.kind}) is now a child of ${parent} on ${agent.machineLabel}`);
        else if (agent.parentUnresolved) lines.push(`${agent.name} (${agent.kind}) appeared on ${agent.machineLabel}, child of a parent outside this registry`);
        else lines.push(`${agent.name} (${agent.kind}) appeared on ${agent.machineLabel}`);
        if (agent.machineClaims && agent.machineClaims.length > 0) {
          lines.push(`the fleet also names ${agent.name} on ${agent.machineClaims.join(', ')}, where it is not drawn`);
        }
        break;
      }
      case 'agent-removed':
        lines.push(`${delta.agent.name} left the registry on ${delta.agent.machineLabel}`);
        break;
      case 'agent-changed': {
        const agent = delta.agent;
        const moved = delta.changes.find((change) => change.field === 'machineLabel');
        const becameFreed = delta.changes.some((change) => change.field === 'role' && change.to === 'freed');
        const state = delta.changes.find((change) => change.field === 'state');
        const renamed = delta.changes.find((change) => change.field === 'name');
        const reparented = delta.changes.find((change) => change.field === 'parentId');
        const described = new Set<string>();
        if (moved) {
          lines.push(`${agent.name} moved from ${String(moved.from)} to ${String(moved.to)}`);
          described.add('machineLabel');
        }
        if (becameFreed) {
          const by = nameOf(after, agent.freedBy) ?? nameOf(before, agent.freedBy);
          lines.push(by ? `${agent.name} was freed by ${by} and is now a peer` : `${agent.name} was freed and is now a peer`);
          described.add('role');
        }
        if (renamed) {
          lines.push(`${String(renamed.from)} is now called ${agent.name}`);
          described.add('name');
        }
        if (reparented && !becameFreed) {
          const parent = nameOf(after, agent.parentId);
          lines.push(parent ? `${agent.name} is now a child of ${parent}` : `${agent.name} is no longer anyone's child here`);
          described.add('parentId');
        }
        if (state && !becameFreed) lines.push(`${agent.name} is now ${String(state.to)} on ${agent.machineLabel}`);
        const claims = delta.changes.find((change) => change.field === 'machineClaims');
        if (claims) {
          described.add('machineClaims');
          if (claims.to) lines.push(`the fleet also names ${agent.name} on ${String(claims.to)}, where it is not drawn`);
          else lines.push(`the fleet agrees where ${agent.name} is`);
        }
        const other = delta.changes.filter((change) => !described.has(change.field) && change.field !== 'state' && change.field !== 'status');
        if (other.length > 0 && !state && !moved) {
          lines.push(`${agent.name} changed: ${other.map((change) => change.field).join(', ')}`);
        }
        break;
      }
      case 'edge-added':
        if (delta.edge.kind === 'peer') lines.push(`${pairNames(after, delta.edge)} are now peers`);
        else if (!addedAgents.has(delta.edge.to)) {
          const parent = nameOf(after, delta.edge.from);
          const child = nameOf(after, delta.edge.to);
          if (parent && child) lines.push(`${child} is now a child of ${parent}`);
        }
        break;
      case 'edge-removed':
        if (delta.edge.kind === 'peer') lines.push(`${pairNames(before, delta.edge)} are no longer peers`);
        break;
    }
  }
  return lines;
}
