// The checks a run makes on the header it painted. A reading from
// harness.paintedHeaders names, for one machine at one zoom, where the painter
// actually put the name, the count, the relay dot and the bars, all in CSS
// pixels and all measured against the card's own box.
//
// The defect these guard against is the count drifting away from its card as
// the zoom changes, so the assertion is that each offset from the card's right
// edge holds still from one zoom to the next, within one pixel.

/** How far a header offset may move between two zooms and still count as still. */
export const HEADER_DRIFT = 1;

const round = (value) => Math.round(value * 10) / 10;

function offsets(header) {
  return {
    count: header.count === null ? null : header.card.right - header.count.right,
    bars: header.bars === null ? null : header.card.right - header.bars.right,
    dot: header.dot === null ? null : header.card.right - header.dot.cx,
  };
}

/** The most words the one hint line may hold, so it stays a hint rather than a paragraph. */
export const HINT_WORDS = 12;

/** The failures one case's headers show on their own, before any comparison. */
export function layoutFailures(label, headers) {
  const failures = [];
  for (const header of headers) {
    const at = `${label} ${header.display}`;
    if (header.count === null) {
      failures.push(`${at}: the painter drew no agent count`);
      continue;
    }
    if (header.count.left < header.card.left - 0.5) failures.push(`${at}: the count starts left of the card`);
    if (header.count.left + header.count.width > header.dot.cx - header.dot.r + 0.001 && header.dot) {
      failures.push(`${at}: the count runs into the relay dot`);
    }
    if (header.dot && (header.dot.cx > header.card.right + 0.5 || header.dot.cx < header.card.left - 0.5)) {
      failures.push(`${at}: the relay dot is outside its card`);
    }
    if (header.bars) {
      if (header.bars.right > header.count.left - 1) failures.push(`${at}: the bars run into the count`);
      if (header.bars.left < header.card.left - 0.5) failures.push(`${at}: the bars start left of the card`);
      if (header.bars.right > header.card.right + 0.5) failures.push(`${at}: the bars run past the card`);
      if (header.name && header.name.right > header.bars.left - 1) failures.push(`${at}: the name runs into the bars`);
    } else if (header.name && header.name.right > header.count.left - 1) {
      failures.push(`${at}: the name runs into the count`);
    }
    if (header.name && header.name.left < header.card.left - 0.5) failures.push(`${at}: the name starts left of the card`);
  }
  return failures;
}

/**
 * What moved between zooms: the same machine's count, bars and dot must keep
 * the same distance from the card's right edge at every zoom, within a pixel.
 */
export function driftFailures(readings) {
  const failures = [];
  const base = readings[0];
  if (!base || readings.length < 2) return failures;
  const first = new Map(base.headers.map((header) => [header.id, { header, offset: offsets(header) }]));
  for (const reading of readings.slice(1)) {
    for (const header of reading.headers) {
      const before = first.get(header.id);
      if (!before) {
        failures.push(`${reading.zoom}x ${header.display}: no reading at ${base.zoom}x to compare with`);
        continue;
      }
      const now = offsets(header);
      for (const part of ['count', 'bars', 'dot']) {
        if (before.offset[part] === null && now[part] === null) continue;
        if (before.offset[part] === null || now[part] === null) {
          // The layout drops the bars when a shrunken card cannot hold them and
          // the name both. The count and the dot are always drawn, so a missing
          // one of those is a real gap.
          if (part !== 'bars') failures.push(`${reading.zoom}x ${header.display}: the ${part} is drawn at one zoom and not at the other`);
          continue;
        }
        const moved = Math.abs(before.offset[part] - now[part]);
        if (moved > HEADER_DRIFT) {
          failures.push(
            `${reading.zoom}x ${header.display}: the ${part} moved ${round(moved)} px against its card (${round(now[part])} px from the right edge at ${reading.zoom}x, ${round(before.offset[part])} px at ${base.zoom}x)`,
          );
        }
      }
    }
  }
  return failures;
}

/** Failures the panel shows, given the text it rendered and the rows it drew. */
export function panelFailures(label, header, shown, expected) {
  const failures = [];
  if (shown.hidden) {
    failures.push(`${label} ${header.display}: the panel stayed hidden after the mouse landed on its header`);
    return failures;
  }
  if (shown.nodes !== 1) failures.push(`${label} ${header.display}: the page holds ${shown.nodes} panels, not one`);
  for (const piece of expected) {
    if (!shown.text.includes(piece)) failures.push(`${label} ${header.display}: the panel does not name ${JSON.stringify(piece)}`);
  }
  if (shown.verdict === '') failures.push(`${label} ${header.display}: the panel shows no verdict word`);
  if (!/verdict (green|amber|red)/.test(shown.verdict)) failures.push(`${label} ${header.display}: the verdict carries no band colour (${JSON.stringify(shown.verdict)})`);
  if (!/^state$/.test(shown.state)) failures.push(`${label} ${header.display}: the panel gives no state for the machine (${JSON.stringify(shown.state)})`);
  if (shown.rows !== header.bars.count) failures.push(`${label} ${header.display}: the panel draws ${shown.rows} rows for ${header.bars.count} readings`);
  const title = shown.text.split(header.display).length - 1;
  if (title !== 1) failures.push(`${label} ${header.display}: the panel names the machine ${title} times, not once`);
  return failures;
}

/**
 * What the page shows beside the stage while nothing is pointed at it: the
 * words that stand there, the panels that would explain it, and the hint. The
 * page answers the pointer instead, so a paragraph at rest is the defect.
 */
export function restFailures(label, rest, width) {
  const failures = [];
  if (!rest.tooltipHidden) failures.push(`${label}: a record panel stands open with nothing pointed at the stage`);
  for (const panel of rest.panels) failures.push(`${label}: ${panel} stands beside the stage at rest`);
  if (rest.text.length > 0) {
    failures.push(`${label}: text stands beside the stage at rest: ${JSON.stringify(rest.text.join(' | '))}`);
  }
  if (rest.hintWords > HINT_WORDS) failures.push(`${label}: the hint runs to ${rest.hintWords} words, past the ${HINT_WORDS} a hint may use`);
  if (width >= 720 && rest.hintLines > 1) failures.push(`${label}: the hint takes ${rest.hintLines} lines, not one`);
  return failures;
}

/**
 * What pointing at a machine's own header must show: the machine's name, once,
 * and its state line. No reading stands here, because only the bar stack gives
 * the readings, and a card too narrow for a stack still answers on its header.
 */
export function machineStateFailures(label, header, shown) {
  const failures = [];
  if (shown.hidden) return [`${label} ${header.display}: pointing at the machine's header opened no panel`];
  if (!shown.text.includes(header.display)) failures.push(`${label}: the panel does not name ${header.display}`);
  const names = shown.text.split(header.display).length - 1;
  if (names !== 1) failures.push(`${label} ${header.display}: the panel names the machine ${names} times, not once`);
  if (!/^state$/.test(shown.state)) failures.push(`${label} ${header.display}: the panel gives no state for the machine (${JSON.stringify(shown.state)})`);
  if (!/agent/.test(shown.stateText)) failures.push(`${label} ${header.display}: the state line does not say how many agents the machine holds (${JSON.stringify(shown.stateText)})`);
  return failures;
}

/** What a hover or a tap on an agent must show: its name, its state and its record. */
export function agentFailures(label, agent, shown) {
  const failures = [];
  if (shown.hidden) {
    failures.push(`${label} ${agent.name}: no record panel opened over the agent's node`);
    return failures;
  }
  if (!shown.text.includes(agent.name)) failures.push(`${label}: the panel does not name ${agent.name}`);
  if (shown.stateText.split(' · ')[0] !== agent.state) failures.push(`${label} ${agent.name}: the panel gives ${JSON.stringify(shown.stateText)} as its state, not ${agent.state}`);
  if (!/^state (working|idle|blocked|exited|offline|gone|unknown)$/.test(shown.state)) {
    failures.push(`${label} ${agent.name}: the state word carries no state class (${JSON.stringify(shown.state)})`);
  }
  if (shown.rows < 3) failures.push(`${label} ${agent.name}: the panel gives ${shown.rows} record rows, too few to read as a record`);
  return failures;
}
