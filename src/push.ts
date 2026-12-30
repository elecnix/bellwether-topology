// The near end of a push: one machine reads its own Bellwether home and sends
// each snapshot over a connection it opens to the collector, as one JSON line
// per poll. The collector never dials back, which is the point: a machine whose
// key is not in any other machine's authorized_keys still reaches the page.
//
// The link is held open between pushes and opened again when it drops, so a
// laptop that slept or changed networks resumes with the next push rather than
// waiting for a restart.

import { spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Writable } from 'node:stream';

/** The link: a writable stdin, and the two streams it was given inherited. */
type Link = ChildProcessByStdio<Writable, null, null>;
import type { SnapshotSource } from './topology/source.ts';

export interface PusherOptions {
  /** What to send: this machine's own snapshot source. */
  source: SnapshotSource;
  /** The program that carries the push, such as `ssh`. */
  command: string;
  /** Its arguments, ending with the receiver on the far side and its inbox. */
  args: string[];
  /** How long to wait between pushes once one has landed. */
  intervalMs?: number;
  /** How long to wait after a failed push before trying again. */
  retryMs?: number;
  /** Where a line about each push goes. Defaults to standard error. */
  log?: (line: string) => void;
}

/** One push channel to a collector, kept open across pushes. */
export class Pusher {
  private readonly options: PusherOptions;
  private readonly intervalMs: number;
  private readonly retryMs: number;
  private readonly log: (line: string) => void;
  private child?: Link;
  private timer?: NodeJS.Timeout;
  private running = false;
  private failures = 0;
  private pushes = 0;

  constructor(options: PusherOptions) {
    this.options = options;
    this.intervalMs = options.intervalMs ?? 5000;
    this.retryMs = options.retryMs ?? 2000;
    this.log = options.log ?? ((line) => process.stderr.write(`${line}\n`));
  }

  /** The pid of the link currently held, or undefined when no link is open. */
  get pid(): number | undefined {
    return this.child?.pid;
  }

  get sent(): number {
    return this.pushes;
  }

  /**
   * One push over the link, opening it when none is open. A link that died
   * between pushes is replaced here, which is why a reconnect is not a special
   * case: every push begins by asking whether there is a link to write to.
   */
  async pushOnce(): Promise<void> {
    const snapshot = await this.options.source.readSnapshot();
    const child = this.child ?? this.open();
    const line = `${JSON.stringify(snapshot)}\n`;
    await new Promise<void>((resolve, reject) => {
      child.stdin.write(line, (error) => {
        if (error) {
          this.close();
          reject(error);
          return;
        }
        resolve();
      });
    });
    this.pushes += 1;
  }

  /** Push now and then on the interval, for as long as nothing stops it. */
  start(): void {
    if (this.running) return;
    this.running = true;
    const tick = async (): Promise<void> => {
      if (!this.running) return;
      let wait = this.intervalMs;
      try {
        await this.pushOnce();
        this.failures = 0;
      } catch (error) {
        this.failures += 1;
        wait = Math.min(this.intervalMs, this.retryMs * Math.max(1, this.failures));
        this.log(`push failed (${this.failures}): ${(error as Error).message}`);
      }
      if (!this.running) return;
      this.timer = setTimeout(() => void tick(), wait);
      this.timer.unref?.();
    };
    void tick();
  }

  /** Ends the link and waits for the program carrying it to exit. */
  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    const child = this.child;
    this.child = undefined;
    if (!child) return;
    await new Promise<void>((resolve) => {
      const give = setTimeout(() => {
        child.kill('SIGKILL');
      }, 2000);
      give.unref?.();
      child.once('exit', () => {
        clearTimeout(give);
        resolve();
      });
      child.stdin.end();
      child.kill('SIGTERM');
    });
  }

  private open(): Link {
    const child: Link = spawn(this.options.command, this.options.args, { stdio: ['pipe', 'inherit', 'inherit'] });
    this.child = child;
    const forget = (): void => {
      if (this.child === child) this.child = undefined;
    };
    child.once('exit', (code, signal) => {
      forget();
      if (this.running) this.log(`push link closed (${signal ?? `exit ${code}`}); the next push opens another`);
    });
    child.once('error', (error) => {
      forget();
      this.log(`push link failed: ${error.message}`);
    });
    // A reader that exits early must not make the pusher die of SIGPIPE.
    child.stdin.on('error', () => forget());
    child.stdin.setDefaultEncoding('utf8');
    this.log(`push link open (pid ${child.pid ?? 'unknown'})`);
    return child;
  }

  private close(): void {
    const child = this.child;
    this.child = undefined;
    if (!child) return;
    child.stdin.end();
    child.kill('SIGTERM');
  }
}
