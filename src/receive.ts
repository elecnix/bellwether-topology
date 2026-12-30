#!/usr/bin/env node
// The far end of a push: reads one JSON snapshot per line from standard input
// and writes each into the inbox, stamped with the time it arrived on this
// machine. A machine that nothing here may dial runs this on the collector's
// machine over a connection it opens, so the only traffic is outbound from the
// machine whose feed the view needs.
//
// It writes one file and nothing else: no network, no Bellwether home, no
// agent can be touched by anything that reaches it.

import fs from 'node:fs';
import path from 'node:path';
import { isTopologySnapshot, writeReceived } from './topology/inbox.ts';

const MAX_LINE_BYTES = 8 * 1024 * 1024;

const dir = process.argv[2] as string | undefined;
if (!dir) {
  process.stderr.write('usage: node src/receive.ts <inbox directory>\n');
  process.exit(2);
}

/** Reads whole lines from stdin, up to a size a snapshot of a fleet can reach. */
function lines(onLine: (line: string) => void): void {
  let buffer = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk: string) => {
    buffer += chunk;
    if (buffer.length > MAX_LINE_BYTES) {
      process.stderr.write(`bellwether topology: a push of more than ${MAX_LINE_BYTES} bytes was refused\n`);
      process.exit(1);
    }
    for (;;) {
      const index = buffer.indexOf('\n');
      if (index < 0) return;
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      onLine(line);
    }
  });
}

/** One push, written under a temporary name and renamed into place. */
async function receive(line: string): Promise<void> {
  if (line.trim().length === 0) return;
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch (error) {
    process.stderr.write(`bellwether topology: a push was not JSON: ${(error as Error).message}\n`);
    return;
  }
  if (!isTopologySnapshot(value)) {
    process.stderr.write('bellwether topology: a push was not a topology snapshot\n');
    return;
  }
  try {
    const file = await writeReceived(dir as string, value, new Date());
    process.stderr.write(`bellwether topology: received ${path.basename(file)} (${value.agents.length} agents)\n`);
  } catch (error) {
    process.stderr.write(`bellwether topology: could not keep a push: ${(error as Error).message}\n`);
  }
}

// One line at a time, in order, so two pushes cannot race for one file.
let queue: Promise<void> = Promise.resolve();
lines((line) => {
  queue = queue.then(() => receive(line));
});
const finish = (): void => {
  void queue.then(() => process.exit(0));
};
process.stdin.on('end', finish);
process.once('SIGTERM', finish);

// A directory this user cannot write is a reason to stop, not to wait for more
// pushes that will be dropped.
try {
  fs.mkdirSync(dir as string, { recursive: true });
} catch (error) {
  process.stderr.write(`bellwether topology: cannot use ${dir}: ${(error as Error).message}\n`);
  process.exit(1);
}
