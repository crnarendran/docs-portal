#!/usr/bin/env node
// DP-24 — the last step of `npm run build`. Fails the build (and so the deploy
// job) if `next build` read Firestore, or if the snapshot reached a published
// directory. A cost fix nobody checks quietly regresses: the old cache()
// comment in mdx.ts promised one read per build and never delivered it.
//
// Removes the snapshot afterwards, so a later `next dev` cannot serve a stale
// one without anyone noticing.
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { COLLECTIONS, loadSnapshot, snapshotPaths } from '../src/lib/docsSnapshot.mjs';

const root = process.cwd();
const paths = snapshotPaths(root);

function fail(message) {
  console.error(`DP-24 FAILED: ${message}`);
  process.exit(1);
}

const snapshot = loadSnapshot(root);
if (!snapshot) fail('no docs snapshot, so nothing shows where next build got its docs');
console.log(`snapshot: ${COLLECTIONS.map((c) => `${c} ${snapshot.collections[c].length}`).join(', ')}`);

const reads = existsSync(paths.readLog) ? readFileSync(paths.readLog, 'utf8').split('\n').filter(Boolean) : [];
if (reads.length) {
  fail(`next build made ${reads.length} Firestore collection read(s) although a snapshot existed`);
}
console.log('next build: 0 Firestore reads');

const name = path.basename(paths.snapshot);
for (const dir of ['out', 'public']) {
  if (!existsSync(path.join(root, dir))) continue;
  const copy = readdirSync(path.join(root, dir), { recursive: true }).find((f) => path.basename(String(f)) === name);
  // the folder is not printed: under out/ it is a doc's route (DP-12b)
  if (copy) fail(`a copy of ${name} is published under ${dir}/: it holds docs data and must stay in .cache/`);
}

rmSync(paths.snapshot);
