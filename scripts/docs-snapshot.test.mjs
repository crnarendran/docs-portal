// `node --test scripts/docs-snapshot.test.mjs`
// DP-23 (read Firestore once per build) and DP-24 (keep it that way). No
// emulator and no network: Firestore is a fake that counts its reads.
// Imports visibility.ts directly: needs Node's type stripping (22.18+ / 24).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  COLLECTIONS,
  toSnapshotDoc,
  buildSnapshot,
  writeSnapshot,
  createDocsSource,
  snapshotPaths,
} from '../src/lib/docsSnapshot.mjs';
import { isPublicDoc } from '../src/lib/visibility.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const stamp = (iso) => ({ toDate: () => new Date(iso) });

const PUBLIC = {
  slug: 'guides/open',
  project: 'sanjeev-ai',
  meta: { title: 'Open Guide', description: 'For everyone', public: true, date: stamp('2026-01-02T03:04:05Z'), review: { due: stamp('2026-02-01T00:00:00Z') } },
  content: 'PUBLIC-BODY',
};
const PROTECTED = {
  slug: 'specs/secret',
  project: 'swarmkit',
  meta: { title: 'SECRET-TITLE', description: 'SECRET-DESCRIPTION', section: 'SECRET-SECTION', date: stamp('2026-03-04T00:00:00Z'), requiresLogin: false },
  content: 'SECRET-BODY',
};

function fakeDb(collections) {
  const reads = [];
  return {
    reads,
    collection: (name) => ({
      get: async () => {
        reads.push(name);
        return { docs: (collections[name] || []).map((data) => ({ data: () => data })) };
      },
    }),
  };
}

const tempRoot = (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dp23-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

async function seededSnapshot(root, projectId = 'p-one') {
  const db = fakeDb({ portal_docs: [PUBLIC, PROTECTED], portal_docs_dev: [PUBLIC] });
  const snapshot = await buildSnapshot(db, projectId);
  writeSnapshot(root, snapshot);
  return snapshot;
}

test('a public doc keeps its meta and body, with timestamps as ISO strings', () => {
  const row = toSnapshotDoc(PUBLIC);
  assert.equal(row.content, 'PUBLIC-BODY');
  assert.equal(row.meta.title, 'Open Guide');
  assert.equal(row.meta.description, 'For everyone');
  assert.equal(row.meta.date, '2026-01-02T03:04:05.000Z');
  assert.equal(row.meta.review.due, '2026-02-01T00:00:00.000Z');
});

test('a protected doc reaches disk with no body, title or other frontmatter', () => {
  const row = toSnapshotDoc(PROTECTED);
  assert.deepEqual(row, { slug: 'specs/secret', project: 'swarmkit', meta: { date: '2026-03-04T00:00:00.000Z' } });
  assert.doesNotMatch(JSON.stringify(row), /SECRET/);
});

test('the snapshot decides "public" exactly as src/lib/visibility.ts does', () => {
  for (const meta of [undefined, {}, { public: true }, { public: 'true' }, { public: false }, { requiresLogin: false }]) {
    const row = toSnapshotDoc({ slug: 's', project: 'p', meta, content: 'body' });
    assert.equal(row.content === 'body', isPublicDoc(meta), JSON.stringify(meta));
  }
});

test('DP-23: the snapshot reads each collection exactly once', async () => {
  const db = fakeDb({ portal_docs: [PUBLIC, PROTECTED], portal_docs_dev: [PUBLIC] });
  const snapshot = await buildSnapshot(db, 'p-one');
  assert.deepEqual([...db.reads].sort(), ['portal_docs', 'portal_docs_dev']);
  assert.deepEqual(COLLECTIONS, ['portal_docs', 'portal_docs_dev']);
  assert.equal(snapshot.projectId, 'p-one');
  assert.equal(snapshot.collections.portal_docs.length, 2);
  assert.equal(snapshot.collections.portal_docs_dev.length, 1);
});

test('the snapshot lives in .cache/, never under public/ or out/', () => {
  const { snapshot, readLog } = snapshotPaths('/repo');
  for (const p of [snapshot, readLog]) assert.equal(path.basename(path.dirname(p)), '.cache');
});

function source(root, { isBuild, projectId = 'p-one' }) {
  const live = [];
  const logs = [];
  const read = createDocsSource({
    root,
    projectId,
    isBuild,
    readLive: async (collection) => {
      live.push(collection);
      return [PUBLIC];
    },
    log: (line) => logs.push(line),
  });
  return { read, live, logs };
}

for (const isBuild of [true, false]) {
  test(`with a snapshot, ${isBuild ? 'next build' : 'next dev'} never reads Firestore`, async (t) => {
    const root = tempRoot(t);
    await seededSnapshot(root);
    const { read, live } = source(root, { isBuild });
    for (let page = 0; page < 50; page++) {
      assert.equal((await read('portal_docs')).length, 2);
      assert.equal((await read('portal_docs_dev')).length, 1);
    }
    assert.deepEqual(live, []);
    assert.equal(existsSync(snapshotPaths(root).readLog), false);
  });
}

test('next dev without a snapshot reads Firestore, logs it and counts it', async (t) => {
  const root = tempRoot(t);
  const { read, live, logs } = source(root, { isBuild: false });
  assert.equal((await read('portal_docs')).length, 1);
  assert.deepEqual(live, ['portal_docs']);
  assert.match(logs.join('\n'), /live Firestore read: portal_docs/);
  assert.equal(readFileSync(snapshotPaths(root).readLog, 'utf8'), 'portal_docs\n');
});

test('next build without a snapshot fails instead of reading once per page', async (t) => {
  const { read, live } = source(tempRoot(t), { isBuild: true });
  await assert.rejects(read('portal_docs'), /no docs snapshot.*npm run build/is);
  assert.deepEqual(live, []);
});

test('a snapshot of another Firebase project is never served', async (t) => {
  const root = tempRoot(t);
  await seededSnapshot(root, 'docs-portal-staging');
  const build = source(root, { isBuild: true, projectId: 'docs-portal-prod' });
  await assert.rejects(build.read('portal_docs'), /docs-portal-staging.*docs-portal-prod/s);
  assert.deepEqual(build.live, []);
  const dev = source(root, { isBuild: false, projectId: 'demo-docs-portal' });
  await dev.read('portal_docs');
  assert.deepEqual(dev.live, ['portal_docs']);
});

test('a corrupt snapshot fails the build', async (t) => {
  const root = tempRoot(t);
  mkdirSync(path.dirname(snapshotPaths(root).snapshot), { recursive: true });
  writeFileSync(snapshotPaths(root).snapshot, '{"collections":');
  const { read, live } = source(root, { isBuild: true });
  await assert.rejects(read('portal_docs'), /docs snapshot/i);
  assert.deepEqual(live, []);
});

test('writing a snapshot clears the previous build\'s read count', async (t) => {
  const root = tempRoot(t);
  mkdirSync(path.dirname(snapshotPaths(root).readLog), { recursive: true });
  writeFileSync(snapshotPaths(root).readLog, 'portal_docs\n');
  await seededSnapshot(root);
  assert.equal(existsSync(snapshotPaths(root).readLog), false);
});

// --- DP-24: the check that runs after next build ---

const assertScript = path.join(ROOT, 'scripts', 'assert-no-build-reads.mjs');
const runAssert = (cwd) => spawnSync(process.execPath, [assertScript], { cwd, encoding: 'utf8' });

test('DP-24: a clean build prints the counts, passes and removes the snapshot', async (t) => {
  const root = tempRoot(t);
  await seededSnapshot(root);
  const r = runAssert(root);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /snapshot: portal_docs 2, portal_docs_dev 1/);
  assert.match(r.stdout, /next build: 0 Firestore reads/);
  assert.equal(existsSync(snapshotPaths(root).snapshot), false);
});

test('DP-24: any Firestore read during next build fails the job', async (t) => {
  const root = tempRoot(t);
  await seededSnapshot(root);
  writeFileSync(snapshotPaths(root).readLog, 'portal_docs\nportal_docs\nportal_docs_dev\n');
  const r = runAssert(root);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /3 Firestore collection read/);
});

test('DP-24: with no snapshot there is nothing proven, so the job fails', (t) => {
  const r = runAssert(tempRoot(t));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /no docs snapshot/i);
});

for (const dir of ['out', 'public']) {
  test(`a copy of the snapshot under ${dir}/ fails the job`, async (t) => {
    const root = tempRoot(t);
    await seededSnapshot(root);
    mkdirSync(path.join(root, dir, 'deep'), { recursive: true });
    writeFileSync(path.join(root, dir, 'deep', 'docs-snapshot.json'), '{}');
    const r = runAssert(root);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /docs-snapshot\.json/);
  });
}

// --- wiring ---

test('npm run build snapshots before next build and checks after it', () => {
  const { scripts } = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(scripts.build, 'node scripts/snapshot-docs.mjs && node scripts/fetch-apps.mjs && node scripts/next-build.mjs && node scripts/assert-no-build-reads.mjs');
});

test('.cache/ is gitignored', () => {
  assert.match(readFileSync(path.join(ROOT, '.gitignore'), 'utf8'), /^\/\.cache\/$/m);
});

test('no deploy workflow uploads an artifact or a cache (the snapshot must not leave the runner)', () => {
  for (const file of ['deploy-staging.yml', 'deploy-prod.yml']) {
    const text = readFileSync(path.join(ROOT, '.github', 'workflows', file), 'utf8');
    assert.doesNotMatch(text, /upload-artifact|actions\/cache|\.cache\//, file);
    assert.match(text, /npm run build/, file);
    const commands = text.split('\n').filter((line) => !line.trim().startsWith('#')).join('\n');
    assert.doesNotMatch(commands, /\bnext build\b/, `${file} must build through npm run build`);
  }
});

test('only the docs loader reaches Firestore with the Admin SDK in src/', () => {
  const offenders = readdirSync(path.join(ROOT, 'src'), { recursive: true })
    .map((f) => String(f).replace(/\\/g, '/'))
    .filter((f) => /\.(ts|tsx|mjs|js)$/.test(f) && !f.includes('.test.'))
    .filter((f) => /from ['"]firebase-admin/.test(readFileSync(path.join(ROOT, 'src', f), 'utf8')));
  assert.deepEqual(offenders, ['lib/mdx.ts']);
});
