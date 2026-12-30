// The page's own loop: read a snapshot, keep it current from the event stream,
// lay it out, paint it, and let the pointer ask who someone is. Nothing here
// sends anything but a GET, and nothing explains the page at rest: a machine's
// header answers with its state and reading, an agent with its record, and one
// short line names the keys.

import { applyDeltas } from '../topology/apply.ts';
import { driftSince, paintedPlaces } from './cadence.ts';
import type { Agent, DeltaBatch, TopologySnapshot } from '../topology/types.ts';
import { CLICK_SLOP, copyTarget, copyText, isClick, legacyCopy } from './copy.ts';
import { drawScene, readPalette, type Palette } from './draw.ts';
import { headerAt, type Measure } from './header.ts';
import { agentPanel, machinePanel, machineSummary, type AgentContext } from './panel.ts';
import { drawPulses } from './pulse.ts';
import {
  STEADY_FRAME_MS,
  STEADY_PAINT_UNITS,
  fitScene,
  liveScene,
  nodeAt,
  syncScene,
  type Fit,
  type Layout,
  type Point,
  type Scene,
  type SceneMachine,
  type SceneNode,
} from './scene.ts';
import { createStreamWatchdog } from './watchdog.ts';

const required = <T>(value: T | null | undefined, name: string): T => {
  if (value === null || value === undefined) throw new Error(`the page is missing ${name}`);
  return value;
};

const canvas = required(document.querySelector<HTMLCanvasElement>('#stage'), 'the stage canvas');
const wrap = required(canvas.parentElement, 'the stage wrapper');
const ctx = required(canvas.getContext('2d'), 'a 2d context');
const pulseCanvas = required(document.querySelector<HTMLCanvasElement>('#pulse'), 'the pulse canvas');
const pulseCtx = required(pulseCanvas.getContext('2d'), 'a 2d pulse context');
const counts = required(document.querySelector<HTMLElement>('#counts'), 'the counts');
const status = required(document.querySelector<HTMLElement>('#status'), 'the status line');
const revisionText = required(document.querySelector<HTMLElement>('#revision'), 'the revision line');
const selectedLine = required(document.querySelector<HTMLElement>('#selected'), 'the selected agent line');
const ticker = required(document.querySelector<HTMLElement>('#ticker'), 'the ticker');
const tooltip = required(document.querySelector<HTMLElement>('#tooltip'), 'the tooltip');
const fleetText = required(document.querySelector<HTMLElement>('#fleetText'), 'the text listing');
const toast = required(document.querySelector<HTMLElement>('#toast'), 'the copy toast');
const toastTitle = required(toast.querySelector<HTMLElement>('.toast-title'), 'the toast title');
const toastValue = required(toast.querySelector<HTMLElement>('.toast-value'), 'the toast value');
const themeButton = document.querySelector<HTMLButtonElement>('#themebtn');

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const FRESH_MS = 2200;
const PULSE_MS = 1000 / 24;
const TICKER_LIMIT = 12;

let snapshot: TopologySnapshot | undefined;
let scene: Scene | undefined;
let layout: Layout | undefined;
let fit: Fit = { scale: 1, x: 0, y: 0 };
let zoom = 1;
let pan: Point = { x: 0, y: 0 };
let userView = false;
let selectedId: string | undefined;
let hoveredId: string | undefined;
let palette: Palette = readPalette();
let revision = 0;
let lastError: string | undefined;
let toastTimer = 0;
const watchdog = createStreamWatchdog({
  now: () => Date.now(),
  reload: () => {
    // A reload while the hostname does not resolve lands Firefox on its error
    // page, which has no retry of its own. Ask the server first, and keep the
    // last fleet on screen until it answers; a recovering stream cancels the
    // request by itself, and Firefox's own retry brings the stream back.
    void fetch('/api/health', { cache: 'no-store', signal: AbortSignal.timeout(5000) }).then(
      (response) => {
        if (response.ok) window.location.reload();
      },
      () => undefined,
    );
  },
  isHidden: () => document.visibilityState === 'hidden',
});
const fresh = new Map<string, number>();
let frame = 0;
let baseDirty = false;
let pulseDirty = false;
let pulseTimer = 0;
let lastPulse = 0;
let lastFrameAt = 0;
let panDrag: { at: Point; pan: Point } | undefined;
let nodeDrag: { id: string; at: Point } | undefined;
/** The timer that keeps the steady page alive, and the places the last paint drew. */
let steadyTimer = 0;
let painted = new Map<string, { x: number; y: number }>();
let paints = 0;
/** True while a tap or a click holds an agent's record open. */
let recordPinned = false;

function schedule(): void {
  if (frame) return;
  frame = requestAnimationFrame((now) => {
    frame = 0;
    paint(now);
  });
}

function requestRender(): void {
  baseDirty = true;
  schedule();
}

function requestPulse(): void {
  pulseDirty = true;
  schedule();
}

/**
 * Arms the steady cadence. The simulation never stops: a page past its first
 * settle advances one tick every `STEADY_FRAME_MS`, and paints once a node has
 * moved far enough for the change to be visible. A hand or a fresh settle takes
 * the frame loop back, and this timer waits for it.
 */
function scheduleSteady(): void {
  if (steadyTimer !== 0 || !layout || reducedMotion.matches) return;
  steadyTimer = window.setTimeout(() => {
    steadyTimer = 0;
    steadyFrame();
  }, STEADY_FRAME_MS);
}

/** One steady tick: advance the physics, and repaint once the drift is visible. */
function steadyFrame(): void {
  if (!layout || reducedMotion.matches) return;
  if (layout.hot) {
    schedule();
    return;
  }
  layout.tick();
  layout.apply();
  if (scene) syncScene(scene);
  // A hidden tab keeps its physics and skips the frames; the kiosk's browser
  // never hides the page it shows, and a tab that comes back is already current.
  if (document.visibilityState === 'hidden') {
    scheduleSteady();
    return;
  }
  // The drift is measured from the places the last paint drew, not from one
  // tick's step: a slow wander moves a node a small fraction of a unit each
  // tick, and only the distance piled up since the paint makes a frame due.
  if (scene && driftSince(scene.nodes, painted) >= STEADY_PAINT_UNITS) requestRender();
  else scheduleSteady();
}

/** One frame: advance a hot layout, repaint what is stale, and ask for the next only if needed. */
function paint(now: number): void {
  const steps = lastFrameAt > 0 && now - lastFrameAt > 40 ? 2 : 1;
  lastFrameAt = now;
  if (layout?.hot) {
    // A running settle paints no working pulse: the ring is what waits for it.
    if (pulseTimer !== 0) {
      window.clearTimeout(pulseTimer);
      pulseTimer = 0;
    }
    pulseDirty = false;
  }
  if (layout && layout.hot) {
    layout.tick(steps);
    layout.apply();
    if (scene) syncScene(scene);
    if (!layout.hot) {
      layout.pack();
      layout.apply();
      if (scene) syncScene(scene);
    }
    baseDirty = true;
  }
  for (const [id, until] of fresh) if (until <= now) fresh.delete(id);
  if (baseDirty) {
    baseDirty = false;
    paintBase(now);
  }
  if (pulseDirty) {
    pulseDirty = false;
    paintPulse(now);
  }
  if (layout?.hot) {
    baseDirty = true;
    schedule();
    return;
  }
  // A steady page keeps ticking physics, and paints on its own cadence only
  // when the wander it took is worth a frame.
  scheduleSteady();
  if (fresh.size > 0) {
    baseDirty = true;
    schedule();
  }
  const working = scene?.nodes.some((node) => node.state === 'working' && !node.stale) ?? false;
  if (working && !reducedMotion.matches) {
    if (pulseTimer === 0) {
      pulseTimer = window.setTimeout(() => {
        pulseTimer = 0;
        requestPulse();
      }, Math.max(0, PULSE_MS - (now - lastPulse)));
    }
  }
}

function resizeCanvas(element: HTMLCanvasElement): { width: number; height: number; dpr: number } {
  const width = element.clientWidth;
  const height = element.clientHeight;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  if (element.width !== Math.round(width * dpr) || element.height !== Math.round(height * dpr)) {
    element.width = Math.round(width * dpr);
    element.height = Math.round(height * dpr);
  }
  return { width, height, dpr };
}

function paintBase(now: number): void {
  const { width, height, dpr } = resizeCanvas(canvas);
  if (!scene) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = palette.bg;
    ctx.fillRect(0, 0, width, height);
    return;
  }
  // A read-only hook for the browser test: the geometry the painter used and the
  // duration of the last paint, so a test can put a real mouse on a bar instead
  // of guessing at pixels.
  (window as unknown as { __topology?: unknown }).__topology = {
    scene,
    fit,
    zoom,
    pan,
    hot: layout?.hot === true,
    reducedMotion: reducedMotion.matches,
    paints: (paints += 1),
  };
  painted = paintedPlaces(scene.nodes);
  const started = performance.now();
  drawScene(ctx, scene, { fit, zoom, pan, selectedId, hoveredId }, {
    width,
    height,
    dpr,
    palette,
    fresh,
    now,
    reduceMotion: reducedMotion.matches,
    labels: !(layout?.hot ?? false),
    overlayPulses: !reducedMotion.matches,
  });
  const hook = (window as unknown as { __topology?: { paintMs?: number } }).__topology;
  if (hook) hook.paintMs = performance.now() - started;
}

function paintPulse(now: number): void {
  const { width, height, dpr } = resizeCanvas(pulseCanvas);
  if (!scene || reducedMotion.matches) {
    pulseCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    pulseCtx.clearRect(0, 0, width, height);
    return;
  }
  drawPulses(pulseCtx, scene, { fit, zoom, pan }, { width, height, dpr, palette, now });
  lastPulse = now;
}

function relayout(refit: boolean): void {
  if (!snapshot) return;
  // A change applies from wherever the picture is: the rebuild carries each
  // node's place and velocity, the running temperature and the tick count, so
  // an update changes what is drawn without interrupting the physics.
  const carried = layout?.carry();
  const built = liveScene(snapshot, scene, Date.now(), carried);
  scene = built.scene;
  layout = built.layout;
  // The pointer's grip survives the delta: a new snapshot changes what is drawn,
  // never where the reader is holding a node.
  if (nodeDrag) layout.pin(nodeDrag.id, scenePoint(nodeDrag.at));
  syncScene(scene);
  if (reducedMotion.matches && layout.alpha > 0) {
    layout.settle();
    layout.pack();
    layout.apply();
    syncScene(scene);
  }
  // A fit change under a held node would slide the picture out from under the
  // pointer, so the view waits for the release.
  if (refit && !userView && !nodeDrag) resetView();
  requestRender();
}

function resetView(): void {
  if (!scene) return;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  // A zero-sized canvas has no meaningful scale; the ResizeObserver calls this
  // again once the stage has a size, which is what a kiosk needs on load.
  if (width < 2 || height < 2) return;
  fit = fitScene(scene, { width, height });
  zoom = 1;
  pan = { x: 0, y: 0 };
  userView = false;
  requestRender();
}

/** The same point in scene coordinates, through the fit, zoom and pan the painter uses. */
function scenePoint(point: Point): Point {
  const scale = fit.scale * zoom;
  return { x: (point.x - fit.x) / scale - pan.x, y: (point.y - fit.y) / scale - pan.y };
}

function setStatus(): void {
  const stream = watchdog.status();
  if (stream === 'reloading') {
    status.textContent = 'reloading';
    status.className = 'status warn';
  } else if (stream === 'reconnecting') {
    status.textContent = 'reconnecting';
    status.className = 'status warn';
  } else if (lastError) {
    status.textContent = 'source unreadable';
    status.className = 'status bad';
  } else {
    status.textContent = 'live';
    status.className = 'status';
  }
}

function ageText(): string {
  if (!snapshot) return 'no snapshot yet';
  const seconds = Math.max(0, Math.round((Date.now() - Date.parse(snapshot.at)) / 1000));
  return `rev ${revision} · ${seconds}s ago`;
}

function renderCounts(): void {
  if (!snapshot) return;
  const agents = snapshot.agents;
  const byState = (state: string): number => agents.filter((agent) => agent.state === state).length;
  const rows: [string, number][] = [
    ['machines', scene ? scene.machines.length : snapshot.machines.filter((machine) => !machine.placeholder).length],
    ['agents', agents.length],
    ['working', byState('working')],
    ['idle', byState('idle')],
    ['blocked', byState('blocked')],
    ['freed', agents.filter((agent) => agent.role === 'freed').length],
    ['peers', snapshot.edges.filter((edge) => edge.kind === 'peer').length],
    ['stale', agents.filter((agent) => agent.stale === true).length],
  ];
  counts.replaceChildren(
    ...rows.map(([label, value]) => {
      const wrap = document.createElement('div');
      const term = document.createElement('dt');
      term.textContent = label;
      const number = document.createElement('dd');
      number.textContent = String(value);
      wrap.append(term, number);
      return wrap;
    }),
  );
}

function agentName(id: string | undefined): string | undefined {
  if (!id || !snapshot) return undefined;
  return snapshot.agents.find((agent) => agent.id === id)?.name;
}

/** The agents a record names as peers, by name where this registry holds one. */
function peerNames(agent: Agent): string[] {
  if (!snapshot) return [];
  return snapshot.edges
    .filter((edge) => edge.kind === 'peer' && (edge.from === agent.id || edge.to === agent.id))
    .map((edge) => agentName(edge.from === agent.id ? edge.to : edge.from) ?? (edge.from === agent.id ? edge.to : edge.from));
}

/** The page's words for where an agent runs: its machine's name. */
function machineWords(agent: Agent): string {
  const machine = snapshot?.machines.find((entry) => entry.id === agent.machine);
  return machine?.label ?? agent.machineLabel;
}

/** What the panel and the screen reader need from the snapshot around one agent. */
function agentContext(agent: Agent): AgentContext {
  return {
    machine: machineWords(agent),
    parentName: agentName(agent.parentId),
    children: snapshot ? snapshot.agents.filter((entry) => entry.parentId === agent.id).length : 0,
    peers: peerNames(agent),
  };
}

/** The record a selected agent leaves for a screen reader, in one line. */
function recordText(agent: Agent): string {
  const context = agentContext(agent);
  const parts = [
    `${agent.name}, ${agent.kind} ${agent.role} on ${context.machine}`,
    agent.exitedAt ? `exited ${agent.exitedAt}` : (agent.status ?? agent.state),
  ];
  if (agent.stale) parts.push('stale: no machine that can see it reports it now');
  if (agent.machineClaims && agent.machineClaims.length > 0) parts.push(`also named on ${agent.machineClaims.join(', ')}`);
  const parent = context.parentName ?? agent.parentUnresolved ?? agent.parentId;
  parts.push(parent ? `parent ${parent}` : 'no parent');
  if (context.children > 0) parts.push(`${context.children} ${context.children === 1 ? 'child' : 'children'}`);
  if (context.peers.length > 0) parts.push(`peers ${context.peers.join(', ')}`);
  if (agent.freedAt) parts.push(`freed ${agent.freedAt}${agent.freedBy ? ` by ${agentName(agent.freedBy) ?? agent.freedBy}` : ''}`);
  if (agent.paneId) parts.push(`pane ${agent.paneId}`);
  if (agent.sessionId) parts.push(`session ${agent.sessionId}`);
  parts.push(`depth ${agent.depth}`);
  if (agent.startedAt) parts.push(`started ${agent.startedAt}`);
  return parts.join(' · ');
}

/**
 * Nothing stands on the page at rest, so a click does not paint a panel: it
 * names the agent the reader picked in the live region a screen reader hears,
 * and the pointer's own panel shows that record while it rests there.
 */
function announceSelection(): void {
  const agent = snapshot && selectedId ? snapshot.agents.find((entry) => entry.id === selectedId) : undefined;
  selectedLine.textContent = agent ? recordText(agent) : '';
}

/** The toast the click leaves: what kind of handle it copied, then the value. */
function showToast(title: string, value: string, milliseconds: number): void {
  toastTitle.textContent = title;
  toastValue.textContent = value;
  toast.classList.toggle('bad', title === 'copy failed');
  toast.hidden = false;
  if (toastTimer !== 0) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastTimer = 0;
    toast.hidden = true;
  }, milliseconds);
}

/** Copies the record id a click asked for, through whichever clipboard path this origin has. */
function copyAgent(id: string): void {
  const agent = snapshot?.agents.find((entry) => entry.id === id);
  if (!agent) return;
  const choice = copyTarget(agent);
  const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard;
  void copyText(choice.text, {
    ...(clipboard ? { clipboard } : {}),
    fallback: () => legacyCopy(document, choice.text),
  }).then((copied) => {
    const title = copied ? `${choice.noun} copied` : 'copy failed';
    showToast(title, choice.text, copied ? 3000 : 8000);
    selectedLine.textContent = `${title} · ${choice.text}`;
  });
}

function appendEvents(batch: DeltaBatch): void {
  const quiet = ticker.querySelector('.quiet');
  if (quiet) quiet.remove();
  for (const line of [...batch.events].reverse()) {
    const item = document.createElement('li');
    const time = document.createElement('time');
    time.dateTime = batch.at;
    time.textContent = new Date(batch.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const text = document.createElement('span');
    text.textContent = line;
    item.append(time, text);
    ticker.prepend(item);
  }
  while (ticker.children.length > TICKER_LIMIT) ticker.lastElementChild?.remove();
}

function renderFleetText(): void {
  if (!snapshot) return;
  const fleet = snapshot;
  const byMachine = new Map<string, typeof fleet.agents>();
  for (const agent of fleet.agents) {
    const list = byMachine.get(agent.machine) ?? [];
    list.push(agent);
    byMachine.set(agent.machine, list);
  }
  const blocks: HTMLElement[] = [];
  const block = (heading: string, agents: typeof fleet.agents): HTMLElement => {
    const wrapper = document.createElement('div');
    wrapper.className = 'fleet-machine';
    const title = document.createElement('h3');
    title.textContent = heading;
    const paragraph = document.createElement('p');
    paragraph.textContent =
      agents.length > 0
        ? agents
            .map((agent) => `${agent.name} (${agent.kind}, ${agent.state}${agent.role === 'freed' ? ', peer' : ''}${agent.stale ? ', stale' : ''})`)
            .join(' · ')
        : 'no agents';
    wrapper.append(title, paragraph);
    return wrapper;
  };
  for (const machine of fleet.machines) {
    if (machine.placeholder) continue;
    const agents = byMachine.get(machine.id) ?? [];
    blocks.push(block(`${machine.self ? `${machine.label} (this machine)` : machine.label} · ${agents.length} agents${machine.stale ? ' · stale' : ''}`, agents));
  }
  fleetText.replaceChildren(...blocks);
}

function markFresh(batch: DeltaBatch): void {
  if (reducedMotion.matches) return;
  const until = performance.now() + FRESH_MS;
  for (const delta of batch.deltas) {
    if (delta.kind === 'agent-added' || delta.kind === 'agent-changed') fresh.set(delta.agent.id, until);
  }
}

function applySnapshot(next: TopologySnapshot, nextRevision: number): void {
  // The event stream opens with a snapshot that usually says what the fetch
  // already drew. It replaces the scene like any other update, from the places
  // and velocities the picture has now, so nothing jumps and nothing stops.
  snapshot = next;
  revision = nextRevision;
  lastError = undefined;
  relayout(true);
  renderCounts();
  announceSelection();
  renderFleetText();
  revisionText.textContent = ageText();
  setStatus();
}

function localPoint(event: PointerEvent | WheelEvent): Point {
  const rect = canvas.getBoundingClientRect();
  return { x: event.clientX - rect.left, y: event.clientY - rect.top };
}

function hitTest(point: Point): string | undefined {
  if (!scene) return undefined;
  return nodeAt(scene, fit, zoom, pan, point)?.id;
}

/** The header draws in screen pixels, so the pointer measures in them too. */
const headerMeasure: Measure = (text, font) => {
  ctx.font = font;
  return ctx.measureText(text).width;
};

/** Puts the one panel beside the pointer, and keeps it inside the stage. */
function placePanel(point: Point): void {
  // The panel measures itself, so it has to be shown before its size is read.
  tooltip.hidden = false;
  const maxX = wrap.clientWidth - tooltip.offsetWidth - 8;
  tooltip.style.left = `${Math.max(4, Math.min(maxX, point.x + 14))}px`;
  tooltip.style.top = `${Math.max(4, Math.min(wrap.clientHeight - tooltip.offsetHeight - 8, point.y + 14))}px`;
}

function panelTitle(text: string): HTMLElement {
  const name = document.createElement('b');
  name.textContent = text;
  return name;
}

/** Every row of a record: a label on the left, its value on the right. */
function panelRows(rows: { label: string; value: string; mono?: boolean }[]): HTMLElement {
  const list = document.createElement('div');
  list.className = 'rows';
  for (const row of rows) {
    const line = document.createElement('div');
    line.className = 'row';
    const label = document.createElement('span');
    label.className = 'label';
    label.textContent = row.label;
    const value = document.createElement('span');
    if (row.mono) value.className = 'mono';
    value.textContent = row.value;
    line.append(label, value);
    list.append(line);
  }
  return list;
}

/**
 * The panel a machine's whole header shows: the machine's word for itself and
 * its state, then every reading, then the age of the reading.
 */
function showMachinePanel(machine: SceneMachine, point: Point): void {
  // A machine that reports no reading still answers its header: its state and
  // its size, with no rows and no verdict to give.
  if (machine.bars.length === 0) {
    const state = document.createElement('div');
    state.className = 'state';
    state.textContent = machineSummary(machine);
    tooltip.replaceChildren(panelTitle(machine.display), state);
    placePanel(point);
    return;
  }
  const content = machinePanel(machine, machine.metricsAgeMs);
  const verdict = document.createElement('div');
  verdict.className = `verdict ${content.verdict.tone}`;
  verdict.textContent = content.verdict.word;
  const state = document.createElement('div');
  state.className = 'state';
  state.textContent = content.state;
  const age = document.createElement('div');
  age.className = 'mono age';
  age.textContent = `${machine.metricsStale ? 'stale · ' : ''}read ${content.age}`;
  const rows = [
    ...content.rows.map((row) => ({ label: row.label, value: `${row.value} of ${row.capacity} · ${row.percent}%`, mono: true })),
  ];
  tooltip.replaceChildren(panelTitle(content.title), verdict, state, panelRows(rows), age);
  placePanel(point);
}

/** The panel an agent's node shows: its record, in the words the page uses for it. */
function showAgentPanel(id: string | undefined, point: Point): void {
  if (!snapshot) return;
  const agent = id ? snapshot.agents.find((entry) => entry.id === id) : undefined;
  if (!agent) {
    tooltip.hidden = true;
    return;
  }
  const content = agentPanel(agent, agentContext(agent));
  const state = document.createElement('div');
  state.className = content.stateClass;
  state.textContent = content.state;
  tooltip.replaceChildren(panelTitle(content.title), state, panelRows(content.rows));
  placePanel(point);
}

canvas.addEventListener(
  'wheel',
  (event) => {
    event.preventDefault();
    // A node held under the pointer keeps it: zooming would move the point the
    // reader is holding. The default is still prevented, so the page does not scroll.
    if (nodeDrag) return;
    if (!scene) return;
    const point = localPoint(event);
    const before = fit.scale * zoom;
    const natural = { x: (point.x - fit.x) / before - pan.x, y: (point.y - fit.y) / before - pan.y };
    zoom = Math.min(6, Math.max(0.35, zoom * Math.exp(-event.deltaY * 0.0015)));
    const after = fit.scale * zoom;
    pan = { x: (point.x - fit.x) / after - natural.x, y: (point.y - fit.y) / after - natural.y };
    userView = true;
    requestRender();
  },
  { passive: false },
);

canvas.addEventListener('pointerdown', (event) => {
  if (event.button !== 0) return;
  canvas.setPointerCapture(event.pointerId);
  const point = localPoint(event);
  const id = hitTest(point);
  if (id) {
    // A press on a node holds it: the pointer owns the node, not the camera.
    nodeDrag = { id, at: point };
    recordPinned = false;
    const node = scene?.nodes.find((entry) => entry.id === id);
    if (node) layout?.pin(id, scenePoint(point));
    canvas.classList.add('dragging');
    pinnedNode(node);
    requestRender();
    return;
  }
  panDrag = { at: point, pan: { ...pan } };
  nodeDrag = undefined;
  canvas.classList.add('dragging');
});

/** The label the painter may keep for a node on a motion frame: the one under the pointer. */
function pinnedNode(node: SceneNode | undefined): void {
  hoveredId = node?.id;
}

canvas.addEventListener('pointermove', (event) => {
  const point = localPoint(event);
  if (nodeDrag) {
    layout?.pin(nodeDrag.id, scenePoint(point));
    requestRender();
    return;
  }
  if (panDrag) {
    const moved = Math.hypot(point.x - panDrag.at.x, point.y - panDrag.at.y);
    if (moved > 3) {
      const scale = fit.scale * zoom;
      pan = { x: panDrag.pan.x + (point.x - panDrag.at.x) / scale, y: panDrag.pan.y + (point.y - panDrag.at.y) / scale };
      userView = true;
      recordPinned = false;
      tooltip.hidden = true;
      hoveredId = undefined;
      requestRender();
    }
    return;
  }
  // A pick holds the record it opened until the next press, so a pointer that
  // wanders on a phone does not take it away.
  if (recordPinned) return;
  // An agent answers before its card does: a node sits below the header band,
  // and a reader pointing at a node means that node.
  const id = hitTest(point);
  if (id) {
    if (id !== hoveredId) {
      hoveredId = id;
      requestRender();
    }
    showAgentPanel(id, point);
    canvas.style.cursor = 'pointer';
    return;
  }
  if (hoveredId !== undefined) {
    hoveredId = undefined;
    requestRender();
  }
  // A machine's header answers as one shape: its reading on the bar stack, its
  // state on any other part of the strip. Both are canvas shapes, so their hit
  // test lives where the geometry is.
  const header = scene ? headerAt(scene, fit, zoom, pan, point, headerMeasure) : undefined;
  if (header) {
    showMachinePanel(header.machine, point);
    canvas.style.cursor = 'default';
    return;
  }
  tooltip.hidden = true;
  canvas.style.cursor = 'grab';
});

canvas.addEventListener('pointerup', (event) => {
  canvas.classList.remove('dragging');
  const point = localPoint(event);
  if (nodeDrag) {
    const held = nodeDrag;
    const clicked = isClick(held.at, point);
    nodeDrag = undefined;
    layout?.release();
    if (clicked) {
      selectedId = held.id;
      announceSelection();
      recordPinned = true;
      showAgentPanel(held.id, point);
      copyAgent(held.id);
    } else {
      recordPinned = false;
    }
    requestRender();
    return;
  }
  const wasPress = panDrag ? Math.hypot(point.x - panDrag.at.x, point.y - panDrag.at.y) <= CLICK_SLOP : false;
  panDrag = undefined;
  if (!wasPress) return;
  const id = hitTest(point);
  selectedId = id;
  announceSelection();
  // A tap on a phone has no hover to keep the record open, so the pick holds it.
  recordPinned = id !== undefined;
  if (id) showAgentPanel(id, point);
  else tooltip.hidden = true;
  requestRender();
});

canvas.addEventListener('pointerleave', () => {
  if (nodeDrag) return;
  hoveredId = undefined;
  if (!recordPinned) tooltip.hidden = true;
  requestRender();
});

canvas.addEventListener('keydown', (event) => {
  if (event.key === 'f' || event.key === 'F') {
    resetView();
    event.preventDefault();
  }
  if (event.key === 'Escape') {
    // Escape during a drag releases the node and copies nothing.
    nodeDrag = undefined;
    layout?.release();
    panDrag = undefined;
    selectedId = undefined;
    recordPinned = false;
    announceSelection();
    tooltip.hidden = true;
    requestRender();
  }
});
canvas.tabIndex = 0;

function setTheme(theme: 'dark' | 'light'): void {
  document.documentElement.dataset['theme'] = theme;
  localStorage.setItem('topology-theme', theme);
  if (themeButton) {
    themeButton.textContent = theme === 'dark' ? '◐' : '☀';
    const label = theme === 'dark' ? 'Theme: dark, switch to light' : 'Theme: light, switch to dark';
    themeButton.setAttribute('aria-label', label);
    themeButton.title = label;
  }
  palette = readPalette();
  requestRender();
  if (scene && !reducedMotion.matches) requestPulse();
}

themeButton?.addEventListener('click', () => {
  setTheme(document.documentElement.dataset['theme'] === 'light' ? 'dark' : 'light');
});

const storedTheme = localStorage.getItem('topology-theme');
setTheme(storedTheme === 'light' ? 'light' : 'dark');

new ResizeObserver(() => {
  if (!userView) resetView();
  else requestRender();
}).observe(wrap);

reducedMotion.addEventListener('change', () => {
  if (reducedMotion.matches && layout && layout.hot) {
    layout.release();
    layout.settle();
    layout.pack();
    layout.apply();
    if (scene) syncScene(scene);
  }
  if (reducedMotion.matches && steadyTimer !== 0) {
    window.clearTimeout(steadyTimer);
    steadyTimer = 0;
  }
  requestRender();
  if (scene && !reducedMotion.matches) requestPulse();
});

async function load(): Promise<void> {
  try {
    const response = await fetch('/api/snapshot', { headers: { accept: 'application/json' } });
    if (!response.ok) throw new Error(`the server answered ${response.status}`);
    const body = (await response.json()) as { revision: number; snapshot: TopologySnapshot };
    applySnapshot(body.snapshot, body.revision);
  } catch (error) {
    lastError = (error as Error).message;
    setStatus();
  }
}

function listen(): void {
  const events = new EventSource('/api/events');
  events.addEventListener('open', () => {
    lastError = undefined;
    watchdog.opened();
    setStatus();
  });
  events.addEventListener('error', () => {
    watchdog.closed();
    setStatus();
  });
  events.addEventListener('ping', () => {
    watchdog.sawHeartbeat();
    setStatus();
  });
  events.addEventListener('snapshot', (message) => {
    const batch = JSON.parse((message as MessageEvent<string>).data) as DeltaBatch & { snapshot?: TopologySnapshot };
    watchdog.sawEvent();
    if (batch.snapshot) applySnapshot(batch.snapshot, batch.revision);
    else setStatus();
  });
  events.addEventListener('delta', (message) => {
    const batch = JSON.parse((message as MessageEvent<string>).data) as DeltaBatch;
    watchdog.sawEvent();
    if (!snapshot) return;
    snapshot = applyDeltas(snapshot, batch);
    revision = batch.revision;
    lastError = undefined;
    markFresh(batch);
    appendEvents(batch);
    relayout(true);
    renderCounts();
    announceSelection();
    renderFleetText();
    revisionText.textContent = ageText();
    setStatus();
  });
  events.addEventListener('warning', (message) => {
    const data = JSON.parse((message as MessageEvent<string>).data) as { message?: string };
    lastError = data.message ?? 'the collector is not reporting';
    setStatus();
  });
}

document.addEventListener('visibilitychange', () => {
  watchdog.tick();
  setStatus();
});

announceSelection();
void load().then(() => listen());
setInterval(() => {
  revisionText.textContent = ageText();
  watchdog.tick();
  setStatus();
}, 1000);
