// Federation: one collector reads its own Bellwether home, then asks each peer
// collector for the snapshot it serves and merges the answers. A chain of
// machines composes, because a peer's snapshot can itself be federated.
//
// A machine no collector may dial sends its snapshot the other way: it pushes
// one file per poll into an inbox beside this collector, stamped with the time
// it arrived here. Federation reads those files as peers too, with one rule a
// fetch does not need: a push carries its own arrival time, so a machine whose
// pushes stop is drawn stale instead of being left on the page as current.
//
// The merge is deterministic and idempotent. A machine keeps the spelling of
// the collector that owns this view; an agent is one node per Bellwether
// address; an edge either side reports survives. A peer that stops answering
// keeps its last good picture, so a poll does not make the page jump.

import type { SnapshotSource } from './source.ts';
import type { Agent, Edge, Machine, PeerHealth, RelayHealth, TopologySnapshot } from './types.ts';
import { sortSnapshot } from './order.ts';
import { dropAgentsWithoutPane, freedBookExpired, machineId } from './snapshot.ts';
import { Inbox, countsOf } from './inbox.ts';

export interface FederatedSourceOptions {
  /** How long one peer fetch may take before its last good answer is reused. */
  timeoutMs?: number;
  /** A directory of snapshots other machines pushed here, one file per machine. */
  inbox?: string;
  /** How old a push may be before its machine and agents are drawn stale. */
  staleMs?: number;
  /** How old a push may be before nothing it said is drawn at all. */
  expireMs?: number;
  /** The clock the staleness is judged by, for a test. */
  now?: () => number;
}

/** Who a snapshot speaks for: the machine whose own home wrote it. */
interface Owner {
  /** Index into the merged snapshot list: 0 is this collector's own read. */
  source: number;
  /** The machine that snapshot reads its own home on. */
  machine: string;
  /** True when that machine's feed has stopped, so nothing it says is current. */
  stale: boolean;
  /** What that machine says about its link to this one, when it names it. */
  link?: RelayHealth;
}

interface AgentEntry {
  agent: Agent;
  source: number;
}

interface MachineEntry {
  machine: Machine;
  source: number;
}

const peerEdgeId = (a: string, b: string): string => {
  const [from, to] = [a, b].sort();
  return `peer:${from}|${to}`;
};

class DisjointSet {
  private readonly parent = new Map<string, string>();

  add(key: string): void {
    if (!this.parent.has(key)) this.parent.set(key, key);
  }

  find(key: string): string {
    const seen = this.parent.get(key);
    if (seen === undefined || seen === key) return key;
    const root = this.find(seen);
    this.parent.set(key, root);
    return root;
  }

  union(a: string, b: string): void {
    this.add(a);
    this.add(b);
    const rootA = this.find(a);
    const rootB = this.find(b);
    if (rootA !== rootB) this.parent.set(rootB, rootA);
  }
}

/** How a peer's address names an agent: its own id, or the session it runs as. */
function addressKeys(agent: Agent): string[] {
  const keys = [`id:${agent.id}`];
  if (agent.sessionId) keys.push(`sess:${agent.sessionId}`);
  return keys;
}

/**
 * The relay a peer reports for the machine this collector runs on: the link the
 * peer holds from itself to this machine. A push arrives over exactly that
 * link, so it is what the page should say about the machine that pushed,
 * instead of the `unknown` its own relay memory leaves behind.
 */
function linkReportedBy(peer: TopologySnapshot, localSelf: Machine | undefined, localLabel: string): RelayHealth | undefined {
  const label = localLabel.trim().toLowerCase();
  const entry = peer.machines.find(
    (machine) =>
      (localSelf !== undefined && machine.id === localSelf.id) ||
      machine.label.trim().toLowerCase() === label ||
      (machine.target !== undefined && machine.target === localSelf?.target),
  );
  return entry?.relay;
}

/**
 * Merges the local snapshot with peer snapshots, local first. Agents are
 * grouped by id and session address, machines by id and ssh target, and edges
 * are rewritten onto the surviving ids so the same pair from two collectors is
 * one edge.
 *
 * `options.stale` marks a peer whose feed has stopped. Everything such a peer
 * says is drawn stale rather than current, and the machine's own relay state
 * is not trusted: the page says it does not know, which is the truth.
 */
export interface MergeOptions {
  /** A peer whose feed stopped: what it says is drawn stale, not current. */
  stale?: boolean[];
  /**
   * A peer that pushes its own home here, and thereby speaks with authority
   * for the machine it runs on: an agent that stops appearing in its snapshot
   * is gone with the next push.
   */
  authoritative?: boolean[];
}

export function mergeSnapshots(
  local: TopologySnapshot,
  peers: TopologySnapshot[],
  health?: PeerHealth[],
  options: MergeOptions = {},
): TopologySnapshot {
  const stalePeers = options.stale ?? [];
  const authoritative = options.authoritative ?? [];
  const snapshots = [local, ...peers];
  const dsu = new DisjointSet();
  const agentEntries: AgentEntry[] = [];
  const machineEntries: MachineEntry[] = [];

  // Every snapshot speaks for the machine whose own home wrote it. That is the
  // only machine a snapshot can be trusted about, and it is what decides
  // whether an agent is current or only history.
  const localSelf = local.machines.find((machine) => machine.self);
  const owners = new Map<number, Owner>();
  owners.set(0, {
    source: 0,
    machine: localSelf?.id ?? machineId(local.source.self),
    stale: false,
    ...(localSelf ? { link: localSelf.relay } : {}),
  });
  snapshots.slice(1).forEach((snapshot, index) => {
    const self =
      snapshot.machines.find((machine) => machine.self) ??
      snapshot.machines.find((machine) => machine.id === machineId(snapshot.source.self));
    if (!self) return;
    const link = linkReportedBy(snapshot, localSelf, local.source.self);
    const owner: Owner = { source: index + 1, machine: self.id, stale: stalePeers[index] ?? false };
    if (link) owner.link = link;
    owners.set(index + 1, owner);
  });

  snapshots.forEach((snapshot, source) => {
    for (const agent of snapshot.agents) {
      const keys = addressKeys(agent);
      for (const key of keys) dsu.add(key);
      for (const key of keys.slice(1)) dsu.union(keys[0] as string, key);
      agentEntries.push({ agent, source });
    }
    for (const machine of snapshot.machines) {
      // `local` describes the machine the snapshot was written on. On this page
      // that machine is only local when this collector runs there, so a peer's
      // own flag says nothing about a link, and carrying it would draw the Mac
      // as a place with no relay at all.
      const relay: RelayHealth =
        source > 0 && machine.relay.state === 'local' ? { state: 'unknown' } : machine.relay;
      machineEntries.push({ machine: relay === machine.relay ? machine : { ...machine, relay }, source });
    }
  });

  // One agent per Bellwether address. The record that draws the node is a real
  // record before a provisional one, and a local record before a peer's, because
  // the local record carries this home's spelling, its children and its parent
  // link. Where the node is drawn is settled apart from that, in this order:
  //
  // 1. A machine a snapshot names beats a machine this view invented to hold an
  //    address. A placeholder is the absence of an answer, and never an answer
  //    that beats one.
  // 2. A real record beats a provisional node, which is an address a book names
  //    and nothing more.
  // 3. The machine that runs an agent is the only one that can say where it is,
  //    so a collector that names its own machine outranks a memory of the agent
  //    held elsewhere.
  // 4. When snapshots still name different machines, a collector that still
  //    answers goes before one whose feed stopped, then the freshest word draws
  //    the node, and the machine id settles two that name one moment, so the
  //    order the peers were given never decides. The claims that lost are said
  //    on the agent rather than dropped.
  const placeholderMachines = new Set<string>();
  for (const snapshot of snapshots) {
    for (const machine of snapshot.machines) {
      if (!machine.placeholder) continue;
      placeholderMachines.add(machine.id);
      if (machine.machineId) placeholderMachines.add(machine.machineId);
    }
  }
  /** The snapshot that owns this entry runs on the machine the entry names, and still answers. */
  const namedByItsHost = (entry: AgentEntry): boolean => {
    const owner = owners.get(entry.source);
    return owner !== undefined && !owner.stale && owner.machine === entry.agent.machine;
  };
  const winnerOf = (entries: AgentEntry[]): AgentEntry | undefined =>
    [...entries].sort(
      (a, b) => Number(a.agent.provisional ?? false) - Number(b.agent.provisional ?? false) || a.source - b.source,
    )[0];
  /** The entry whose machine the node is drawn on. */
  const machineOf = (entries: AgentEntry[]): AgentEntry | undefined => {
    const named = entries.filter((entry) => !placeholderMachines.has(entry.agent.machine));
    const answers = named.length > 0 ? named : entries;
    const records = answers.filter((entry) => entry.agent.provisional !== true);
    const recorded = records.length > 0 ? records : answers;
    const hosted = recorded.filter(namedByItsHost);
    const claims = hosted.length > 0 ? hosted : recorded;
    if (claims.length <= 1) return claims[0];
    if (new Set(claims.map((entry) => entry.agent.machine)).size === 1) {
      return [...claims].sort((a, b) => a.source - b.source)[0];
    }
    return [...claims].sort(
      (a, b) =>
        Number(owners.get(b.source)?.stale ?? false) - Number(owners.get(a.source)?.stale ?? false) ||
        (snapshots[b.source]?.at ?? '').localeCompare(snapshots[a.source]?.at ?? '') ||
        a.agent.machine.localeCompare(b.agent.machine) ||
        a.source - b.source,
    )[0];
  };

  const groups = new Map<string, AgentEntry[]>();
  for (const entry of agentEntries) {
    const root = dsu.find(`id:${entry.agent.id}`);
    const list = groups.get(root) ?? [];
    list.push(entry);
    groups.set(root, list);
  }

  const alias = new Map<string, string>();
  const agents: Agent[] = [];
  const groupsByAgent = new Map<string, AgentEntry[]>();
  // The entry each node is drawn from, so a flag its own builder set is not
  // overwritten by this merge's opinion of whether the machine reports it.
  const winnerByAgent = new Map<string, AgentEntry>();
  for (const entries of groups.values()) {
    const winner = winnerOf(entries);
    if (!winner) continue;
    const canonical = winner.agent.id;
    // The record that draws the node and the machine it is drawn on can come
    // from two snapshots: a parent's row names its child, and the machine that
    // runs the child is the one that can say where that is.
    const on = machineOf(entries) ?? winner;
    // A provisional node is an address a book names and no snapshot answers for.
    // When the only machine it can sit on is one the view invented, no machine
    // of the fleet can place it, so the page leaves the node out, and its edges
    // with it, rather than draw a box no machine reports.
    if (on.agent.provisional === true && placeholderMachines.has(on.agent.machine)) continue;
    const agent: Agent = { ...winner.agent, id: canonical, machine: on.agent.machine, machineLabel: on.agent.machineLabel };
    if (!agent.provisional) delete agent.provisional;
    agents.push(agent);
    groupsByAgent.set(canonical, entries);
    winnerByAgent.set(canonical, winner);
    for (const entry of entries) {
      alias.set(entry.agent.id, canonical);
      if (entry.agent.sessionId) alias.set(entry.agent.sessionId, canonical);
    }
  }

  // Machines: one per Bellwether id. Where a snapshot's machine carries no id,
  // the host it names is what it can be resolved by: a row that names the same
  // host as an id-bearing machine is that machine, and the merge records that it
  // had to resolve the row by host. A row that names no host either is not a
  // machine of the fleet, and the page does not draw it.
  const idsByLabel = new Map<string, string>();
  for (const entry of machineEntries) {
    const id = entry.machine.machineId;
    const label = entry.machine.label.trim().toLowerCase();
    if (id && label.length > 0) idsByLabel.set(label, id);
  }
  const identityOf = (machine: Machine): string | undefined => {
    if (machine.machineId) return `id:${machine.machineId}`;
    const label = machine.label.trim().toLowerCase();
    if (label.length === 0) return undefined;
    const known = idsByLabel.get(label);
    return known ? `id:${known}` : `host:${label}`;
  };
  const byMachineId = new Map<string, MachineEntry>();
  for (const entry of machineEntries) {
    const identity = identityOf(entry.machine);
    if (!identity) continue;
    const machine = entry.machine.machineId
      ? entry.machine
      : identity.startsWith('id:')
        ? { ...entry.machine, machineId: identity.slice(3), resolvedByHost: true as const }
        : entry.machine;
    const known = byMachineId.get(identity);
    if (!known) {
      byMachineId.set(identity, { ...entry, machine });
      continue;
    }
    const winner = entry.source < known.source ? { ...entry, machine } : known;
    // A local record that knows no relay state must not mask a peer that does.
    // Keep the local spelling and take the known relay health from the peer.
    const relaySource =
      known.machine.relay.state !== 'unknown'
        ? known
        : machine.relay.state !== 'unknown'
          ? { ...entry, machine }
          : undefined;
    const merged: Machine = { ...winner.machine };
    if (relaySource && relaySource.machine.relay !== winner.machine.relay) merged.relay = relaySource.machine.relay;
    if (!merged.machineId) {
      const withId = [known.machine.machineId, machine.machineId].find((value) => value !== undefined);
      if (withId) merged.machineId = withId;
    }
    if (known.machine.resolvedByHost || machine.resolvedByHost) merged.resolvedByHost = true;
    // A machine's reading travels with the machine, and the freshest one wins:
    // a peer's copy of an owner's reading is older, never newer.
    const readings = [known.machine.metrics, machine.metrics].filter(
      (reading): reading is NonNullable<typeof reading> => reading !== undefined,
    );
    const metrics = readings.sort((a, b) => b.at.localeCompare(a.at))[0];
    if (metrics) merged.metrics = metrics;
    // Which herdr sessions answered is a fact only the collector on that
    // machine can report, so its own row supplies it even when this home keeps
    // an older row for the same machine. Another machine's copy never replaces
    // it, and a row copied here without one does not hide it.
    const entries = [known, entry];
    const owner = entries.find(
      (candidate) => owners.get(candidate.source)?.machine === candidate.machine.id && candidate.machine.herdrSessions,
    );
    const reported = owner ?? entries.find((candidate) => candidate.machine.herdrSessions);
    if (reported?.machine.herdrSessions) merged.herdrSessions = reported.machine.herdrSessions;
    byMachineId.set(identity, { ...winner, machine: merged });
  }
  const byTarget = new Map<string, MachineEntry[]>();
  for (const entry of byMachineId.values()) {
    if (!entry.machine.target) continue;
    const list = byTarget.get(entry.machine.target) ?? [];
    list.push(entry);
    byTarget.set(entry.machine.target, list);
  }
  const machineAlias = new Map<string, string>();
  const machines: Machine[] = [];
  const kept = new Set<string>();
  for (const entry of byMachineId.values()) {
    const target = entry.machine.target;
    let canonical = entry.machine;
    if (target) {
      const candidates = byTarget.get(target) ?? [];
      const ranked = [...candidates].sort(
        (a, b) => a.source - b.source || Number(/^[0-9a-f]{16,}$/i.test(a.machine.label)) - Number(/^[0-9a-f]{16,}$/i.test(b.machine.label)),
      );
      const winner = ranked[0];
      if (winner) canonical = winner.machine;
    }
    if (kept.has(canonical.id)) {
      machineAlias.set(entry.machine.id, canonical.id);
      continue;
    }
    kept.add(canonical.id);
    machines.push(canonical);
    machineAlias.set(entry.machine.id, canonical.id);
  }

  // Only the machine this collector runs on is `self`. A peer's snapshot says
  // so of its own machine, and a page that copied that flag would draw two
  // machines as this one.
  const localSelfId = localSelf ? (machineAlias.get(localSelf.id) ?? localSelf.id) : undefined;
  for (const machine of machines) {
    if (localSelfId === undefined || machine.id !== localSelfId) machine.self = false;
  }

  const byId = new Map(agents.map((agent) => [agent.id, agent]));
  const byMachine = new Map(machines.map((machine) => [machine.id, machine]));

  // A child names its parent by the address that parent is drawn at, and the
  // merge can settle the parent under another id. The child's pointer follows
  // it. A parent no node answers to leaves the unresolved marker on the child,
  // which is what the page draws, rather than a pointer to nothing.
  for (const agent of agents) {
    if (!agent.parentId) continue;
    const canonical = alias.get(agent.parentId) ?? agent.parentId;
    if (byId.has(canonical)) {
      agent.parentId = canonical;
      continue;
    }
    agent.parentUnresolved = agent.parentUnresolved ?? canonical;
    delete agent.parentId;
  }

  // Every agent sits on a machine the merged page draws.
  const known = new Set(machines.map((machine) => machine.id));
  for (const agent of agents) {
    const canonicalMachine = machineAlias.get(agent.machine) ?? agent.machine;
    const machine = byMachine.get(canonicalMachine);
    if (machine) {
      agent.machine = machine.id;
      agent.machineLabel = machine.label;
      continue;
    }
    const missing: Machine = {
      id: canonicalMachine,
      label: agent.machineLabel,
      self: false,
      relay: { state: 'unknown' },
    };
    machines.push(missing);
    byMachine.set(missing.id, missing);
  }

  // Two snapshots can name two machines for one address. The node is drawn on
  // one of them, and every other machine a real record named is said beside the
  // node, so a reader sees that the fleet disagrees instead of a merge choosing
  // for them. A machine this view invented, or one no snapshot names, is not a
  // claim about where the agent is.
  for (const agent of agents) {
    const claims = new Set<string>();
    for (const entry of groupsByAgent.get(agent.id) ?? []) {
      const claimed = machineAlias.get(entry.agent.machine) ?? entry.agent.machine;
      if (claimed === agent.machine || !known.has(claimed)) continue;
      const machine = byMachine.get(claimed);
      if (!machine || machine.placeholder) continue;
      claims.add(machine.label);
    }
    if (claims.size > 0) agent.machineClaims = [...claims].sort((a, b) => a.localeCompare(b));
    else delete agent.machineClaims;
  }

  // The machine that runs an agent is the only one that can say what it is
  // doing. A parent's row for a child that runs elsewhere names the child and
  // carries the last status the parent heard, and the machine that keeps the
  // row can see no pane on the child's machine. The row keeps the identity, the
  // name and the parent edge, and takes the reading from the snapshot that can
  // see the machine the node is drawn on.
  const canonicalMachine = (id: string): string => machineAlias.get(id) ?? id;
  const seesAgent = (entry: AgentEntry, machine: string): boolean => {
    const owner = owners.get(entry.source);
    if (!owner || owner.stale || entry.agent.stale === true) return false;
    return canonicalMachine(owner.machine) === machine;
  };
  // A node a machine that runs it has vouched for: its own builder's history
  // flag, if any, was set by a herdr that could not see the pane, and the
  // machine that can has contradicted it.
  const observed = new Set<string>();
  for (const agent of agents) {
    const entries = groupsByAgent.get(agent.id) ?? [];
    const winner = winnerByAgent.get(agent.id);
    const observer = entries.find((entry) => entry !== winner && seesAgent(entry, agent.machine));
    if (!observer) continue;
    observed.add(agent.id);
    agent.state = observer.agent.state;
    if (observer.agent.status !== undefined) agent.status = observer.agent.status;
    else delete agent.status;
    if (observer.agent.paneId !== undefined) agent.paneId = observer.agent.paneId;
    if (observer.agent.workspaceId !== undefined) agent.workspaceId = observer.agent.workspaceId;
    if (agent.sessionId === undefined && observer.agent.sessionId !== undefined) agent.sessionId = observer.agent.sessionId;
  }

  // Who owns each drawn machine, by the machine id the merge settled on. A
  // fresh owner outranks a stale one, so a machine that started pushing again
  // comes back to life without waiting for another collector to agree.
  const ownerOf = new Map<string, Owner>();
  for (const owner of owners.values()) {
    const canonical = machineAlias.get(owner.machine) ?? owner.machine;
    const known = ownerOf.get(canonical);
    if (!known || (known.stale && !owner.stale)) ownerOf.set(canonical, { ...owner, machine: canonical });
  }

  // A freeing is history, and a node is current only when a snapshot that can
  // see it is saying so now. Past the day, a book with nothing behind that is
  // left out, whether this collector wrote it or a peer did.
  for (const agent of [...agents]) {
    if (!freedBookExpired(agent, local.at, agent.stale !== true)) continue;
    groupsByAgent.delete(agent.id);
    byId.delete(agent.id);
    agents.splice(agents.indexOf(agent), 1);
  }

  // A machine this page invented for a provisional node is not a machine of the
  // fleet, and a provisional node on one was left out above, so its box holds
  // nothing and reaches no edge. A machine the fleet reports keeps its box even
  // when it holds no agent.
  const held = new Set(agents.map((agent) => agent.machine));
  const drawn = machines.filter((machine) => !machine.placeholder || held.has(machine.id));

  // Current means a machine that can see this agent is saying so now: its own
  // collector answered, or its push arrived within the freshness window. A
  // record kept by a machine that cannot see the pane is history, and history
  // is drawn stale. A machine whose own feed stopped loses its relay state
  // too, because nobody has reported that link for as long as the feed.
  const isLinkState = (relay: RelayHealth | undefined): boolean =>
    relay !== undefined && relay.state !== 'unknown' && relay.state !== 'local';
  for (const machine of drawn) {
    if (machine.self || machine.placeholder) {
      delete machine.stale;
      continue;
    }
    const owner = ownerOf.get(machine.id);
    // When no link here has been recorded for this machine, the machine's own
    // collector is the one that knows: its snapshot names the link it holds to
    // this one, and a push arrived over exactly that link.
    const link = owner?.link;
    if (!isLinkState(machine.relay) && isLinkState(link) && link) machine.relay = { ...link };
    if (owner?.stale) {
      machine.stale = true;
      if (machine.relay.state !== 'unknown') machine.relay = { ...machine.relay, state: 'unknown' };
      continue;
    }
    // No collector speaks for this machine. A link this collector's own daemon
    // holds still says it is reachable; without one, the record is history.
    if (!owner && !isLinkState(machine.relay)) machine.stale = true;
    else delete machine.stale;
  }

  // An agent is dropped when the machine that pushes its own home is fresh and
  // does not list it: an agent that stops appearing in the next push is gone
  // with that push, not held until some other machine's stale record agrees. A
  // fetched peer is not given that authority, because a child of a session on
  // another machine can run here and be recorded only there.
  for (const [id, entries] of groupsByAgent) {
    const agent = byId.get(id);
    if (!agent) continue;
    const owner = ownerOf.get(agent.machine);
    if (!owner || owner.stale || authoritative[owner.source - 1] !== true) continue;
    if (entries.some((entry) => entry.source === owner.source)) continue;
    groupsByAgent.delete(id);
    byId.delete(id);
    agents.splice(agents.indexOf(agent), 1);
  }
  for (const agent of agents) {
    // Current means some snapshot that can see this agent's pane is saying so
    // now, or speaks for the machine without having stopped.
    const current = groupsByAgent.get(agent.id)?.some((entry) => {
      // A provisional node is an address a book names, not an observation. It
      // keeps a peer edge with two ends and cannot say that an agent is running
      // anywhere, so it never makes one current.
      if (entry.agent.provisional) return false;
      const owner = owners.get(entry.source);
      if (!owner) return false;
      if (owner.stale) return false;
      if (entry.source === 0) return owner.machine === agent.machine;
      return (machineAlias.get(owner.machine) ?? owner.machine) === agent.machine;
    });
    // A builder that keeps a record as history says so on the record, unless a
    // machine that runs the agent reports it now. That is not this merge's
    // staleness, which clears when a fresh snapshot arrives.
    const historyInItsOwnFeed = !observed.has(agent.id) && winnerByAgent.get(agent.id)?.agent.stale === true;
    if (current && !historyInItsOwnFeed) delete agent.stale;
    else agent.stale = true;
  }

  // Edges are rewritten onto the surviving address, so the same freeing seen
  // from both sides is one line rather than two.
  const edges = new Map<string, Edge>();
  for (const snapshot of snapshots) {
    for (const edge of snapshot.edges) {
      const from = alias.get(edge.from) ?? edge.from;
      const to = alias.get(edge.to) ?? edge.to;
      if (from === to || !byId.has(from) || !byId.has(to)) continue;
      const id = edge.kind === 'peer' ? peerEdgeId(from, to) : `parent:${from}>${to}`;
      const known = edges.get(id);
      if (known) {
        if (!known.since && edge.since) known.since = edge.since;
        if (!known.relation && edge.relation) known.relation = edge.relation;
        continue;
      }
      edges.set(id, { ...edge, id, from, to });
    }
  }

  const source = { ...local.source, ...(peers.length > 0 ? { kind: 'federated' as const } : {}) };
  if (health) source.peers = health;
  else if (local.source.peers) source.peers = local.source.peers;

  return sortSnapshot({
    schema: local.schema,
    at: local.at,
    source,
    machines: drawn,
    agents,
    edges: [...edges.values()],
  });
}

function expiredError(age: number): string {
  return `the last push arrived ${Math.round(age / 1000)} s ago`;
}

function peerSnapshotUrl(url: string): string {
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `http://${url}`;
  const parsed = new URL(withScheme);
  if (!parsed.pathname.endsWith('/api/snapshot')) {
    parsed.pathname = `${parsed.pathname.replace(/\/+$/, '')}/api/snapshot`;
  }
  return parsed.toString();
}

interface CachedPeer {
  snapshot: TopologySnapshot;
  health: PeerHealth;
}

/** A collector that answers from its own home, the collectors it is given, and the pushes it received. */
export class FederatedSource implements SnapshotSource {
  readonly name = 'federated';
  private readonly local: SnapshotSource;
  private readonly peers: string[];
  private readonly timeoutMs: number;
  private readonly inbox?: Inbox;
  private readonly staleMs: number;
  private readonly expireMs: number;
  private readonly now: () => number;
  private readonly cache = new Map<string, CachedPeer>();
  /** The last snapshot a push carried, so an expired push can be reported rather than forgotten silently. */
  private readonly expired = new Map<string, { at: string; error: string }>();

  constructor(local: SnapshotSource, peers: string[], options: FederatedSourceOptions = {}) {
    this.local = local;
    this.peers = peers;
    this.timeoutMs = options.timeoutMs ?? 1200;
    this.inbox = options.inbox ? new Inbox(options.inbox) : undefined;
    this.staleMs = options.staleMs ?? 30_000;
    this.expireMs = options.expireMs ?? 10 * 60 * 1000;
    this.now = options.now ?? Date.now;
  }

  async readSnapshot(): Promise<TopologySnapshot> {
    const local = await this.local.readSnapshot();
    const [answers, pushes] = await Promise.all([Promise.all(this.peers.map((url) => this.readPeer(url))), this.readPushes()]);
    const peerSnapshots = answers.flatMap((answer) => (answer.snapshot ? [answer.snapshot] : []));
    // A peer writes records that claim this machine, and only this machine's
    // herdr can say whether the panes they name exist, so judge them here.
    const selfMachine = local.machines.find((machine) => machine.self);
    const answer = this.local.panes ? await this.local.panes() : undefined;
    const panes = answer === undefined ? undefined : answer === null ? null : answer.panes;
    // A peer's record can claim this machine, and only herdr here can say
    // whether the pane it names exists. A push is judged the same way.
    const judge = (snapshot: TopologySnapshot): TopologySnapshot =>
      selfMachine && panes !== undefined ? dropAgentsWithoutPane(snapshot, selfMachine, panes) : snapshot;
    const pushed = pushes.snapshots.map(judge);
    const judged = peerSnapshots.map(judge);
    // Pushes come before the fetched peers: a machine that speaks for itself
    // outranks another machine's memory of it.
    return mergeSnapshots(
      local,
      [...pushed, ...judged],
      [...pushes.health, ...answers.map((answer) => answer.health)],
      {
        stale: [...pushes.stale, ...judged.map(() => false)],
        authoritative: [...pushed.map(() => true), ...judged.map(() => false)],
      },
    );
  }

  /** One push per machine, newest file wins, judged by the clock of this machine. */
  private async readPushes(): Promise<{ snapshots: TopologySnapshot[]; health: PeerHealth[]; stale: boolean[] }> {
    const empty = { snapshots: [], health: [], stale: [] };
    if (!this.inbox) return empty;
    const now = this.now();
    let received;
    try {
      received = await this.inbox.read();
    } catch (error) {
      process.stderr.write(`bellwether topology: cannot read ${this.inbox.directory}: ${(error as Error).message}\n`);
      return empty;
    }
    const snapshots: TopologySnapshot[] = [];
    const health: PeerHealth[] = [];
    const stale: boolean[] = [];
    const seen = new Set<string>();
    for (const entry of received) {
      const at = Date.parse(entry.receivedAt);
      const age = Number.isFinite(at) ? Math.max(0, now - at) : Infinity;
      const url = `push:${entry.from}`;
      seen.add(url);
      const counts = countsOf(entry.snapshot);
      const late = age > this.staleMs;
      if (age > this.expireMs) {
        health.push({ url, ok: false, stale: true, at: entry.receivedAt, ...counts, error: expiredError(age) });
        continue;
      }
      snapshots.push(entry.snapshot);
      stale.push(late);
      health.push({
        url,
        ok: !late,
        at: entry.receivedAt,
        ...counts,
        ...(late ? { stale: true, error: expiredError(age) } : {}),
      });
    }
    // A machine whose pushes stopped long ago is still worth reporting: a feed
    // that vanished is the thing the page is meant to show, not to forget.
    for (const [url, entry] of this.expired) {
      if (seen.has(url)) continue;
      // A file somebody removed is not a feed to report forever.
      const at = Date.parse(entry.at);
      if (!Number.isFinite(at) || now - at > 24 * 60 * 60 * 1000) continue;
      health.push({ url, ok: false, stale: true, at: entry.at, error: entry.error });
    }
    this.expired.clear();
    for (const line of health) if (line.stale) this.expired.set(line.url, { at: line.at ?? '', error: line.error ?? 'the push stopped' });
    return { snapshots, health, stale };
  }

  private async readPeer(url: string): Promise<{ snapshot?: TopologySnapshot; health: PeerHealth }> {
    const target = peerSnapshotUrl(url);
    const cached = this.cache.get(url);
    try {
      const response = await fetch(target, {
        signal: AbortSignal.timeout(this.timeoutMs),
        headers: { accept: 'application/json' },
      });
      if (!response.ok) throw new Error(`peer answered ${response.status}`);
      const body = (await response.json()) as { snapshot?: TopologySnapshot };
      const snapshot = body.snapshot;
      if (!snapshot || !Array.isArray(snapshot.machines) || !Array.isArray(snapshot.agents) || !Array.isArray(snapshot.edges)) {
        throw new Error('peer did not answer with a topology snapshot');
      }
      const health: PeerHealth = {
        url,
        ok: true,
        at: snapshot.at,
        machines: snapshot.machines.length,
        agents: snapshot.agents.length,
        edges: snapshot.edges.length,
      };
      this.cache.set(url, { snapshot, health });
      return { snapshot, health };
    } catch (error) {
      const message = (error as Error).message;
      if (cached) {
        return { snapshot: cached.snapshot, health: { ...cached.health, ok: false, stale: true, error: message } };
      }
      return { health: { url, ok: false, error: message } };
    }
  }
}
