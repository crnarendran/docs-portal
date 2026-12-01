// `node --test scripts/public-log.test.mjs`
// DP-12b: this repo is public, so its CI logs are too. Nothing the build or the
// leak guard prints may carry a protected doc's title, text, project or slug.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { shortHash, safeOutPath, describeError, createBuildLogRedactor } from './public-log.mjs';
import { runGuard } from './check-protected-leak.mjs';
import { runRedacted } from './next-build.mjs';
import { loadSnapshot, snapshotPaths } from '../src/lib/docsSnapshot.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const SECRET = {
  project: 'zebraproject',
  slug: 'specs/quartz-merger',
  meta: { title: 'Walrus Acquisition Plan' },
  content: '# Heading\nThe okapi offer closes on the first of March, in confidence.',
};
const PROTECTED_STRINGS = /zebraproject|quartz-merger|Walrus|Acquisition|okapi/i;
const KEY = createHash('sha256').update('zebraproject/specs/quartz-merger').digest('hex').slice(0, 8);

const tempRoot = (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dp12b-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

const fakeDb = (docs) => ({
  collection: (name) => ({
    get: async () => {
      const rows = (name === 'portal_docs' ? docs : []).map((data) => ({ data: () => data }));
      return { forEach: (fn) => rows.forEach(fn) };
    },
  }),
});

async function guard(t, files, db = fakeDb([SECRET])) {
  const out = path.join(tempRoot(t), 'out');
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(out, file)), { recursive: true });
    writeFileSync(path.join(out, file), text);
  }
  const lines = [];
  const code = await runGuard({ db, outDir: out, log: (l) => lines.push(l), error: (l) => lines.push(l) });
  return { code, output: lines.join('\n') };
}

test('a fixture leak fails the guard, and nothing it prints names what leaked', async (t) => {
  const { code, output } = await guard(t, {
    'index.html': `<h2>${SECRET.meta.title}</h2>`,
    'zebraproject/specs/quartz-merger.html': `<p>The okapi offer closes on the first of March, in confidence.</p>`,
    'zebraproject/specs/quartz-merger/__next._tree.txt': SECRET.meta.title,
  });
  assert.equal(code, 1);
  assert.match(output, /LEAK DETECTED: 3 hit/);
  assert.doesNotMatch(output, PROTECTED_STRINGS);
});

test('each hit says the file, the doc as a short hash, and which sentinel matched', async (t) => {
  const { output } = await guard(t, {
    'index.html': SECRET.meta.title,
    'zebraproject/specs/quartz-merger.html': 'The okapi offer closes on the first of March, in confidence.',
  });
  assert.match(output, new RegExp(`out/index\\.html +doc ${KEY} +matched: title`));
  // the doc's own page hashes to the same 8 characters as the doc
  assert.match(output, new RegExp(`out/<page ${KEY}>\\.html +doc ${KEY} +matched: body`));
});

test('a clean build still passes', async (t) => {
  const { code, output } = await guard(t, { 'index.html': 'nothing to see' });
  assert.equal(code, 0);
  assert.match(output, /DP-12: OK/);
  assert.doesNotMatch(output, PROTECTED_STRINGS);
});

test('a guard that crashes does not print what it was reading', async (t) => {
  const db = { collection: () => ({ get: async () => { throw Object.assign(new Error('bad value "Walrus Acquisition Plan" in documents/portal_docs/zebraproject_x'), { code: 7 }); } }) };
  const { code, output } = await guard(t, { 'index.html': '' }, db);
  assert.equal(code, 2);
  assert.match(output, /FATAL.*\[7\]/);
  assert.doesNotMatch(output, PROTECTED_STRINGS);
});

test('the short hash is the first 8 hex of sha256(project/slug)', () => {
  assert.equal(shortHash('zebraproject/specs/quartz-merger'), KEY);
});

test("the app's own files are named; every doc page is hashed", () => {
  for (const clear of ['index.html', '404.html', 'login.html', '__next._tree.txt', '_next/static/chunks/ab12.js', 'admin/__next._full.txt', '_not-found/__next._head.txt']) {
    assert.equal(safeOutPath(clear), `out/${clear}`);
  }
  assert.equal(safeOutPath('zebraproject/specs/quartz-merger.txt'), `out/<page ${KEY}>.txt`);
  assert.equal(safeOutPath('zebraproject\\specs\\quartz-merger.html'), `out/<page ${KEY}>.html`);
  // a project that happens to share an app route's name is still a doc page
  assert.doesNotMatch(safeOutPath('admin/specs/quartz-merger.html'), /quartz/);
});

test('an error keeps its code and reason but no names or values', () => {
  const refused = describeError(Object.assign(new Error('7 PERMISSION_DENIED: Missing or insufficient permissions.'), { code: 7 }));
  assert.match(refused, /\[7\].*PERMISSION_DENIED: Missing or insufficient permissions\./);
  const tooBig = describeError(new Error("3 INVALID_ARGUMENT: Document 'projects/p/databases/(default)/documents/portal_index/zebraproject' is too large (portal_index/zebraproject)"));
  assert.match(tooBig, /INVALID_ARGUMENT/);
  assert.doesNotMatch(tooBig, PROTECTED_STRINGS);
  const fsError = describeError(Object.assign(new Error("ENOENT: no such file, open '/r/out/zebraproject/x.html'"), { code: 'ENOENT', path: '/r/out/zebraproject/x.html' }));
  assert.match(fsError, /ENOENT/);
  assert.doesNotMatch(fsError, PROTECTED_STRINGS);
  assert.doesNotMatch(describeError(new Error('first line\nWalrus second line')), /Walrus/);
});

const ROUTES = ['zebraproject/specs/quartz-merger', 'zebraproject/specs/quartz-merger-two', 'sanjeev-ai/guides/open'];
const TABLE = [
  'Route (app)',
  '┌ ○ /',
  '├ ● /[project]/[...slug]',
  '│ ├ /zebraproject/specs/quartz-merger',
  '│ ├ /unknown-to-the-snapshot/walrus',
  '│ └ [+1042 more paths]',
  '└ ○ /unauthorized',
];

test("next build's route table is dropped, colour codes or not", () => {
  for (const lines of [TABLE, TABLE.map((l) => `\u001b[1m${l}\u001b[22m`)]) {
    const redact = createBuildLogRedactor(ROUTES);
    const kept = [...lines, '', '○  (Static)  prerendered as static content'].map(redact).filter((l) => l !== null);
    assert.equal(kept.length, 3);
    assert.match(kept[0], /route table omitted/i);
    assert.match(kept[2], /\(Static\)/);
    assert.doesNotMatch(kept.join('\n'), /quartz|walrus/i);
  }
});

test('a doc page named anywhere else in the build log is hashed', () => {
  const redact = createBuildLogRedactor(ROUTES);
  const line = redact('Error occurred prerendering page "/zebraproject/specs/quartz-merger". See .next/server/app/zebraproject/specs/quartz-merger-two.html');
  assert.doesNotMatch(line, PROTECTED_STRINGS);
  assert.ok(line.includes(`/<page ${KEY}>`), line);
  assert.equal(redact('✓ Compiled successfully in 13.2s'), '✓ Compiled successfully in 13.2s');
});

test('output after the route table is not swallowed', () => {
  const redact = createBuildLogRedactor(ROUTES);
  TABLE.forEach(redact);
  assert.equal(redact('Error: something broke'), 'Error: something broke');
});

test('the build runner redacts both streams and keeps the exit code', async () => {
  const lines = [];
  const script = `console.log(${JSON.stringify(TABLE.join('\n'))}); console.error('failed at /zebraproject/specs/quartz-merger'); process.exit(3)`;
  const code = await runRedacted(process.execPath, ['-e', script], ROUTES, {
    out: (l) => lines.push(l),
    err: (l) => lines.push(l),
  });
  assert.equal(code, 3);
  assert.doesNotMatch(lines.join('\n'), /quartz|walrus/i);
  assert.match(lines.join('\n'), /failed at/);
});

test('an unreadable snapshot is reported without quoting its contents', (t) => {
  const root = tempRoot(t);
  mkdirSync(path.dirname(snapshotPaths(root).snapshot), { recursive: true });
  writeFileSync(snapshotPaths(root).snapshot, '{"slug":"quartz-merger", zebraproject');
  assert.throws(() => loadSnapshot(root), (e) => /not valid JSON/.test(e.message) && !PROTECTED_STRINGS.test(e.message));
});

test('npm run build runs next build through the redacting runner', () => {
  const { scripts } = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(scripts.build, 'node scripts/snapshot-docs.mjs && node scripts/next-build.mjs && node scripts/assert-no-build-reads.mjs');
});

test('no build or guard script prints a raw error object', () => {
  for (const file of ['check-protected-leak.mjs', 'snapshot-docs.mjs']) {
    const text = readFileSync(path.join(ROOT, 'scripts', file), 'utf8');
    assert.doesNotMatch(text, /console\.error\([^)]*,\s*(err|e|error)\)/, file);
    assert.match(text, /describeError/, file);
  }
});

test('importing the runner or the guard runs nothing', () => {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', "await import('./scripts/next-build.mjs'); await import('./scripts/check-protected-leak.mjs'); console.log('quiet')"], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'quiet');
});
