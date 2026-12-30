// Turns one read of the registry into the fleet as the page draws it: machines,
// the agents inside them, and the two kinds of edge. Every fact comes from a
// record; nothing here asks herdr, a pane or an agent anything.

import type { Agent, AgentState, Edge, Machine, RelayHealth, TopologySnapshot } from './types.ts';
import { SNAPSHOT_SCHEMA } from './types.ts';
import type { LivePane, RawChild, RawParent, RawRegistry, RawRelayChild } from './source.ts';

/** The machine id a label maps to, lowercased so a record's spelling cannot split a box. */
export function machineId(label: string): string {
  return `machine:${label.trim().toLowerCase()}`;
}

/** The herdr agent kind, which is what a node's label names, not the harness's package. */
function displayKind(harness: string): string {
  return harness === 'claude-code' ? 'claude' : harness;
}

/**
 * A label that names a session's harness beside its id, so a person reads what
 * kind of session it is rather than a bare hash. Nothing on the record says
 * who the session is, so the label says only what the record does.
 */
function fallbackName(record: { id: string; session: string; harness: string; label?: string }): string {
  if (record.label) return record.label;
  // A session named by something shorter than an id is not shortened further.
  if (record.session.length < 12) return record.id;
  const harness = record.harness === 'claude-code' ? 'claude' : record.harness;
  const session = record.session.slice(0, 8);
  // An id that already names its harness is not prefixed twice.
  if (session.toLowerCase().startsWith(`${harness.toLowerCase()}-`)) return session;
  return `${harness} ${session}`;
}

/**
 * What a person reads for a session no other session records as its child, in
 * the order they asked for it: the name herdr gives the live pane, then the
 * name the session's harness gave it, then the handle its identity tooling
 * minted, then what the record itself carries.
 *
 * The live pane comes first because a record is written when a session is
 * placed and never follows a rename, so a record and a live name disagree the
 * moment someone renames the agent: the pane is what the person looking at the
 * page right now sees in herdr, and the record is what was true before that.
 * A pane with no name falls through, so a nameless pane never erases a name
 * the record still carries.
 */
function rootName(
  liveName: string | undefined,
  record: { id: string; session: string; harness: string; agentName?: string; label?: string; name?: string },
  handle: string | undefined,
): string {
  if (liveName) return liveName;
  if (record.agentName) return record.agentName;
  if (handle) return handle;
  // A record with no parent can still carry the name it was given, such as the
  // name a parent wrote when it freed it.
  if (record.name && record.name !== record.id) return record.name;
  return fallbackName(record);
}

function agentState(child: RawChild): { state: AgentState; status?: string } {
  if (child.exitedAt) return { state: 'exited', status: child.lastStatus };
  const status = child.lastStatus;
  if (status === 'working' || status === 'idle' || status === 'blocked') return { state: status, status };
  if (status === 'done') return { state: 'idle', status };
  return { state: 'unknown', status };
}

/** Drops keys a record left undefined, so a snapshot has one shape on the wire and on disk. */
function compact<T>(value: T): T {
  if (Array.isArray(value)) return value.map((entry: unknown) => compact(entry)) as T;
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (entry === undefined) continue;
      out[key] = compact(entry);
    }
    return out as T;
  }
  return value;
}

function peerEdgeId(a: string, b: string): string {
  const [from, to] = [a, b].sort();
  return `peer:${from}|${to}`;
}

export interface BuildOptions {
  /** Keep agents that have exited or whose session is disconnected. */
  includeExited?: boolean;
}

/**
 * How long a record is still drawn after the last sign of life that could
 * explain it: a relay claim that names no pane, and a freed peer whose pane
 * this machine's herdr no longer lists. A claim carries its pane, and a pane
 * outlives the freeing that closed it by seconds, so ten minutes covers both.
 */
const QUIET_GRACE_MS = 10 * 60 * 1000;

/**
 * How long a freeing is still drawn when nothing shows the agent running. A
 * freeing is history the moment it is written; its record stays only so the
 * pair keeps its two ends while the peer is still around. Past the day, a
 * record with no running agent behind it is history the page leaves out,
 * wherever it was written, because nothing else would ever age it out.
 */
const FREED_BOOK_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** Whether a freeing is older than the day a book with nothing running behind it may draw. */
export function freedBookExpired(agent: Pick<Agent, 'role' | 'freedAt'>, at: string, live: boolean): boolean {
  if (live || agent.role !== 'freed') return false;
  const freed = Date.parse(agent.freedAt ?? '');
  const read = Date.parse(at);
  return Number.isFinite(freed) && Number.isFinite(read) && read - freed > FREED_BOOK_MAX_AGE_MS;
}

/**
 * The host a peer book names for the node it draws, when it names one that can
 * be drawn at all. A book carries an address and a freeing, never a machine: an
 * absent host, or `local`, says nothing about where the address lives, so a
 * node the fleet has no record of stays out of the page rather than on a
 * machine the view would have to invent.
 */
function placedHost(host: string | undefined): string | undefined {
  const name = (host ?? '').trim();
  return name.length === 0 || name.toLowerCase() === 'local' ? undefined : name;
}

/** Whether the last thing that could explain `at` happened longer ago than the grace. */
function quietFor(at: string | undefined, now: string): boolean {
  const since = at === undefined ? NaN : Date.parse(at);
  const readAt = Date.parse(now);
  return Number.isFinite(since) && Number.isFinite(readAt) && readAt - since > QUIET_GRACE_MS;
}

/**
 * True when herdr answered with the panes on `agent`'s machine and no pane the
 * agent names is among them. A record that names no pane cannot be running
 * there, except a freed peer, which a peer on another machine writes without a
 * pane. A freed peer that named a pane and lost it is gone once the closing has
 * had its grace. A provisional node is an address this home cannot describe, so
 * no pane can be expected of it.
 */
export function paneAbsentOnMachine(
  agent: Pick<Agent, 'paneId' | 'role' | 'freedAt' | 'provisional' | 'sessionId'>,
  panes: LivePane[] | null | undefined,
  at: string,
): boolean {
  if (!Array.isArray(panes) || agent.provisional) return false;
  // herdr names the session a pane runs, so a session that moved to another
  // pane is still here: the record's pane id is the stale half of that fact.
  if (agent.sessionId && panes.some((pane) => sameSession(pane.sessionId, agent.sessionId))) return false;
  if (!agent.paneId) return agent.role !== 'freed';
  if (panes.some((pane) => pane.paneId === agent.paneId)) return false;
  return agent.role !== 'freed' || quietFor(agent.freedAt, at);
}

/**
 * Whether herdr's session id names the one an agent record carries. A record
 * spells the session behind its harness prefix (`claude-code-8d93...`), and
 * herdr's answer names it bare, so the end of the record's address decides.
 */
export function sameSession(paneSession: string | undefined, agentSession: string | undefined): boolean {
  if (!paneSession || !agentSession) return false;
  const left = paneSession.trim().toLowerCase();
  const right = agentSession.trim().toLowerCase();
  return left === right || right.endsWith(`-${left}`);
}

/**
 * A peer writes records that claim this machine too, and only the herdr here
 * can say whether the panes they name exist. Drop those agents, and the edges
 * that hang on them, before the merge draws them.
 *
 * Only a record that claims to be running in a pane is judged. A freed agent's
 * record names the pane it ran in, and the freeing already says it stopped
 * there: a closed pane repeats that, and dropping the record would delete the
 * only statement of where the agent ran, leaving the page with a book's address
 * and no machine for it.
 */
export function dropAgentsWithoutPane(
  snapshot: TopologySnapshot,
  selfMachine: Machine,
  panes: LivePane[] | null | undefined,
): TopologySnapshot {
  if (!Array.isArray(panes)) return snapshot;
  const selfLabel = selfMachine.label.trim().toLowerCase();
  const mine = new Set(
    snapshot.machines
      .filter(
        (machine) =>
          machine.id === selfMachine.id ||
          machine.label.trim().toLowerCase() === selfLabel ||
          (machine.target !== undefined && machine.target === selfMachine.target),
      )
      .map((machine) => machine.id),
  );
  if (mine.size === 0) return snapshot;
  const gone = new Set(
    snapshot.agents
      .filter((agent) => mine.has(agent.machine) && agent.role !== 'freed' && paneAbsentOnMachine(agent, panes, snapshot.at))
      .map((agent) => agent.id),
  );
  if (gone.size === 0) return snapshot;
  return {
    ...snapshot,
    agents: snapshot.agents.filter((agent) => !gone.has(agent.id)),
    edges: snapshot.edges.filter((edge) => !gone.has(edge.from) && !gone.has(edge.to)),
  };
}

export function buildSnapshot(raw: RawRegistry, options: BuildOptions = {}): TopologySnapshot {
  const machines = new Map<string, Machine>();
  const byLabel = new Map<string, Machine>();
  // A machine is the Bellwether id its records carry, so one box with several
  // lease hostnames is one machine. A record that names no id is not given one
  // on the strength of a hostname: it keeps its own entry, and that entry is
  // drawn as history.
  const byMachineId = new Map<string, Machine>();
  const agents = new Map<string, Agent>();
  const edges = new Map<string, Edge>();
  const sessionByRecord = new Map<string, string>();
  const exited = new Set<string>();
  const disconnected = new Set<string>();
  const gone = new Set<string>();
  // A node can carry a live session record and an older freed or relay record
  // for the child it once was. Only the session record can say a running
  // session is gone, so the later records never remove one.
  const sessionNodes = new Set<string>();
  const linkByLabel = new Map((raw.relayLinks ?? []).map((link) => [link.host.trim().toLowerCase(), link]));
  // The handle a Claude Code session signs with, by session id, when this
  // machine's collector could read the store the identity plugin writes.
  const identityBySession = new Map(
    Object.entries(raw.identityHandles ?? {}).map(([session, handle]) => [session.trim().toLowerCase(), handle] as const),
  );
  const memoryByLabel = new Map(Object.entries(raw.relayMemory).map(([label, memory]) => [label.trim().toLowerCase(), memory]));
  const selfLabel = raw.self.trim().length > 0 ? raw.self.trim() : raw.self;

  const selfKey = selfLabel.trim().toLowerCase();
  // The id this home wrote on its own machine-id file. A record that carries it
  // is this machine whatever hostname it was written under.
  const homeMachineId = raw.machineId.trim();
  // Every hostname this home wrote a record under with that id: a lease that
  // changed is a name that changed, and a child that names one of them runs
  // here.
  const selfHosts = new Set<string>([selfKey]);
  for (const parent of raw.parents) {
    if ((parent.machineId ?? '').trim() !== homeMachineId || homeMachineId.length === 0) continue;
    const host = parent.host.trim().toLowerCase();
    if (host.length > 0) selfHosts.add(host);
  }
  // What herdr on this machine says about a record. Only herdr's own list of
  // panes can say a record is gone: `undefined` means this collector never
  // asked, and `null` that it asked and got no answer, which says nothing about
  // any agent. When herdr did answer, a record that names a pane it does not
  // list is gone. A record that names no pane at all is gone too, unless the
  // record is one the far machine writes before it knows a pane: that one can
  // name no pane while the child runs, so it is judged only by the pane it
  // names.
  const livePanes = raw.livePanes;
  const paneListed = (paneId: string): LivePane | undefined =>
    Array.isArray(livePanes) ? livePanes.find((entry) => entry.paneId === paneId) : undefined;
  const paneOfSession = (session: string | undefined): LivePane | undefined =>
    Array.isArray(livePanes) && session ? livePanes.find((entry) => sameSession(entry.sessionId, session)) : undefined;
  const paneGone = (paneId: string | undefined, unnamedIsGone: boolean): boolean => {
    if (!Array.isArray(livePanes)) return false;
    if (!paneId) return unnamedIsGone;
    return paneListed(paneId) === undefined;
  };
  // A relay child record is written by the machine that serves its parent, and
  // its last sign of life is a report the parent's daemon acknowledged, or the
  // claim itself. Past the grace with no pane named, nothing runs here.
  const readAtMs = Date.parse(raw.readAt);
  const relayClaimStale = (relayChild: RawRelayChild): boolean => {
    const at = Date.parse(relayChild.lastForwardedAt ?? relayChild.registeredAt);
    return Number.isFinite(readAtMs) && Number.isFinite(at) && readAtMs - at > QUIET_GRACE_MS;
  };

  const hashShaped = (label: string): boolean => /^[0-9a-f]{16,}$/i.test(label.trim());
  // One ssh target can be spelled several ways: a saved herdr label, the
  // machine id hash, or a hostname that changed. The target is the stable key,
  // so two labels that resolve to one target are one machine.
  const labelsByTarget = new Map<string, string[]>();
  const noteTarget = (label: string, target: string | undefined): void => {
    if (!target) return;
    const labels = labelsByTarget.get(target) ?? [];
    if (!labels.includes(label)) labels.push(label);
    labelsByTarget.set(target, labels);
  };
  for (const link of raw.relayLinks ?? []) noteTarget(link.host.trim(), link.target);
  for (const [label, memory] of Object.entries(raw.relayMemory)) noteTarget(label.trim(), memory.target);
  const byTarget = new Map<string, Machine>();

  // The label a machine carries now: the host of its newest record, since a
  // lease that changed is a name that changed. This machine's own label is the
  // one it gave on its command line, or the newest host it recorded.
  const newestById = new Map<string, RawParent>();
  for (const parent of raw.parents) {
    const id = (parent.machineId ?? '').trim();
    if (id.length === 0) continue;
    const known = newestById.get(id);
    if (!known || (parent.updatedAt ?? '') > (known.updatedAt ?? '')) newestById.set(id, parent);
  }
  const labelById = new Map<string, string>();
  function labelForId(id: string): string {
    if (id === homeMachineId && homeMachineId.length > 0) return selfLabel;
    const known = labelById.get(id);
    if (known) return known;
    const newest = newestById.get(id);
    const host = newest?.host.trim() ?? '';
    const label = host.length > 0 ? host : `machine ${id.slice(0, 8)}`;
    labelById.set(id, label);
    return label;
  }

  function canonicalLabel(target: string, fallback: string): string {
    const labels = labelsByTarget.get(target) ?? [];
    const human = labels.filter((label) => !hashShaped(label)).sort((a, b) => a.localeCompare(b));
    return human[0] ?? fallback;
  }

  function ensureMachine(label: string): Machine {
    const cleaned = label.trim().length > 0 ? label.trim() : selfLabel;
    const key = cleaned.toLowerCase();
    const known = byLabel.get(key);
    if (known) return known;
    const link = linkByLabel.get(key);
    const memory = memoryByLabel.get(key);
    const target = link?.target ?? memory?.target;
    if (target) {
      const knownTarget = byTarget.get(target);
      if (knownTarget) {
        byLabel.set(key, knownTarget);
        return knownTarget;
      }
    }
    const canonical = target ? canonicalLabel(target, cleaned) : cleaned;
    const canonicalKey = canonical.toLowerCase();
    const knownCanonical = byLabel.get(canonicalKey);
    if (knownCanonical) {
      byLabel.set(key, knownCanonical);
      if (target) byTarget.set(target, knownCanonical);
      return knownCanonical;
    }
    const isSelf = key === selfKey;
    const display = isSelf ? selfLabel.trim() : canonical;
    const relay: RelayHealth = isSelf
      ? { state: 'local' }
      : link
        ? {
            state: link.status,
            since: link.since,
            lastConnectedAt: link.lastConnectedAt,
            lastDrainAt: link.lastDrainAt,
            lastError: link.lastError,
            farVersion: link.farVersion,
          }
        : {
            state: 'unknown',
            lastConnectedAt: memory?.lastConnectedAt,
            lastDrainAt: memory?.lastDrainAt,
            lastError: memory?.lastError,
          };
    const machine: Machine = {
      id: machineId(display),
      label: display,
      self: isSelf,
      relay,
    };
    if (target && target !== canonical) machine.target = target;
    machines.set(machine.id, machine);
    byLabel.set(canonicalKey, machine);
    byLabel.set(key, machine);
    // A machine's own records can name it by a lease hostname, by the label it
    // answers to, or by no host at all, and every one of those is this box.
    byLabel.set(display.toLowerCase(), machine);
    if (target) byTarget.set(target, machine);
    return machine;
  }

  /** The machine a record that carries a Bellwether machine id belongs to. */
  function machineForId(id: string): Machine {
    const known = byMachineId.get(id);
    if (known) return known;
    const machine = ensureMachine(labelForId(id));
    machine.machineId = id;
    byMachineId.set(id, machine);
    return machine;
  }

  /** The machine that answers to a name the fleet uses: a relay host, a saved label, or the host a record carries. */
  function namedMachine(host: string): Machine | undefined {
    const key = host.trim().toLowerCase();
    const known = byLabel.get(key);
    if (known) return known;
    if (linkByLabel.has(key) || memoryByLabel.has(key)) return ensureMachine(host.trim());
    return undefined;
  }

  /**
   * Whether a host a record names is this machine, or says nothing about which
   * one. A record that names another machine is that machine's to judge: herdr
   * here can see no pane on it, and its silence is a gap rather than a fact
   * about the record.
   */
  function hostNamesThisMachine(host: string | undefined): boolean {
    const name = (host ?? '').trim().toLowerCase();
    if (name.length === 0 || name === 'local') return true;
    if (selfHosts.has(name)) return true;
    return byLabel.get(name)?.self === true;
  }

  /**
   * Whether a record is this machine's own, which is what lets herdr here judge
   * it. The id it carries decides; a record with no id (or a home that wrote
   * none) is this machine's when the host it names is one of this machine's own.
   */
  function recordIsThisMachine(record: Pick<RawParent, 'machineId' | 'host'>): boolean {
    const id = (record.machineId ?? '').trim();
    if (id.length > 0 && homeMachineId.length > 0) return id === homeMachineId;
    return hostNamesThisMachine(record.host);
  }

  /**
   * The machine a record belongs to. A record that names a Bellwether machine
   * id answers by it. A record this home wrote before it kept ids belongs to
   * this machine too: the home's own id is what the snapshot was taken under,
   * so the pusher knows it even when the record does not name it. A home that
   * has never written an id still resolves such a record to its own label.
   */
  function machineForRecord(record: Pick<RawParent, 'machineId' | 'host'>): Machine {
    const id = (record.machineId ?? '').trim();
    if (id.length > 0) return machineForId(id);
    if (homeMachineId.length > 0) return machineForId(homeMachineId);
    return ensureMachine(selfLabel);
  }

  /**
   * The machine a child runs on. Its record names a host only when it left the
   * machine its parent runs on, and that name is where the child is: a machine
   * the fleet knows draws the child there, and one it does not know yet draws it
   * on a box named by the record, which a peer snapshot fills in. Only a child
   * that names no host, or the machine its parent runs on, stays with its parent.
   */
  function machineForRelative(parentRecord: RawParent, parentMachine: Machine, host: string | undefined): Machine {
    const name = (host ?? '').trim();
    if (name.length === 0 || name.toLowerCase() === 'local') return parentMachine;
    if (name.toLowerCase() === parentRecord.host.trim().toLowerCase()) return parentMachine;
    if (hostNamesThisMachine(name)) return ensureMachine(selfLabel);
    return namedMachine(name) ?? ensureMachine(name);
  }

  function resolveAddress(address: string): string | undefined {
    if (agents.has(address)) return address;
    return sessionByRecord.get(address);
  }

  // The ids first, so every record of one machine reaches one machine whatever
  // order the files were read in, and a record without an id that was written
  // under a name an id already answers to is not mistaken for that machine.
  for (const id of newestById.keys()) machineForId(id);
  // A machine the daemon holds a live relay to belongs on the page even while
  // it has no agent, so a machine that just came up is visible before its first
  // child. The names come first too, so a child that names one lands on it
  // whatever order the records were read in. Memory alone does not: it would
  // draw machines that are long gone.
  for (const link of raw.relayLinks ?? []) ensureMachine(link.host);

  // The sessions first, so a child that has its own record merges into one node.
  // The agent id is the Bellwether address a peer uses: the child id when the
  // session runs as someone's child, otherwise the session record id.
  for (const parent of raw.parents) {
    const id = parent.childId ?? parent.id;
    const machine = machineForRecord(parent);
    // A record its parent names as a child is named by that parent, whatever
    // its pane is called. Only a root session needs a name of its own, and that
    // name waits for the pane below.
    const rooted = parent.childId === undefined;
    const agent: Agent = {
      id,
      name: rooted ? '' : rootName(undefined, parent, undefined),
      kind: displayKind(parent.harness),
      harness: parent.harness,
      machine: machine.id,
      machineLabel: machine.label,
      state: parent.disconnectedAt ? 'offline' : 'unknown',
      role: 'session',
      depth: parent.depth,
      sessionId: parent.id,
      paneId: parent.paneId,
      workspaceId: parent.workspaceId,
      disconnectedAt: parent.disconnectedAt,
      children: parent.children.length,
    };
    // The machine herdr here says the session runs on, when it can name the pane.
    let liveName: string | undefined;
    // herdr here can only answer for a record that names this machine. A record
    // another machine wrote and this home keeps names that machine, and a pane
    // this herdr cannot see there says nothing about the record.
    if (machine.self && recordIsThisMachine(parent)) {
      // A session is judged by the pane herdr gives it, and herdr names the
      // session a pane runs, so a record whose pane id went stale still finds
      // the pane the session moved to.
      const pane = paneListed(parent.paneId ?? '') ?? paneOfSession(parent.session);
      if (pane) {
        agent.paneId = pane.paneId;
        liveName = pane.name;
        if (pane.server) agent.herdrSession = pane.server;
        if (pane.status) {
          agent.state = pane.status;
          agent.status = pane.status;
        }
      } else if (Array.isArray(livePanes) && parent.paneId) {
        // herdr answered, and it knows neither the pane the record names nor
        // its session: this machine looked, and the pane is gone. That is a
        // fact, so it is said as the state it is, not as the gap `stale` means.
        // The node stays, because its children can still name the parent they
        // lost.
        agent.state = 'gone';
      } else if (Array.isArray(livePanes)) {
        // A record that names no pane at all cannot be running where herdr
        // lists every pane, so it is gone with no node left to keep.
        agent.state = 'gone';
        gone.add(id);
      }
    }
    if (rooted) agent.name = rootName(liveName, parent, identityBySession.get(parent.session.trim().toLowerCase()));
    agents.set(id, agent);
    sessionByRecord.set(parent.id, id);
    sessionNodes.add(id);
    if (parent.disconnectedAt) disconnected.add(id);
  }

  // Then the children, which add status and a parent edge, and may be a session too.
  for (const parent of raw.parents) {
    const parentId = sessionByRecord.get(parent.id) ?? parent.id;
    const parentMachine = machineForRecord(parent);
    for (const child of parent.children) {
      const machine = machineForRelative(parent, parentMachine, child.host);
      const existing = agents.get(child.id);
      const { state, status } = agentState(child);
      const agent: Agent = {
        ...(existing ?? {
          id: child.id,
          name: child.name,
          kind: child.kind,
          harness: child.harness ?? child.kind,
          machine: machine.id,
          machineLabel: machine.label,
          role: 'child' as const,
          depth: child.depth ?? parent.depth + 1,
        }),
        name: child.name,
        kind: child.kind,
        harness: child.harness ?? existing?.harness ?? child.kind,
        machine: machine.id,
        machineLabel: machine.label,
        state,
        // A session that is also someone's child is that person's child on the graph.
        role: existing?.role === 'freed' ? 'freed' : 'child',
        paneId: child.paneId,
        workspaceId: child.workspaceId ?? existing?.workspaceId,
        startedAt: child.startedAt,
        statusChangedAt: child.statusChangedAt,
        exitedAt: child.exitedAt,
        origin: child.origin,
        parentId,
      };
      if (status) agent.status = status;
      else delete agent.status;
      if (child.exitedAt) agent.exitedAt = child.exitedAt;
      else delete agent.exitedAt;
      if (child.exitedAt) exited.add(agent.id);
      // The pane a child row names is on the machine the row names, which is
      // this one only when the parent and the child both run here. herdr here
      // cannot see a pane on another machine, so its silence must not drop the
      // child the parent still records.
      const checkedHere = machine.self && recordIsThisMachine(parent) && hostNamesThisMachine(child.host);
      if (gone.has(agent.id) || (checkedHere && paneAbsentOnMachine(agent, livePanes, raw.readAt))) {
        agent.state = 'gone';
        gone.add(agent.id);
      } else if (checkedHere && !child.exitedAt) {
        const pane = paneListed(child.paneId ?? '') ?? (child.sessionId ? paneOfSession(child.sessionId) : undefined);
        if (pane) {
          if (pane.paneId !== agent.paneId) agent.paneId = pane.paneId;
          if (pane.server) agent.herdrSession = pane.server;
          if (pane.status) {
            agent.state = pane.status;
            agent.status = pane.status;
          }
        }
      }
      // A child record can carry the harness session it runs as, which is how
      // a peer book that addresses the session finds the node drawn for it.
      if (child.sessionId) {
        sessionByRecord.set(child.sessionId, agent.id);
        // A registry record is named for its harness and that id, which is the
        // spelling a peer book uses for the other end of a freeing.
        if (child.harness === 'claude-code') sessionByRecord.set(`claude-code-${child.sessionId}`, agent.id);
        else if (child.harness === 'pi') sessionByRecord.set(`pi-${child.sessionId}`, agent.id);
        agent.sessionId = agent.sessionId ?? child.sessionId;
      }
      agents.set(agent.id, agent);
      if (parentId !== agent.id) {
        const edge: Edge = { id: `parent:${parentId}>${agent.id}`, kind: 'parent', from: parentId, to: agent.id };
        edges.set(edge.id, edge);
      }
    }
  }

  // Freed children: out of the parent-child tree, into a peer edge with their former parent.
  for (const parent of raw.parents) {
    const parentId = sessionByRecord.get(parent.id) ?? parent.id;
    const parentMachine = machineForRecord(parent);
    for (const freed of parent.freed) {
      const existing = agents.get(freed.id);
      const name = (freed.host ?? '').trim();
      const machine =
        name.length === 0 || name.toLowerCase() === 'local'
          ? parentMachine
          : namedMachine(name) ?? ensureMachine(name);
      const agent: Agent = {
        ...(existing ?? {
          id: freed.id,
          name: freed.name,
          kind: freed.kind,
          harness: freed.harness ?? freed.kind,
          machine: machine.id,
          machineLabel: machine.label,
          state: 'unknown' as const,
          depth: parent.depth + 1,
          paneId: freed.paneId,
          startedAt: freed.startedAt,
        }),
        name: freed.name,
        kind: freed.kind,
        harness: freed.harness ?? existing?.harness ?? freed.kind,
        role: 'freed',
        freedAt: freed.freedAt,
        freedBy: parentId,
      };
      if (gone.has(agent.id) || (!sessionNodes.has(agent.id) && machine.self && paneAbsentOnMachine(agent, livePanes, raw.readAt))) {
        agent.state = 'gone';
        gone.add(agent.id);
      } else if (machine.self) {
        const pane = paneListed(agent.paneId ?? '') ?? (agent.sessionId ? paneOfSession(agent.sessionId) : undefined);
        if (pane?.status) {
          agent.state = pane.status;
          agent.status = pane.status;
        }
        if (pane?.server) agent.herdrSession = pane.server;
        if (pane) {
          agent.paneId = pane.paneId;
          // A freed agent is nobody's child, so the name herdr gives its live
          // pane is the name a person there chose for it, and it wins over the
          // name its parent wrote when it freed the agent.
          if (pane.name) agent.name = pane.name;
        }
      }
      agents.set(agent.id, agent);
      if (parentId !== agent.id) {
        const edge: Edge = {
          id: peerEdgeId(parentId, agent.id),
          kind: 'peer',
          from: parentId,
          to: agent.id,
          since: freed.freedAt,
          relation: 'former-parent',
        };
        edges.set(edge.id, edge);
      }
    }
  }

  // Peer books: the pair a freeing left behind, from the side that keeps the token.
  for (const book of raw.peerBooks) {
    const ownerId = resolveAddress(book.address) ?? book.address;
    let owner = agents.get(ownerId);
    if (!owner) {
      const host = placedHost(book.freed?.host);
      // This home keeps no record of the address and the book names no machine
      // to draw it on. Inventing one would put a place on the page that no
      // machine reports, so the book is left out, and its edges with it.
      if (!host) continue;
      const machine = ensureMachine(host);
      owner = {
        id: ownerId,
        name: book.freed?.name ?? book.name,
        kind: book.freed?.kind ?? 'unknown',
        harness: book.freed?.kind ?? 'unknown',
        machine: machine.id,
        machineLabel: machine.label,
        state: 'unknown',
        role: book.freed ? 'freed' : 'session',
        depth: 0,
        sessionId: ownerId,
        provisional: true,
      };
      agents.set(ownerId, owner);
    }
    // The book's address is how a peer names this agent; both spellings resolve.
    sessionByRecord.set(book.address, ownerId);
    if (book.freed?.at) {
      owner.role = 'freed';
      owner.freedAt = owner.freedAt ?? book.freed.at;
      owner.freedBy = owner.freedBy ?? resolveAddress(book.freed.by ?? '') ?? book.freed.by;
    }
    for (const peer of book.peers) {
      let otherId = resolveAddress(peer.address);
      if (!otherId && peer.registryId) otherId = resolveAddress(peer.registryId);
      if (!otherId) {
        const host = placedHost(peer.host);
        // The other end can be a session this home keeps no record of. When the
        // book names the machine it ran on, a provisional node gives the edge
        // two ends, and a federated read replaces it with the real record. When
        // it names none, nothing can place the address, so neither the node nor
        // its edge is drawn.
        if (!host) continue;
        const machine = ensureMachine(host);
        const placeholder: Agent = {
          id: peer.address,
          name: peer.name ?? peer.address,
          kind: 'unknown',
          harness: 'unknown',
          machine: machine.id,
          machineLabel: machine.label,
          state: 'unknown',
          role: 'session',
          depth: 0,
          sessionId: peer.address,
          provisional: true,
        };
        agents.set(placeholder.id, placeholder);
        otherId = placeholder.id;
      }
      if (otherId === ownerId) continue;
      const id = peerEdgeId(ownerId, otherId);
      // The parent's own freed record already named this pair; keep its side of the story.
      if (edges.has(id)) continue;
      edges.set(id, {
        id,
        kind: 'peer',
        from: ownerId,
        to: otherId,
        since: peer.since ?? book.freed?.at,
        relation: peer.relation,
      });
    }
  }

  // Children whose parent runs on another machine: this machine hosts them, and
  // the parent is outside this registry unless another record names it.
  for (const relayChild of raw.relayChildren) {
    const existing = agents.get(relayChild.childId);
    const parentId = resolveAddress(relayChild.parentId);
    const machine = ensureMachine(selfLabel);
    const agent: Agent = {
      ...(existing ?? {
        id: relayChild.childId,
        name: relayChild.name,
        kind: relayChild.kind,
        harness: 'unknown',
        machine: machine.id,
        machineLabel: machine.label,
        role: 'child' as const,
        depth: 1,
        startedAt: relayChild.registeredAt,
        paneId: relayChild.paneId,
        adopted: relayChild.adopted,
        state: relayChild.retiredAt ? ('exited' as const) : ('unknown' as const),
      }),
      machine: machine.id,
      machineLabel: machine.label,
      // A relay child record is the former name a session had on the machine
      // that started it. A session with its own record keeps its own name.
      name: existing?.name ?? relayChild.name,
      kind: existing?.kind ?? relayChild.kind,
      harness: existing?.harness ?? 'unknown',
    };
    if (relayChild.retiredAt) {
      agent.state = 'exited';
      agent.exitedAt = relayChild.retiredAt;
      exited.add(agent.id);
    }
    // The claim is judged by the pane the node names, its own or the one this
    // machine already holds for it, and by its age when it names none.
    // A claim fills what the node leaves empty. The pane of a session this
    // machine runs is written by that session, so a claim cannot replace it.
    if (relayChild.paneId && !agent.paneId) agent.paneId = relayChild.paneId;
    if (relayChild.adopted) agent.adopted = true;
    if (gone.has(agent.id) || (!sessionNodes.has(agent.id) && paneGone(agent.paneId, relayClaimStale(relayChild)))) {
      agent.state = 'gone';
      gone.add(agent.id);
    } else {
      const pane = paneListed(agent.paneId ?? '');
      if (pane?.status) {
        agent.state = pane.status;
        agent.status = pane.status;
      }
      if (pane?.server) agent.herdrSession = pane.server;
    }
    if (parentId && parentId !== agent.id) agent.parentId = parentId;
    else if (!parentId && relayChild.parentId !== agent.id) agent.parentUnresolved = relayChild.parentId;
    agents.set(agent.id, agent);
    if (parentId && parentId !== agent.id) {
      const edge: Edge = { id: `parent:${parentId}>${agent.id}`, kind: 'parent', from: parentId, to: agent.id };
      edges.set(edge.id, edge);
    }
  }

  // A freed agent is nobody's child, whatever a stale record still says.
  for (const [id, edge] of edges) {
    if (edge.kind !== 'parent') continue;
    if (agents.get(edge.to)?.role === 'freed') edges.delete(id);
  }

  // A freeing supersedes a parent relationship: one pair gets one line, the peer one.
  for (const edge of [...edges.values()]) {
    if (edge.kind !== 'peer') continue;
    edges.delete(`parent:${edge.from}>${edge.to}`);
    edges.delete(`parent:${edge.to}>${edge.from}`);
  }

  // A freed agent is a peer because a freeing recorded it, not because a pane
  // still exists. A record that names no pane stays, because a peer on another
  // machine legitimately names none. A freed record that named a pane this
  // machine's herdr no longer lists has had the closing's grace, and is gone.
  for (const id of [...gone]) {
    const agent = agents.get(id);
    if (agent?.role === 'freed' && !agent.paneId) {
      gone.delete(id);
      agent.state = 'unknown';
    }
  }

  // A freeing with nothing running behind it is history after a day. A pane
  // herdr lists is the agent still here; herdr names the session a pane runs,
  // and a session id is the same everywhere, so that match counts on any
  // machine. A pane id is only this machine's: another machine's `w2:p17` names
  // nothing here, so a book about another machine has no live pane this view
  // can ever see.
  const selfMachines = new Set([...machines.values()].filter((machine) => machine.self).map((machine) => machine.id));
  const seenRunning = (agent: Agent): boolean => {
    if (!Array.isArray(livePanes)) return selfMachines.has(agent.machine);
    if (agent.sessionId && livePanes.some((pane) => sameSession(pane.sessionId, agent.sessionId))) return true;
    return selfMachines.has(agent.machine) && agent.paneId !== undefined && paneListed(agent.paneId) !== undefined;
  };
  for (const agent of agents.values()) {
    if (!freedBookExpired(agent, raw.readAt, seenRunning(agent))) continue;
    agent.state = 'gone';
    gone.add(agent.id);
  }

  // The page is a live view, so a record that says a thing is gone is history.
  // Dropping the agent takes its edges with it; the flag keeps the full registry
  // for a debugging read and for the tests that prove nothing was lost.
  if (!options.includeExited) {
    for (const id of [...exited, ...disconnected, ...gone]) agents.delete(id);
    for (const [id, edge] of edges) {
      if (!agents.has(edge.from) || !agents.has(edge.to)) edges.delete(id);
    }
  }
  for (const agent of agents.values()) {
    if (agent.parentId && !agents.has(agent.parentId)) {
      agent.parentUnresolved = agent.parentId;
      delete agent.parentId;
    }
  }

  const agentList = [...agents.values()].sort(
    (a, b) => a.machineLabel.localeCompare(b.machineLabel) || (a.startedAt ?? '').localeCompare(b.startedAt ?? '') || a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
  );
  const machineList = [...machines.values()]
    .filter((machine) => machine.self || machine.relay.state !== 'unknown' || agentList.some((agent) => agent.machine === machine.id))
    .sort((a, b) => Number(b.self) - Number(a.self) || a.label.localeCompare(b.label));
  // Only the collector on a machine takes that machine's reading, and the
  // reading belongs to the machine whose own home this is.
  const selfMachine = machineList.find((machine) => machine.self);
  if (selfMachine && raw.metrics) selfMachine.metrics = raw.metrics;
  // The sessions whose servers answered for this machine, each with the panes
  // it contributed. Only the collector there can see them, so a peer's copy of
  // this machine never supplies them.
  if (selfMachine && Array.isArray(raw.livePanes) && raw.liveSessions) {
    selfMachine.herdrSessions = raw.liveSessions.map((session) => ({ name: session.name, panes: session.panes }));
  }

  const edgeList = [...edges.values()].sort((a, b) => a.kind.localeCompare(b.kind) || a.from.localeCompare(b.from) || a.to.localeCompare(b.to));

  return compact({
    schema: SNAPSHOT_SCHEMA,
    at: raw.readAt,
    source: {
      kind: 'registry',
      machineId: raw.machineId,
      self: selfLabel,
      relay: raw.relayLinks ? 'socket' : 'memory',
      paneCheck: raw.livePanes === undefined ? 'none' : raw.livePanes === null ? 'unavailable' : 'herdr',
    },
    machines: machineList,
    agents: agentList,
    edges: edgeList,
  });
}
