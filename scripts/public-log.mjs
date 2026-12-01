// DP-12b — what the build and the leak guard may print. This repo is public, so
// its CI logs are too: no protected doc's title, text, project or slug may
// reach them. A doc is named by a short hash instead. To find it, hash each
// doc's `project/slug` locally with shortHash().
import { createHash } from 'node:crypto';
import path from 'node:path';

export const shortHash = (text) => createHash('sha256').update(text).digest('hex').slice(0, 8);

const pageRef = (route) => `<page ${shortHash(route)}>`;

// The app's own routes. Their files under out/<route>/ are all __next.*; any
// other path below these names belongs to a project that shares the name.
const APP_ROUTES = new Set(['_not-found', '404', 'admin', 'login', 'unauthorized']);

/**
 * An out/ path that is safe to print. The app's own files keep their names; a
 * doc page's path is its project and slug, so it becomes a hash (the same one
 * as the doc's).
 * @param {string} relative path inside out/
 */
export function safeOutPath(relative) {
  const rel = relative.replace(/\\/g, '/');
  const [top, next, ...more] = rel.split('/');
  const appFile =
    next === undefined || top === '_next' || (APP_ROUTES.has(top) && more.length === 0 && next.startsWith('__next.'));
  if (appFile) return `out/${rel}`;
  const ext = path.posix.extname(rel);
  const route = rel.replace(/\/__next\..*$/, '').replace(/\.(html|txt|js|json)$/, '');
  return `out/${pageRef(route)}${ext}`;
}

/**
 * An error's kind, code and reason, without anything it may be quoting: only
 * the first line, with quoted values and document paths removed. A file-system
 * error's message is its path, so it is dropped.
 */
export function describeError(error) {
  const code = error?.code === undefined ? '' : ` [${error.code}]`;
  const head = `${error?.name || 'Error'}${code}`;
  if (error?.path) return `${head}: file system error (path not printed)`;
  const reason = String(error?.message ?? error)
    .split('\n')[0]
    .replace(/"[^"]*"|'[^']*'|`[^`]*`/g, '<redacted>')
    .replace(/(documents|portal_\w+)\/[^\s,)]+/g, '$1/<redacted>');
  return `${head}: ${reason}`;
}

const ANSI = /\u001b\[[0-9;]*m/g;

/**
 * A filter for `next build` output: returns the line to print, or null. The
 * route table lists doc pages, so it is dropped whole; a doc page named
 * anywhere else (a prerender error, say) is hashed.
 * @param {string[]} routes every doc's `project/slug`
 */
export function createBuildLogRedactor(routes) {
  // longest first, so one route never half-replaces another that extends it
  const known = [...routes].sort((a, b) => b.length - a.length);
  let inTable = false;

  return (line) => {
    const text = line.replace(ANSI, '');
    if (/^Route \((app|pages)\)/.test(text)) {
      inTable = true;
      return "(route table omitted: it names protected docs' pages, and this log is public)";
    }
    if (inTable) {
      if (/^[┌├└│]/.test(text)) return null;
      inTable = false;
    }
    return known.reduce((out, route) => (out.includes(route) ? out.split(route).join(pageRef(route)) : out), line);
  };
}
