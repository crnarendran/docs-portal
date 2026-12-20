import { test, expect, type Page } from '@playwright/test';
import { getFirestore } from 'firebase-admin/firestore';
import { ensureUser, signIn } from './support/auth';
import committed from '../src/data/apps.json';

// APP-3: the app switcher in the side panel and the collapsed top bar. `next
// dev` has no fetched copy, so it shows the committed registry (src/data).
const PASSWORD = 'password123';
const OTHERS = committed.apps.filter((a) => a.project !== 'swarm-ops');
const withoutMenu = OTHERS.find((a) => !(a as { switcher?: boolean }).switcher)!;
const withMenu = OTHERS.find((a) => (a as { switcher?: boolean }).switcher)!;

test.beforeAll(async () => {
  await ensureUser('app3_member', 'app3-member@example.com', PASSWORD, []);
  await getFirestore().collection('portal_users').doc('app3_member').update({ household: true });
  await ensureUser('app3_reader', 'app3-reader@example.com', PASSWORD, ['*']);
  await ensureUser('app3_admin', 'app3-admin@example.com', PASSWORD, []);
  await getFirestore().collection('portal_users').doc('app3_admin').update({ isAdmin: true });
});

const button = (page: Page) => page.getByRole('button', { name: 'Switch app' });
const panel = (page: Page) => page.getByRole('region', { name: 'Apps' });

async function open(page: Page) {
  await button(page).click();
  await expect(panel(page)).toBeVisible();
}

const projects = (page: Page) => panel(page).getByRole('heading', { level: 3 }).allTextContents();

test('a signed-out visitor sees only this project\'s apps', async ({ page }) => {
  await page.goto('/');
  await open(page);
  expect(await projects(page)).toEqual(['Swarm Ops']);
  await expect(panel(page).getByRole('link', { name: 'Mission Control' })).toHaveAttribute('href', 'https://swarm-ops.web.app');
  const here = panel(page).locator('[aria-current="page"]');
  await expect(here).toContainText('Docs Portal');
  await expect(here).toContainText("You're here");
  await expect(panel(page).getByRole('link', { name: /Docs Portal/ })).toHaveCount(0);
});

test('a signed-in reader who is not household sees only this project, whatever their doc grants', async ({ page }) => {
  await signIn(page, 'app3-reader@example.com', PASSWORD);
  await open(page);
  expect(await projects(page)).toEqual(['Swarm Ops']);
});

for (const [who, email] of [
  ['a household member', 'app3-member@example.com'],
  ['an admin', 'app3-admin@example.com'],
]) {
  test(`${who} sees every project, this one first`, async ({ page }) => {
    await signIn(page, email, PASSWORD);
    await open(page);
    await expect(panel(page).getByRole('link')).toHaveCount(committed.apps.length - 1);
    const headings = await projects(page);
    expect(headings[0]).toBe('Swarm Ops');
    expect(headings.slice(1)).toEqual([...headings.slice(1)].sort((a, b) => a.localeCompare(b)));
  });
}

test('an app with no switcher of its own is marked, one with it is not', async ({ page }) => {
  await signIn(page, 'app3-member@example.com', PASSWORD);
  await open(page);

  const marked = panel(page).getByRole('link', { name: `${withoutMenu.title} (no app menu there)` });
  await expect(marked).toHaveAttribute('title', `Open ${withoutMenu.title} (no app menu there)`);
  await expect(marked).toContainText('↗');
  await expect(marked.getByText('↗')).toHaveAttribute('aria-hidden', 'true');
  await expect(marked).not.toHaveAttribute('target', /./); // same tab

  const plain = panel(page).getByRole('link', { name: withMenu.title, exact: true });
  await expect(plain).not.toContainText('↗');
});

test('keyboard: Enter opens on the first app, Esc closes and returns focus', async ({ page }) => {
  await page.goto('/');
  await button(page).focus();
  await page.keyboard.press('Enter');
  await expect(panel(page).getByRole('link').first()).toBeFocused();
  await expect(button(page)).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(panel(page)).toBeHidden();
  await expect(button(page)).toBeFocused();
  await expect(button(page)).toHaveAttribute('aria-expanded', 'false');
});

for (const width of [360, 390]) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`at ${width}px in ${colorScheme}, the switcher fits, from the top bar and the side panel`, async ({ page }) => {
      await page.emulateMedia({ colorScheme });
      // signIn waits for the Sign Out button, which a phone's collapsed top bar
      // does not have: sign in wide, then narrow and reload.
      await signIn(page, 'app3-member@example.com', PASSWORD);
      await page.setViewportSize({ width, height: 740 });
      await page.goto('/');
      const fits = async () => {
        await expect(panel(page)).toBeVisible();
        const box = (await panel(page).boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(width);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        for (const link of await panel(page).getByRole('link').all()) await expect(link).toHaveText(/\w/);
      };

      // Phones start with the sidebar collapsed to its top bar.
      await expect(page.getByTestId('docs-sidebar-collapsed')).toBeVisible();
      await button(page).click();
      await fits();
      await page.keyboard.press('Escape');

      await page.getByRole('button', { name: 'Expand sidebar' }).click();
      await button(page).click();
      await fits();
    });
  }
}
