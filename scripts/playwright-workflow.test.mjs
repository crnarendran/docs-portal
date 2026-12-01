// `node --test scripts/playwright-workflow.test.mjs`
// DP-9b: the Playwright suite needs the Firebase emulators. CI ran bare
// `playwright test`, so nothing listened on 127.0.0.1:8080 and every run timed
// out waiting for the web server.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const text = readFileSync(path.join(ROOT, '.github', 'workflows', 'playwright.yml'), 'utf8');
const workflow = yaml.load(text);
const steps = workflow.jobs.test.steps;
const commands = steps.map((s) => s.run || '').join('\n');
const using = (action) => steps.find((s) => s.uses?.startsWith(`${action}@`));
const indexOfRun = (pattern) => steps.findIndex((s) => pattern.test(s.run || ''));

test('the suite runs inside the emulators, through the same command used locally', () => {
  assert.match(commands, /^npm run test:e2e$/m);
  assert.doesNotMatch(commands, /playwright test/);
  const { scripts } = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(scripts['test:e2e'], 'node scripts/run-e2e.mjs');
  assert.match(readFileSync(path.join(ROOT, 'scripts', 'run-e2e.mjs'), 'utf8'), /firebase emulators:exec/);
});

test('everything the emulators need is installed before the suite runs', () => {
  assert.equal(String(using('actions/setup-java').with['java-version']), '21');
  const run = indexOfRun(/npm run test:e2e/);
  assert.ok(steps.indexOf(using('actions/setup-java')) < run);
  for (const needed of [/^npm ci$/m, /^npm ci --prefix functions$/m, /npm install -g firebase-tools@\d+\.\d+\.\d+/]) {
    const at = indexOfRun(needed);
    assert.ok(at >= 0 && at < run, String(needed));
  }
});

// lts/* moved to Node 26 under this workflow without anyone choosing it.
test('Node is pinned', () => {
  assert.equal(String(using('actions/setup-node').with['node-version']), '24');
});

test('Actions minutes: the same triggers, chromium only, superseded runs cancelled', () => {
  assert.deepEqual(workflow.on, {
    push: { branches: ['main', 'master'] },
    pull_request: { branches: ['main', 'master'] },
  });
  assert.match(commands, /^npx playwright install --with-deps chromium$/m);
  assert.doesNotMatch(text, /E2E_ALL_BROWSERS/);
  assert.equal(workflow.concurrency['cancel-in-progress'], true);
  assert.ok(workflow.jobs.test['timeout-minutes'] <= 30);
});

// The repo is public. With no secrets and a demo- project, the run cannot reach
// real data, so its log and report can only ever show synthetic seed content.
test('the run has no way to reach real data', () => {
  // the parsed workflow, so comments don't count
  assert.doesNotMatch(JSON.stringify(workflow), /secrets\.|GOOGLE_APPLICATION_CREDENTIALS|JAVA_TOOL_OPTIONS/);
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  assert.match(readFileSync(path.join(ROOT, 'scripts', 'run-e2e.mjs'), 'utf8'), /--project demo-docs-portal/);
});
