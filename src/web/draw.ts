// Paints a scene on a canvas. The geometry comes from scene.ts, which the
// tests cover; this file only decides colours, line styles and text sizes.

import type { AgentState } from '../topology/types.ts';
import { cardBox, headerFont, headerGeometry, HEADER_COUNT_SIZE, HEADER_NAME_SIZE, type Measure } from './header.ts';
import { labelPlan, truncate, type Face, type LabelNode, type PlannedLabel } from './label.ts';
import { SESSION_HEADER, type Fit, type Point, type Scene, type SceneNode } from './scene.ts';

export interface Palette {
  bg: string;
  panel: string;
  ink: string;
  muted: string;
  bodyText: string;
  line: string;
  states: Record<AgentState, string>;
  edgeParent: string;
  edgePeer: string;
  freed: string;
  /** The three tones a machine's metric bars use. */
  load: { green: string; amber: string; red: string };
}

export interface View {
  fit: Fit;
  zoom: number;
  pan: Point;
  selectedId?: string;
  hoveredId?: string;
}

export interface DrawOptions {
  width: number;
  height: number;
  dpr: number;
  palette: Palette;
  /** Agent ids that changed within the last moment, and when their halo ends. */
  fresh: Map<string, number>;
  now: number;
  /** Prefer a static doubled ring to motion for a working node. */
  reduceMotion?: boolean;
  /** Leave agent labels off, as a motion frame does; the node under the pointer keeps its own. */
  labels?: boolean;
  /** Leave the expanding working ring to the overlay canvas, keeping only the still marker here. */
  overlayPulses?: boolean;
}

function roundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, radius: number): void {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + width, y, x + width, y + height, r);
  ctx.arcTo(x + width, y + height, x, y + height, r);
  ctx.arcTo(x, y + height, x, y, r);
  ctx.arcTo(x, y, x + width, y, r);
  ctx.closePath();
}

function arrowHead(ctx: CanvasRenderingContext2D, path: [Point, Point, Point, Point], palette: Palette): void {
  const [, , second, end] = path;
  const from = second;
  const angle = Math.atan2(end.y - from.y, end.x - from.x);
  const size = 6;
  ctx.beginPath();
  ctx.moveTo(end.x, end.y);
  ctx.lineTo(end.x - Math.cos(angle - 0.4) * size, end.y - Math.sin(angle - 0.4) * size);
  ctx.lineTo(end.x - Math.cos(angle + 0.4) * size, end.y - Math.sin(angle + 0.4) * size);
  ctx.closePath();
  ctx.fillStyle = palette.edgeParent;
  ctx.fill();
}

export function drawScene(ctx: CanvasRenderingContext2D, scene: Scene, view: View, options: DrawOptions): void {
  const { palette, dpr } = options;
  const k = view.fit.scale * view.zoom;
  const sx = (x: number): number => view.fit.x + (x + view.pan.x) * k;
  const sy = (y: number): number => view.fit.y + (y + view.pan.y) * k;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, options.width, options.height);
  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, options.width, options.height);

  // Machine boxes first, so their fill sits under every edge and node.
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  // The header is a strip of fixed screen size pinned to the card's top-right
  // corner. It reads its whole geometry from headerGeometry, so the count, the
  // dot and the bars all sit where one function put them, at every zoom.
  const measure: Measure = (text, font) => {
    ctx.font = font;
    return ctx.measureText(text).width;
  };
  for (const machine of scene.machines) {
    const box = cardBox(view.fit, view.zoom, view.pan, machine);
    const x = box.left;
    const y = box.top;
    roundedRect(ctx, x, y, box.width, box.height, 10);
    ctx.fillStyle = palette.panel;
    ctx.globalAlpha = 0.72;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = machine.self ? palette.muted : palette.line;
    ctx.lineWidth = machine.self ? 1.4 : 1;
    ctx.stroke();

    // The herdr sessions this machine runs. A pane belongs to the server that
    // listed it, so each session gets a labelled outline and a reader can tell
    // a pane in `default` from one in `hosttest`.
    for (const session of machine.sessions ?? []) {
      const left = sx(session.x);
      const top = sy(session.y);
      const width = session.width * k;
      const height = session.height * k;
      roundedRect(ctx, left, top, width, height, 7);
      ctx.setLineDash([2, 4]);
      ctx.strokeStyle = palette.line;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.font = `400 ${Math.max(7, Math.min(11, 9 * k))}px "JetBrains Mono", ui-monospace, monospace`;
      ctx.fillStyle = palette.muted;
      const label = truncate((text) => ctx.measureText(text).width, `${session.name} · ${session.agentCount}`, Math.max(0, width - 12 * k));
      if (label) ctx.fillText(label, left + 6 * k, top + (SESSION_HEADER * k) / 2);
    }

    const header = headerGeometry(box, machine, measure, k);
    ctx.fillStyle = palette.ink;
    ctx.font = headerFont(HEADER_NAME_SIZE);
    // The name takes what the lane left it and truncates there, so it can touch
    // neither the bars nor the count however long a hostname is. A card too
    // narrow for a letter and an ellipsis keeps its count and dot instead.
    const label = truncate((text) => ctx.measureText(text).width, machine.display, header.name.width);
    if (label) ctx.fillText(label, header.name.x, header.middle);
    ctx.fillStyle = palette.muted;
    ctx.font = headerFont(HEADER_COUNT_SIZE, true);
    // Right-aligned on the lane's own edge, so a face wider than the layout
    // assumed still leaves the dot its room.
    ctx.fillText(header.count.text, header.count.x, header.middle);

    // The relay dot: green when the daemon hears that machine, amber while it
    // reconnects, grey when the file source has no live link to say, and grey
    // for a machine whose feed stopped, whatever its last word was.
    const relay = machine.self
      ? palette.states.working
      : machine.stale
        ? palette.states.unknown
        : machine.relayState === 'connected'
          ? palette.states.working
          : machine.relayState === 'reconnecting' || machine.relayState === 'connecting'
            ? palette.states.blocked
            : palette.states.unknown;
    ctx.beginPath();
    ctx.arc(header.dot.cx, header.dot.cy, header.dot.r, 0, Math.PI * 2);
    ctx.fillStyle = relay;
    ctx.fill();

    // The machine's own reading: one hairline per sample, right-aligned in the
    // slot the layout reserved. A reading past its age is drawn dim, never as
    // current, and its tooltip gives the age.
    if (header.bars.length > 0) {
      ctx.globalAlpha = machine.metricsStale ? 0.45 : 0.9;
      for (const bar of header.bars) {
        ctx.fillStyle = palette.load[bar.tone];
        ctx.fillRect(bar.x, bar.y, Math.max(1, bar.width), Math.max(1, bar.height));
      }
      ctx.globalAlpha = 1;
    }
  }

  // Machine links under the agent edges. A relay the daemon holds open and a
  // machine that pushes here are standing relationships, so the page reads
  // them even when no agent edge crosses between the two boxes.
  ctx.textAlign = 'center';
  for (const link of scene.links) {
    const path = link.path.map((point) => ({ x: sx(point.x), y: sy(point.y) })) as [Point, Point, Point, Point];
    const [start, first, second, end] = path;
    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    ctx.bezierCurveTo(first.x, first.y, second.x, second.y, end.x, end.y);
    ctx.setLineDash([3, 5]);
    ctx.strokeStyle = palette.muted;
    ctx.globalAlpha = 0.75;
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
    const middle = {
      x: (start.x + 3 * first.x + 3 * second.x + end.x) / 8,
      y: (start.y + 3 * first.y + 3 * second.y + end.y) / 8,
    };
    ctx.font = '300 9px "JetBrains Mono", ui-monospace, monospace';
    ctx.fillStyle = palette.muted;
    ctx.fillText(link.kind === 'push' ? 'push' : 'relay', middle.x, middle.y - 4);
  }
  ctx.textAlign = 'left';

  const nodeById = new Map(scene.nodes.map((node) => [node.id, node]));

  // Parent edges under peer edges: a liberation is meant to stand out.
  for (const edge of scene.edges) {
    if (edge.kind !== 'parent') continue;
    // Every point, including the arrowhead, goes through the same transform as
    // the nodes. A raw scene point would paint a marker that ignores pan/zoom.
    const path = edge.path.map((point) => ({ x: sx(point.x), y: sy(point.y) })) as [Point, Point, Point, Point];
    const [start, first, second, end] = path;
    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    ctx.bezierCurveTo(first.x, first.y, second.x, second.y, end.x, end.y);
    ctx.strokeStyle = palette.edgeParent;
    ctx.globalAlpha = 0.8;
    ctx.lineWidth = 1.2;
    ctx.setLineDash([]);
    ctx.stroke();
    ctx.globalAlpha = 1;
    arrowHead(ctx, path, palette);
  }

  for (const edge of scene.edges) {
    if (edge.kind !== 'peer') continue;
    const [start, first, second, end] = edge.path;
    ctx.beginPath();
    ctx.moveTo(sx(start.x), sy(start.y));
    ctx.bezierCurveTo(sx(first.x), sy(first.y), sx(second.x), sy(second.y), sx(end.x), sy(end.y));
    ctx.strokeStyle = palette.edgePeer;
    // Thinner than a parent edge and short-dashed, so the dotted gold reads as
    // a peer link at a glance rather than as a second kind of hierarchy.
    ctx.lineWidth = 1;
    ctx.setLineDash([5, 4]);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Nodes, then their labels, so a label never sits under another circle.
  for (const node of scene.nodes) {
    drawNode(ctx, node, palette, k, sx(node.x), sy(node.y), options.now, options.fresh, node.id === view.selectedId, node.id === view.hoveredId, options.reduceMotion ?? false, options.overlayPulses ?? false);
  }

  const selected = view.selectedId ? nodeById.get(view.selectedId) : undefined;
  drawLabels(ctx, scene, palette, k, sx, sy, options, selected?.id ?? view.hoveredId);
}

function drawNode(
  ctx: CanvasRenderingContext2D,
  node: SceneNode,
  palette: Palette,
  k: number,
  x: number,
  y: number,
  now: number,
  fresh: Map<string, number>,
  selected: boolean,
  hovered: boolean,
  reduceMotion: boolean,
  overlayPulses: boolean,
): void {
  const radius = Math.max(2.5, node.r * k);
  const colour = palette.states[node.state];

  if (node.role === 'freed') {
    ctx.beginPath();
    ctx.arc(x, y, radius + Math.max(2, 3 * k), 0, Math.PI * 2);
    ctx.setLineDash([2.5, 2.5]);
    ctx.strokeStyle = palette.freed;
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.setLineDash([]);
  }

  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  if (node.state === 'exited') {
    ctx.fillStyle = palette.bg;
    ctx.fill();
    ctx.strokeStyle = colour;
    ctx.lineWidth = 1.4;
    ctx.stroke();
  } else if (node.stale) {
    // History, not a live agent: a hollow ring at the last state it reported,
    // drawn faint enough that nobody reads it as something running now.
    ctx.fillStyle = palette.bg;
    ctx.globalAlpha = 0.55;
    ctx.fill();
    ctx.strokeStyle = colour;
    ctx.lineWidth = 1.1;
    ctx.setLineDash([2, 2]);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
  } else {
    ctx.fillStyle = colour;
    ctx.globalAlpha = node.state === 'unknown' ? 0.68 : 1;
    ctx.fill();
    ctx.globalAlpha = 1;
  }

  const until = fresh.get(node.id);
  if (until !== undefined && until > now) {
    const share = Math.min(1, (until - now) / 2000);
    ctx.beginPath();
    ctx.arc(x, y, radius + 4 + (1 - share) * 6, 0, Math.PI * 2);
    ctx.strokeStyle = palette.ink;
    ctx.globalAlpha = share * 0.8;
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  // Motion carries "working" so a deuteranope does not have to decode a hue.
  // It is one ring per working node, not a layout pass; an idle fleet does not
  // request another frame.
  if (node.state === 'working' && !node.stale) {
    ctx.strokeStyle = colour;
    if (reduceMotion) {
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(x, y, radius + 4, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(x, y, radius + 8, 0, Math.PI * 2);
      ctx.stroke();
    } else {
      // A still marker so a screenshot and a glance always read "working".
      // The expanding ring lives on the overlay when there is one, so a busy
      // fleet does not force a full labelled redraw per pulse frame.
      ctx.globalAlpha = 0.5;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(x, y, radius + 3, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 1;
      if (!overlayPulses) {
        const phase = (now % 1600) / 1600;
        ctx.globalAlpha = 0.65 * (1 - phase);
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(x, y, radius + 3 + phase * 12, 0, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
    }
  }

  if (selected || hovered) {
    ctx.beginPath();
    ctx.arc(x, y, radius + 3.5, 0, Math.PI * 2);
    ctx.strokeStyle = selected ? palette.ink : palette.muted;
    ctx.lineWidth = 1.4;
    ctx.stroke();
  }
}

function drawLabels(
  ctx: CanvasRenderingContext2D,
  scene: Scene,
  palette: Palette,
  k: number,
  sx: (x: number) => number,
  sy: (y: number) => number,
  options: DrawOptions,
  forced: string | undefined,
): void {
  if (options.labels === false && forced === undefined) return;
  const nameFont = (size: number): string => `200 ${size}px "Gill Sans Nova", "Gill Sans MT", "Gill Sans", sans-serif`;
  const kindFont = '200 8px "JetBrains Mono", ui-monospace, monospace';
  const widthAt = (size: number, text: string, line: 'name' | 'kind'): number => {
    ctx.font = line === 'kind' ? kindFont : nameFont(size);
    return ctx.measureText(text).width;
  };
  const base = k < 0.8 ? 9 : 10;
  const sizes = [base, 9, 8].filter((size, index, all) => all.indexOf(size) === index);
  const faces: Face[] = sizes.map((size) => ({ size, measure: (text, line) => widthAt(size, text, line) }));
  const room = (node: LabelNode): number => Math.max(0, (node as SceneNode).labelWidth * k);
  const plan = new Map<string, PlannedLabel>();
  if (options.labels === false) {
    const only = scene.nodes.filter((node) => node.id === forced);
    for (const [id, label] of labelPlan(only, room, faces, { kind: false })) plan.set(id, label);
  } else {
    const byMachine = new Map<string, SceneNode[]>();
    for (const node of scene.nodes) {
      const list = byMachine.get(node.machineId) ?? [];
      list.push(node);
      byMachine.set(node.machineId, list);
    }
    for (const list of byMachine.values()) {
      for (const [id, label] of labelPlan(list, room, faces, { kind: k >= 0.8 })) plan.set(id, label);
    }
  }

  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (const node of scene.nodes) {
    const visible = k >= 0.55 || node.id === forced;
    if (!visible) continue;
    if (options.labels === false && node.id !== forced) continue;
    const label = plan.get(node.id);
    if (!label || !label.name) continue;
    const x = sx(node.x);
    const y = sy(node.y) + Math.max(2.5, node.r * k) + 3;
    ctx.font = nameFont(label.size);
    ctx.fillStyle = node.id === forced ? palette.ink : palette.bodyText;
    ctx.fillText(label.name, x, y);
    if (label.kind) {
      ctx.font = kindFont;
      ctx.fillStyle = palette.muted;
      ctx.fillText(label.kind, x, y + 11);
    }
  }
}

/** The palette comes from the page's CSS tokens, so one theme switch repaints both. */
export function readPalette(): Palette {
  const style = getComputedStyle(document.documentElement);
  const token = (name: string): string => style.getPropertyValue(name).trim();
  return {
    bg: token('--bg'),
    panel: token('--panel'),
    ink: token('--ink'),
    muted: token('--muted'),
    bodyText: token('--body-text'),
    line: token('--line'),
    states: {
      working: token('--state-working'),
      idle: token('--state-idle'),
      blocked: token('--state-blocked'),
      exited: token('--state-exited'),
      offline: token('--state-offline'),
      gone: token('--state-gone'),
      unknown: token('--state-unknown'),
    },
    edgeParent: token('--edge-parent'),
    edgePeer: token('--edge-peer'),
    freed: token('--warn'),
    load: { green: token('--load-green'), amber: token('--load-amber'), red: token('--load-red') },
  };
}
