// `node --test scripts/apps.test.mjs`
// APP-3: the app switcher. The registry is fetched once per build and checked
// before it is used; who sees other projects' apps; and the leak guard knowing
// that app names are public. No network: fetch is a fake.
// Imports apps.ts directly: needs Node's type stripping (22.18+ / 24).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseRegistry, registryStrings, projectLabel } from '../src/lib/appRegistry.mjs';
import { loadApps, appsPaths } from '../src/lib/loadApps.mjs';
import { groupApps, hasOthers } from '../src/lib/apps.ts';
import { fetchApps, REGISTRY_URL } from './fetch-apps.mjs';
import { runGuard } from './check-protected-leak.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M4 4h16"/></svg>';
const app = (id, project, more = {}) => ({
  id,
  title: `Title ${id}`,
  project,
  url: `https://${id}.example.com`,
  icon: ICON,
  accent: '#8b5cf6',
  audience: 'internal',
  ...more,
});
const registry = (...apps) => JSON.stringify({ apps });
const SAMPLE = [app('docs-portal', 'swarm-ops'), app('mission-control', 'swarm-ops', { switcher: true }), app('z-app', 'zeta'), app('a-app', 'alpha')];

// --- what is accepted ---

test('a well-formed registry is read, keeping only the known fields', () => {
  const [entry] = parseRegistry(registry(app('one', 'p', { stagingUrl: 'https://s.example.com', switcher: true, owner: 'someone' })));
  assert.deepEqual(Object.keys(entry).sort(), ['accent', 'audience', 'icon', 'id', 'project', 'stagingUrl', 'switcher', 'title', 'url']);
});

for (const [why, bad] of [
  ['a script in an icon', { icon: ICON.replace('<path', '<script>alert(1)</script><path') }],
  ['an event handler', { icon: ICON.replace('<path', '<path onload="x"') }],
  ['an external reference', { icon: ICON.replace('<path', '<path href="https://x.example.com"') }],
  ['an element off the list', { icon: ICON.replace('<path d="M4 4h16"/>', '<image/>') }],
  ['text that is not an svg', { icon: '<img src=x onerror=alert(1)>' }],
  ['a javascript: address', { url: 'javascript:alert(1)' }],
  ['an http address', { url: 'http://one.example.com' }],
  ['an accent that is not a colour', { accent: 'red; background:url(x)' }],
  ['a switcher that is not true or false', { switcher: 'yes' }],
  ['a missing title', { title: '' }],
]) {
  test(`the registry is refused for ${why}`, () => {
    assert.throws(() => parseRegistry(registry(app('one', 'p', bad))), /app registry/);
  });
}

test('the registry is refused for duplicate ids, an empty list or bad JSON', () => {
  for (const text of [registry(app('one', 'p'), app('one', 'q')), registry(), '{"apps":', '[]']) {
    assert.throws(() => parseRegistry(text), /app registry/);
  }
});

test('the committed copy is valid and holds no email address', () => {
  const text = readFileSync(path.join(ROOT, 'src', 'data', 'apps.json'), 'utf8');
  const apps = parseRegistry(text);
  assert.ok(apps.some((a) => a.id === 'docs-portal'));
  assert.doesNotMatch(text, /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
});

// The repo is public: the fallback names only Swarm Ops' own two apps. Every
// other project's apps come from the registry fetched at build time.
test('the committed copy holds only the two swarm-ops apps', () => {
  const apps = parseRegistry(readFileSync(path.join(ROOT, 'src', 'data', 'apps.json'), 'utf8'));
  assert.deepEqual(apps.map((a) => [a.id, a.project]), [['mission-control', 'swarm-ops'], ['docs-portal', 'swarm-ops']]);
});

test("the favicon is this app's registry icon, in its accent", () => {
  const me = parseRegistry(readFileSync(path.join(ROOT, 'src', 'data', 'apps.json'), 'utf8')).find((a) => a.id === 'docs-portal');
  const favicon = readFileSync(path.join(ROOT, 'src', 'app', 'icon.svg'), 'utf8').trim();
  assert.equal(favicon, me.icon.replaceAll('currentColor', me.accent));
  assert.equal(existsSync(path.join(ROOT, 'src', 'app', 'favicon.ico')), false);
});

// --- who sees what ---

const shape = (groups) => groups.map((g) => [g.project, g.apps.map((a) => a.id)]);

test('the household sees every project, this one first and the rest by name', () => {
  assert.deepEqual(shape(groupApps(SAMPLE, { currentId: 'docs-portal', household: true })), [
    ['swarm-ops', ['docs-portal', 'mission-control']],
    ['alpha', ['a-app']],
    ['zeta', ['z-app']],
  ]);
});

test('anyone else sees only this project', () => {
  assert.deepEqual(shape(groupApps(SAMPLE, { currentId: 'docs-portal', household: false })), [
    ['swarm-ops', ['docs-portal', 'mission-control']],
  ]);
});

test('with nothing beyond this app, there is nothing to switch to', () => {
  const alone = groupApps([SAMPLE[0], SAMPLE[2]], { currentId: 'docs-portal', household: false });
  assert.equal(hasOthers(alone, 'docs-portal'), false);
  assert.equal(hasOthers(groupApps(SAMPLE, { currentId: 'docs-portal', household: false }), 'docs-portal'), true);
});

test('project headings read as names', () => {
  assert.deepEqual(['swarm-ops', 'jlg', 'sanjeev-ai', 'shuddhi-moolam', 'new-thing'].map(projectLabel), ['Swarm Ops', 'JLG', 'Sanjeev AI', 'Shuddhi-Moolam', 'New Thing']);
});

// --- one fetch per build ---

const tempRoot = (t, committed = registry(app('docs-portal', 'swarm-ops'), app('committed', 'p'))) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'app3-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.dirname(appsPaths(dir).committed), { recursive: true });
  writeFileSync(appsPaths(dir).committed, committed);
  return dir;
};

async function run(root, respond) {
  const calls = [];
  const logs = [];
  const warnings = [];
  await fetchApps({
    root,
    fetchImpl: async (url) => {
      calls.push(url);
      return respond();
    },
    log: (l) => logs.push(l),
    warn: (l) => warnings.push(l),
  });
  return { calls, logs, warnings, ids: () => loadApps(root).map((a) => a.id) };
}

const ok = (text) => () => new Response(text, { status: 200 });

test('a good fetch happens once, and its copy is used however many pages ask', async (t) => {
  const root = tempRoot(t);
  const r = await run(root, ok(registry(app('fetched', 'p'))));
  for (let page = 0; page < 100; page++) loadApps(root);
  assert.deepEqual(r.calls, [REGISTRY_URL]);
  assert.deepEqual(r.ids(), ['fetched']);
  assert.equal(r.logs.length, 1);
  assert.deepEqual(r.warnings, []);
});

for (const [why, respond] of [
  ['the address cannot be reached', () => { throw new TypeError('fetch failed'); }],
  ['it answers with an error', () => new Response('no', { status: 503 })],
  ['it is not JSON', ok('<html>')],
  ['it fails the checks', ok(registry(app('bad', 'p', { url: 'http://x.example.com' })))],
]) {
  test(`when ${why}, the committed copy is kept and one warning is logged`, async (t) => {
    const root = tempRoot(t);
    await run(root, ok(registry(app('from-an-older-build', 'p'))));
    const r = await run(root, respond);
    assert.deepEqual(r.ids(), ['docs-portal', 'committed']);
    assert.equal(r.warnings.length, 1);
    assert.match(r.warnings[0], /committed copy/);
    assert.equal(existsSync(appsPaths(root).fetched), false);
  });
}

test('npm run build fetches the registry once, before next build', () => {
  const { scripts } = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(scripts.build, 'node scripts/snapshot-docs.mjs && node scripts/fetch-apps.mjs && node scripts/next-build.mjs && node scripts/assert-no-build-reads.mjs');
  assert.equal(REGISTRY_URL, 'https://swarm-ops.web.app/apps.json');
});

test('no code that runs for a page or in a browser fetches the registry', () => {
  for (const file of ['src/lib/loadApps.mjs', 'src/lib/apps.ts', 'src/app/layout.tsx', 'src/components/AppSwitcher.tsx']) {
    assert.doesNotMatch(readFileSync(path.join(ROOT, file), 'utf8'), /fetch\(|swarm-ops\.web\.app/, file);
  }
});

// --- the leak guard ---

const guardDb = (docs) => ({
  collection: (name) => ({
    get: async () => ({ forEach: (fn) => (name === 'portal_docs' ? docs : []).forEach((d) => fn({ data: () => d })) }),
  }),
});

async function guard(t, docs, page, uiStrings) {
  const out = mkdtempSync(path.join(tmpdir(), 'app3-out-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  writeFileSync(path.join(out, 'index.html'), page);
  return runGuard({ db: guardDb(docs), outDir: out, uiStrings, log: () => {}, error: () => {} });
}

test('a protected doc named like an app is not a leak, because app names are public', async (t) => {
  const docs = [{ slug: 's', project: 'p', meta: { title: 'Title mission-control' }, content: '' }];
  const page = '<a>Title mission-control</a>';
  assert.equal(await guard(t, docs, page), 1);
  assert.equal(await guard(t, docs, page, registryStrings(SAMPLE)), 0);
});

test('but the body of that doc appearing in the build is still a leak', async (t) => {
  const body = 'A private line that is long enough to be a sentinel.';
  const docs = [{ slug: 's', project: 'p', meta: { title: 'Title mission-control' }, content: body }];
  assert.equal(await guard(t, docs, body, registryStrings(SAMPLE)), 1);
});
