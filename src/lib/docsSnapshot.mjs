// DP-23 — read Firestore once per build.
//
// A static export renders every page separately, across several worker
// processes, so React's cache() (scoped to one render) made `next build` read
// both docs collections once per PAGE: about 560k reads and 4.5 GB a build.
// scripts/snapshot-docs.mjs now reads each collection once into
// .cache/docs-snapshot.json before the build, and the loader in ./mdx reads
// that file. The file is gitignored, never goes under public/ or out/, and is
// never uploaded as a CI artifact or cache.
//
// Plain .mjs with no Firebase import, so the prebuild script runs it with bare
// node and src/lib/mdx.ts can import it too. The caller supplies Firestore.
import { readFileSync, writeFileSync, appendFileSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';

export const COLLECTIONS = ['portal_docs', 'portal_docs_dev'];

/** @param {string} root */
export function snapshotPaths(root) {
  return {
    // turbopackIgnore: a build-time file, not something to trace the project for
    snapshot: path.join(/*turbopackIgnore: true*/ root, '.cache', 'docs-snapshot.json'),
    // DP-24: one line per live collection read made by the loader.
    readLog: path.join(/*turbopackIgnore: true*/ root, '.cache', 'build-firestore-reads.log'),
  };
}

// Firestore Timestamps do not survive JSON, so they become ISO strings.
function plain(value) {
  if (typeof value?.toDate === 'function') return value.toDate().toISOString();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, plain(v)]));
  }
  return value;
}

// Only what the build renders. A public doc keeps its frontmatter and body. A
// protected doc keeps its route (project + slug) and date, which is all the
// build uses (DP-10), so its title and text are never written to disk.
// "Public" mirrors isPublicDoc() in ./visibility.ts; a test holds the two
// together (this file cannot import TypeScript when run by bare node).
/** @param {Record<string, any>} data */
export function toSnapshotDoc(data) {
  const meta = data.meta || {};
  if (meta.public === true) {
    return plain({ slug: data.slug, project: data.project, meta, content: data.content || '' });
  }
  return plain({
    slug: data.slug,
    project: data.project,
    meta: meta.date === undefined ? {} : { date: meta.date },
  });
}

/**
 * One full read of each collection. `onDocs` sees each one as read, before
 * anything is stripped, so a second use of the docs needs no second read.
 */
export async function buildSnapshot(db, projectId, { now = new Date(), onDocs } = {}) {
  const collections = {};
  for (const name of COLLECTIONS) {
    const docs = (await db.collection(name).get()).docs.map((d) => d.data());
    onDocs?.(name, docs);
    collections[name] = docs.map(toSnapshotDoc);
  }
  return { projectId, createdAt: now.toISOString(), collections };
}

export function writeSnapshot(root, snapshot) {
  const paths = snapshotPaths(root);
  mkdirSync(path.dirname(/*turbopackIgnore: true*/ paths.snapshot), { recursive: true });
  writeFileSync(paths.snapshot, JSON.stringify(snapshot));
  rmSync(paths.readLog, { force: true });
}

/** Returns null when there is no snapshot; throws when there is an unreadable one. */
export function loadSnapshot(root) {
  const { snapshot: file } = snapshotPaths(root);
  let text;
  try {
    text = readFileSync(/*turbopackIgnore: true*/ file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    // not the parser's message: it quotes the file, and build logs are public
    throw new Error(`unreadable docs snapshot ${file}: not valid JSON`);
  }
  if (!COLLECTIONS.every((name) => Array.isArray(parsed?.collections?.[name]))) {
    throw new Error(`unreadable docs snapshot ${file}: a collection is missing`);
  }
  return parsed;
}

/**
 * The loader's only way to docs. `next build` is served from the snapshot or
 * fails: falling back there is the once-per-page read this replaces. `next
 * dev` without a usable snapshot reads Firestore, and says so.
 *
 * @param {{ root: string, projectId: string, isBuild: boolean,
 *   readLive: (collection: string) => Promise<Record<string, any>[]>,
 *   log?: (line: string) => void }} options
 * @returns {(collection: string) => Promise<Record<string, any>[]>}
 */
export function createDocsSource({ root, projectId, isBuild, readLive, log = console.log }) {
  let built; // the snapshot cannot change during a build, so parse it once

  const usableSnapshot = () => {
    const snapshot = loadSnapshot(root);
    if (!snapshot) throw new Error('no docs snapshot: build with `npm run build`, which writes one first');
    if (snapshot.projectId !== projectId) {
      throw new Error(`the docs snapshot is of ${snapshot.projectId}, not ${projectId}`);
    }
    return snapshot;
  };

  return async (collection) => {
    try {
      const snapshot = isBuild ? (built ??= usableSnapshot()) : usableSnapshot();
      return snapshot.collections[collection];
    } catch (e) {
      if (isBuild) throw e;
      const { readLog } = snapshotPaths(root);
      mkdirSync(path.dirname(/*turbopackIgnore: true*/ readLog), { recursive: true });
      appendFileSync(readLog, `${collection}\n`);
      log(`[docs] live Firestore read: ${collection} (${e.message})`);
      return (await readLive(collection)).map(toSnapshotDoc);
    }
  };
}
