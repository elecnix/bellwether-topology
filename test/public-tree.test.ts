// The repository is public, so nothing in it may describe the fleet that wrote
// it. These checks name no real machine or person: each states what is allowed,
// and anything else fails.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
  .split('\0')
  .filter((file) => file && file !== 'package-lock.json' && !file.endsWith('.png') && fs.existsSync(path.join(root, file)));

/** Every match of `pattern` in a tracked file that `allowed` does not accept. */
function offenders(pattern: RegExp, allowed: (match: string) => boolean = () => false): string[] {
  return files.flatMap((file) =>
    [...fs.readFileSync(path.join(root, file), 'utf8').matchAll(pattern)]
      .filter((match) => !allowed(match[0]))
      .map((match) => `${file}: ${match[0]}`),
  );
}

test('no private network address is committed', () => {
  assert.deepEqual(offenders(/\b(?:192\.168|10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/g), []);
});

test('a home path names only a placeholder user', () => {
  assert.deepEqual(offenders(/\/(?:home|Users)\/[A-Za-z0-9._-]+/g, (match) => /\/(operator|linuxbrew|n)$/.test(match)), []);
});

test('no page or policy reaches a hosted image service', () => {
  assert.deepEqual(offenders(/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev/g), []);
});

test('no email address is committed', () => {
  assert.deepEqual(offenders(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.(?:com|net|org|ai|io|dev|ca)\b/g), []);
});

test('a recorded fleet names only invented machines', () => {
  const invented = /^(local|alder|birch|cedar|dogwood|Dogwood|elm|fir|gum|hazel|Laptop|[0-9a-f]{32}|unknown machine|)$/;
  const hosts = offenders(/"(?:host|self|parentHost|machineLabel)": "[^"]*"/g, (entry) => invented.test(entry.split('"')[3]!));
  assert.deepEqual(hosts.filter((line) => line.startsWith('test/fixtures/')), []);
});
