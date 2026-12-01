import { test, expect } from '@playwright/test';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { EMULATOR_PROJECT, useEmulatorsForAdminSdk } from './support/emulator';

// DP-26: who is made admin on first sign-in comes from portal_config/bootstrap,
// not from the source. This runs the real trigger in the Functions emulator,
// and asks the rules directly whether a client can touch the setting.
const PASSWORD = 'password123';
const LISTED = 'dp26-owner@example.com';
const UNLISTED = 'dp26-visitor@example.com';

test.beforeAll(async () => {
  useEmulatorsForAdminSdk();
  if (!getApps().length) initializeApp({ projectId: EMULATOR_PROJECT });
  await getFirestore().collection('portal_config').doc('bootstrap').set({ adminEmails: [LISTED] });
});

test.afterAll(async () => {
  await getFirestore().collection('portal_config').doc('bootstrap').delete();
});

async function firstSignIn(uid: string, email: string) {
  await getAuth().createUser({ uid, email, password: PASSWORD }).catch((e) => {
    if (e.code !== 'auth/uid-already-exists') throw e;
  });
  const ref = getFirestore().collection('portal_users').doc(uid);
  await expect.poll(async () => (await ref.get()).exists, { timeout: 60000 }).toBe(true);
  return {
    portalUser: (await ref.get()).data(),
    claims: (await getAuth().getUser(uid)).customClaims,
  };
}

test('a listed address is made admin when its account is created', async () => {
  const { portalUser, claims } = await firstSignIn('dp26_owner', LISTED);
  expect(portalUser).toMatchObject({ isAdmin: true, accessibleProjects: ['*'] });
  expect(claims).toMatchObject({ admin: true });
});

test('an unlisted address is not', async () => {
  const { portalUser, claims } = await firstSignIn('dp26_visitor', UNLISTED);
  expect(portalUser).toMatchObject({ isAdmin: false, accessibleProjects: [] });
  expect(claims?.admin).toBeUndefined();
});

test('no client, not even an admin, can read or write the setting', async () => {
  const url = `http://127.0.0.1:8080/v1/projects/${EMULATOR_PROJECT}/databases/(default)/documents/portal_config/bootstrap`;
  for (const email of [LISTED, UNLISTED, null]) {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (email) {
      const res = await fetch(
        'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo',
        { method: 'POST', headers, body: JSON.stringify({ email, password: PASSWORD, returnSecureToken: true }) }
      );
      expect(res.status).toBe(200);
      headers.authorization = `Bearer ${(await res.json()).idToken}`;
    }
    expect((await fetch(url, { headers })).status, `read as ${email}`).toBe(403);
    const write = await fetch(url, { method: 'PATCH', headers, body: JSON.stringify({ fields: {} }) });
    expect(write.status, `write as ${email}`).toBe(403);
  }
});
