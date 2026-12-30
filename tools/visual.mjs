#!/usr/bin/env node
// The one command: build the page, serve the sample fleet, take a screenshot at
// each named zoom and at a phone's width, check that nothing explains the page
// at rest, that a machine's header and an agent's node answer the pointer, and
// compare each frame with the baseline this machine recorded last time.
//
//   npm run visual
//   npm run visual -- --update     record the baselines instead of comparing
//
// It prints the path of every screenshot and diff it wrote. The fixtures and the
// images live under .visual/ and are never committed: they record what this
// machine's browser painted, not what the page promises.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  centreNode,
  compare,
  describeHeader,
  fit,
  hoverAgent,
  hoverHeader,
  hoverStack,
  loadPlaywright,
  openPage,
  pageShot,
  paintedHeaders,
  park,
  panelState,
  ready,
  restState,
  serveFixture,
  settle,
  shoot,
  TOLERANCE,
  tapAgent,
  unhover,
  view,
  writeDiff,
  zoomTo,
} from './visual/harness.mjs';
import { agentFailures, driftFailures, layoutFailures, machineStateFailures, panelFailures, restFailures } from './visual/checks.mjs';
import { writeSample } from './visual/sample.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, '.visual');
const ZOOMS = [0.5, 1, 2];
/** The phone the view is read on: a narrow stage, a finger, and a header that wraps. */
const PHONE = { width: 390, height: 844 };

function arg(name) {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

const update = process.argv.includes('--update');
const only = arg('--zoom');
const zooms = only ? [Number(only)] : ZOOMS;
if (zooms.some((zoom) => !Number.isFinite(zoom) || zoom <= 0)) {
  console.error('visual: --zoom wants a positive number');
  process.exit(2);
}

function build() {
  const result = spawnSync('npm', ['run', 'build'], { cwd: ROOT, stdio: ['ignore', 'inherit', 'inherit'] });
  if (result.status !== 0) throw new Error('the build failed, so there is nothing to look at');
}

function name(zoom) {
  return `zoom-${String(zoom)}`;
}

/** The busiest card with a bar stack on the stage, and every piece its panel must show. */
function panelTarget(headers, stage) {
  const onStage = (header) =>
    header.bars !== null &&
    header.bars.left >= 0 &&
    header.bars.right <= stage.width &&
    header.bars.top >= 0 &&
    header.bars.bottom <= stage.height;
  const target = headers.filter(onStage).sort((a, b) => b.bars.count - a.bars.count)[0];
  if (!target) return undefined;
  const worst = target.readings.reduce((high, reading) => (reading.ratio > high.ratio ? reading : high));
  const word = worst.ratio > 0.85 ? 'heavy' : worst.ratio >= 0.6 ? 'busy' : 'comfortable';
  const pieces = [target.display, word, 'read just now'];
  for (const reading of target.readings) pieces.push(reading.label, `${reading.percent}%`);
  return { target, pieces };
}

/** The stage's size in CSS pixels, which is the space painted coordinates use. */
function stageSize(page) {
  return page.evaluate(() => ({ width: document.querySelector('#stage').clientWidth, height: document.querySelector('#stage').clientHeight }));
}

/** One frame against the baseline this machine kept, recording it the first time. */
async function baselineResult(page, shot, label, options) {
  const file = path.join(OUT, 'baseline', `${label}.png`);
  if (update) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.copyFile(shot, file);
    console.log(`${label}: baseline recorded at ${path.relative(ROOT, file)}`);
    return [];
  }
  const exists = await fs.access(file).then(() => true, () => false);
  if (!exists) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.copyFile(shot, file);
    console.log(`${label}: no baseline yet, recorded ${path.relative(ROOT, file)}`);
    return [];
  }
  const result = await compare(page, shot, file);
  if (result.ok) {
    console.log(`${label}: ${result.changed} of ${result.total} pixels differ, within tolerance`);
    return [];
  }
  const diff = await writeDiff(result, path.join(OUT, 'diffs', `${label}.png`));
  if (diff) options.written.push(diff);
  return [`${label}: ${result.reason} against the baseline (${(result.ratio * 100).toFixed(3)}% of the canvas, ${diff ? path.relative(ROOT, diff) : 'no diff written'})`];
}

/** The panel over a real mouse move, at one zoom, and its absence once the pointer leaves. */
async function panelCheck(browser, url, zoom, shotPath) {
  const { context, page } = await openPage(browser, url);
  try {
    await fit(page);
    await zoomTo(page, zoom);
    const found = panelTarget(await paintedHeaders(page), await stageSize(page));
    if (!found) return [`${zoom}x: no machine drew a bar stack on the stage to point at`];
    const shown = await hoverStack(page, found.target);
    const failures = panelFailures(`${zoom}x`, found.target, shown, found.pieces);
    if (shotPath) {
      await shoot(page, shotPath);
      await pageShot(page, path.join(OUT, 'pages', 'panel.png'));
    }
    const away = await unhover(page);
    if (!away.hidden) failures.push(`${zoom}x: the panel stayed open after the pointer left the stack`);
    return failures;
  } finally {
    await context.close();
  }
}

/** The same mouse move against a bundle whose hover handler does nothing: the panel must stay shut. */
async function stubCheck(browser, url, zoom) {
  const marker = 'showMachinePanel(header.machine, point);';
  const { context, page } = await openPage(browser, url);
  let stubbed = 0;
  try {
    await page.route('**/build/app.js', async (route) => {
      stubbed += 1;
      const response = await route.fetch();
      const body = await response.text();
      if (!body.includes(marker)) throw new Error(`the stub marker moved, so this check would test nothing: ${marker}`);
      await route.fulfill({ response, body: body.replace(marker, 'void 0;') });
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await ready(page);
    await fit(page);
    await zoomTo(page, zoom);
    const found = panelTarget(await paintedHeaders(page), await stageSize(page));
    if (!found) return [`${zoom}x: no machine drew a bar stack on the stage to point at`];
    const shown = await hoverStack(page, found.target);
    if (stubbed === 0) return [`${zoom}x: the stubbed bundle was never requested, so the negative control proved nothing`];
    if (!shown.hidden) return [`${zoom}x: the hover handler was stubbed out and the panel appeared anyway, so the check proves nothing`];
    return [];
  } finally {
    await context.close();
  }
}

/**
 * The phone width: no panel beside the stage, a hint a thumb can read, the same
 * machine panel under a mouse, and an agent's record that a tap opens and keeps.
 */
async function phoneCase(browser, url, options) {
  const label = 'phone';
  const { context, page } = await openPage(browser, url, { ...PHONE, hasTouch: true });
  const failures = [];
  try {
    await fit(page);
    await park(page);
    const shot = await shoot(page, path.join(OUT, 'shots', `${label}.png`));
    options.written.push(shot);
    options.written.push(await pageShot(page, path.join(OUT, 'pages', `${label}.png`)));
    failures.push(...(await baselineResult(page, shot, label, options)));

    const headers = await paintedHeaders(page);
    failures.push(...layoutFailures(label, headers));
    console.log(`${label}: ${PHONE.width} by ${PHONE.height} · ${headers.length} machine cards`);
    for (const header of headers) console.log(`  ${describeHeader(header)}`);
    failures.push(...restFailures(label, await restState(page), PHONE.width));

    // A card on a phone is often too narrow for its bar stack, so this case
    // points at the count, which every card draws, and reads the state line.
    const stage = await stageSize(page);
    const onStage = headers.find(
      (header) =>
        header.card.left >= 0 && header.card.right <= stage.width && header.count.middle >= 0 && header.count.middle <= stage.height && header.dot !== null,
    );
    if (!onStage) failures.push(`${label}: no machine card sits on the stage to point at`);
    else failures.push(...machineStateFailures(label, onStage, await hoverHeader(page, onStage)));
    await park(page);

    const agent = await centreNode(page);
    if (!agent) {
      failures.push(`${label}: no agent node sits on the stage to tap`);
      return failures;
    }
    failures.push(...agentFailures(label, agent, await tapAgent(page, agent)));
    // The record a tap opened stays once the pointer is nowhere near it, because
    // a phone has no hover to hold it open.
    await park(page);
    const held = await panelState(page);
    if (held.hidden) failures.push(`${label} ${agent.name}: the tapped record closed when the pointer left, so a reader on a phone cannot finish it`);
    return failures;
  } finally {
    await context.close();
  }
}

/**
 * The click: a node copies its record id, a five-pixel move copies nothing, and
 * a page without `navigator.clipboard` takes the textarea route. The loopback
 * origin is a secure context, so the first click can read the clipboard back.
 */
async function clickCase(browser, url) {
  const { context, page } = await openPage(browser, url);
  const failures = [];
  const origin = new URL(url).origin;
  try {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
    await fit(page);
    const box = await page.locator('#stage').boundingBox();
    if (!box) return ['click: the stage has no box to point at'];
    const agents = await page.evaluate(() => {
      const { scene, fit, zoom, pan } = window.__topology;
      const stage = document.querySelector('#stage');
      const k = fit.scale * zoom;
      const middle = { x: stage.clientWidth / 2, y: stage.clientHeight / 2 };
      return scene.nodes
        .map((node) => ({ id: node.id, x: fit.x + (node.x + pan.x) * k, y: fit.y + (node.y + pan.y) * k }))
        .filter((entry) => entry.x > 8 && entry.x < stage.clientWidth - 8 && entry.y > 8 && entry.y < stage.clientHeight - 8)
        .sort((a, b) => Math.hypot(a.x - middle.x, a.y - middle.y) - Math.hypot(b.x - middle.x, b.y - middle.y))
        .slice(0, 2);
    });
    if (agents.length < 2) return ['click: fewer than two agent nodes sit on the stage'];
    const toast = () =>
      page.evaluate(() => {
        const element = document.querySelector('#toast');
        return { hidden: element.hidden, text: element.textContent ?? '' };
      });
    const click = async (agent) => {
      await page.mouse.move(box.x + agent.x, box.y + agent.y);
      await page.mouse.down();
      await page.mouse.up();
      await settle(page);
    };

    await click(agents[0]);
    const first = await toast();
    if (first.hidden) failures.push('click: a click on a node showed no toast');
    if (!first.text.includes('agent id copied')) failures.push(`click: the toast says ${JSON.stringify(first.text)}, not "agent id copied"`);
    const clipboard = await page.evaluate(() => navigator.clipboard.readText().catch(() => ''));
    if (clipboard !== agents[0].id) failures.push(`click: the clipboard holds ${JSON.stringify(clipboard)}, not ${agents[0].id}`);

    // The LAN page is not a secure context, so exercise the textarea path by
    // taking `navigator.clipboard` away and watching what the command was given.
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
      window.__copied = undefined;
      document.execCommand = (command) => {
        const active = document.activeElement;
        window.__copied = active && 'value' in active ? active.value : undefined;
        return command === 'copy';
      };
      document.querySelector('#toast').hidden = true;
    });
    await click(agents[1]);
    const second = await toast();
    if (second.hidden || !second.text.includes('agent id copied')) failures.push('click: the textarea path showed no success toast');
    const copied = await page.evaluate(() => window.__copied);
    if (copied !== agents[1].id) failures.push(`click: the textarea path copied ${JSON.stringify(copied)}, not ${agents[1].id}`);

    // A five-pixel move is a drag, not a click: nothing lands on the clipboard.
    await page.evaluate(() => {
      document.querySelector('#toast').hidden = true;
      window.__copied = undefined;
    });
    await page.mouse.move(box.x + agents[0].x, box.y + agents[0].y);
    await page.mouse.down();
    await page.mouse.move(box.x + agents[0].x + 5, box.y + agents[0].y);
    await page.mouse.up();
    await settle(page);
    const dragged = await toast();
    const afterDrag = await page.evaluate(() => window.__copied);
    if (!dragged.hidden || afterDrag !== undefined) failures.push('click: a five-pixel move copied a value');
    return failures;
  } finally {
    await context.close();
  }
}

async function main() {
  build();
  const fixture = await writeSample(OUT);
  const served = await serveFixture(fixture);
  const playwright = loadPlaywright();
  const browser = await playwright.chromium.launch();
  const failures = [];
  const written = [];
  const readings = [];
  try {
    const { page, errors } = await openPage(browser, served.url);
    console.log(`fixture: ${path.relative(ROOT, fixture)}`);
    for (const zoom of zooms) {
      const label = name(zoom);
      await fit(page);
      await zoomTo(page, zoom);
      // Nothing is pointed at while a frame is taken, so the image shows the
      // page at rest: the stage, and nothing explaining it.
      await park(page);
      const shot = await shoot(page, path.join(OUT, 'shots', `${label}.png`));
      written.push(shot);
      written.push(await pageShot(page, path.join(OUT, 'pages', `${label}.png`)));

      // The same zoom, reached in two wheel gestures instead of one. A picture
      // that depends on the route there is a defect in its own right.
      await fit(page);
      await zoomTo(page, zoom, 2);
      await park(page);
      const again = await shoot(page, path.join(OUT, 'shots', `${label}-again.png`));
      written.push(again);
      const route = await compare(page, again, shot);
      if (!route.ok) {
        const diff = await writeDiff(route, path.join(OUT, 'diffs', `${label}-again.png`));
        if (diff) written.push(diff);
        failures.push(`${label}: reaching the same zoom in two gestures painted a different frame (${route.reason}${diff ? `, ${path.relative(ROOT, diff)}` : ''})`);
      }

      failures.push(...(await baselineResult(page, shot, label, { update, written })));

      const at = await view(page);
      const headers = await paintedHeaders(page);
      readings.push({ zoom, headers });
      failures.push(...layoutFailures(`${zoom}x`, headers));
      console.log(`${label}: zoom ${at.zoom} · ${at.fit.scale.toFixed(3)} fit × zoom, ${headers.length} machine cards`);
      for (const header of headers) console.log(`  ${describeHeader(header)}`);

      failures.push(...restFailures(label, await restState(page), 1200));

      // An agent's hover gives its record, in the one panel a machine's header also uses.
      const agent = await centreNode(page);
      if (!agent) failures.push(`${label}: no agent node sits on the stage to point at`);
      else {
        failures.push(...agentFailures(label, agent, await hoverAgent(page, agent)));
        // One image of the record a hover opens, so the panel itself is evidence too.
        if (zoom === 1) {
          written.push(await shoot(page, path.join(OUT, 'shots', 'record.png')));
          written.push(await pageShot(page, path.join(OUT, 'pages', 'record.png')));
        }
      }
      await park(page);
    }
    for (const zoom of zooms) {
      const shot = zoom === 1 ? path.join(OUT, 'shots', 'panel.png') : undefined;
      failures.push(...(await panelCheck(browser, served.url, zoom, shot)), ...(await stubCheck(browser, served.url, zoom)));
      if (shot) written.push(shot);
    }
    failures.push(...(await phoneCase(browser, served.url, { written })));
    failures.push(...(await clickCase(browser, served.url)));
    failures.push(...driftFailures(readings));
    if (errors.length > 0) failures.push(`the page raised ${errors.length} errors: ${errors.join('; ')}`);
  } finally {
    await browser.close();
    await served.app.close();
  }

  console.log('');
  console.log(`screenshots: ${path.relative(ROOT, path.join(OUT, 'shots'))}`);
  console.log(`pages:       ${path.relative(ROOT, path.join(OUT, 'pages'))}`);
  console.log(`baselines:   ${path.relative(ROOT, path.join(OUT, 'baseline'))}`);
  console.log(`diffs:       ${path.relative(ROOT, path.join(OUT, 'diffs'))}`);
  console.log(`tolerance:   channel ${TOLERANCE.channel}, ${(TOLERANCE.ratio * 100).toFixed(3)}% of the canvas`);
  if (failures.length > 0) {
    for (const failure of failures) console.error(`visual: ${failure}`);
    console.log('RESULT: failed');
    process.exit(1);
  }
  console.log('RESULT: passed');
}

await main();
