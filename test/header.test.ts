import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  headerAt,
  cardBox,
  headerGeometry,
  headerLayout,
  HEADER_BAND_HALF,
  HEADER_BARS_MIN,
  HEADER_BARS_WIDTH,
  HEADER_DOT_FROM_RIGHT,
  HEADER_DOT_RADIUS,
  HEADER_LABEL_LEFT,
  HEADER_MIN_LABEL,
  HEADER_TEXT_MIDDLE,
  type Measure,
} from '../src/web/header.ts';
import type { Fit, SceneBar, SceneMachine } from '../src/web/scene.ts';

/** A face that measures a name wider than a digit, so the tests do not need a canvas. */
const measure: Measure = (text, font) => text.length * (font.includes('mono') ? 6.6 : 7);

function bar(key: SceneBar['key'], ratio: number): SceneBar {
  return { key, label: key, value: ratio * 100, capacity: 100, ratio, percent: ratio * 100, tone: ratio > 0.85 ? 'red' : ratio >= 0.6 ? 'amber' : 'green', at: '2026-03-01T12:00:00.000Z' };
}

function machine(overrides: Partial<SceneMachine> = {}): SceneMachine {
  return {
    id: 'machine:m',
    label: 'm',
    display: 'machine one',
    self: true,
    relayState: 'local',
    x: 40,
    y: 60,
    width: 240,
    height: 160,
    agentCount: 7,
    bars: [bar('load1', 0.2), bar('load5', 0.9), bar('load15', 1.4)],
    ...overrides,
  };
}

test('the header keeps the count whole and the relay dot clear of it', () => {
  for (const width of [240, 132]) {
    for (const countWidth of [8, 18, 30]) {
      const layout = headerLayout(width, countWidth);
      assert.ok(layout.countX + countWidth <= layout.dotCx - HEADER_DOT_RADIUS, `at ${width}px with a ${countWidth}px count, the numbers run into the dot`);
      assert.ok(layout.countX - layout.labelWidth >= HEADER_LABEL_LEFT, `at ${width}px, the name starts before the card`);
      assert.ok(layout.labelWidth >= HEADER_MIN_LABEL, `at ${width}px, the name keeps a readable width`);
      assert.ok(layout.dotCx <= width - HEADER_DOT_FROM_RIGHT + 0.001, 'the dot keeps the card right margin');
    }
  }
  assert.ok(headerLayout(240, 30).labelWidth < headerLayout(240, 8).labelWidth, 'a wider count costs the name width');
});

test('the bars keep their slot at the narrowest card, and drop out when it would crowd the name', () => {
  assert.equal(headerLayout(240, 18, HEADER_BARS_WIDTH).barsWidth, HEADER_BARS_WIDTH);
  assert.equal(headerLayout(132, 18, HEADER_BARS_WIDTH).barsWidth, HEADER_BARS_WIDTH, 'a two-digit count leaves the full slot at the minimum width');
  assert.equal(headerLayout(132, 30, HEADER_BARS_WIDTH).barsWidth, HEADER_BARS_MIN, 'a three-digit count narrows the slot to its floor');
  assert.equal(headerLayout(132, 40, HEADER_BARS_WIDTH).barsWidth, 0, 'below the floor the bars go, so the name keeps its room');
});

test('the name, the count, the dot and the bars stay in their order inside one card', () => {
  const card = { left: 100, top: 50, width: 240, height: 160 };
  const geometry = headerGeometry(card, machine(), measure);
  assert.equal(geometry.middle, 50 + HEADER_TEXT_MIDDLE);
  assert.ok(geometry.name.x >= card.left + HEADER_LABEL_LEFT - 0.001);
  assert.ok(geometry.name.x + geometry.name.width <= geometry.bars[0]!.x - 1, 'the name truncates before the bars');
  assert.ok(geometry.bars.every((entry) => entry.x + entry.width <= geometry.count.x - 1), 'the bars end before the count');
  assert.ok(geometry.count.x + geometry.count.width <= geometry.dot.cx - geometry.dot.r - 1, 'the count leaves the dot its room');
  assert.ok(geometry.dot.cx <= card.left + card.width - HEADER_DOT_FROM_RIGHT + 0.001);
  assert.ok(geometry.bars.every((entry) => entry.x >= card.left), 'no bar starts left of the card');
});

test('every header offset from the card right edge holds still at every zoom', () => {
  const one = machine();
  const offsets: { count: number; bars: number; dot: number; name: number }[] = [];
  for (const scale of [1.068, 1]) {
    for (const zoom of [0.5, 1, 2, 4, 6]) {
      const fit: Fit = { scale, x: 13.5, y: 7.25 };
      const box = cardBox(fit, zoom, { x: 3, y: -2 }, one);
      const geometry = headerGeometry(box, one, measure, fit.scale * zoom);
      offsets.push({
        count: box.left + box.width - (geometry.count.x + geometry.count.width),
        bars: box.left + box.width - Math.max(...geometry.bars.map((entry) => entry.x + entry.width)),
        dot: box.left + box.width - geometry.dot.cx,
        name: geometry.name.x - box.left,
      });
      assert.ok(geometry.count.x > box.left, `the count stays inside the card at ${zoom}x`);
      assert.ok(Math.max(...geometry.bars.map((entry) => entry.x + entry.width)) > box.left, `the bars stay inside the card at ${zoom}x`);
      assert.ok(geometry.bars.every((entry) => entry.height === 2), 'a bar is two pixels tall at every zoom');
    }
  }
  const first = offsets[0]!;
  for (const offset of offsets) {
    assert.ok(Math.abs(offset.count - first.count) < 1e-9, 'the count keeps its distance from the card edge');
    assert.ok(Math.abs(offset.bars - first.bars) < 1e-9, 'the bars keep their distance from the card edge');
    assert.ok(Math.abs(offset.dot - first.dot) < 1e-9, 'the dot keeps its distance from the card edge');
    assert.ok(Math.abs(offset.name - first.name) < 1e-9, 'the name keeps its margin from the card left edge');
  }
});

test('a card that the zoom has shrunk keeps its count and dot clear of each other', () => {
  const one = machine({ width: 132, agentCount: 105 });
  const fit: Fit = { scale: 1, x: 0, y: 0 };
  for (const zoom of [0.35, 0.5, 1]) {
    const box = cardBox(fit, zoom, { x: 0, y: 0 }, one);
    const geometry = headerGeometry(box, one, measure, fit.scale * zoom);
    assert.ok(geometry.middle - 6.5 >= box.top, `the strip starts inside the card at ${zoom}x`);
    assert.ok(geometry.dot.cx + geometry.dot.r <= box.left + box.width, `the dot ends inside the card at ${zoom}x`);
    if (geometry.name.width > 0) assert.ok(geometry.count.x >= geometry.name.x + geometry.name.width, `the count starts after the name at ${zoom}x`);
    assert.ok(geometry.count.x + geometry.count.width <= geometry.dot.cx - geometry.dot.r + 0.001, `the count ends before the dot at ${zoom}x`);
  }
  const narrow = headerGeometry(cardBox(fit, 0.35, { x: 0, y: 0 }, one), one, measure, 0.35);
  assert.equal(narrow.name.width, 0, 'a card too narrow for a name draws no name rather than overlap one');
  assert.ok(narrow.count.width > 0 && narrow.dot.r > 0, 'the count and the dot stay');
});
test('the padded bar lane answers past the strip, and a machine with no reading has none', () => {
  const one = machine();
  const silent = machine({ bars: [] });
  const fit: Fit = { scale: 1.068, x: 0, y: 0 };
  const scene = { machines: [one] };
  const geometry = headerGeometry(cardBox(fit, 2, { x: 0, y: 0 }, one), one, measure, fit.scale * 2);
  const lane = geometry.lane!;
  const at = (point: { x: number; y: number }): string | undefined => headerAt(scene, fit, 2, { x: 0, y: 0 }, point, measure)?.machine.id;
  assert.equal(at({ x: lane.x + 1, y: lane.y + 1 }), 'machine:m', 'a point inside the padded lane finds the machine');
  assert.equal(at({ x: lane.x + lane.width / 2, y: lane.y + lane.height / 2 }), 'machine:m', 'the middle of the lane answers too');
  assert.equal(at({ x: lane.x - 1, y: lane.y + 1 }), 'machine:m', 'the strip beside the lane answers as well');
  assert.equal(at({ x: lane.x + 1, y: lane.y + lane.height + 20 }), undefined, 'well below the strip and its lane, nothing answers');
  assert.equal(
    headerAt({ machines: [silent] }, fit, 2, { x: 0, y: 0 }, { x: lane.x + 1, y: lane.y + 1 }, measure)?.machine.id,
    'machine:m',
    'a machine with no reading still answers its header',
  );
  assert.equal(headerGeometry(cardBox(fit, 2, { x: 0, y: 0 }, silent), silent, measure, fit.scale * 2).lane, undefined, 'a machine with no reading has no lane');
  assert.ok(lane.width > geometry.layout.barsWidth, 'the lane is padded past the bars themselves');
});
