#!/usr/bin/env node
// DP-12b — the `next build` step of `npm run build`, with its output filtered:
// Next prints doc page paths (its route table, prerender errors), and this
// repo's CI logs are public. See ./public-log.mjs.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { COLLECTIONS, loadSnapshot } from '../src/lib/docsSnapshot.mjs';
import { createBuildLogRedactor, describeError } from './public-log.mjs';

/** Runs a command, printing its two streams through the redactor. */
export function runRedacted(command, args, routes, { out = console.log, err = console.error } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['inherit', 'pipe', 'pipe'] });
    for (const [stream, print] of [[child.stdout, out], [child.stderr, err]]) {
      const redact = createBuildLogRedactor(routes);
      createInterface({ input: stream, crlfDelay: Infinity }).on('line', (line) => {
        const safe = redact(line);
        if (safe !== null) print(safe);
      });
    }
    child.on('error', reject);
    child.on('close', (code) => resolve(code ?? 1));
  });
}

async function main() {
  const snapshot = loadSnapshot(process.cwd());
  const routes = COLLECTIONS.flatMap((name) => snapshot?.collections[name] ?? []).map(
    (d) => `${d.project || 'sanjeev-ai'}/${d.slug}`
  );
  const next = createRequire(import.meta.url).resolve('next/dist/bin/next');
  process.exitCode = await runRedacted(process.execPath, [next, 'build', ...process.argv.slice(2)], [...new Set(routes)]);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((error) => {
    console.error('next-build: FAILED —', describeError(error));
    process.exit(1);
  });
}
