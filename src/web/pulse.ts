// The working-ring overlay: a transparent canvas over the stage that clears and
// draws only the expanding rings. A busy fleet can then pulse without forcing a
// full labelled redraw of every card, node and edge.

import type { Palette, View } from './draw.ts';
import { NODE_RADIUS, type Scene } from './scene.ts';

export interface PulseOptions {
  width: number;
  height: number;
  dpr: number;
  palette: Palette;
  now: number;
}

/** Draws one expanding ring per working, non-stale node, and nothing else. */
export function drawPulses(ctx: CanvasRenderingContext2D, scene: Scene, view: View, options: PulseOptions): void {
  const k = view.fit.scale * view.zoom;
  ctx.setTransform(options.dpr, 0, 0, options.dpr, 0, 0);
  ctx.clearRect(0, 0, options.width, options.height);
  const phase = (options.now % 1600) / 1600;
  for (const node of scene.nodes) {
    if (node.state !== 'working' || node.stale) continue;
    const x = view.fit.x + (node.x + view.pan.x) * k;
    const y = view.fit.y + (node.y + view.pan.y) * k;
    const radius = Math.max(2.5, node.r * k);
    ctx.beginPath();
    ctx.arc(x, y, radius + 3 + phase * 12, 0, Math.PI * 2);
    ctx.strokeStyle = options.palette.states.working;
    ctx.globalAlpha = 0.65 * (1 - phase);
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
}
