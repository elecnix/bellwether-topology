// The visual harness: serve one deterministic fixture, drive the page with a
// real wheel, and compare what it painted with what it painted before.
//
// It is a local gate, because this repository ships no workflows. Playwright is
// not a dependency: point PLAYWRIGHT_PATH at a directory that holds it. On a
// host whose Chromium misses system libraries, point LD_LIBRARY_PATH at them
// too. tools/visual.mjs is the one command; this module is what it shares with
// the checks that read the page.

import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createServer } from '../../src/server.ts';
import { SAMPLE_AT } from './sample.ts';

const require = createRequire(import.meta.url);

export function loadPlaywright() {
  try {
    return require('playwright');
  } catch {
    const override = process.env.PLAYWRIGHT_PATH;
    if (override) return require(override);
    throw new Error('Playwright is not installed. Set PLAYWRIGHT_PATH to a directory that holds it, or npm install playwright.');
  }
}

/** How far two runs of the same build may part before it counts as a change. */
export const TOLERANCE = {
  /** The largest difference one colour channel may show and still read as the same pixel. */
  channel: 12,
  /** The share of the canvas allowed to exceed that, for glyph antialiasing. */
  ratio: 0.0001,
};

/**
 * Serves a snapshot file through the collector's own server. The source is
 * static, so a poll finds no change and the page settles on one frame.
 */
export async function serveFixture(file) {
  const snapshot = JSON.parse(await fs.readFile(file, 'utf8'));
  const source = { name: 'fixture', async readSnapshot() { return snapshot; } };
  const app = createServer({ source, pollMs: 60_000, host: '127.0.0.1', port: 0 });
  const { port } = await app.listen();
  return { app, port, url: `http://127.0.0.1:${port}/`, snapshot };
}

// Canvas calls are the only record of where the painter put things. The page
// clears the canvas once per frame, so the log holds exactly the last frame.
// The calls keep their order, because the painter draws one machine's header
// at a time: the name, then the count, then that machine's bars.
const PAINT_HOOK = () => {
  const proto = CanvasRenderingContext2D.prototype;
  const log = { calls: [] };
  window.__paint = log;
  // The working-ring overlay is a second canvas. Its clears must not wipe the
  // base frame's call log, which is what the header checks read.
  const onStage = (context) => context.canvas && context.canvas.id !== 'pulse';
  const clearRect = proto.clearRect;
  proto.clearRect = function (...args) {
    if (onStage(this)) log.calls.length = 0;
    return clearRect.apply(this, args);
  };
  const fillText = proto.fillText;
  proto.fillText = function (text, x, y, ...rest) {
    if (onStage(this)) log.calls.push({ kind: 'text', text: String(text), x, y, width: this.measureText(String(text)).width, font: this.font, fill: this.fillStyle });
    return fillText.call(this, text, x, y, ...rest);
  };
  const fillRect = proto.fillRect;
  proto.fillRect = function (x, y, width, height) {
    if (onStage(this)) log.calls.push({ kind: 'rect', x, y, width, height, fill: this.fillStyle, alpha: this.globalAlpha });
    return fillRect.call(this, x, y, width, height);
  };
  const arc = proto.arc;
  proto.arc = function (x, y, radius, ...rest) {
    if (onStage(this)) log.calls.push({ kind: 'arc', x, y, radius, fill: this.fillStyle });
    return arc.call(this, x, y, radius, ...rest);
  };
};

/** Opens the page with a fixed clock, one device pixel per CSS pixel, and motion off. */
export async function openPage(browser, url, options = {}) {
  const width = options.width ?? 1200;
  const height = options.height ?? 800;
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 1,
    reducedMotion: 'reduce',
    colorScheme: 'dark',
    ...(options.hasTouch ? { hasTouch: true } : {}),
  });
  await context.addInitScript(PAINT_HOOK);
  const page = await context.newPage();
  // A fixed clock keeps "just now" and the reading's age the same on every run.
  // page.clock.setFixedTime fakes Date only, so requestAnimationFrame still runs.
  await page.clock.setFixedTime(new Date(SAMPLE_AT));
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await ready(page);
  return { context, page, errors };
}

/** Waits for a painted fleet, the fonts it measured, and a still frame. */
export async function ready(page) {
  await page.waitForFunction(() => {
    const hook = window.__topology;
    return new Promise((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(Boolean(hook && hook.scene && hook.scene.machines.length > 1))));
    });
  }, undefined, { timeout: 15_000 });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await settle(page);
}

/** Two frames with no request in between: the last paint is on the canvas. */
export async function settle(page) {
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(undefined)))));
}

/** Presses the page's own fit key and waits for the frame it paints. */
export async function fit(page) {
  await page.locator('#stage').focus();
  await page.keyboard.press('f');
  await settle(page);
}

export async function view(page) {
  return page.evaluate(() => {
    const { fit, zoom, pan } = window.__topology;
    return { fit, zoom, pan };
  });
}

/** The wheel delta that takes the page from its current zoom to `target`. */
export function wheelDelta(from, target) {
  return -Math.log(target / from) / 0.0015;
}

/**
 * Zooms with the page's own gesture: a real wheel over the middle of the stage.
 * Nothing here pokes the page's state, so the transform it reaches is the one a
 * person would reach.
 */
export async function zoomTo(page, target, anchors = 1) {
  const box = await page.locator('#stage').boundingBox();
  if (!box) throw new Error('the stage has no box to point at');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  for (let step = 0; step < anchors; step += 1) {
    // The hook reports what the last frame painted, so each step waits for its
    // own paint before reading the zoom back to plan the next one.
    const current = (await view(page)).zoom;
    const goal = step === anchors - 1 ? target : Math.sqrt(current * target);
    await page.mouse.wheel(0, wheelDelta(current, goal));
    await settle(page);
  }
  const reached = (await view(page)).zoom;
  if (Math.abs(reached - target) > 1e-6) throw new Error(`the wheel reached zoom ${reached}, not ${target}`);
  return reached;
}

/**
 * Puts a real mouse on the middle of one machine's bar stack and reads the
 * panel the page shows, if any. The point comes from the bars the painter
 * drew, not from the layout's intent.
 */
export async function hoverStack(page, header) {
  if (!header.bars) throw new Error(`${header.display} has no bar stack to point at`);
  const box = await page.locator('#stage').boundingBox();
  if (!box) throw new Error('the stage has no box to point at');
  await page.mouse.move(box.x + (header.bars.left + header.bars.right) / 2, box.y + (header.bars.top + header.bars.bottom) / 2);
  await settle(page);
  return panelState(page);
}

/** What the tooltip holds right now, and whether the page left any other one behind. */
export async function panelState(page) {
  return page.evaluate(() => {
    const element = document.querySelector('#tooltip');
    return {
      hidden: element.hidden,
      text: element.textContent ?? '',
      nodes: document.querySelectorAll('#tooltip').length,
      verdict: element.querySelector('.verdict')?.className ?? '',
      state: element.querySelector('.state')?.className ?? '',
      stateText: element.querySelector('.state')?.textContent ?? '',
      rows: element.querySelectorAll('.row').length,
    };
  });
}

/**
 * Everything the page shows beside the stage while nothing is pointed at: the
 * words that stand there, the panels that would explain the page, and the one
 * hint line. A screen reader's copy lives under `.sr-only`, which is clipped,
 * so the check walks what a reader can actually see.
 */
export async function restState(page) {
  return page.evaluate(() => {
    const seen = (element) => {
      if (element.closest('.sr-only')) return false;
      const style = getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
      const box = element.getBoundingClientRect();
      return box.width > 0 && box.height > 0;
    };
    const spoken = (element) =>
      element.closest('.top') !== null || element.closest('.hint') !== null || element.closest('#stage') !== null || element.tagName === 'NOSCRIPT';
    const text = [];
    for (const element of document.body.querySelectorAll('*')) {
      if (['SCRIPT', 'STYLE', 'NOSCRIPT'].includes(element.tagName)) continue;
      if (spoken(element) || !seen(element)) continue;
      const own = [...element.childNodes]
        .filter((node) => node.nodeType === 3)
        .map((node) => (node.textContent ?? '').trim())
        .filter(Boolean);
      if (own.length > 0) text.push(own.join(' '));
    }
    const panels = [...document.querySelectorAll('aside, .side, .panel, .legend, .note, #detail')]
      .filter(seen)
      .map((element) => `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ''}${element.className ? `.${String(element.className).trim().split(/\s+/).join('.')}` : ''}`);
    const hint = document.querySelector('.hint');
    let hintWords = 0;
    let hintLines = 0;
    if (hint && seen(hint)) {
      hintWords = hint.textContent.trim().split(/\s+/).filter((word) => word && word !== '·').length;
      const lineHeight = Number.parseFloat(getComputedStyle(hint).lineHeight) || 14;
      hintLines = Math.max(1, Math.round(hint.getBoundingClientRect().height / lineHeight));
    }
    const tooltip = document.querySelector('#tooltip');
    return { text, panels, hintWords, hintLines, tooltipHidden: tooltip ? tooltip.hidden : true };
  });
}

/** The agent node nearest the middle of the stage: the one a real pointer can reach. */
export async function centreNode(page) {
  return page.evaluate(() => {
    const { scene, fit, zoom, pan } = window.__topology;
    const stage = document.querySelector('#stage');
    const k = fit.scale * zoom;
    const middle = { x: stage.clientWidth / 2, y: stage.clientHeight / 2 };
    const shown = scene.nodes
      .map((node) => ({ node, x: fit.x + (node.x + pan.x) * k, y: fit.y + (node.y + pan.y) * k }))
      .filter((entry) => entry.x > 8 && entry.x < stage.clientWidth - 8 && entry.y > 8 && entry.y < stage.clientHeight - 8)
      .sort((a, b) => Math.hypot(a.x - middle.x, a.y - middle.y) - Math.hypot(b.x - middle.x, b.y - middle.y));
    const at = shown[0];
    return at ? { x: at.x, y: at.y, id: at.node.id, name: at.node.name, state: at.node.state } : undefined;
  });
}

/** Puts a real mouse on one machine's header, on its count, and reads the panel. */
export async function hoverHeader(page, header) {
  const box = await page.locator('#stage').boundingBox();
  if (!box) throw new Error('the stage has no box to point at');
  await page.mouse.move(box.x + (header.count.left + header.count.right) / 2, box.y + header.count.middle);
  await settle(page);
  return panelState(page);
}

/** Puts a real mouse on one agent's node and reads the record the page shows. */
export async function hoverAgent(page, agent) {
  const box = await page.locator('#stage').boundingBox();
  if (!box) throw new Error('the stage has no box to point at');
  await page.mouse.move(box.x + agent.x, box.y + agent.y);
  await settle(page);
  return panelState(page);
}

/** Taps one agent's node on a phone, the way a finger does, and reads the record. */
export async function tapAgent(page, agent) {
  const box = await page.locator('#stage').boundingBox();
  if (!box) throw new Error('the stage has no box to point at');
  await page.touchscreen.tap(box.x + agent.x, box.y + agent.y);
  await settle(page);
  return panelState(page);
}

/** Moves the pointer off the stage, so the page is at rest and no panel is open. */
export async function park(page) {
  await page.mouse.move(2, 2);
  await settle(page);
}

/** Moves the pointer off every card, then reports the panel again. */
export async function unhover(page) {
  const box = await page.locator('#stage').boundingBox();
  if (!box) throw new Error('the stage has no box to point at');
  await page.mouse.move(box.x + box.width - 4, box.y + box.height - 4);
  await settle(page);
  return panelState(page);
}

/** The stage as a file on disk, in CSS pixels. */
export async function shoot(page, file) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await page.locator('#stage').screenshot({ path: file });
  return file;
}

/** The whole page, so an image shows what stands beside the stage as well as on it. */
export async function pageShot(page, file) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await page.screenshot({ path: file, fullPage: true });
  return file;
}

/**
 * Compares two PNGs pixel by pixel inside the browser, which decodes and
 * encodes them without a dependency. Returns the figures and, when asked, the
 * path of an image that paints every differing pixel magenta over the current
 * frame. `masks` are rectangles in image pixels that the comparison ignores.
 */
export async function compare(page, current, baseline, options = {}) {
  const tolerance = options.tolerance ?? TOLERANCE.channel;
  const allowance = options.ratio ?? TOLERANCE.ratio;
  const masks = options.masks ?? [];
  const before = await fs.readFile(baseline);
  const after = await fs.readFile(current);
  const result = await page.evaluate(async ({ a, b, tolerance, masks }) => {
    const load = (base64) =>
      new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error('a screenshot did not decode'));
        image.src = `data:image/png;base64,${base64}`;
      });
    const pixels = async (base64) => {
      const image = await load(base64);
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext('2d');
      context.drawImage(image, 0, 0);
      return { width: image.width, height: image.height, data: context.getImageData(0, 0, image.width, image.height).data };
    };
    const one = await pixels(a);
    const two = await pixels(b);
    if (one.width !== two.width || one.height !== two.height) {
      return { size: false, changed: Number.POSITIVE_INFINITY, total: 0, ratio: 1, diff: null };
    }
    const masked = (x, y) => masks.some((rect) => x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height);
    const canvas = document.createElement('canvas');
    canvas.width = one.width;
    canvas.height = one.height;
    const context = canvas.getContext('2d');
    const out = context.createImageData(one.width, one.height);
    let changed = 0;
    let total = 0;
    for (let y = 0; y < one.height; y += 1) {
      for (let x = 0; x < one.width; x += 1) {
        const index = (y * one.width + x) * 4;
        const same =
          Math.abs(one.data[index] - two.data[index]) <= tolerance &&
          Math.abs(one.data[index + 1] - two.data[index + 1]) <= tolerance &&
          Math.abs(one.data[index + 2] - two.data[index + 2]) <= tolerance;
        const skip = masked(x, y);
        if (!skip) total += 1;
        if (skip || same) {
          out.data[index] = one.data[index];
          out.data[index + 1] = one.data[index + 1];
          out.data[index + 2] = one.data[index + 2];
        } else {
          changed += 1;
          out.data[index] = 255;
          out.data[index + 1] = 0;
          out.data[index + 2] = 200;
        }
        out.data[index + 3] = 255;
      }
    }
    context.putImageData(out, 0, 0);
    return { size: true, changed, total, ratio: total > 0 ? changed / total : 0, diff: canvas.toDataURL('image/png') };
  }, { a: before.toString('base64'), b: after.toString('base64'), tolerance, masks });
  if (!result.size) return { ...result, ok: false, reason: 'the two screenshots are different sizes' };
  const ok = result.ratio <= allowance;
  return { ...result, ok, reason: ok ? 'within tolerance' : `${result.changed} pixels differ` };
}

/** Writes the diff image the comparison produced, and returns its path. */
export async function writeDiff(comparison, file) {
  if (typeof comparison.diff !== 'string') return undefined;
  const base64 = comparison.diff.slice(comparison.diff.indexOf(',') + 1);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, Buffer.from(base64, 'base64'));
  return file;
}

/**
 * The header geometry the painter actually painted, read back from the canvas
 * calls of the last frame and from the scene the page laid out. Everything is
 * in CSS pixels, measured from the card's own top-right corner.
 *
 * Each machine's header is painted in one pass, so its calls are consecutive:
 * the name, the count, then the bars. The harness relies on that order and
 * fails loudly if a machine's pass is missing.
 */
export async function paintedHeaders(page) {
  return page.evaluate(() => {
    const { scene, fit, zoom, pan } = window.__topology;
    const calls = window.__paint.calls;
    const k = fit.scale * zoom;
    const toX = (x) => fit.x + (x + pan.x) * k;
    const toY = (y) => fit.y + (y + pan.y) * k;
    const texts = calls.map((call, index) => ({ call, index })).filter((entry) => entry.call.kind === 'text');
    // A machine's pass draws its name and then its count, and drops the name
    // when its card is too narrow for one. Walk the list once, in card order.
    const seen = [];
    let at = 0;
    for (const machine of scene.machines) {
      const first = texts[at];
      if (!first) throw new Error(`the painter drew no header for ${machine.display}`);
      const countText = String(machine.agentCount);
      if (first.call.text === countText) {
        seen.push({ machine, name: null, count: first, textIndex: at, callIndex: first.index });
        at += 1;
        continue;
      }
      const plain = first.call.text.endsWith('…') ? first.call.text.slice(0, -1) : first.call.text;
      if (!String(machine.display).startsWith(plain)) throw new Error(`the name painted for ${machine.display} was ${first.call.text}`);
      const count = texts[at + 1];
      if (!count || count.call.text !== countText) throw new Error(`the count painted for ${machine.display} was ${count?.call.text ?? 'missing'}, not ${machine.agentCount}`);
      seen.push({ machine, name: first, count, textIndex: at, callIndex: first.index });
      at += 2;
    }
    return seen.map((entry, position) => {
      const { machine, name, count } = entry;
      const next = seen[position + 1]?.callIndex ?? calls.length;
      const section = calls.slice(entry.callIndex, next);
      // Only the bars use fillRect inside a machine's pass; the card itself is a path.
      const bars = section.filter((call) => call.kind === 'rect' && call.width <= 40 && call.height <= 8);
      const dot = section.find((call) => call.kind === 'arc');
      const right = (entry) => entry.x + entry.width;
      return {
        id: machine.id,
        display: machine.display,
        agentCount: machine.agentCount,
        card: { left: toX(machine.x), top: toY(machine.y), right: toX(machine.x + machine.width), bottom: toY(machine.y + machine.height) },
        count: { left: count.call.x, right: count.call.x + count.call.width, middle: count.call.y, width: count.call.width, size: Number(/ (\d+(?:\.\d+)?)px/.exec(count.call.font)?.[1] ?? 0) },
        name: name ? { left: name.call.x, right: name.call.x + name.call.width, middle: name.call.y } : null,
        bars: bars.length > 0 ? { left: Math.min(...bars.map((bar) => bar.x)), right: Math.max(...bars.map(right)), top: Math.min(...bars.map((bar) => bar.y)), bottom: Math.max(...bars.map((bar) => bar.y + bar.height)), count: bars.length } : null,
        readings: machine.bars.map((bar) => ({ label: bar.label, percent: Math.round(bar.percent), ratio: bar.ratio })),
        dot: dot ? { cx: dot.x, cy: dot.y, r: dot.radius } : null,
      };
    });
  });
}

/** One line a person can paste into a report. */
export function describeHeader(header) {
  const from = (value) => (value === null ? 'none' : value.toFixed(1));
  return [
    header.display,
    `count right ${from(header.count?.right === undefined ? null : header.card.right - header.count.right)} from the card edge`,
    `bars right ${from(header.bars === null ? null : header.card.right - header.bars.right)}`,
    `dot ${from(header.dot === null ? null : header.card.right - header.dot.cx)}`,
    `name ${from(header.name === null ? null : header.card.right - header.name.right)}`,
  ].join(' · ');
}
