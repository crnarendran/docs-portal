// APP-3 — the app registry (https://swarm-ops.web.app/apps.json): what of it is
// accepted, and how it is named. Spec: swarm-ops
// docs/planning/backlog/app-switcher.md; the checks follow swarm-ops
// scripts/lib/app-registry.js.
//
// It comes over the network and its icons and addresses end up in this site's
// pages, so it is checked here before use, whatever its source checked. No
// Node imports: scripts and the browser bundle both use this file.

const REQUIRED = ['id', 'title', 'project', 'url', 'icon', 'accent', 'audience'];
const OPTIONAL = ['stagingUrl', 'switcher'];
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const ICON_MAX_BYTES = 2048;
const ELEMENTS = new Set(['svg', 'g', 'path', 'circle', 'ellipse', 'rect', 'line', 'polyline', 'polygon']);
const ATTRIBUTES = new Set(['xmlns', 'viewBox', 'width', 'height', 'fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'fill-rule', 'clip-rule', 'opacity', 'transform', 'd', 'cx', 'cy', 'r', 'rx', 'ry', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'points', 'aria-hidden']);
const TAG = /<(\/?)([A-Za-z][A-Za-z0-9]*)((?:\s+[A-Za-z_][\w:.-]*="[^"<>]*")*)\s*(\/?)>/g;
const ATTR = /([A-Za-z_][\w:.-]*)="/g;

// An allow-list of elements and attributes: no script, handler or reference
// outside the icon can get through it.
function isSafeIcon(icon) {
  if (new TextEncoder().encode(icon).length >= ICON_MAX_BYTES) return false;
  if (!icon.startsWith('<svg') || !icon.endsWith('</svg>') || icon.includes('&') || /url\s*\(/i.test(icon)) return false;
  let end = 0;
  for (const [tag, , name, attributes] of icon.matchAll(TAG)) {
    const at = icon.indexOf(tag, end);
    if (icon.slice(end, at).trim() || !ELEMENTS.has(name)) return false; // text or unmatched markup
    end = at + tag.length;
    if ([...attributes.matchAll(ATTR)].some(([, key]) => !ATTRIBUTES.has(key))) return false;
  }
  return end === icon.length;
}

function isHttps(value) {
  if (typeof value !== 'string' || !/^https:\/\/[^\s"<>]+$/.test(value)) return false;
  try {
    const u = new URL(value);
    return !u.username && !u.password && u.hostname.includes('.');
  } catch {
    return false;
  }
}

function problemWith(app) {
  if (!app || typeof app !== 'object') return 'an entry is not an object';
  const missing = REQUIRED.find((k) => typeof app[k] !== 'string' || !app[k].trim());
  if (missing) return `${missing} is missing`;
  if (!SLUG.test(app.id) || !SLUG.test(app.project)) return 'id or project is not a slug';
  if (!isHttps(app.url) || (app.stagingUrl !== undefined && !isHttps(app.stagingUrl))) return 'an address is not https';
  if (!/^#[0-9a-fA-F]{6}$/.test(app.accent)) return 'accent is not a colour';
  if (app.switcher !== undefined && typeof app.switcher !== 'boolean') return 'switcher is not true or false';
  if (!isSafeIcon(app.icon)) return 'an icon is not allowed';
  return null;
}

/**
 * The apps of a registry file, or a throw. Only the known fields are kept, so
 * nothing else the file might grow is baked into this public site.
 * @param {string} text
 */
export function parseRegistry(text) {
  const fail = (why) => {
    throw new Error(`app registry refused: ${why}`);
  };
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    fail('not valid JSON');
  }
  const apps = data?.apps;
  if (!Array.isArray(apps) || !apps.length) fail('no apps');
  const ids = new Set();
  return apps.map((app) => {
    const problem = problemWith(app);
    if (problem) fail(problem);
    if (ids.has(app.id)) fail('a duplicate id');
    ids.add(app.id);
    return Object.fromEntries([...REQUIRED, ...OPTIONAL].filter((k) => app[k] !== undefined).map((k) => [k, app[k]]));
  });
}

const LABELS = { 'swarm-ops': 'Swarm Ops', jlg: 'JLG', 'sanjeev-ai': 'Sanjeev AI', 'shuddhi-moolam': 'Shuddhi-Moolam', dhanavardhana: 'Dhanavardhana', pattarai: 'Pattarai' };

/** A project's heading in the switcher. */
export const projectLabel = (project) =>
  LABELS[project] || project.split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');

/**
 * Every string the switcher can put into a page. The registry is public, so a
 * protected doc that happens to share one of these as its title is not a leak
 * (see scripts/check-protected-leak.mjs).
 */
export const registryStrings = (apps) => [
  'Switch app',
  "You're here",
  '(no app menu there)',
  ...apps.flatMap((a) => [a.id, a.title, projectLabel(a.project), a.url, a.stagingUrl ?? '']),
];
