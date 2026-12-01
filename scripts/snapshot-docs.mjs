#!/usr/bin/env node
// DP-23 — the prebuild step of `npm run build`: read portal_docs and
// portal_docs_dev ONCE each into .cache/docs-snapshot.json, which `next build`
// then renders from (see src/lib/docsSnapshot.mjs).
// DP-25b — in a deploy, the same portal_docs read also brings the sidebar's
// portal_index up to date (see ./portal-index.mjs).
//
// Env: FIREBASE_PROJECT_ID (default docs-portal-staging, as in src/lib/mdx.ts),
// GOOGLE_APPLICATION_CREDENTIALS or other Application Default Credentials,
// WRITE_PORTAL_INDEX ("true"/"false") to override writesPortalIndex().
import { initializeApp, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { COLLECTIONS, buildSnapshot, writeSnapshot } from '../src/lib/docsSnapshot.mjs';
import { buildPortalIndexes, syncPortalIndexes } from './portal-index.mjs';
import { describeError } from './public-log.mjs';

const DEPLOY_WORKFLOWS = ['Deploy (Staging)', 'Deploy (Prod)'];

/**
 * Only a deploy writes the index: `npm run build` on a laptop must not write to
 * Firestore. Decided here from GitHub's own variables, not by a flag in the
 * workflow files: repository_dispatch and schedule runs take the workflow file
 * from main while building staging, so a new flag would miss most deploys.
 */
export function writesPortalIndex(env) {
  if (env.WRITE_PORTAL_INDEX) return env.WRITE_PORTAL_INDEX === 'true';
  return env.GITHUB_ACTIONS === 'true' && DEPLOY_WORKFLOWS.includes(env.GITHUB_WORKFLOW);
}

export async function snapshotDocs(db, { projectId, root, writeIndex, log = console.log }) {
  let promoted = []; // portal_docs as read, titles and all: memory only
  const snapshot = await buildSnapshot(db, projectId, {
    onDocs: (collection, docs) => {
      if (collection === 'portal_docs') promoted = docs;
    },
  });
  writeSnapshot(root, snapshot);
  log(`snapshot: ${COLLECTIONS.map((c) => `${c} ${snapshot.collections[c].length}`).join(', ')}`);

  if (!writeIndex) {
    log('portal_index: not written (only a deploy workflow writes it)');
    return;
  }
  const { written, unchanged, removed } = await syncPortalIndexes(db, buildPortalIndexes(promoted));
  log(`portal_index: ${written} written, ${unchanged} unchanged, ${removed} removed`);
}

async function main() {
  const projectId = process.env.FIREBASE_PROJECT_ID || 'docs-portal-staging';
  if (!getApps().length) initializeApp({ projectId });
  await snapshotDocs(getFirestore(), {
    projectId,
    root: process.cwd(),
    writeIndex: writesPortalIndex(process.env),
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    // not the error object: Firestore errors can name documents (DP-12b)
    console.error(`snapshot-docs: FAILED — ${describeError(err)}`);
    process.exit(1);
  });
}
