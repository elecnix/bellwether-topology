// What a click on a node copies: the record id the Bellwether tools take, and
// never a pane or a session id. A freed node or a provisional node holds a peer
// address instead, and the toast says which kind of handle is on the clipboard.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CLICK_SLOP, copyTarget, copyText, isClick, legacyCopy } from '../src/web/copy.ts';
import type { Agent } from '../src/topology/types.ts';

function agent(overrides: Partial<Agent> = {}): Agent {
  return {
    id: 'd7b1e84e0a666655',
    name: 'rusty-hawk-93',
    kind: 'pi',
    harness: 'pi',
    machine: 'machine:atlas',
    machineLabel: 'atlas',
    state: 'working',
    role: 'child',
    depth: 1,
    ...overrides,
  };
}

test('a click copies the record id and names it an agent id', () => {
  assert.deepEqual(copyTarget(agent()), { text: 'd7b1e84e0a666655', noun: 'agent id' });
  assert.deepEqual(copyTarget(agent({ role: 'session' })), { text: 'd7b1e84e0a666655', noun: 'agent id' });
});

test('a freed node or a provisional node copies a peer address, and says so', () => {
  assert.deepEqual(copyTarget(agent({ role: 'freed', id: 'lib-throwaway' })), { text: 'lib-throwaway', noun: 'peer address' });
  assert.deepEqual(copyTarget(agent({ provisional: true, id: 'peer-book-entry' })), { text: 'peer-book-entry', noun: 'peer address' });
});

test('a press and release within four pixels is a click, and a five-pixel move is not', () => {
  assert.equal(CLICK_SLOP, 4);
  assert.equal(isClick({ x: 100, y: 100 }, { x: 104, y: 100 }), true);
  assert.equal(isClick({ x: 100, y: 100 }, { x: 100, y: 96 }), true);
  assert.equal(isClick({ x: 100, y: 100 }, { x: 103, y: 104 }), false, 'a five-pixel move is a drag');
  assert.equal(isClick({ x: 100, y: 100 }, { x: 105, y: 100 }), false);
});

test('the clipboard path prefers writeText and falls back to the textarea command', async () => {
  let written: string | undefined;
  const supported = await copyText('abc', {
    clipboard: { writeText: async (text: string) => void (written = text) },
    fallback: () => false,
  });
  assert.equal(supported, true);
  assert.equal(written, 'abc');

  const rejected = await copyText('abc', {
    clipboard: { writeText: async () => Promise.reject(new Error('not allowed')) },
    fallback: () => true,
  });
  assert.equal(rejected, false, 'a rejected writeText is a failed copy, not a silent fallback');

  let fallbackText: string | undefined;
  const copied = await copyText('def', {
    fallback: () => {
      fallbackText = 'def';
      return true;
    },
  });
  assert.equal(copied, true);
  assert.equal(fallbackText, 'def');

  const refused = await copyText('ghi', { fallback: () => false });
  assert.equal(refused, false);

  const threw = await copyText('jkl', {
    fallback: () => {
      throw new Error('the document refused the command');
    },
  });
  assert.equal(threw, false, 'a throwing textarea path is a failed copy');
});

test('the textarea path selects the id, runs copy, and removes the field', () => {
  const events: string[] = [];
  const area = {
    value: '',
    style: {} as Record<string, string>,
    setAttribute: () => undefined,
    select: () => events.push('select'),
    setSelectionRange: () => events.push('range'),
    remove: () => events.push('remove'),
    focus: () => events.push('focus'),
  };
  const body = { append: () => events.push('append') };
  const document = {
    createElement: () => area,
    body,
    execCommand: (command: string) => {
      events.push(command);
      return true;
    },
  } as unknown as Document;
  assert.equal(legacyCopy(document, 'd7b1e84e0a666655'), true);
  assert.equal(area.value, 'd7b1e84e0a666655');
  assert.deepEqual(events, ['append', 'focus', 'select', 'range', 'copy', 'remove']);
});
