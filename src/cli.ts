#!/usr/bin/env node
// The command: point the collector at one machine's Bellwether home and serve
// the page. It reads; it never writes to ~/.bellwether.

import os from 'node:os';
import path from 'node:path';
import { RegistrySource } from './topology/registry-source.ts';
import { herdrPanes } from './topology/herdr-panes.ts';
import { FederatedSource } from './topology/federated-source.ts';
import { createServer } from './server.ts';
import { Pusher } from './push.ts';

interface Args {
  home: string;
  socket?: string;
  relayStatusFile?: string;
  label?: string;
  identityDir: string;
  includeExited: boolean;
  peers: string[];
  inbox?: string;
  push?: PushArgs;
  port: number;
  host: string;
  interval: number;
  open: boolean;
}

/** How a machine that nothing may dial sends its snapshot to a collector. */
interface PushArgs {
  ssh: string;
  inbox: string;
  script: string;
  node: string;
  interval: number;
}

const USAGE = `bellwether-topology: a live, read-only view of a Bellwether fleet

Usage: node src/cli.ts [options]

  --home <dir>            Bellwether home to read (default: $BELLWETHER_HOME or ~/.bellwether)
  --socket <path>         Daemon socket (default: <home>/daemon.sock)
  --relay-status <file>   Read a recorded relay-status answer instead of asking the socket
  --label <name>          The label this machine answers to on a page another machine serves
  --identity-dir <dir>    Where Claude Code sessions keep their agent handles
                          (default: $CLAUDE_AGENT_IDENTITY_DIR, then ~/.claude/handles)
  --inbox <dir>           Read snapshots other machines pushed here (repeatable peers merge too)
  --include-exited        Keep exited agents and disconnected sessions (debugging)
  --peer <url>            Merge another collector's /api/snapshot (repeatable)

Push this machine's snapshot to a collector it can reach, for a machine no
collector may dial. It opens the connection and holds it open; the collector
never calls back:

  --push-ssh <target>     ssh destination on the collector, such as birch
  --push-inbox <dir>      The inbox on that machine, read by the collector there
  --push-script <path>    src/receive.ts on that machine
  --push-node <path>      The node binary there (default: node)
  --push-interval <ms>    How often to push (default: 5000; the collector draws
                          a push stale after 30 s, so keep this well below that)
  --port <number>         Port to listen on (default: 4780; 0 picks a free one)
  --host <address>        Address to bind (default: 127.0.0.1; this view has no login)
  --interval <ms>         Poll interval in milliseconds (default: 1000)
  --help                  Show this text
`;

function parse(argv: string[]): Args {
  const args: Args = {
    home: process.env['BELLWETHER_HOME'] ?? path.join(os.homedir(), '.bellwether'),
    identityDir: process.env['CLAUDE_AGENT_IDENTITY_DIR'] ?? path.join(os.homedir(), '.claude', 'handles'),
    includeExited: false,
    peers: [],
    port: 4780,
    host: '127.0.0.1',
    interval: 1000,
    open: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = (): string => {
      const next = argv[index + 1];
      if (next === undefined) throw new Error(`${flag} needs a value`);
      index += 1;
      return next;
    };
    switch (flag) {
      case '--home':
        args.home = value();
        break;
      case '--socket':
        args.socket = value();
        break;
      case '--relay-status':
        args.relayStatusFile = value();
        break;
      case '--peer':
        args.peers.push(value());
        break;
      case '--label':
        args.label = value();
        break;
      case '--identity-dir':
        args.identityDir = value();
        break;
      case '--inbox':
        args.inbox = value();
        break;
      case '--push-ssh':
        args.push = { ...(args.push ?? { inbox: '', script: '', node: 'node', interval: 5000 }), ssh: value() };
        break;
      case '--push-inbox':
        args.push = { ...(args.push ?? { ssh: '', script: '', node: 'node', interval: 5000 }), inbox: value() };
        break;
      case '--push-script':
        args.push = { ...(args.push ?? { ssh: '', inbox: '', node: 'node', interval: 5000 }), script: value() };
        break;
      case '--push-node':
        args.push = { ...(args.push ?? { ssh: '', inbox: '', script: '', interval: 5000 }), node: value() };
        break;
      case '--push-interval':
        args.push = { ...(args.push ?? { ssh: '', inbox: '', script: '', node: 'node', interval: 5000 }), interval: Number(value()) };
        break;
      case '--include-exited':
        args.includeExited = true;
        break;
      case '--port':
        args.port = Number(value());
        break;
      case '--host':
        args.host = value();
        break;
      case '--interval':
        args.interval = Number(value());
        break;
      case '--open':
        args.open = true;
        break;
      case '--help':
      case '-h':
        process.stdout.write(USAGE);
        process.exit(0);
        break;
      default:
        throw new Error(`unknown option ${flag}\n\n${USAGE}`);
    }
  }
  if (!Number.isInteger(args.port) || args.port < 0 || args.port > 65535) throw new Error('--port must be a port number');
  if (!Number.isFinite(args.interval) || args.interval < 100) throw new Error('--interval must be at least 100 ms');
  if (args.push) {
    if (!args.push.ssh || !args.push.inbox || !args.push.script) {
      throw new Error('--push needs --push-ssh, --push-inbox and --push-script');
    }
    if (!Number.isFinite(args.push.interval) || args.push.interval < 500) throw new Error('--push-interval must be at least 500 ms');
  }
  return args;
}

const args = parse(process.argv.slice(2));
const registry = new RegistrySource({
  home: args.home,
  includeExited: args.includeExited,
  identityDir: args.identityDir,
  ...(args.label ? { label: args.label } : {}),
  ...(args.socket ? { socketPath: args.socket } : {}),
  ...(args.relayStatusFile ? { relayStatusFile: args.relayStatusFile } : { paneSource: herdrPanes }),
});

// Push mode: this machine sends its snapshot over a connection it opens, and
// serves nothing. Nothing here asks the far machine anything, and nothing on
// the far side can reach back.
if (args.push) {
  const pusher = new Pusher({
    source: registry,
    command: 'ssh',
    // BatchMode keeps a launchd process from waiting on a passphrase prompt,
    // and the keepalives end a link the network dropped, so the next push
    // opens another instead of writing into a dead one.
    args: [
      '-o',
      'BatchMode=yes',
      '-o',
      'ServerAliveInterval=15',
      '-o',
      'ServerAliveCountMax=3',
      args.push.ssh,
      args.push.node,
      args.push.script,
      args.push.inbox,
    ],
    intervalMs: args.push.interval,
  });
  const stopped = async (): Promise<void> => {
    await pusher.stop();
    process.exit(0);
  };
  process.once('SIGINT', () => void stopped());
  process.once('SIGTERM', () => void stopped());
  pusher.start();
  process.stdout.write(
    [
      `pushing ${args.home} as ${args.label ?? 'this machine'} to ${args.push.ssh}`,
      `  one snapshot every ${args.push.interval} ms; the collector draws it stale after 30 s with no push`,
      `  this process opens the connection and cannot act on an agent`,
      '',
    ].join('\n'),
  );
} else {
  const source =
    args.peers.length > 0 || args.inbox
      ? new FederatedSource(registry, args.peers, { ...(args.inbox ? { inbox: args.inbox } : {}) })
      : registry;
  const app = createServer({ source, pollMs: args.interval, host: args.host, port: args.port });
  const { port } = await app.listen();
  process.stdout.write(
    [
      `bellwether topology on http://${args.host}:${port}/`,
      `  reading ${args.home} (machine ${source.name})`,
      ...(args.peers.length > 0 ? [`  merging ${args.peers.join(', ')}`] : []),
      ...(args.inbox ? [`  reading pushes from ${args.inbox}`] : []),
      `  polling every ${args.interval} ms; this view cannot act on an agent`,
      '',
    ].join('\n'),
  );

  const shutdown = async (): Promise<void> => {
    await app.close();
    process.exit(0);
  };
  process.once('SIGINT', () => void shutdown());
  process.once('SIGTERM', () => void shutdown());
}
