#!/usr/bin/env node
// DP-12 — CI leak guard.
//
// docs-portal is a static export built with the Admin SDK, which bypasses
// Firestore security rules. A doc that should require sign-in only stays
// protected if nothing about it — title or body — ends up in the files
// Firebase Hosting serves to anyone. Nothing in the UI would look broken if
// that regressed (the login screen still renders fine); only a build-time
// scan of the actual output catches it. See
// swarm-ops/docs/planning/backlog/docs-portal-defects.md DP-10..14.
//
// Usage: node scripts/check-protected-leak.mjs [out-dir]
// Exit 0: clean. Exit 1: at least one protected doc's title or a body line
// was found in the static export — prints every file/doc pair it hit.
// DP-12b: this log is public, so a hit prints the file, a short hash of the
// doc's `project/slug` and which sentinel matched, never the matched text or
// the doc's name (see ./public-log.mjs).
//
// The pure logic below (no Firestore, no filesystem) is exported for
// scripts/check-protected-leak.test.mjs, which runs with Node's built-in
// test runner (`node --test`) — no new dependency, matching the rest of
// this script's "plain node in CI" design.
import { initializeApp, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { readdirSync, statSync, readFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { shortHash, safeOutPath, describeError } from './public-log.mjs';
import { registryStrings } from '../src/lib/appRegistry.mjs';
import { loadApps } from '../src/lib/loadApps.mjs';

// Mirrors src/lib/visibility.ts. Duplicated (not imported) so this script
// stays a plain, dependency-light Node script runnable in CI without the
// Next.js/TS toolchain — keep the two in sync by hand if the rule changes.
export function isPublicDoc(meta) {
  return meta?.public === true;
}

// Section/group names hardcoded in Sidebar.tsx (PREFERRED_SECTION_ORDER /
// PREFERRED_GROUP_ORDER). They ship in the JS bundle on every build
// regardless of whether any doc exists — they're the app's own
// display-ordering config, not a specific doc's content — but a protected
// doc whose title happens to equal or sit inside one of these (e.g. a doc
// titled "Notifications") would otherwise false-positive here forever.
// Keep in sync with Sidebar.tsx if that list changes.
const UI_STRING_SEP = String.fromCharCode(0);
export const KNOWN_UI_STRINGS =
  UI_STRING_SEP +
  [
    'User Guides', 'Specs', 'Development', 'Support', 'Other',
    'Onboarding', 'Projects', 'Unified Studio', 'Automation', 'Export & Publishing',
    'Analytics', 'Notifications & Settings', 'Features', 'Specifications',
    'General Support', 'Troubleshooting', 'Contact & Feedback',
    'Architecture Decisions', 'Operations', 'Planning', 'Backlog Detail', 'Testing', 'Framework',
  ].join(UI_STRING_SEP) +
  UI_STRING_SEP;

// DP-14: once any doc is public (`public: true`), title collisions between a
// public doc and a protected one are routine, not a bug — a public user
// guide is free to mention "Billing Dashboard" even though that's also the
// title of a private spec. A title sentinel is only useful if it is NOT
// otherwise explained by legitimate public content, so it's built once from
// every public doc's own title + body and checked against that corpus.
// Deliberately title-only: a protected doc's BODY appearing inside public
// content would be a real leak (the public doc would be quoting private
// text), so body-line sentinels are never excluded this way, only titles.
export function buildPublicCorpus(publicDocs) {
  return (
    UI_STRING_SEP +
    publicDocs
      .map((d) => `${d.meta?.title || ''}${UI_STRING_SEP}${d.content || ''}`)
      .join(UI_STRING_SEP) +
    UI_STRING_SEP
  );
}

// A sentinel per protected doc: its title (if distinctive enough to not
// false-positive on generic or already-public strings) and the first
// sufficiently long, non-boilerplate line of its body. Matching on the
// literal doc content is deliberate — the point is to catch it appearing
// ANYWHERE in the build output, not just in the field we expect to carry it.
//
// Every static route necessarily embeds its OWN (project, slug) in Next's
// routing/RSC scaffolding — that's not a leak, it's the URL the visitor
// already used to get there. Some docs' synced title IS their slug (the
// sync script falls back to the slug when frontmatter has no `title:`),
// which would otherwise make that harmless routing artifact look like a
// title leak. Skip a title sentinel that just reproduces the doc's own
// slug, that's wholly contained in the app's own known UI strings, or that
// a public doc already legitimately contains (DP-14).
export function sentinelsFor(data, publicCorpus) {
  return labelledSentinelsFor(data, publicCorpus).map((s) => s.sentinel);
}

/** The same sentinels, each with its kind: what a public log may say about it. */
export function labelledSentinelsFor(data, publicCorpus) {
  const sentinels = [];
  const title = String(data.meta?.title || '').trim();
  if (
    title.length >= 8 &&
    title !== data.slug &&
    !KNOWN_UI_STRINGS.includes(title) &&
    !(publicCorpus && publicCorpus.includes(title))
  ) {
    sentinels.push({ kind: 'title', sentinel: title });
  }

  const body = String(data.content || '');
  const line = body
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.length >= 24 && !/^#+$/.test(l) && !/^[-=*_`~]+$/.test(l));
  if (line) sentinels.push({ kind: 'body', sentinel: line.slice(0, 200) });

  return sentinels;
}

// Pure matcher: given sentinel entries ({key, sentinel, kind?}) and file
// entries ({file, text}), returns every (file, key, sentinel, kind) where the
// sentinel is a literal substring of that file's text.
export function findHits(sentinelEntries, fileEntries) {
  const hits = [];
  for (const { file, text } of fileEntries) {
    for (const { key, sentinel, kind } of sentinelEntries) {
      if (text.includes(sentinel)) {
        hits.push({ file, key, sentinel, kind });
      }
    }
  }
  return hits;
}

const PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'docs-portal-staging';
const SCAN_EXTENSIONS = /\.(html|txt|js|json)$/;

function walk(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...walk(full));
    } else if (SCAN_EXTENSIONS.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

/** The check itself. Returns the exit code: 0 clean, 1 leak, 2 could not check. */
export async function runGuard({ db, outDir, uiStrings = [], log = console.log, error = console.error }) {
  try {
    return await checkForLeaks(db, outDir, uiStrings, log, error);
  } catch (err) {
    error(`DP-12: FATAL — ${describeError(err)}`);
    return 2;
  }
}

async function checkForLeaks(db, outDir, uiStrings, log, error) {
  if (!statSync(outDir, { throwIfNoEntry: false })) {
    error('FATAL: the build output directory does not exist — run the build first.');
    return 2;
  }

  const allDocs = [];
  for (const col of ['portal_docs', 'portal_docs_dev']) {
    const snap = await db.collection(col).get();
    snap.forEach((docSnap) => allDocs.push({ col, data: docSnap.data() }));
  }

  const publicDocs = allDocs.filter(({ data }) => isPublicDoc(data.meta)).map(({ data }) => data);
  // APP-3: the app switcher's names come from a public registry, so they
  // explain a title the same way a public doc does. Titles only, as below.
  const publicCorpus = buildPublicCorpus(publicDocs) + uiStrings.join(UI_STRING_SEP) + UI_STRING_SEP;

  const sentinelEntries = [];
  for (const { data } of allDocs) {
    if (isPublicDoc(data.meta)) continue;
    const key = shortHash(`${data.project || 'sanjeev-ai'}/${data.slug}`);
    for (const { kind, sentinel } of labelledSentinelsFor(data, publicCorpus)) {
      sentinelEntries.push({ key, kind, sentinel });
    }
  }

  log(
    `DP-12: checking ${sentinelEntries.length} sentinel(s) from protected docs ` +
      `(${publicDocs.length} public doc(s) excluded from corpus-collision) against the build output ...`
  );

  const fileEntries = [];
  for (const file of walk(outDir)) {
    try {
      fileEntries.push({ file: path.relative(outDir, file), text: readFileSync(file, 'utf8') });
    } catch {
      // binary/unreadable — not a leak vector we scan
    }
  }

  const hits = findHits(sentinelEntries, fileEntries);

  if (hits.length > 0) {
    error(`\nDP-12 LEAK DETECTED: ${hits.length} hit(s) of protected-doc content in the build output:\n`);
    for (const h of hits.slice(0, 50)) {
      error(`  ${safeOutPath(h.file)}  doc ${h.key}  matched: ${h.kind}`);
    }
    if (hits.length > 50) {
      error(`  ... and ${hits.length - 50} more`);
    }
    error('\nA doc is the first 8 hex of sha256("<project>/<slug>"): hash the docs locally to find it.');
    return 1;
  }

  log('DP-12: OK — no protected-doc sentinel found anywhere in the build output.');
  return 0;
}

async function main() {
  if (!getApps().length) {
    initializeApp({ projectId: PROJECT_ID });
  }
  process.exitCode = await runGuard({
    db: getFirestore(),
    outDir: process.argv[2] || 'out',
    uiStrings: registryStrings(loadApps(process.cwd())), // the copy this build used
  });
}

// Only run the Firestore/filesystem-hitting CLI when invoked directly —
// importing this module (from the test file) must not touch either.
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error(`DP-12: FATAL — ${describeError(err)}`);
    process.exit(2);
  });
}
