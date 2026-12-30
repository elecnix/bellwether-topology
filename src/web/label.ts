// The name under a node is an identifying abbreviation of that node's own name,
// never its harness. A whole name is drawn whole; a name that will not fit is
// shortened by dropping whole tokens from its front, and then by keeping a
// prefix and a suffix around one ellipsis, growing them until the label names
// this node and no other in its card.
//
// Two names that share their first word cannot receive the same label: the run
// of tokens the planner keeps contains the first difference, and the middle
// form grows from both ends until that difference sits inside the kept
// characters. A label that drops a side carries an ellipsis on that side, so a
// reader can tell `…wombat 66` from the whole name.

/** How wide a run of text measures in the face it is drawn in. */
export type LabelFace = (text: string, line: 'name' | 'kind') => number;

/** Below this many pixels a label names nothing, so it is not drawn at all. */
export const MIN_LABEL_ROOM = 18;

export interface LabelNode {
  id: string;
  name: string;
  kind: string;
  role?: string;
}

/** One painted face the planner may draw in, largest first. */
export interface Face {
  size: number;
  measure: LabelFace;
}

/** One node's label, and the face size it was fitted in. */
export interface PlannedLabel {
  name: string;
  kind?: string;
  size: number;
}

/** The room a label may use: one number for the card, or one per node. */
export type LabelRoom = number | ((node: LabelNode) => number);

/** `text`, cut to `room` pixels with an ellipsis, or nothing when even that will not fit. */
export function truncate(face: (text: string) => number, text: string, room: number): string {
  if (face(text) <= room) return text;
  let cut = text;
  while (cut.length > 1 && face(`${cut}…`) > room) cut = cut.slice(0, -1);
  const one = `${cut}…`;
  return face(one) <= room ? one : '';
}

function tokensOf(name: string): string[] {
  return name.split(/[-_\s]+/).filter(Boolean);
}

interface Run {
  /** The run as a reader sees it between the dropped sides. */
  text: string;
  /** True when the run is not the whole name, so a leading ellipsis is needed. */
  droppedLeft: boolean;
  /** True when the final token alone distinguishes this name from the others. */
  finalUnique: boolean;
}

/**
 * The shortest suffix run of whole tokens that no other name in the card shares.
 * The final token is what usually makes two similar names differ, and it is
 * always kept.
 */
function runFor(tokens: string[], others: string[][]): Run {
  const finalToken = tokens[tokens.length - 1] ?? '';
  const finalUnique = others.every((other) => (other[other.length - 1] ?? '') !== finalToken);
  if (tokens.length === 1) {
    return { text: finalToken, droppedLeft: false, finalUnique };
  }
  for (let length = 2; length <= tokens.length; length += 1) {
    const suffix = tokens.slice(-length);
    const text = suffix.join(' ');
    const shared = others.some((other) => other.length >= length && other.slice(-length).join(' ') === text);
    if (!shared) return { text, droppedLeft: length < tokens.length, finalUnique };
  }
  return { text: tokens.join(' '), droppedLeft: false, finalUnique };
}

/**
 * One candidate label for `node` in `room`, or empty when nothing identifies it
 * there. `used` holds the primary labels already assigned in this card.
 */
function fit(
  node: LabelNode,
  tokens: string[],
  others: string[][],
  room: number,
  used: Set<string>,
  face: LabelFace,
  duplicate: boolean,
): string {
  if (room < MIN_LABEL_ROOM) return '';
  const acceptable = (candidate: string): boolean =>
    candidate.length > 0 &&
    face(candidate, 'name') <= room &&
    (duplicate || !used.has(candidate)) &&
    !(candidate !== node.name && candidate === node.kind);
  if (acceptable(node.name)) return node.name;
  const run = runFor(tokens, others);
  if (run.droppedLeft) {
    const dropped = `…${run.text}`;
    if (acceptable(dropped)) return dropped;
  }
  const runLength = run.text.length;
  const lastToken = tokens[tokens.length - 1] ?? '';
  const minimumSuffix = run.finalUnique ? lastToken.length : 1;
  for (let total = 1 + minimumSuffix; total < runLength; total += 1) {
    for (let prefix = 1; prefix <= total - minimumSuffix; prefix += 1) {
      const suffix = total - prefix;
      if (suffix < minimumSuffix) continue;
      const candidate = `${run.text.slice(0, prefix)}…${run.text.slice(runLength - suffix)}`;
      if (candidate !== node.name && acceptable(candidate)) return candidate;
    }
  }
  return '';
}

/**
 * The label each node draws, assigned in agent-id order so neither input order
 * nor a new agent elsewhere can change an existing label by accident. A card's
 * labels are unique among themselves; the same name on two records is the one
 * case the page cannot separate, and their ids still differ.
 */
export function labelPlan(
  nodes: LabelNode[],
  room: LabelRoom,
  faces: Face[],
  options: { kind?: boolean } = {},
): Map<string, PlannedLabel> {
  const ordered = [...nodes].sort((a, b) => a.id.localeCompare(b.id));
  const tokens = new Map(ordered.map((node) => [node.id, tokensOf(node.name)]));
  const used = new Set<string>();
  const plan = new Map<string, PlannedLabel>();
  for (const node of ordered) {
    const available = typeof room === 'function' ? room(node) : room;
    const own = tokens.get(node.id) ?? [];
    const others = ordered.filter((other) => other.id !== node.id).map((other) => tokens.get(other.id) ?? []);
    const duplicate = others.some((other) => other.join(' ') === own.join(' '));
    let planned: PlannedLabel | undefined;
    for (const face of faces) {
      const name = fit(node, own, others, available, used, face.measure, duplicate);
      if (name.length > 0) {
        planned = { name, size: face.size };
        if (name === node.name && options.kind === true) {
          const kindText = `${node.kind}${node.role === 'freed' ? ' · peer' : ''}`;
          if (node.kind !== node.name && face.measure(kindText, 'kind') <= available) planned.kind = kindText;
        }
        break;
      }
    }
    if (planned) {
      used.add(planned.name);
      plan.set(node.id, planned);
    } else {
      plan.set(node.id, { name: '', size: faces[faces.length - 1]?.size ?? 10 });
    }
  }
  return plan;
}
