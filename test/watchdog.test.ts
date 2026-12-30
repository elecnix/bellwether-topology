import assert from 'node:assert/strict';
import { test } from 'node:test';
import { STALE_AFTER_MS, createStreamWatchdog } from '../src/web/watchdog.ts';

/** A page with a clock a test moves, and a reload it can count. */
function bench() {
  let now = 0;
  let reloads = 0;
  let hidden = false;
  const watchdog = createStreamWatchdog({
    now: () => now,
    reload: () => {
      reloads += 1;
    },
    isHidden: () => hidden,
  });
  return {
    watchdog,
    /** Move the one timer the page owns, and let it look at the deadline. */
    advance(ms: number) {
      now += ms;
      watchdog.tick();
    },
    reloads: () => reloads,
    hide() {
      hidden = true;
    },
    show() {
      hidden = false;
      watchdog.tick();
    },
  };
}

test('the page waits a minute without the stream before it reloads itself', () => {
  assert.equal(STALE_AFTER_MS, 60_000, 'a short blip must not trip the kiosk');
});

test('a five second outage says it is reconnecting and does not reload', () => {
  const page = bench();
  page.watchdog.opened();
  page.advance(1_000);
  page.watchdog.closed();
  page.advance(4_000);

  assert.equal(page.reloads(), 0, 'five seconds is a blip, not a dead stream');
  assert.equal(page.watchdog.status(), 'reconnecting');
});

test('a ninety second outage reloads once and says it is reloading', () => {
  const page = bench();
  page.watchdog.opened();
  page.advance(1_000);
  page.watchdog.closed();
  page.advance(90_000);

  assert.equal(page.reloads(), 1, 'the kiosk asks for a reload after ninety seconds');
  assert.equal(page.watchdog.status(), 'reloading');

  page.advance(10_000);
  assert.equal(page.reloads(), 1, 'the reload is asked for once, not on every tick');
});

test('a stream that stays open but goes silent reloads on the same deadline', () => {
  const page = bench();
  page.watchdog.opened();
  page.advance(30_000);

  assert.equal(page.reloads(), 0, 'thirty quiet seconds are not yet stale');
  page.advance(30_000);
  assert.equal(page.reloads(), 1, 'a snapshot that has not moved for a minute may no longer be true');
});

test('a revision that keeps advancing keeps the page', () => {
  const page = bench();
  page.watchdog.opened();
  for (let step = 0; step < 3; step += 1) {
    page.advance(30_000);
    page.watchdog.sawEvent();
  }
  page.advance(30_000);
  assert.equal(page.reloads(), 0, 'a delta every thirty seconds proves the fleet is moving');

  page.advance(30_000);
  assert.equal(page.reloads(), 1, 'once the deltas stop, the deadline still runs');
});

test('a heartbeat keeps an open but unchanged stream alive', () => {
  const page = bench();
  page.watchdog.opened();
  for (let beat = 0; beat < 8; beat += 1) {
    page.advance(15_000);
    page.watchdog.sawHeartbeat();
  }
  assert.equal(page.reloads(), 0, 'a quiet fleet is not a dead stream');
  assert.equal(page.watchdog.status(), 'live');

  page.advance(30_000);
  assert.equal(page.reloads(), 0, 'one missed heartbeat is not yet a fault');
  page.advance(30_000);
  assert.equal(page.reloads(), 1, 'no heartbeat and no delta for a minute is a dead stream');
});

test('a stream that recovers after the deadline cancels the reload it asked for', () => {
  const page = bench();
  page.watchdog.opened();
  page.watchdog.closed();
  page.advance(60_000);
  assert.equal(page.reloads(), 1, 'the deadline asked for a reload');

  page.watchdog.sawEvent();
  assert.equal(page.watchdog.status(), 'live', 'a fleet that arrives again is current');
  page.advance(30_000);
  assert.equal(page.reloads(), 1, 'the recovery ends the reload request');
});

test('a hidden page never reloads, and reloads when it is shown again', () => {
  const page = bench();
  page.watchdog.opened();
  page.watchdog.closed();
  page.hide();
  page.advance(90_000);

  assert.equal(page.reloads(), 0, 'a background tab must not fight the person');
  assert.equal(page.watchdog.status(), 'reconnecting', 'it does not claim to reload while hidden');

  page.show();
  assert.equal(page.reloads(), 1, 'the stale page reloads once it is visible');
  assert.equal(page.watchdog.status(), 'reloading');
});
