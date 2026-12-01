import { cache } from 'react';
import { getFirestore, type DocumentData } from 'firebase-admin/firestore';
import { initializeApp, getApps } from 'firebase-admin/app';
import { isPublicDoc } from './visibility';
import { createDocsSource } from './docsSnapshot.mjs';

const PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'docs-portal-staging';

// Collection names. `portal_docs` holds promoted (staging/prod) content and is
// the source of truth for default rendering. `portal_docs_dev` holds the dev
// preview, written by the per-repo dev sync workflows.
const STAGING_COLLECTION = 'portal_docs';
const DEV_COLLECTION = 'portal_docs_dev';

export interface DocMeta {
  title: string;
  date?: string;
  section?: string;
  category?: string;
  // Raw frontmatter opt-in, see ./visibility — read this only through
  // isPublicDoc(), never directly.
  public?: boolean;
  // The canonical, computed visibility flag — see isPublicDoc in
  // ./visibility. Always present and always correct; do not re-derive
  // visibility from `public` or `requiresLogin` anywhere else.
  isPublic: boolean;
  project?: string;
  [key: string]: any;
}

export interface Doc {
  slug: string;
  project: string;
  meta: DocMeta;
  content: string;
}

const mapDoc = (data: DocumentData): Doc => {
  const rawMeta = data.meta || {};
  // Computed from the RAW frontmatter, before any defaulting below — see
  // isPublicDoc for why this can't be re-derived from a coerced/defaulted
  // requiresLogin value.
  const isPublic = isPublicDoc(rawMeta);
  return {
    slug: data.slug,
    project: data.project || 'sanjeev-ai', // default to sanjeev-ai for older docs
    meta: {
      title: rawMeta.title || data.slug,
      section: rawMeta.section || 'Other',
      category: rawMeta.category || 'Misc',
      ...rawMeta,
      project: data.project || 'sanjeev-ai',
      isPublic,
      date: rawMeta.date
    },
    // DP-10: a protected doc's text never enters the build at all — there is
    // no client-side check that can withhold it once it's in a static file.
    content: isPublic ? (data.content || '') : ''
  };
};

// DP-23: `next build` gets its docs from .cache/docs-snapshot.json and never
// from Firestore; only `next dev` without a snapshot reads it, and logs that.
// This is the one place under src/ allowed to use the Admin SDK (DP-24).
const source = createDocsSource({
  root: process.cwd(),
  projectId: PROJECT_ID,
  isBuild: process.env.NODE_ENV === 'production',
  readLive: async (collection) => {
    if (getApps().length === 0) initializeApp({ projectId: PROJECT_ID });
    const result = await getFirestore().collection(collection).get();
    return result.docs.map(d => d.data());
  },
});

// React.cache only shares a result within ONE render; it does not make a build
// read once (see ./docsSnapshot.mjs, which does).
const readCollection = cache(async (collection: string): Promise<Doc[]> =>
  (await source(collection)).map(mapDoc));

// In Next.js App Router, this runs at build time (and during dev).
// `portal_docs` is the source of truth for default (staging/prod) content.
export const getAllDocs = async (): Promise<Doc[]> => readCollection(STAGING_COLLECTION);

// Dev-preview content. Only consulted for routes with no promoted copy and by
// the client-side ?env=dev re-fetch (which reads Firestore directly).
export const getDevDocs = async (): Promise<Doc[]> => readCollection(DEV_COLLECTION);

// Route params for the [project]/[...slug] page, enumerated from the UNION of
// promoted and dev-preview content. Keyed on (project, slug) together, not slug
// alone — two different projects can legitimately have the same slug (e.g. both
// an "index"), and a slug-only key would collapse them into one ambiguous route.
//
// Used by generateStaticParams ONLY. Content lookups still go through
// getDocByProjectAndSlug / getDevDocByProjectAndSlug. Enumerating routes from
// the union means a spec that exists only on `dev` gets a page immediately,
// instead of 404ing until it is promoted (which is exactly the delay the
// dev-preview feature exists to remove). getAllDocs must NOT gain the union or
// the staging portal would start serving unpromoted content by default.
export const getAllDocSlugs = async (): Promise<{ project: string; slug: string[] }[]> => {
  const [staging, dev] = await Promise.all([getAllDocs(), getDevDocs()]);
  const seen = new Set<string>();
  const params: { project: string; slug: string[] }[] = [];
  for (const d of [...staging, ...dev]) {
    const key = `${d.project}::${d.slug}`;
    if (seen.has(key)) continue;
    seen.add(key);
    params.push({ project: d.project, slug: d.slug.split('/') });
  }
  return params;
};

// Projects that have any dev-preview content, derived from portal_docs_dev.
// The env dropdown offers "Dev" only for these — selecting it for a project
// with no dev collection would 404 every page. Derived rather than hardcoded
// so the list can't drift out of sync with what the sync workflows actually
// write (it did: swarm-ops synced dev content for weeks with no dropdown).
export const getDevPreviewProjects = async (): Promise<string[]> => {
  const dev = await getDevDocs();
  return [...new Set(dev.map(d => d.project))].sort();
};

export const getDocByProjectAndSlug = async (
  project: string,
  slugArray: string[]
): Promise<Doc | null> => {
  const docs = await getAllDocs();
  const realSlug = slugArray.join('/');
  return docs.find(d => d.project === project && d.slug === realSlug) || null;
};

// Dev-preview lookup, used as the fallback for a route that generateStaticParams
// produced from the union but that has no promoted copy yet.
export const getDevDocByProjectAndSlug = async (
  project: string,
  slugArray: string[]
): Promise<Doc | null> => {
  const docs = await getDevDocs();
  const realSlug = slugArray.join('/');
  return docs.find(d => d.project === project && d.slug === realSlug) || null;
};
