// Deployment is part of the repository, not a step each machine repeats by
// hand. The unit has to be usable unchanged on every machine that runs the
// collector, and the page beside it has to say which machines those are and
// what a reader may and may not conclude from a snapshot.

import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (name: string): Promise<string> => fs.readFile(path.join(root, 'deploy', name), 'utf8');

test('the unit runs from a home relative worktree, so one file serves every machine', async () => {
  const text = await read('bellwether-topology.service');
  assert.match(
    text,
    /^WorkingDirectory=%h\/Source\/bellwether-topology\/topology-view$/m,
    'an absolute home path has to be edited on every machine, and then the file in the repository is not the file that runs',
  );
});

test('the unit names absolute binaries and keeps the service up', async () => {
  const text = await read('bellwether-topology.service');
  assert.match(text, /^ExecStart=\/.*\/node src\/cli\.ts --host 0\.0\.0\.0 --port 4780$/m, 'systemd does not read a login PATH');
  assert.match(text, /^ExecStartPre=\/.*\/npm run build$/m, 'public/build/app.js is ignored by git, so a fresh checkout has no bundle');
  assert.match(text, /^Restart=always$/m, 'a view that exits cleanly is still a view that must come back');
  assert.match(text, /^WantedBy=default\.target$/m, 'a user unit needs a target to be enabled into');
});

test('the deployment page names the machines and what a reader may conclude', async () => {
  const page = await read('README.md');
  for (const name of ['birch', 'dogwood', 'cedar']) assert.ok(page.includes(name), `${name} is named on the page`);
  assert.ok(page.includes('pane-less'), 'the page carries the stable acceptance');
  assert.ok(page.includes('held'), 'the page explains the hold count a reader may have to interpret');
  assert.ok(page.includes('not the thing to check'), 'the page says a total drifts with the fleet');
});

test('the page explains the two steps a deploy proved necessary', async () => {
  const page = await read('README.md');
  assert.ok(page.includes('npm ci'), 'a fresh worktree has no node_modules, and the unit builds before it starts');
  assert.ok(page.includes('10-peers.conf'), 'a peer list belongs to one machine, so it is a drop-in and not part of the shared unit');
  assert.match(page, /--peer/, 'the drop-in the page names has to show the flag it carries');
});

test('the drop-in in the repository names one peer and replaces ExecStart', async () => {
  const dropIn = await read('10-peers.conf');
  assert.match(dropIn, /^ExecStart=$/m, 'without the empty assignment systemd cannot replace an ExecStart, only add one');
  assert.match(dropIn, /^ExecStart=\/.*\/node src\/cli\.ts --host 0\.0\.0\.0 --port 4780 --peer http:\/\/192\.0\.2\.45:4780 --inbox /m);
});

test('the drop-in reads the inbox a machine that nothing may dial pushes into', async () => {
  const dropIn = await read('10-peers.conf');
  assert.match(dropIn, /--inbox %h\/\.local\/state\/bellwether-topology\/inbox$/m, 'the inbox belongs to one machine, like the peer list');
});

test('the Mac pushes over a connection it opens, and the plist starts nothing else', async () => {
  const plist = await read('mac-push.plist');
  assert.ok(plist.includes('<string>local.bellwether-topology-push</string>'), 'a launchd agent has a label');
  assert.match(plist, /\/bin\/(zsh|bash)<\/string>/, 'launchd does not read a login PATH, so a shell sets it');
  assert.ok(plist.includes('--push-ssh birch'), 'the Mac dials birch; nothing dials the Mac');
  assert.ok(plist.includes('--push-script'), 'the far end of the push is named, and it only writes a file');
  assert.ok(plist.includes('--label "Laptop"'), 'the label the fleet already uses keeps the Mac one machine');
  assert.ok(plist.includes('<key>RunAtLoad</key>'), 'the push starts when the Mac logs in');
  assert.ok(plist.includes('<key>KeepAlive</key>'), 'a push that exits has to come back');
  assert.ok(!/0\.0\.0\.0|--host/.test(plist), 'the Mac serves nothing');
});

test('the page says what a stale machine is and what has to run on the Mac', async () => {
  const page = await read('README.md');
  assert.ok(page.includes('stale'), 'a reader has to know a push that stops is drawn stale');
  assert.ok(page.includes('mac-push.plist'), 'the artifact that starts the push on the Mac is named');
  assert.ok(page.includes('launchctl bootstrap'), 'starting it is a command, and the page carries it');
  assert.match(page, /nothing (here |on this machine )?dials the Mac/i, 'the rule the transport honours is stated');
});

test('the page carries the check that caught a replaced peer flag', async () => {
  const page = await read('README.md');
  assert.ok(page.includes('Checks after installing'), 'a check belongs in a procedure, not in a story about one');
  assert.ok(page.includes('"source":"federated"') && page.includes('"source":"registry"'), 'the check has to say which answer is right on which machine');
});

test('the page says how the bundle is built and which worktree is live', async () => {
  const page = await read('README.md');
  assert.ok(page.includes('ExecStartPre'), 'the build step has a name, and the page should use it');
  assert.ok(page.includes('every start'), 'a reader has to know a checkout alone does not reach the page');
  assert.match(page, /only `topology-view` is the worktree the collector runs from/i, 'a clone with several worktrees needs one named as live');
});
