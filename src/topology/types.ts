// The topology model: what this view knows about a fleet, in the shape the
// page draws and the delta layer compares. Nothing here can act on an agent:
// the model is built from records and only describes them.

import type { MachineMetrics } from './metrics.ts';

export const SNAPSHOT_SCHEMA = 1;

/** What an agent is doing, as its record last said. */
export type AgentState = 'working' | 'idle' | 'blocked' | 'exited' | 'offline' | 'gone' | 'unknown';

/**
 * How the view holds an agent:
 * - `session`: a session with its own Bellwether record, nobody's child here.
 * - `child`: a child of a session, held over a parent-child edge.
 * - `freed`: a child its parent freed, which is now a peer of that parent.
 */
export type AgentRole = 'session' | 'child' | 'freed';

/** A machine's relay to the registry machine, or `local` for the machine itself. */
export type RelayState = 'local' | 'connected' | 'connecting' | 'reconnecting' | 'unknown';

export interface RelayHealth {
  state: RelayState;
  since?: string;
  lastConnectedAt?: string;
  lastDrainAt?: string;
  lastError?: string;
  farVersion?: string;
}

/** A machine that holds agents, or a machine this daemon relays to. */
export interface Machine {
  /** `machine:<lowercased label>`, stable across snapshots. */
  id: string;
  /** The name the records use: a hostname, or a saved herdr machine label. */
  label: string;
  /** The Bellwether machine id behind this row, when a record names one. */
  machineId?: string;
  /**
   * True when a merge had to resolve this machine by the host it names rather
   * than by a machine id, so a record that should have carried an id shows up
   * here instead of duplicating the machine.
   */
  resolvedByHost?: true;
  /** The ssh target the relay resolves the label to, when it differs. */
  target?: string;
  /** True for the machine whose registry this snapshot was read from. */
  self: boolean;
  relay: RelayHealth;
  /**
   * Set by an older collector that invented a machine to hold a provisional
   * node its records could not place. No machine of the fleet answers for it, so
   * the merge leaves it out, and the agents on it with it. This build never sets
   * the flag; it only reads one a peer still sends.
   */
  placeholder?: boolean;
  /**
   * True when no machine that can see this one has reported it recently: its
   * feed stopped, so what the page draws is the last thing it said.
   */
  stale?: true;
  /**
   * This machine's own load, memory, swap and I/O reading, taken by the
   * collector on that machine. No other machine ever supplies it.
   */
  metrics?: MachineMetrics;
  /**
   * Each herdr session whose server answered on this machine, with the panes it
   * contributed. A machine can run several servers, each holding panes of its
   * own, so a pane belongs to the session that listed it. Only the collector on
   * the machine can read them, and only its own row carries them.
   */
  herdrSessions?: HerdrSessionReading[];
}

/** One herdr session a machine runs, and how many panes its server contributed. */
export interface HerdrSessionReading {
  name: string;
  panes: number;
}

/**
 * One agent. A session that is also someone's child carries the child id, so
 * its parent edge and its own children meet at the same node.
 */
export interface Agent {
  id: string;
  name: string;
  kind: string;
  harness: string;
  machine: string;
  machineLabel: string;
  state: AgentState;
  /** herdr's own status word, when the record carried one, such as `done`. */
  status?: string;
  role: AgentRole;
  depth: number;
  /** The Bellwether session this agent runs as, when a record names it. */
  sessionId?: string;
  paneId?: string;
  /**
   * The herdr session whose server listed this agent's pane. A pane belongs to
   * the server that listed it, and a machine can run several.
   */
  herdrSession?: string;
  workspaceId?: string;
  startedAt?: string;
  statusChangedAt?: string;
  exitedAt?: string;
  disconnectedAt?: string;
  /** The agent id of this agent's parent, when the parent is in this registry. */
  parentId?: string;
  /** The parent's id as the record names it, when no parent node is in this registry. */
  parentUnresolved?: string;
  freedAt?: string;
  freedBy?: string;
  origin?: string;
  adopted?: boolean;
  /**
   * True when the view made this node from an address no record here describes:
   * a peer book names a session that lives in another home. A federated read
   * replaces it with the real record when that home is one of the peers.
   */
  provisional?: boolean;
  /** How many live children this session holds, when it has a record. */
  children?: number;
  /**
   * True when no machine that can see this agent's pane vouches for it any
   * more. The node stays on the page as history, not as a live agent. A state
   * of `gone` is the other kind of not-live: one machine looked, and the pane
   * is not there, which is a fact rather than the gap this flag names.
   */
  stale?: true;
  /**
   * The other machines that name this agent, when the snapshots that hold it
   * disagree about where it runs: their labels, sorted. The agent is drawn on
   * the machine that runs it, and a claim it was drawn against is said here
   * rather than dropped, because two machines naming one agent is a fact about
   * the fleet and not something a merge may settle in silence.
   */
  machineClaims?: string[];
}

/**
 * A relationship between two agents. `parent` runs from the parent to the
 * child; `peer` joins two agents that a freeing made peers, and has no
 * direction.
 */
export interface Edge {
  id: string;
  kind: 'parent' | 'peer';
  from: string;
  to: string;
  since?: string;
  /** For a peer edge: `former-parent` or `former-child`, as the book says. */
  relation?: string;
}

export interface SnapshotSource {
  kind: 'registry' | 'federated';
  /** The machine's id from its Bellwether home, which a hostname change cannot move. */
  machineId: string;
  /** This machine's label, as its own records write it. */
  self: string;
  /** Where the relay link state came from: the daemon socket, or its memory file. */
  relay: 'socket' | 'memory';
  /** How a record's pane was checked: herdr on this machine, or not at all. */
  paneCheck?: 'herdr' | 'unavailable' | 'none';
  /** The peer collectors this snapshot was merged with, and how each answered. */
  peers?: PeerHealth[];
}

/** One peer collector's answer, kept beside the snapshot so a stale peer is visible. */
export interface PeerHealth {
  url: string;
  ok: boolean;
  at?: string;
  machines?: number;
  agents?: number;
  edges?: number;
  error?: string;
  /** True when a failed fetch was answered from the last good picture. */
  stale?: boolean;
}

export interface TopologySnapshot {
  schema: number;
  at: string;
  source: SnapshotSource;
  machines: Machine[];
  agents: Agent[];
  edges: Edge[];
}

/** One field that changed, with both sides, so an event can name the change. */
export interface FieldChange {
  field: string;
  from: string | number | boolean | null;
  to: string | number | boolean | null;
}

/**
 * A change between two snapshots. Every delta carries enough of the new (or
 * removed) object that a client applies it without asking for the snapshot
 * again.
 */
export type TopologyDelta =
  | { kind: 'machine-added'; machine: Machine }
  | { kind: 'machine-changed'; machine: Machine; changes: FieldChange[] }
  | { kind: 'machine-removed'; machine: Machine }
  | { kind: 'agent-added'; agent: Agent }
  | { kind: 'agent-changed'; agent: Agent; changes: FieldChange[] }
  | { kind: 'agent-removed'; agent: Agent }
  | { kind: 'edge-added'; edge: Edge }
  | { kind: 'edge-removed'; edge: Edge };

/** One poll's worth of change, as the server emits it. */
export interface DeltaBatch {
  revision: number;
  at: string;
  deltas: TopologyDelta[];
  /** The same changes in words, naming who is whose child and who is a peer. */
  events: string[];
}
