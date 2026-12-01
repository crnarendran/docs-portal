import { test, expect, type Page } from '@playwright/test';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { EMULATOR_PROJECT, useEmulatorsForAdminSdk } from './support/emulator';
import { ensureUser, signIn } from './support/auth';

// DP-25: the signed-in sidebar takes titles from portal_index/{project}, falls
// back to portal_docs for a project with no index, lists once per page load,
// and the index is readable exactly as its project's docs are.
//
// The index title differs from the doc's own title on purpose: which one the
// sidebar shows is what proves where it read from.
const INDEXED = 'idx-project';
const PASSWORD = 'password123';

test.beforeAll(async () => {
  useEmulatorsForAdminSdk();
  if (!getApps().length) initializeApp({ projectId: EMULATOR_PROJECT });
  const db = getFirestore();
  await db.collection('portal_docs').doc(`${INDEXED}_idx_doc`).set({
    slug: 'idx/doc',
    project: INDEXED,
    meta: { title: 'Title From The Doc', section: 'User Guides', category: 'Features' },
    content: 'IDX-BODY',
  });
  await db.collection('portal_index').doc(INDEXED).set({
    project: INDEXED,
    docs: [{ slug: 'idx/doc', title: 'Title From The Index', section: 'User Guides', category: 'Features' }],
  });
  await ensureUser('dp25_granted', 'dp25-granted@example.com', PASSWORD, [INDEXED, 'swarmkit']);
  await ensureUser('dp25_other', 'dp25-other@example.com', PASSWORD, ['swarmkit']);
  await ensureUser('dp25_star', 'dp25-star@example.com', PASSWORD, ['*']);
});

function listingLog(page: Page) {
  const lines: string[] = [];
  page.on('console', (m) => {
    if (m.text().startsWith('[Sidebar] protected listing')) lines.push(m.text());
  });
  return lines;
}

async function openGroup(page: Page, project: string, section: string, group: string) {
  await page.goto(`/?project=${project}`);
  const sidebar = page.getByTestId('docs-sidebar');
  const sectionButton = sidebar.getByRole('button', { name: section, exact: true });
  await expect(sectionButton).toBeVisible({ timeout: 30000 });
  if (section !== 'User Guides') await sectionButton.click();
  await sidebar.getByRole('button', { name: group, exact: true }).click();
  return sidebar;
}

for (const [who, email] of [
  ['a granted user', 'dp25-granted@example.com'],
  ["a '*' user", 'dp25-star@example.com'],
]) {
  test(`${who} sees an indexed project's titles from its index`, async ({ page }) => {
    await signIn(page, email, PASSWORD);
    const sidebar = await openGroup(page, INDEXED, 'User Guides', 'Features');
    await expect(sidebar.getByRole('link', { name: 'Title From The Index' })).toBeVisible();
    await expect(sidebar.getByText('Title From The Doc')).toHaveCount(0);
  });

  test(`${who} still sees a project that has no index`, async ({ page }) => {
    await signIn(page, email, PASSWORD);
    const sidebar = await openGroup(page, 'swarmkit', 'Fixtures', 'DP-9');
    await expect(sidebar.getByRole('link', { name: 'Gated doc (swarmkit)' })).toBeVisible();
  });
}

test('the sidebar lists once per full page load, after auth has settled', async ({ page }) => {
  const lines = listingLog(page);
  const started = () => lines.filter((l) => l.endsWith(': started')).length;
  const finished = () => lines.length - started();

  // First page load: signing in. signIn returns while this page may still be
  // listing, and the page keeps running while the next one is fetched, so wait
  // for it here. Counting from after signIn let its late result be counted
  // against the next load, which failed on CI's slower dev server.
  await signIn(page, 'dp25-granted@example.com', PASSWORD);
  await expect.poll(finished, { timeout: 30000 }).toBe(1);
  expect(started()).toBe(1);

  // Second page load.
  await openGroup(page, INDEXED, 'User Guides', 'Features');
  await expect(page.getByRole('link', { name: 'Title From The Index' })).toBeVisible();
  await page.waitForTimeout(3000); // a second run would have finished by now
  expect(started()).toBe(2);
  expect(finished()).toBe(2);
});

// The rules, asked directly with each user's own ID token.
async function readIndex(email: string | null) {
  const headers: Record<string, string> = {};
  if (email) {
    const res = await fetch(
      'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo',
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: PASSWORD, returnSecureToken: true }) }
    );
    headers.authorization = `Bearer ${(await res.json()).idToken}`;
  }
  const url = `http://127.0.0.1:8080/v1/projects/${EMULATOR_PROJECT}/databases/(default)/documents/portal_index/${INDEXED}`;
  return { read: await fetch(url, { headers }), write: () => fetch(url, { method: 'PATCH', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ fields: {} }) }) };
}

test('only users with the project may read its index, and no client may write it', async () => {
  expect((await readIndex('dp25-granted@example.com')).read.status).toBe(200);
  expect((await readIndex('dp25-star@example.com')).read.status).toBe(200);
  expect((await readIndex('dp25-other@example.com')).read.status).toBe(403);
  expect((await readIndex(null)).read.status).toBe(403);
  expect((await (await readIndex('dp25-star@example.com')).write()).status).toBe(403);
});
