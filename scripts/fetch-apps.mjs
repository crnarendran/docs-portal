#!/usr/bin/env node
// APP-3 — a step of `npm run build`: fetch the app registry ONCE into
// .cache/apps.json, which next build reads (src/lib/loadApps.mjs). If it cannot
// be fetched or does not pass the checks, the build goes on with the committed
// copy, src/data/apps.json, and says so in one line. It never fails a build.
//
// Env: APPS_JSON_URL to fetch from somewhere else (tests).
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseRegistry } from '../src/lib/appRegistry.mjs';
import { appsPaths } from '../src/lib/loadApps.mjs';

export const REGISTRY_URL = 'https://swarm-ops.web.app/apps.json';

export async function fetchApps({
  root = process.cwd(),
  url = process.env.APPS_JSON_URL || REGISTRY_URL,
  fetchImpl = fetch,
  log = console.log,
  warn = console.warn,
  timeoutMs = 10_000,
} = {}) {
  const { fetched } = appsPaths(root);
  rmSync(fetched, { force: true }); // never an older build's copy
  try {
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const apps = parseRegistry(await response.text());
    mkdirSync(path.dirname(fetched), { recursive: true });
    writeFileSync(fetched, JSON.stringify({ apps }));
    log(`apps.json: fetched once, ${apps.length} apps`);
  } catch (error) {
    const reason = error.cause?.code || error.message;
    warn(`apps.json: WARNING, not fetched (${reason}); using the committed copy`);
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await fetchApps();
