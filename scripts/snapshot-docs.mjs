#!/usr/bin/env node
// DP-23 — the prebuild step of `npm run build`: read portal_docs and
// portal_docs_dev ONCE each into .cache/docs-snapshot.json, which `next build`
// then renders from (see src/lib/docsSnapshot.mjs).
//
// Env: FIREBASE_PROJECT_ID (default docs-portal-staging, as in src/lib/mdx.ts),
// GOOGLE_APPLICATION_CREDENTIALS or other Application Default Credentials.
import { initializeApp, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { COLLECTIONS, buildSnapshot, writeSnapshot } from '../src/lib/docsSnapshot.mjs';

const projectId = process.env.FIREBASE_PROJECT_ID || 'docs-portal-staging';

async function main() {
  if (!getApps().length) initializeApp({ projectId });
  const snapshot = await buildSnapshot(getFirestore(), projectId);
  writeSnapshot(process.cwd(), snapshot);
  console.log(`snapshot: ${COLLECTIONS.map((c) => `${c} ${snapshot.collections[c].length}`).join(', ')}`);
}

main().catch((err) => {
  console.error('snapshot-docs: FAILED —', err);
  process.exit(1);
});
