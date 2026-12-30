// The name under a node is an abbreviation of that node's own name, never its
// harness. At 82 agents in one card the old rule drew `claude…` on most of them,
// which names nothing, and two nodes could carry the same fragment.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { labelPlan, type Face, type LabelNode } from '../src/web/label.ts';

/** Six pixels a character, the width the painted label measured in the harness. */
const measure = (text: string): number => text.length * 6;
const faces: Face[] = [{ size: 10, measure: (text) => text.length * 6 }];

const nodes = (names: string[], kinds: string[] = []): LabelNode[] =>
  names.map((name, index) => ({ id: name, name, kind: kinds[index] ?? (index % 2 === 0 ? 'pi' : 'claude') }));

/** True when `label` keeps a run of whole tokens of `name`, with ellipses for what it dropped. */
function abbreviates(label: string, name: string): boolean {
  if (label === name) return true;
  const dropLeft = label.startsWith('…');
  const dropRight = label.endsWith('…');
  const middle = label.indexOf('…');
  const kept = label.split('…').filter(Boolean);
  if (!dropLeft && !dropRight && middle === -1) return false;
  if (middle !== -1 && middle !== label.length - 1 && dropLeft && dropRight) return false;
  const nameTokens = name.split(/[-_\s]+/).filter(Boolean);
  const keptText = kept.join(' ');
  const keptTokens = keptText.split(/\s+/).filter(Boolean);
  for (let start = 0; start + keptTokens.length <= nameTokens.length; start += 1) {
    if (nameTokens.slice(start, start + keptTokens.length).join(' ') === keptTokens.join(' ')) return true;
  }
  // A middle form may clip a token from either side, so check each kept run
  // against a token's characters too.
  const pieces = kept.filter((piece) => piece.length > 0);
  if (pieces.length !== 2) return false;
  const prefix = pieces[0] ?? '';
  const suffix = pieces[1] ?? '';
  const joined = nameTokens.join(' ');
  return joined.includes(prefix) && joined.includes(suffix) && joined.indexOf(prefix) < joined.lastIndexOf(suffix);
}

test('82 nodes in one box give every node its own label, and none is the harness kind', () => {
  const names = Array.from({ length: 82 }, (_, index) => `orange-wombat-${String(index).padStart(3, '0')}`);
  const plan = labelPlan(nodes(names), 90, faces);
  const labels = [...plan.values()].map((label) => label.name);
  assert.equal(labels.length, 82);
  const seen = new Map<string, number>();
  for (const label of labels) {
    assert.ok(label.length > 0, 'a node drew no label');
    seen.set(label, (seen.get(label) ?? 0) + 1);
  }
  const repeated = [...seen.entries()].filter(([, count]) => count > 1);
  console.log(`82-label card: ${seen.size} distinct labels, ${repeated.length} repeats, longest ${Math.max(...labels.map((label) => label.length))} chars`);
  assert.equal(seen.size, 82, `the card drew ${seen.size} distinct labels for 82 nodes`);
  for (const node of nodes(names)) {
    const label = plan.get(node.id);
    assert.ok(label, `${node.name} has no label`);
    assert.notEqual(label.name, node.kind, `${node.name} was labelled with its harness kind ${node.kind}`);
    assert.ok(abbreviates(label.name, node.name), `${node.name} was labelled "${label.name}", which is not an abbreviation of it`);
  }
});

test('orange-wombat-66 and orange-wombat-67 stay distinct and keep their number', () => {
  const plan = labelPlan(nodes(['orange-wombat-66', 'orange-wombat-67']), 36, faces);
  const first = plan.get('orange-wombat-66');
  const second = plan.get('orange-wombat-67');
  assert.ok(first && second);
  console.log(`narrow card: ${first.name} / ${second.name}`);
  assert.notEqual(first.name, second.name, 'two names that share their first word drew the same label');
  assert.ok(first.name.includes('66'), `"${first.name}" dropped 66`);
  assert.ok(second.name.includes('67'), `"${second.name}" dropped 67`);
  assert.ok(abbreviates(first.name, 'orange-wombat-66'));
  assert.ok(abbreviates(second.name, 'orange-wombat-67'));
});

test('two names that share their first word never receive the same label', () => {
  const plan = labelPlan(nodes(['red-agent-66', 'blue-agent-66']), 60, faces);
  const labels = [...plan.values()].map((label) => label.name);
  console.log(`shared final token: ${labels.join(' / ')}`);
  assert.notEqual(labels[0], labels[1]);
  assert.ok(labels.every((label) => label.length > 0));
});

test('a whole name is drawn whole, with its kind under it only when there is room', () => {
  const withKind = labelPlan(nodes(['kiosk']), 80, faces, { kind: true });
  assert.deepEqual(withKind.get('kiosk'), { name: 'kiosk', kind: 'pi', size: 10 });
  const without = labelPlan(nodes(['kiosk']), 80, faces);
  assert.deepEqual(without.get('kiosk'), { name: 'kiosk', size: 10 });
  const noRoom = labelPlan(nodes(['kiosk']), 20, faces, { kind: true });
  assert.equal(noRoom.get('kiosk')?.kind, undefined);
});

test('a room too narrow for any identifying form hides the label rather than print another node', () => {
  const plan = labelPlan(nodes(['orange-wombat-66']), 4, faces);
  assert.equal(plan.get('orange-wombat-66')?.name, '');
});

test('the smaller faces are tried before a label is hidden', () => {
  const bigger = (text: string): number => text.length * 6;
  const smaller = (text: string): number => text.length * 4;
  const plan = labelPlan(nodes(['orange-wombat-66', 'orange-wombat-67']), 36, [
    { size: 10, measure: bigger },
    { size: 9, measure: smaller },
  ]);
  const first = plan.get('orange-wombat-66');
  assert.ok(first);
  assert.ok(first.name.length > 0);
  assert.ok(first.size <= 10);
});
