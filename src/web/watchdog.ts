// The page's watchdog: a kiosk has no refresh control, so a document that can
// no longer hear its collector must replace itself. One deadline covers both a
// stream that closed and a stream that is open but has stopped carrying the
// fleet, so there is one path and one timer.

/** How long the page may go without hearing from its stream before it reloads. */
export const STALE_AFTER_MS = 60_000;

/** The server beats every 15 seconds; two missed beats mean the stream is not answering. */
const QUIET_AFTER_MS = 30_000;

export type StreamStatus = 'live' | 'reconnecting' | 'reloading';

export interface StreamWatchdogOptions {
  /** The clock the deadline is judged by, for a test. */
  now?: () => number;
  /** Replace the document. */
  reload: () => void;
  /** How long the page waits. */
  staleAfterMs?: number;
  /** Never reload while the document is hidden. */
  isHidden?: () => boolean;
}

export interface StreamWatchdog {
  /** The stream opened, or reopened after a retry. */
  opened(): void;
  /** The stream closed or failed; the deadline runs from the last thing it said. */
  closed(): void;
  /** A snapshot or a delta arrived, so the revision advanced. */
  sawEvent(): void;
  /** A heartbeat arrived, so the stream is alive even when the fleet is quiet. */
  sawHeartbeat(): void;
  /** The page's one timer tick: reload when the deadline has passed and the page is visible. */
  tick(): void;
  status(): StreamStatus;
}

export function createStreamWatchdog(options: StreamWatchdogOptions): StreamWatchdog {
  const clock = options.now ?? (() => Date.now());
  const staleAfterMs = options.staleAfterMs ?? STALE_AFTER_MS;
  const hidden = options.isHidden ?? (() => false);
  let open = false;
  let lastHeardAt = clock();
  let reloading = false;

  const overdue = (now: number): boolean => now - lastHeardAt >= staleAfterMs;
  /** Anything heard from the stream proves the page is current again. */
  const heard = (): void => {
    open = true;
    lastHeardAt = clock();
    reloading = false;
  };

  return {
    opened() {
      heard();
    },
    closed() {
      open = false;
    },
    sawEvent() {
      heard();
    },
    sawHeartbeat() {
      heard();
    },
    tick() {
      const now = clock();
      if (reloading || !overdue(now) || hidden()) return;
      reloading = true;
      options.reload();
    },
    status() {
      const now = clock();
      if (reloading && !hidden()) return 'reloading';
      if (!open || overdue(now) || now - lastHeardAt >= QUIET_AFTER_MS) return 'reconnecting';
      return 'live';
    },
  };
}
