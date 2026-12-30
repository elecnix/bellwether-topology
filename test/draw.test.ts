import assert from 'node:assert/strict';
import { test } from 'node:test';
import { drawScene, type Palette, type View } from '../src/web/draw.ts';
import { drawPulses } from '../src/web/pulse.ts';
import { buildScene, fitScene, NODE_RADIUS } from '../src/web/scene.ts';
import { cardBox, headerGeometry, HEADER_DOT_RADIUS } from '../src/web/header.ts';
import type { Scene, SceneNode } from '../src/web/scene.ts';
import { recordedSnapshot } from './helpers.ts';

interface Call {
  name: string;
  args: unknown[];
}

/** A context that records every call, so a test can see what was painted where. */
class RecordingContext {
  readonly calls: Call[] = [];
  font = '';
  fillStyle = '';
  strokeStyle = '';
  lineWidth = 0;
  globalAlpha = 1;
  textAlign = '';
  textBaseline = '';
  private record(name: string, args: unknown[]): void {
    this.calls.push({ name, args });
  }
  setTransform(...args: number[]): void {
    this.record('setTransform', args);
  }
  clearRect(...args: number[]): void {
    this.record('clearRect', args);
  }
  fillRect(...args: number[]): void {
    this.record('fillRect', args);
  }
  beginPath(): void {
    this.record('beginPath', []);
  }
  closePath(): void {
    this.record('closePath', []);
  }
  moveTo(...args: number[]): void {
    this.record('moveTo', args);
  }
  lineTo(...args: number[]): void {
    this.record('lineTo', args);
  }
  bezierCurveTo(...args: number[]): void {
    this.record('bezierCurveTo', args);
  }
  arc(...args: number[]): void {
    this.record('arc', args);
  }
  arcTo(...args: number[]): void {
    this.record('arcTo', args);
  }
  fill(): void {
    this.record('fill', []);
  }
  stroke(): void {
    this.record('stroke', []);
  }
  setLineDash(...args: number[]): void {
    this.record('setLineDash', args);
  }
  fillText(text: string, x: number, y: number): void {
    this.record('fillText', [text, x, y]);
  }
  measureText(text: string): { width: number } {
    return { width: text.length * 6 };
  }
}

const palette: Palette = {
  bg: '#141413',
  panel: '#1d1d1b',
  ink: '#ececea',
  muted: '#a3a39d',
  bodyText: '#c8c8c2',
  line: '#33332f',
  states: {
    working: '#7fbf9a',
    idle: '#8fb3d9',
    blocked: '#d8b26a',
    exited: '#6f6f69',
    offline: '#55554f',
    gone: '#55554f',
    unknown: '#7a7a73',
  },
  edgeParent: '#60758c',
  edgePeer: '#d8b26a',
  freed: '#d8b26a',
  load: { green: '#6f9e6a', amber: '#d8b26a', red: '#c46a5c' },
};

test('the canvas is transformed and cleared before anything is drawn', async () => {
  const scene = buildScene(await recordedSnapshot());
  const viewport = { width: 1588, height: 1002 };
  const view: View = { fit: fitScene(scene, viewport), zoom: 1.5, pan: { x: 40, y: -20 } };
  const context = new RecordingContext();
  drawScene(context as unknown as CanvasRenderingContext2D, scene, view, {
    width: viewport.width,
    height: viewport.height,
    dpr: 2,
    palette,
    fresh: new Map(),
    now: 0,
  });

  const transform = context.calls[0];
  assert.equal(transform?.name, 'setTransform');
  assert.deepEqual(transform?.args, [2, 0, 0, 2, 0, 0]);
  const clear = context.calls[1];
  assert.equal(clear?.name, 'clearRect');
  assert.deepEqual(clear?.args, [0, 0, viewport.width, viewport.height], 'the clear covers the whole viewport at any pan and zoom');
  const firstGeometry = context.calls.findIndex((call) =>
    ['moveTo', 'lineTo', 'bezierCurveTo', 'arc', 'arcTo', 'fillText'].includes(call.name),
  );
  assert.ok(firstGeometry > 1, 'no node, edge or marker is drawn before the clear');
});

test('a parent arrowhead lands on the transformed end, not the raw scene point', async () => {
  const scene = buildScene(await recordedSnapshot());
  const viewport = { width: 1588, height: 1002 };
  const view: View = { fit: fitScene(scene, viewport), zoom: 1, pan: { x: 37, y: -23 } };
  const context = new RecordingContext();
  drawScene(context as unknown as CanvasRenderingContext2D, scene, view, {
    width: viewport.width,
    height: viewport.height,
    dpr: 1,
    palette,
    fresh: new Map(),
    now: 0,
  });

  const arrowheads: { x: number; y: number }[] = [];
  for (let index = 0; index < context.calls.length; index += 1) {
    const call = context.calls[index];
    if (call?.name === 'moveTo' && context.calls[index + 1]?.name === 'lineTo' && context.calls[index + 2]?.name === 'lineTo') {
      arrowheads.push({ x: call.args[0] as number, y: call.args[1] as number });
    }
  }

  const k = view.fit.scale * view.zoom;
  const expected = scene.edges
    .filter((edge) => edge.kind === 'parent')
    .map((edge) => {
      const end = edge.path[3];
      return { x: view.fit.x + (end.x + view.pan.x) * k, y: view.fit.y + (end.y + view.pan.y) * k };
    });
  assert.equal(arrowheads.length, expected.length, 'one arrowhead per parent edge');
  for (const arrow of arrowheads) {
    assert.ok(
      expected.some((point) => Math.hypot(point.x - arrow.x, point.y - arrow.y) < 0.01),
      `arrowhead at ${arrow.x},${arrow.y} is not on a transformed edge end`,
    );
    assert.ok(arrow.x >= 0 && arrow.x <= viewport.width && arrow.y >= 0 && arrow.y <= viewport.height, 'the arrowhead is inside the canvas');
  }
});

function pulseScene(): Scene {
  const machine = {
    id: 'machine:m',
    label: 'm',
    display: 'm',
    self: true,
    relayState: 'local' as const,
    x: 0,
    y: 0,
    width: 240,
    height: 160,
    agentCount: 2,
  };
  const node = (id: string, name: string, state: 'working' | 'idle', x: number): SceneNode => ({
    id,
    name,
    kind: 'pi',
    machineId: machine.id,
    machineLabel: machine.label,
    state,
    role: 'session',
    depth: 0,
    x,
    y: 70,
    r: NODE_RADIUS,
    labelWidth: 56,
  });
  return {
    width: 240,
    height: 160,
    machines: [{ ...machine, bars: [] }],
    nodes: [node('w', 'working', 'working', 70), node('i', 'idle', 'idle', 170)],
    edges: [],
    links: [],
  };
}

test('a working node pulses, while idle stays still and reduced motion draws a static ring', () => {
  const scene = pulseScene();
  const viewport = { width: 480, height: 320 };
  const view: View = { fit: fitScene(scene, viewport), zoom: 1, pan: { x: 0, y: 0 } };
  const nodeRadius = Math.max(2.5, NODE_RADIUS * view.fit.scale);
  const draw = (now: number, reduceMotion: boolean): RecordingContext => {
    const context = new RecordingContext();
    drawScene(context as unknown as CanvasRenderingContext2D, scene, view, {
      width: viewport.width,
      height: viewport.height,
      dpr: 1,
      palette,
      fresh: new Map(),
      now,
      reduceMotion,
    });
    return context;
  };
  const rings = (context: RecordingContext): number[] =>
    context.calls
      .filter((call) => call.name === 'arc' && (call.args[2] as number) > nodeRadius + 1)
      .map((call) => call.args[2] as number);

  const early = rings(draw(0, false));
  const late = rings(draw(800, false));
  assert.equal(early.length, 2, 'a still marker and a moving ring for the one working node');
  assert.equal(late.length, 2);
  assert.notDeepEqual(early, late, 'the ring moves with time');

  const stillEarly = rings(draw(0, true));
  const stillLate = rings(draw(800, true));
  assert.equal(stillEarly.length, 2, 'reduced motion draws a doubled outline');
  assert.deepEqual(stillEarly, stillLate, 'the reduced-motion marker does not move');
});

test('the count sits on its lane and the bars stay left of it, at a zoom other than 1', () => {
  const width = 240;
  const scene: Scene = {
    width,
    height: 100,
    machines: [
      {
        id: 'machine:m',
        label: 'm',
        display: 'machine one',
        self: true,
        relayState: 'local',
        x: 0,
        y: 0,
        width,
        height: 100,
        agentCount: 105,
        bars: [{ key: 'load5', label: 'load 5 min', value: 9, capacity: 18, ratio: 0.5, percent: 50, tone: 'green', at: '2026-03-01T12:00:00.000Z' }],
      },
    ],
    nodes: [],
    edges: [],
    links: [],
  };
  const context = new RecordingContext();
  const view: View = { fit: { scale: 1.068, x: 0, y: 0 }, zoom: 2, pan: { x: 0, y: 0 } };
  drawScene(context as unknown as CanvasRenderingContext2D, scene, view, {
    width: 600,
    height: 300,
    dpr: 1,
    palette,
    fresh: new Map(),
    now: 0,
  });
  const box = cardBox(view.fit, view.zoom, view.pan, scene.machines[0]!);
  const geometry = headerGeometry(box, scene.machines[0]!, (text, font) => text.length * (font.includes('mono') ? 6.6 : 7), view.fit.scale * view.zoom);
  const drawnCount = context.calls.filter((call) => call.name === 'fillText' && call.args[0] === '105').at(-1);
  const drawnBars = context.calls.filter((call) => call.name === 'fillRect' && (call.args[2] as number) <= 40);
  assert.ok(drawnCount, 'the count is drawn');
  const countRight = (drawnCount.args[1] as number) + '105'.length * 6;
  assert.ok(Math.abs(countRight - (box.left + geometry.layout.countRight)) < 0.001, 'the count ends on the lane the layout gave it, at 2x');
  assert.ok(countRight <= box.left + box.width - HEADER_DOT_RADIUS - 1, 'the count keeps the card right edge and the dot');
  assert.equal(drawnBars.length, 1, 'the machine reports one bar, and the painter draws one');
  const barRight = (drawnBars[0]!.args[0] as number) + (drawnBars[0]!.args[2] as number);
  assert.ok(barRight < (drawnCount.args[1] as number), 'the bars end left of the count at 2x, not past it');
  assert.ok(barRight > box.left, 'the bars stay inside their card at 2x');
});

test('a machine that runs two sessions paints a label at each session group', () => {
  const machine = {
    id: 'machine:birch',
    label: 'birch',
    display: 'birch',
    self: true,
    relayState: 'local' as const,
    x: 20,
    y: 20,
    width: 300,
    height: 200,
    agentCount: 2,
    bars: [],
    sessions: [
      { name: 'default', x: 34, y: 78, width: 120, height: 80, agentCount: 1 },
      { name: 'hosttest', x: 166, y: 78, width: 120, height: 80, agentCount: 1 },
    ],
  };
  const node = (id: string, x: number, session: string): SceneNode => ({
    id,
    name: id,
    kind: 'pi',
    machineId: machine.id,
    machineLabel: machine.label,
    state: 'idle',
    role: 'session',
    depth: 0,
    x,
    y: 130,
    r: NODE_RADIUS,
    labelWidth: 56,
    session,
  });
  const scene: Scene = {
    width: 360,
    height: 280,
    machines: [machine],
    nodes: [node('a', 90, 'default'), node('b', 220, 'hosttest')],
    edges: [],
    links: [],
  };
  const context = new RecordingContext();
  drawScene(context as unknown as CanvasRenderingContext2D, scene, { fit: { scale: 1, x: 0, y: 0 }, zoom: 1, pan: { x: 0, y: 0 } }, {
    width: 360,
    height: 280,
    dpr: 1,
    palette,
    fresh: new Map(),
    now: 0,
  });
  const labels = context.calls.filter((call) => call.name === 'fillText').map((call) => String(call.args[0]));
  assert.ok(labels.includes('default · 1'), 'the group says which herdr session its agents run in');
  assert.ok(labels.includes('hosttest · 1'));
});

function labelledScene(): Scene {
  const machine = {
    id: 'machine:m',
    label: 'm',
    display: 'm',
    self: true,
    relayState: 'local' as const,
    x: 0,
    y: 0,
    width: 320,
    height: 200,
    agentCount: 2,
    bars: [],
  };
  const node = (id: string, name: string, x: number): SceneNode => ({
    id,
    name,
    kind: 'pi',
    machineId: machine.id,
    machineLabel: machine.label,
    state: 'working',
    role: 'session',
    depth: 0,
    x,
    y: 90,
    r: NODE_RADIUS,
    labelWidth: 200,
  });
  return { width: 320, height: 200, machines: [machine], nodes: [node('a', 'alpha-one', 80), node('b', 'beta-two', 240)], edges: [], links: [] };
}

test('a motion frame paints no agent label, except the node under the pointer', () => {
  const scene = labelledScene();
  const view: View = { fit: { scale: 1, x: 0, y: 0 }, zoom: 1, pan: { x: 0, y: 0 } };
  const draw = (options: { labels?: boolean; hoveredId?: string }): RecordingContext => {
    const context = new RecordingContext();
    drawScene(
      context as unknown as CanvasRenderingContext2D,
      scene,
      { ...view, ...(options.hoveredId ? { hoveredId: options.hoveredId } : {}) },
      {
        width: 320,
        height: 200,
        dpr: 1,
        palette,
        fresh: new Map(),
        now: 0,
        ...(options.labels === undefined ? {} : { labels: options.labels }),
      },
    );
    return context;
  };
  const texts = (context: RecordingContext): string[] => context.calls.filter((call) => call.name === 'fillText').map((call) => String(call.args[0]));
  const hot = texts(draw({ labels: false }));
  assert.ok(!hot.includes('alpha-one') && !hot.includes('beta-two'), `a hot frame painted ${JSON.stringify(hot)}`);
  const held = texts(draw({ labels: false, hoveredId: 'a' }));
  assert.ok(held.includes('alpha-one'), 'the held node keeps its label on a hot frame');
  assert.ok(!held.includes('beta-two'), 'only the held node keeps its label on a hot frame');
  const rest = texts(draw({ labels: true }));
  assert.ok(rest.includes('alpha-one') && rest.includes('beta-two'), 'the resting frame paints every label');
});

test('the working ring can move to an overlay, leaving only the still marker on the base canvas', () => {
  const scene = pulseScene();
  const viewport = { width: 480, height: 320 };
  const view: View = { fit: { scale: 1, x: 0, y: 0 }, zoom: 1, pan: { x: 0, y: 0 } };
  const draw = (overlayPulses: boolean): RecordingContext => {
    const context = new RecordingContext();
    drawScene(context as unknown as CanvasRenderingContext2D, scene, view, {
      width: viewport.width,
      height: viewport.height,
      dpr: 1,
      palette,
      fresh: new Map(),
      now: 800,
      ...(overlayPulses ? { overlayPulses: true } : {}),
    });
    return context;
  };
  const nodeRadius = NODE_RADIUS;
  const rings = (context: RecordingContext): number[] =>
    context.calls.filter((call) => call.name === 'arc' && (call.args[2] as number) > nodeRadius + 1).map((call) => call.args[2] as number);
  assert.equal(rings(draw(false)).length, 2, 'the base canvas draws the working ring when no overlay holds it');
  assert.equal(rings(draw(true)).length, 1, 'the base canvas leaves the moving ring to the overlay');
  const overlay = new RecordingContext();
  drawPulses(overlay as unknown as CanvasRenderingContext2D, scene, view, { width: 480, height: 320, dpr: 1, palette, now: 800 });
  const moved = overlay.calls.filter((call) => call.name === 'arc' && (call.args[2] as number) > nodeRadius + 1);
  assert.equal(moved.length, 1, 'the overlay draws one moving ring for the one working node');
});
