// What the one panel says. A machine's bar stack answers with a verdict taken
// from its worst reading and every reading it reports; the rest of its header
// answers with the machine's state; an agent answers with its record. Nothing
// here touches the DOM, so a test can read the answer without a page.

import type { Agent } from '../topology/types.ts';
import type { SceneBar, SceneMachine } from './scene.ts';

/** The three words a machine's whole reading can earn, and the band each draws in. */
export type Verdict = 'comfortable' | 'busy' | 'heavy';

export interface PanelRow {
  label: string;
  /** The reading, in the units its own metric is read in. */
  value: string;
  /** What the reading divides by. */
  capacity: string;
  /** The reading as a share of capacity, rounded for a reader. */
  percent: number;
}

export interface PanelContent {
  title: string;
  verdict: { word: Verdict; tone: 'green' | 'amber' | 'red' };
  /** The machine's own state, and how many agents it holds. */
  state: string;
  rows: PanelRow[];
  /** How old the reading is, in words. */
  age: string;
}

/** One row of an agent's record: what it is called on the left, what it is on the right. */
export interface RecordRow {
  label: string;
  value: string;
  /** A herdr pane id or a session id, which reads in the mono face. */
  mono?: boolean;
}

export interface AgentPanelContent {
  title: string;
  /** The state the page draws the node in, in one word. */
  state: string;
  /** The classes that colour the state, from the same tokens the nodes use. */
  stateClass: string;
  rows: RecordRow[];
}

/** How old a reading is, in words. */
export function readingAge(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms)) return 'age unknown';
  if (ms < 1000) return 'just now';
  if (ms < 60_000) return `${Math.round(ms / 1000)} s old`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)} min old`;
  return `${Math.round(ms / 3_600_000)} h old`;
}

/** A bar's reading, in the units a person reads that metric in. */
export function barValue(bar: SceneBar): { value: string; capacity: string } {
  if (bar.key === 'mem' || bar.key === 'swap') {
    const gib = (bytes: number): string => `${(bytes / 1024 ** 3).toFixed(1)} GiB`;
    return { value: gib(bar.value), capacity: gib(bar.capacity) };
  }
  if (bar.key === 'io') return { value: `${bar.value.toFixed(1)}%`, capacity: '100%' };
  return { value: bar.value.toFixed(2), capacity: `${bar.capacity} cores` };
}

/** One short line for a machine: how it is doing, and how many agents it holds. */
export function machineSummary(machine: SceneMachine): string {
  const agents = `${machine.agentCount} ${machine.agentCount === 1 ? 'agent' : 'agents'}`;
  return `${machineState(machine)} · ${agents}`;
}

/** A machine's state in a word or two: its relay, or the feed that stopped. */
export function machineState(machine: SceneMachine): string {
  if (machine.stale) return 'stale';
  switch (machine.relayState) {
    case 'local': return 'this machine';
    case 'connected': return 'connected';
    case 'connecting': return 'connecting';
    case 'reconnecting': return 'reconnecting';
    default: return 'no link';
  }
}

/** An agent's record as the hover shows it: its state, then the facts a reader asks for. */
export interface AgentContext {
  /** The machine the record names, in the page's words for it. */
  machine: string;
  /** The parent's name, when the record names one that this registry holds. */
  parentName?: string;
  /** How many live children the agent holds. */
  children: number;
  /** The names of the agents it was freed with, when the record names any. */
  peers: string[];
}

export function agentPanel(agent: Agent, context: AgentContext): AgentPanelContent {
  const rows: RecordRow[] = [
    { label: 'kind', value: agent.kind },
    { label: 'id', value: agent.id, mono: true },
    { label: 'role', value: agent.role },
    { label: 'machine', value: context.machine },
    ...(agent.machineClaims && agent.machineClaims.length > 0
      ? [{ label: 'also named on', value: agent.machineClaims.join(', ') }]
      : []),
    { label: 'parent', value: context.parentName ?? (agent.parentUnresolved ? 'outside this registry' : 'none') },
  ];
  if (context.children > 0) rows.push({ label: 'children', value: String(context.children) });
  if (context.peers.length > 0) rows.push({ label: 'peers', value: context.peers.join(', ') });
  if (agent.paneId) rows.push({ label: 'pane', value: agent.paneId, mono: true });
  return {
    title: agent.name,
    state: agent.stale ? `${agent.state} · stale` : agent.state,
    stateClass: `state ${agent.state}`,
    rows,
  };
}

/** The verdict a share of capacity earns, on the same bands the bars use. */
export function verdictOf(ratio: number): PanelContent['verdict'] {
  if (ratio > 0.85) return { word: 'heavy', tone: 'red' };
  if (ratio >= 0.6) return { word: 'busy', tone: 'amber' };
  return { word: 'comfortable', tone: 'green' };
}

/** One panel for one machine: the worst reading decides its word, every reading gets a row. */
export function machinePanel(machine: SceneMachine, ageMs: number | undefined): PanelContent {
  const worst = machine.bars.reduce((high, bar) => (bar.ratio > high.ratio ? bar : high), machine.bars[0]!);
  return {
    title: machine.display,
    verdict: verdictOf(worst.ratio),
    state: machineSummary(machine),
    rows: machine.bars.map((bar) => ({ label: bar.label, ...barValue(bar), percent: Math.round(bar.percent) })),
    age: readingAge(ageMs),
  };
}
