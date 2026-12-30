// The seam. Everything above this file works on a RawRegistry, so the one
// thing issue #332 replaces is the implementation below: the daemon's own
// topology subscription becomes a second TopologySource, and the snapshot,
// delta, server and page stay as they are.

import type { MachineMetrics } from './metrics.ts';
import type { TopologySnapshot } from './types.ts';

/** A child, as the parent's record keeps it. Only the fields this view reads. */
export interface RawChild {
  id: string;
  name: string;
  agentName?: string;
  kind: string;
  harness?: string;
  host?: string;
  paneId?: string;
  workspaceId?: string;
  origin?: string;
  startedAt?: string;
  lastStatus?: string;
  statusChangedAt?: string;
  exitedAt?: string;
  depth?: number;
  retiredAt?: string;
  /** The harness session behind this child, when its record names one. */
  sessionId?: string;
}

/** A child its parent freed, kept on the parent's record. */
export interface RawFreed {
  id: string;
  name: string;
  kind: string;
  harness?: string;
  host?: string;
  paneId?: string;
  startedAt?: string;
  freedAt: string;
  freedBy: string;
}

/** One session's registry record: the session, its children, and those it freed. */
export interface RawParent {
  id: string;
  harness: string;
  session: string;
  host: string;
  /** The agent's own name, written by a Bellwether new enough to record it. */
  agentName?: string;
  /** The herdr tab label, which can be stale or name a different thing. */
  label?: string;
  machineId?: string;
  paneId?: string;
  workspaceId?: string;
  depth: number;
  childId?: string;
  children: RawChild[];
  freed: RawFreed[];
  disconnectedAt?: string;
  updatedAt?: string;
}

/** A freed agent's peer book, as that agent's machine keeps it. */
export interface RawPeerBook {
  address: string;
  name: string;
  peers: {
    address: string;
    name?: string;
    relation?: string;
    since?: string;
    host?: string;
    kind?: string;
    /** The registry record the address stands for, when the book keeps it. */
    registryId?: string;
  }[];
  freed?: { at?: string; by?: string; byName?: string; name?: string; kind?: string; host?: string };
}

/** A child of a parent on another machine, running on this one. */
export interface RawRelayChild {
  childId: string;
  parentId: string;
  name: string;
  kind: string;
  paneId?: string;
  registeredAt: string;
  /** The machine that serves this child's parent, when the record says so. */
  parentHost?: string;
  /** When the parent's daemon last acknowledged one of this child's reports. */
  lastForwardedAt?: string;
  retiredAt?: string;
  adopted?: boolean;
}

/** What an earlier daemon here learnt about one remote host. */
export interface RawRelayMemory {
  target?: string;
  lastDrainAt?: string;
  lastConnectedAt?: string;
  lastError?: string;
}

/** One connection this machine's daemon holds to a remote host, from its socket. */
export interface RawRelayLink {
  host: string;
  status: 'connecting' | 'connected' | 'reconnecting';
  since?: string;
  target?: string;
  /** Failed attempts since the last connection, which the daemon counts. */
  attempts?: number;
  lastConnectedAt?: string;
  lastDrainAt?: string;
  lastError?: string;
  farVersion?: string;
  children?: string[];
}

/**
 * One read of the machine that holds the registry. It is a snapshot of files
 * and one socket answer, never a subscription: the delta layer compares two
 * of these.
 */
export interface RawRegistry {
  readAt: string;
  /** The Bellwether home the records came from, for the health endpoint. */
  home: string;
  machineId: string;
  /**
   * This machine's label: the name it was given, or the host its newest record
   * was written under. One machine may have been recorded under several
   * hostnames as its DHCP lease changed; a record that carries this home's
   * machine id belongs to this machine whatever hostname it names, and a
   * record that carries no id is never claimed on the strength of a hostname.
   */
  self: string;
  parents: RawParent[];
  peerBooks: RawPeerBook[];
  relayChildren: RawRelayChild[];
  relayMemory: Record<string, RawRelayMemory>;
  /** `null` when the daemon did not answer, so only memory describes the links. */
  relayLinks: RawRelayLink[] | null;
  relayLinksError?: string;
  /** Pane ids herdr reports on this machine; undefined when not checked, null when it could not be asked. */
  livePanes?: LivePane[] | null;
  /**
   * Each herdr session that answered for this machine, and the panes it
   * contributed. Absent when no session was asked, so a snapshot cannot claim
   * a session it never read.
   */
  liveSessions?: LiveSession[];
  livePanesError?: string;
  /**
   * The handle each of this machine's Claude Code sessions signs with, by
   * session id, read from the agent-identity plugin's store. Absent when the
   * collector was given no store to read, so a replay claims no handle.
   */
  identityHandles?: Record<string, string>;
  /** Files that could not be read, by path, so a bad record is visible rather than silent. */
  unreadable: string[];
  /** This machine's own reading, taken during the same poll. */
  metrics?: MachineMetrics;
}

export interface TopologySource {
  /** A short name for the health endpoint and the page, e.g. `registry`. */
  readonly name: string;
  read(): Promise<RawRegistry>;
}

/** One pane herdr reports on this machine, with its live agent status when it has one. */
export interface LivePane {
  paneId: string;
  status?: 'working' | 'idle' | 'blocked';
  /** The harness session running in the pane, when herdr names it. */
  sessionId?: string;
  /**
   * The name herdr gives the agent in the pane, which a person reads on the
   * kiosk. herdr keeps it live, so a rename reaches the page on the next poll,
   * unlike a record's own copy, which is written once and never cleared.
   */
  name?: string;
  /** The herdr session whose server listed this pane. */
  server?: string;
}

/** One herdr session that answered, and how many panes its server contributed. */
export interface LiveSession {
  name: string;
  panes: number;
}

/**
 * Every running herdr session's answer, unioned into one picture of this
 * machine. Each pane is judged by the server that listed it, and a session that
 * contributed none is still named, so a reader can tell a server that holds no
 * pane from one that was never asked.
 */
export interface LivePanes {
  panes: LivePane[];
  sessions: LiveSession[];
}

/** What one collector produced on one poll, after its own records were read. */
export interface SnapshotSource {
  readonly name: string;
  readSnapshot(): Promise<TopologySnapshot>;
  /**
   * The panes herdr lists on this machine, when this source has one to ask. A
   * federated read uses them to judge a peer's record that claims this machine,
   * because only this machine can say which panes exist here.
   */
  panes?(): Promise<LivePanes | null | undefined>;
}
