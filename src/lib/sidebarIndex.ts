// DP-25 — the signed-in sidebar reads titles, not documents.
//
// Each deploy writes one small doc per project, portal_index/{project}
// (DP-25b, scripts/portal-index.mjs):
//   { project: '<same as the doc id>',
//     docs: [{ slug, title, section?, category? }, ...] }
// listing that project's PROTECTED docs in portal_docs. The sidebar reads
// those instead of downloading every private doc, body and all.
//
// A project with no index (one synced since the last deploy) is listed the old
// way, from portal_docs, so the menu stays complete.
//
// No Firebase import here: the caller supplies the reads (see Sidebar.tsx).

import type { DocumentData } from 'firebase/firestore';

export interface ProtectedLink {
  slug: string;
  project: string;
  title: string;
  section?: string;
  category?: string;
}

type Data = DocumentData;

/** Which portal_docs to list; null means the whole collection. */
export type DocFilter =
  | null
  | { equals: string }
  | { notIn: string[] }
  | { after?: string; before?: string };

export interface IndexReaders {
  getIndex: (project: string) => Promise<Data | null>;
  listIndexes: () => Promise<Data[]>;
  listDocs: (filter: DocFilter) => Promise<Data[]>;
}

const NOT_IN_LIMIT = 10; // Firestore's cap on `not-in` values

/**
 * Queries covering every portal_docs project that has no index. Each costs at
 * least one read, so one `not-in` while it fits, then the gaps between names.
 */
export function unindexedFilters(indexed: string[]): DocFilter[] {
  const names = [...indexed].sort();
  if (names.length === 0) return [null];
  if (names.length <= NOT_IN_LIMIT) return [{ notIn: names }];
  return [
    { before: names[0] },
    ...names.slice(1).map((before, i) => ({ after: names[i], before })),
    { after: names[names.length - 1] },
  ];
}

const isIndex = (data: Data | null): data is Data & { project: string; docs: Data[] } =>
  typeof data?.project === 'string' && Array.isArray(data.docs);

const fromIndex = (index: Data & { project: string; docs: Data[] }): ProtectedLink[] =>
  index.docs
    .filter((d) => typeof d?.slug === 'string')
    .map((d) => ({
      project: index.project,
      slug: d.slug,
      title: d.title || d.slug,
      section: d.section,
      category: d.category,
    }));

/**
 * Titles of the protected docs this user may read. `unrestricted` is an admin
 * or a '*' grant; otherwise `projects` are listed one by one, so a project the
 * rules refuse (stale grant, first sign-in race) loses only itself.
 */
export async function loadProtectedLinks(
  scope: { unrestricted: boolean; projects: string[] },
  readers: IndexReaders,
  options: { isPublic: (meta: Data | undefined) => boolean; onError?: (what: string, error: unknown) => void }
): Promise<ProtectedLink[]> {
  const { isPublic, onError = () => {} } = options;

  const fromDocs = async (filter: DocFilter, what: string): Promise<ProtectedLink[]> => {
    try {
      return (await readers.listDocs(filter))
        .filter((d) => !isPublic(d.meta)) // public docs are in the static links
        .map((d) => ({
          project: d.project || 'sanjeev-ai',
          slug: d.slug,
          title: d.meta?.title || d.slug,
          section: d.meta?.section,
          category: d.meta?.category,
        }));
    } catch (e) {
      onError(what, e);
      return [];
    }
  };

  if (scope.unrestricted) {
    let indexes: (Data & { project: string; docs: Data[] })[] = [];
    try {
      indexes = (await readers.listIndexes()).filter(isIndex);
    } catch {
      // no index access: list everything below
    }
    const rest = await Promise.all(
      unindexedFilters(indexes.map((i) => i.project)).map((f) => fromDocs(f, 'all projects'))
    );
    return [...indexes.flatMap(fromIndex), ...rest.flat()];
  }

  const perProject = await Promise.all(
    scope.projects.map(async (project) => {
      // The rules refuse a read of a missing index doc, so any failure here
      // means "list it the old way".
      const index = await readers.getIndex(project).catch(() => null);
      return isIndex(index) ? fromIndex(index) : fromDocs({ equals: project }, project);
    })
  );
  return perProject.flat();
}

/** Changes only when what the user may read changes. */
export function sidebarAuthKey(uid: string, isAdmin: boolean, accessibleProjects: string[]): string {
  return JSON.stringify([uid, isAdmin, [...accessibleProjects].sort()]);
}
