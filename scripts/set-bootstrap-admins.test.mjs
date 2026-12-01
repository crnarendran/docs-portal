// `node --test scripts/set-bootstrap-admins.test.mjs`
// DP-26: argument checks of the command that sets the bootstrap admins, and a
// guard that no personal address comes back into the tracked source.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from './set-bootstrap-admins.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('addresses are trimmed, lower-cased and de-duplicated', () => {
  assert.deepEqual(parseArgs(['--project', 'p-one', ' Owner@Example.com', 'owner@example.com']), {
    projectId: 'p-one',
    adminEmails: ['owner@example.com'],
  });
});

test('the project must be named, with at least one well-formed address', () => {
  for (const argv of [
    [],
    ['owner@example.com'],
    ['--project', 'owner@example.com'],
    ['--project', 'p-one'],
    ['--project', 'p-one', 'owner'],
    ['--project', 'p-one', 'a@example.com,b@example.com'],
  ]) {
    assert.throws(() => parseArgs(argv), /usage:/, JSON.stringify(argv));
  }
});

test('no personal mailbox address is committed anywhere in the repo', () => {
  // consumer mail domains: the ones a person's own address would use
  const pattern = '[A-Za-z0-9._%+-]+@(gmail|googlemail|outlook|hotmail|yahoo|icloud|proton|protonmail|live)\\.[a-z]{2,}';
  let files = '';
  try {
    files = execFileSync('git', ['grep', '-I', '-i', '-l', '-E', pattern], { cwd: ROOT, encoding: 'utf8' });
  } catch (e) {
    if (e.status !== 1) throw e; // 1 = no match
  }
  assert.equal(files.trim(), ''); // file names only: never print the address
});
