// APP-3 — which apps the switcher shows, and in what order. The same rules as
// Mission Control's (swarm-ops public/js/app-switcher.js).
import { projectLabel } from './appRegistry.mjs';

export interface AppEntry {
  id: string;
  title: string;
  project: string;
  url: string;
  stagingUrl?: string;
  icon: string;
  accent: string;
  audience: string;
  /** True when that app has a switcher of its own (APP-4). */
  switcher?: boolean;
}

export interface AppGroup {
  project: string;
  label: string;
  apps: AppEntry[];
}

export const CURRENT_APP_ID = 'docs-portal';

/**
 * This app's project first, the rest by name. Other projects' apps are for the
 * household only; the switcher grants nothing, each app checks its own sign-in.
 */
export function groupApps(apps: AppEntry[], { currentId, household }: { currentId: string; household: boolean }): AppGroup[] {
  const home = apps.find((a) => a.id === currentId)?.project ?? 'swarm-ops';
  const byProject = new Map<string, AppEntry[]>();
  for (const app of apps) {
    if (!household && app.project !== home) continue;
    byProject.set(app.project, [...(byProject.get(app.project) ?? []), app]);
  }
  return [...byProject]
    .map(([project, list]) => ({ project, label: projectLabel(project), apps: list }))
    .sort((a, b) => (a.project === home ? -1 : b.project === home ? 1 : a.label.localeCompare(b.label)));
}

/** With only this app to show, the switcher is hidden. */
export const hasOthers = (groups: AppGroup[], currentId: string) => groups.some((g) => g.apps.some((a) => a.id !== currentId));
