// The page's frame policy, as pure functions: which loop a frame hands the page
// to, and whether the steady drift has moved a node far enough to be worth a
// repaint. Keeping the policy here lets a test hold it to the promise the kiosk
// depends on: the page never stops ticking, and it repaints on the drift itself
// rather than waiting for some unrelated update to dirty the canvas.

export type Cadence = 'frame' | 'steady' | 'still';

/**
 * What the page does after a paint. A running settle keeps the animation frame,
 * a steady page keeps its timer, and only a reduced-motion client past its
 * settle holds still.
 */
export function cadenceFor(state: { hot: boolean; reducedMotion: boolean }): Cadence {
  if (state.hot) return 'frame';
  return state.reducedMotion ? 'still' : 'steady';
}

export interface Place {
  id: string;
  x: number;
  y: number;
}

/** The furthest a node that both pictures hold has moved since the last paint. */
export function driftSince(nodes: readonly Place[], painted: ReadonlyMap<string, { x: number; y: number }>): number {
  let furthest = 0;
  for (const node of nodes) {
    const was = painted.get(node.id);
    if (!was) continue;
    furthest = Math.max(furthest, Math.hypot(node.x - was.x, node.y - was.y));
  }
  return furthest;
}

/** The places a paint drew, for the next drift measurement. */
export function paintedPlaces(nodes: readonly Place[]): Map<string, { x: number; y: number }> {
  return new Map(nodes.map((node) => [node.id, { x: node.x, y: node.y }]));
}
