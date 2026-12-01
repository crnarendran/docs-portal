// DP-25b — the deploy writes the sidebar's index, portal_index/{project}:
//   { project, docs: [{ slug, title, section?, category? }, ...] }
// listing that project's PROTECTED docs in portal_docs (see
// src/lib/sidebarIndex.ts, which reads it). Every docs sync already triggers a
// deploy, and the deploy has just read the whole collection for its snapshot,
// so no sync script has to change and nothing is read twice.
//
// Protected titles live in memory here and go only to Firestore: never to
// disk, and never to the log (this repo is public, so its CI logs are too).
import { isDeepStrictEqual } from 'node:util';

export const INDEX_COLLECTION = 'portal_index';

// Mirrors isPublicDoc() in src/lib/visibility.ts; a test holds them together.
const isPublic = (meta) => meta?.public === true;

const entry = (data) => {
  const meta = data.meta || {};
  return {
    slug: data.slug,
    title: String(meta.title || data.slug),
    ...(meta.section ? { section: String(meta.section) } : {}),
    ...(meta.category ? { category: String(meta.category) } : {}),
  };
};

/**
 * One index for every project in portal_docs, each the full set. A doc with no
 * project counts as sanjeev-ai, as it does everywhere else in the portal.
 *
 * @param {Record<string, any>[]} docs the raw portal_docs documents
 * @returns {Map<string, { project: string, docs: Record<string, string>[] }>}
 */
export function buildPortalIndexes(docs) {
  const indexes = new Map();
  for (const data of docs) {
    const project = data.project || 'sanjeev-ai';
    if (!indexes.has(project)) indexes.set(project, { project, docs: [] });
    if (data.slug && !isPublic(data.meta)) indexes.get(project).docs.push(entry(data));
  }
  // A stable order, so an unchanged project compares equal to what is stored.
  for (const index of indexes.values()) {
    index.docs.sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
  }
  return indexes;
}

/**
 * Brings portal_index in line: writes the indexes that differ, removes those
 * of projects that no longer have docs. Reads one small doc per project.
 */
export async function syncPortalIndexes(db, indexes) {
  const result = { written: 0, unchanged: 0, removed: 0 };
  // No docs at all is far likelier a broken read than an emptied portal.
  if (indexes.size === 0) return result;

  const collection = db.collection(INDEX_COLLECTION);
  const stored = new Map((await collection.get()).docs.map((d) => [d.id, d.data()]));
  const batch = db.batch(); // all or nothing, if the run is cancelled

  for (const [project, index] of indexes) {
    if (isDeepStrictEqual(stored.get(project), index)) {
      result.unchanged++;
    } else {
      batch.set(collection.doc(project), index);
      result.written++;
    }
  }
  for (const project of stored.keys()) {
    if (!indexes.has(project)) {
      batch.delete(collection.doc(project));
      result.removed++;
    }
  }

  if (result.written || result.removed) await batch.commit();
  return result;
}
