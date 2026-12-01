// `node --test src/lib/sidebarIndex.test.mjs`
// DP-25: the signed-in sidebar reads one small index doc per project instead
// of every protected doc. Firestore is a fake that records what was asked.
// Imports the .ts directly: needs Node's type stripping (22.18+ / 24).
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadProtectedLinks, unindexedFilters, sidebarAuthKey } from './sidebarIndex.ts';

const isPublic = (meta) => meta?.public === true;
const entry = (slug, title) => ({ slug, title, section: 'Specs', category: 'Features' });
const raw = (project, slug, meta = {}) => ({ project, slug, meta: { title: `T ${slug}`, ...meta }, content: 'BODY' });

function matches(project, f) {
  if (!f) return true;
  if (f.equals !== undefined) return project === f.equals;
  if (f.notIn) return !f.notIn.includes(project);
  return (f.after === undefined || project > f.after) && (f.before === undefined || project < f.before);
}

// indexes: { project: indexDocData }; docs: raw portal_docs rows
function fake({ indexes = {}, docs = [], denied = [], listFails = false }) {
  const calls = [];
  return {
    calls,
    readers: {
      getIndex: async (project) => {
        calls.push(['getIndex', project]);
        // The rules read resource.data.project, so a missing index doc is
        // denied rather than returned as "not found".
        if (!indexes[project] || denied.includes(project)) throw new Error('permission-denied');
        return indexes[project];
      },
      listIndexes: async () => {
        calls.push(['listIndexes']);
        if (listFails) throw new Error('permission-denied');
        return Object.values(indexes);
      },
      listDocs: async (filter) => {
        calls.push(['listDocs', filter]);
        if (filter?.equals && denied.includes(filter.equals)) throw new Error('permission-denied');
        return docs.filter((d) => matches(d.project, filter));
      },
    },
  };
}

const load = (scope, f, errors = []) =>
  loadProtectedLinks(scope, f.readers, { isPublic, onError: (what) => errors.push(what) });
const keys = (links) => links.map((l) => `${l.project}/${l.slug}`).sort();

test('with an index, a granted project costs one small read and no portal_docs query', async () => {
  const f = fake({ indexes: { swarmkit: { project: 'swarmkit', docs: [entry('a', 'From Index')] } }, docs: [raw('swarmkit', 'a')] });
  const links = await load({ unrestricted: false, projects: ['swarmkit'] }, f);
  assert.deepEqual(links, [{ project: 'swarmkit', slug: 'a', title: 'From Index', section: 'Specs', category: 'Features' }]);
  assert.deepEqual(f.calls, [['getIndex', 'swarmkit']]);
});

test('a project with no index yet falls back to the old query, so nothing disappears', async () => {
  const f = fake({
    indexes: { swarmkit: { project: 'swarmkit', docs: [entry('a', 'A')] } },
    docs: [raw('keystar', 'k'), raw('keystar', 'open', { public: true }), raw('swarmkit', 'a')],
  });
  const links = await load({ unrestricted: false, projects: ['swarmkit', 'keystar'] }, f);
  assert.deepEqual(keys(links), ['keystar/k', 'swarmkit/a']);
  assert.deepEqual(f.calls.filter(([c]) => c === 'listDocs'), [['listDocs', { equals: 'keystar' }]]);
});

test('a malformed index is ignored in favour of the old query', async () => {
  const f = fake({ indexes: { keystar: { project: 'keystar', docs: 'oops' } }, docs: [raw('keystar', 'k')] });
  assert.deepEqual(keys(await load({ unrestricted: false, projects: ['keystar'] }, f)), ['keystar/k']);
});

test('a stale grant fails that project only, and is reported', async () => {
  const f = fake({ indexes: { swarmkit: { project: 'swarmkit', docs: [entry('a', 'A')] } }, denied: ['gone'] });
  const errors = [];
  const links = await load({ unrestricted: false, projects: ['gone', 'swarmkit'] }, f, errors);
  assert.deepEqual(keys(links), ['swarmkit/a']);
  assert.deepEqual(errors, ['gone']);
});

test('admin with every project indexed reads the indexes and asks only for the rest', async () => {
  const f = fake({
    indexes: {
      swarmkit: { project: 'swarmkit', docs: [entry('a', 'A')] },
      keystar: { project: 'keystar', docs: [entry('k', 'K')] },
    },
    docs: [raw('swarmkit', 'a'), raw('keystar', 'k')],
  });
  const links = await load({ unrestricted: true, projects: [] }, f);
  assert.deepEqual(keys(links), ['keystar/k', 'swarmkit/a']);
  assert.deepEqual(f.calls, [['listIndexes'], ['listDocs', { notIn: ['keystar', 'swarmkit'] }]]);
});

test('admin during the rollout still sees projects that have no index', async () => {
  const f = fake({
    indexes: { swarmkit: { project: 'swarmkit', docs: [entry('a', 'A')] } },
    docs: [raw('swarmkit', 'a'), raw('keystar', 'k')],
  });
  assert.deepEqual(keys(await load({ unrestricted: true, projects: [] }, f)), ['keystar/k', 'swarmkit/a']);
});

for (const [name, opts] of [['no indexes exist', {}], ['the index listing fails', { listFails: true }]]) {
  test(`admin falls back to the whole collection when ${name}`, async () => {
    const f = fake({ docs: [raw('swarmkit', 'a'), raw('keystar', 'k')], ...opts });
    assert.deepEqual(keys(await load({ unrestricted: true, projects: [] }, f)), ['keystar/k', 'swarmkit/a']);
    assert.deepEqual(f.calls.at(-1), ['listDocs', null]);
  });
}

test('with more than 10 indexed projects the leftovers are found by ranges', async () => {
  const names = Array.from({ length: 12 }, (_, i) => `p${String(i).padStart(2, '0')}`);
  const filters = unindexedFilters(names);
  assert.equal(filters.length, 13);
  for (const name of names) assert.equal(filters.some((x) => matches(name, x)), false, name);
  for (const other of ['a-first', 'p005', 'p115', 'zz-last']) {
    assert.equal(filters.filter((x) => matches(other, x)).length, 1, other);
  }
});

test('up to 10 indexed projects need a single not-in query; none means the lot', () => {
  assert.deepEqual(unindexedFilters(['b', 'a']), [{ notIn: ['a', 'b'] }]);
  assert.deepEqual(unindexedFilters([]), [null]);
});

test('the effect key changes with the grants, not with array identity or order', () => {
  const key = sidebarAuthKey('u1', false, ['b', 'a']);
  assert.equal(sidebarAuthKey('u1', false, ['a', 'b']), key);
  assert.notEqual(sidebarAuthKey('u1', false, ['a']), key);
  assert.notEqual(sidebarAuthKey('u1', true, ['a', 'b']), key);
  assert.notEqual(sidebarAuthKey('u2', false, ['a', 'b']), key);
});
