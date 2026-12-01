// `node --test scripts/portal-index.test.mjs`
// DP-25b: the deploy writes portal_index/{project} from the docs it has just
// read for the build snapshot. No emulator and no network: Firestore is a fake
// that records reads and writes.
// Imports visibility.ts directly: needs Node's type stripping (22.18+ / 24).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPortalIndexes, syncPortalIndexes } from './portal-index.mjs';
import { snapshotDocs, writesPortalIndex } from './snapshot-docs.mjs';
import { isPublicDoc } from '../src/lib/visibility.ts';
import { loadProtectedLinks } from '../src/lib/sidebarIndex.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const doc = (project, slug, meta = {}, content = 'BODY') => ({
  ...(project === undefined ? {} : { project }),
  slug,
  meta,
  content,
});

function fakeDb({ docs = [], dev = [], indexes = {}, failWrites } = {}) {
  const reads = [];
  const writes = [];
  const stored = new Map(Object.entries(indexes));
  const rows = { portal_docs: docs, portal_docs_dev: dev };
  return {
    reads,
    writes,
    stored,
    collection: (name) => ({
      get: async () => {
        reads.push(name);
        if (name === 'portal_index') {
          return { docs: [...stored].map(([id, data]) => ({ id, data: () => structuredClone(data) })) };
        }
        return { docs: rows[name].map((data) => ({ data: () => data })) };
      },
      doc: (id) => ({ path: `${name}/${id}`, id }),
    }),
    batch: () => {
      const ops = [];
      return {
        set: (ref, data) => ops.push(['set', ref.path, data, ref.id]),
        delete: (ref) => ops.push(['delete', ref.path, undefined, ref.id]),
        commit: async () => {
          if (failWrites) throw new Error(failWrites);
          for (const [op, p, data, id] of ops) {
            writes.push([op, p]);
            if (op === 'set') stored.set(id, data);
            else stored.delete(id);
          }
        },
      };
    },
  };
}

test('each project gets an index of ALL its protected docs, in a stable order', () => {
  const indexes = buildPortalIndexes([
    doc('keystar', 'b/two', { title: 'Two', section: 'Specs', category: 'Features' }),
    doc('swarmkit', 'only', { title: 'Only' }),
    doc('keystar', 'a/one', { title: 'One' }),
  ]);
  assert.deepEqual([...indexes.keys()].sort(), ['keystar', 'swarmkit']);
  assert.deepEqual(indexes.get('keystar'), {
    project: 'keystar',
    docs: [
      { slug: 'a/one', title: 'One' },
      { slug: 'b/two', title: 'Two', section: 'Specs', category: 'Features' },
    ],
  });
});

test('public docs are left out, deciding "public" exactly as visibility.ts does', () => {
  const metas = [undefined, {}, { public: true }, { public: 'true' }, { public: false }, { requiresLogin: false }];
  const indexes = buildPortalIndexes(metas.map((meta, i) => ({ project: 'p', slug: `s${i}`, meta })));
  assert.deepEqual(
    indexes.get('p').docs.map((d) => d.slug),
    metas.flatMap((meta, i) => (isPublicDoc(meta) ? [] : [`s${i}`]))
  );
});

test('a project whose docs are all public still gets an index, an empty one', () => {
  assert.deepEqual(buildPortalIndexes([doc('p', 'open', { public: true })]).get('p'), { project: 'p', docs: [] });
});

test('a doc with no project field counts as sanjeev-ai', () => {
  const indexes = buildPortalIndexes([doc(undefined, 'legacy'), doc('', 'blank'), doc('sanjeev-ai', 'new')]);
  assert.deepEqual([...indexes.keys()], ['sanjeev-ai']);
  assert.deepEqual(indexes.get('sanjeev-ai').docs.map((d) => d.slug), ['blank', 'legacy', 'new']);
});

test('an index carries only slug, title, section and category: no body, no other frontmatter', () => {
  const [entry] = buildPortalIndexes([
    doc('p', 'x', { description: 'SECRET-DESCRIPTION', section: '', category: 7 }, 'SECRET-BODY'),
  ]).get('p').docs;
  assert.deepEqual(entry, { slug: 'x', title: 'x', category: '7' });
});

test('a doc with no slug cannot be linked, so it is not listed', () => {
  assert.deepEqual(buildPortalIndexes([doc('p', undefined, { title: 'No slug' })]).get('p').docs, []);
});

test('what the deploy writes is what the sidebar reads, with no portal_docs query', async () => {
  const indexes = buildPortalIndexes([doc('keystar', 'k', { title: 'K', section: 'Specs', category: 'Features' })]);
  const links = await loadProtectedLinks(
    { unrestricted: false, projects: ['keystar'] },
    {
      getIndex: async (project) => indexes.get(project),
      listIndexes: async () => [...indexes.values()],
      listDocs: async () => assert.fail('the index should have been enough'),
    },
    { isPublic: isPublicDoc }
  );
  assert.deepEqual(links, [{ project: 'keystar', slug: 'k', title: 'K', section: 'Specs', category: 'Features' }]);
});

const wanted = () =>buildPortalIndexes([doc('a', 'one', { title: 'One' }), doc('b', 'two', { title: 'Two' })]);

test('missing indexes are written', async () => {
  const db = fakeDb();
  assert.deepEqual(await syncPortalIndexes(db, wanted()), { written: 2, unchanged: 0, removed: 0 });
  assert.deepEqual(db.writes, [['set', 'portal_index/a'], ['set', 'portal_index/b']]);
});

test('write-only-on-change: matching indexes cost no writes, whatever their key order', async () => {
  const db = fakeDb({
    indexes: {
      a: { docs: [{ title: 'One', slug: 'one' }], project: 'a' },
      b: { project: 'b', docs: [{ slug: 'two', title: 'Two' }] },
    },
  });
  assert.deepEqual(await syncPortalIndexes(db, wanted()), { written: 0, unchanged: 2, removed: 0 });
  assert.deepEqual(db.writes, []);
});

test('only the index that differs is rewritten, and it is replaced whole', async () => {
  const db = fakeDb({
    indexes: {
      a: { project: 'a', docs: [{ slug: 'one', title: 'One' }] },
      b: { project: 'b', docs: [{ slug: 'two', title: 'Old title' }, { slug: 'gone', title: 'Deleted' }] },
    },
  });
  assert.deepEqual(await syncPortalIndexes(db, wanted()), { written: 1, unchanged: 1, removed: 0 });
  assert.deepEqual(db.writes, [['set', 'portal_index/b']]);
  assert.deepEqual(db.stored.get('b'), { project: 'b', docs: [{ slug: 'two', title: 'Two' }] });
});

test('the index of a project with no docs left is removed, so no ghost links remain', async () => {
  const db = fakeDb({ indexes: { retired: { project: 'retired', docs: [{ slug: 'x', title: 'X' }] } } });
  assert.deepEqual(await syncPortalIndexes(db, wanted()), { written: 2, unchanged: 0, removed: 1 });
  assert.ok(db.writes.some(([op, p]) => op === 'delete' && p === 'portal_index/retired'));
});

test('an empty portal_docs read changes nothing', async () => {
  const db = fakeDb({ indexes: { a: { project: 'a', docs: [] } } });
  assert.deepEqual(await syncPortalIndexes(db, buildPortalIndexes([])), { written: 0, unchanged: 0, removed: 0 });
  assert.deepEqual(db.reads, []);
  assert.deepEqual(db.writes, []);
});

// --- the deploy step ---

const tempRoot = (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'dp25b-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

const DOCS = [
  doc('swarmkit', 'specs/secret', { title: 'SECRET-TITLE', section: 'SECRET-SECTION' }, 'SECRET-BODY'),
  doc('sanjeev-ai', 'open', { title: 'Open', public: true }),
];
const DEV = [doc('swarmkit', 'specs/draft', { title: 'DRAFT-TITLE' })];

async function runStep(t, { writeIndex, db = fakeDb({ docs: DOCS, dev: DEV }) }) {
  const root = tempRoot(t);
  const logs = [];
  await snapshotDocs(db, { projectId: 'p-one', root, writeIndex, log: (line) => logs.push(line) });
  const onDisk = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => readFileSync(path.join(e.parentPath, e.name), 'utf8'))
    .join('\n');
  return { db, logs: logs.join('\n'), onDisk };
}

test('no extra full-collection read: each docs collection is read once, with or without the index', async (t) => {
  const { db } = await runStep(t, { writeIndex: true });
  assert.deepEqual(db.reads, ['portal_docs', 'portal_docs_dev', 'portal_index']);
});

test('the index comes from portal_docs only, never the dev preview', async (t) => {
  const { db } = await runStep(t, { writeIndex: true });
  assert.deepEqual(db.stored.get('swarmkit'), {
    project: 'swarmkit',
    docs: [{ slug: 'specs/secret', title: 'SECRET-TITLE', section: 'SECRET-SECTION' }],
  });
});

test('protected titles reach Firestore but neither disk nor the log (CI logs here are public)', async (t) => {
  const { logs, onDisk } = await runStep(t, { writeIndex: true });
  assert.match(onDisk, /specs\/secret/); // the snapshot is there to be searched
  assert.doesNotMatch(onDisk, /SECRET-|DRAFT-TITLE/);
  assert.doesNotMatch(logs, /SECRET|DRAFT|swarmkit|specs\//);
  assert.match(logs, /portal_index: 2 written, 0 unchanged, 0 removed/);
});

test('outside a deploy nothing is written, and the log says so', async (t) => {
  const { db, logs } = await runStep(t, { writeIndex: false });
  assert.deepEqual(db.writes, []);
  assert.deepEqual(db.reads, ['portal_docs', 'portal_docs_dev']);
  assert.match(logs, /portal_index: not written/);
});

test('a refused write fails the step with Firestore\'s own error', async (t) => {
  const db = fakeDb({ docs: DOCS, failWrites: '7 PERMISSION_DENIED: Missing or insufficient permissions.' });
  await assert.rejects(runStep(t, { writeIndex: true, db }), /PERMISSION_DENIED: Missing or insufficient permissions/);
});

// GitHub runs repository_dispatch and schedule events from the workflow file on
// main while checking out staging, so a switch that lived only in the YAML
// would be missing from most staging deploys. The script decides instead, from
// variables GitHub always sets.
test('both deploy workflows write the index; local builds and other CI jobs do not', () => {
  for (const file of ['deploy-staging.yml', 'deploy-prod.yml']) {
    const name = readFileSync(path.join(ROOT, '.github', 'workflows', file), 'utf8').match(/^name: (.+?)\r?$/m)[1];
    assert.equal(writesPortalIndex({ GITHUB_ACTIONS: 'true', GITHUB_WORKFLOW: name }), true, name);
  }
  assert.equal(writesPortalIndex({}), false);
  assert.equal(writesPortalIndex({ GITHUB_ACTIONS: 'true', GITHUB_WORKFLOW: 'Playwright Tests' }), false);
  assert.equal(writesPortalIndex({ GITHUB_WORKFLOW: 'Deploy (Staging)' }), false);
});

test('WRITE_PORTAL_INDEX overrides, for emulator runs and for switching it off', () => {
  assert.equal(writesPortalIndex({ WRITE_PORTAL_INDEX: 'true' }), true);
  assert.equal(
    writesPortalIndex({ WRITE_PORTAL_INDEX: 'false', GITHUB_ACTIONS: 'true', GITHUB_WORKFLOW: 'Deploy (Prod)' }),
    false
  );
});
