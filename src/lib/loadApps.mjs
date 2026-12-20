// APP-3 — the registry as this build has it: the copy scripts/fetch-apps.mjs
// fetched once, before next build, or else the committed one. Read from disk
// only; nothing here or in a page goes to the network.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseRegistry } from './appRegistry.mjs';

/** @param {string} root */
export function appsPaths(root) {
  return {
    // turbopackIgnore: build-time files, not something to trace the project for
    committed: path.join(/*turbopackIgnore: true*/ root, 'src', 'data', 'apps.json'),
    fetched: path.join(/*turbopackIgnore: true*/ root, '.cache', 'apps.json'),
  };
}

/** @param {string} root */
export function loadApps(root) {
  const { committed, fetched } = appsPaths(root);
  try {
    return parseRegistry(readFileSync(/*turbopackIgnore: true*/ fetched, 'utf8'));
  } catch {
    return parseRegistry(readFileSync(/*turbopackIgnore: true*/ committed, 'utf8'));
  }
}
