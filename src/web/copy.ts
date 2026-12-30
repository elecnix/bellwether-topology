// What a click on a node copies, and how it reaches the clipboard. The value is
// the record id the Bellwether tools take, never a pane or a session id. A freed
// node or a provisional node holds a peer address, and the toast names which
// kind of handle sits on the clipboard.
//
// The page lives on a LAN address over plain HTTP, which is not a secure
// context, so `navigator.clipboard` cannot be the only path: the textarea and
// `execCommand('copy')` route runs inside the click when it is absent.

import type { Agent } from '../topology/types.ts';

/** The same slop the page uses to tell a tap from a pan. */
export const CLICK_SLOP = 4;

export interface CopyChoice {
  /** The value that goes on the clipboard. */
  text: string;
  /** What the toast calls it. */
  noun: 'agent id' | 'peer address';
}

/** The id a click copies: a child id for a session or a child, an address for a peer. */
export function copyTarget(agent: Agent): CopyChoice {
  if (agent.role === 'freed' || agent.provisional === true) return { text: agent.id, noun: 'peer address' };
  return { text: agent.id, noun: 'agent id' };
}

/** True when a press and its release name the same spot, within the click slop. */
export function isClick(from: { x: number; y: number }, to: { x: number; y: number }, slop = CLICK_SLOP): boolean {
  return Math.hypot(to.x - from.x, to.y - from.y) <= slop;
}

/** The two paths a click may take to the clipboard. */
export interface CopyEnvironment {
  clipboard?: { writeText(text: string): Promise<unknown> };
  /** The DOM selection route, used when the page is not a secure context. */
  fallback: () => boolean;
}

/**
 * Copies `text`, choosing the path synchronously inside the click. A rejected
 * `writeText` is a failed copy, never a silent fallback: the browser already
 * refused, and the toast must say so.
 */
export async function copyText(text: string, environment: CopyEnvironment): Promise<boolean> {
  if (environment.clipboard && typeof environment.clipboard.writeText === 'function') {
    try {
      await environment.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }
  try {
    return environment.fallback();
  } catch {
    return false;
  }
}

/**
 * The LAN page's clipboard route: a textarea the page selects itself, then the
 * deprecated `copy` command, which works inside a user interaction such as the
 * click that asked for it. Returns what the command reported.
 */
export function legacyCopy(document: Document, text: string): boolean {
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  Object.assign(area.style, {
    position: 'fixed',
    top: '0',
    left: '-9999px',
    width: '1px',
    height: '1px',
    opacity: '0',
  });
  document.body.append(area);
  area.focus();
  area.select();
  area.setSelectionRange(0, area.value.length);
  let copied = false;
  try {
    copied = document.execCommand('copy');
  } catch {
    copied = false;
  }
  area.remove();
  return copied;
}
