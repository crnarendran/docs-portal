#!/usr/bin/env node
// DP-26 — sets who becomes admin on FIRST sign-in in one project, by writing
// portal_config/bootstrap {adminEmails}. Run by a person with write access to
// that project's Firestore; no deploy is needed afterwards. It does not change
// anyone who already has an account (use the admin panel for that).
//
// Usage: node scripts/set-bootstrap-admins.mjs --project <id> <email> [<email>...]
// Credentials: Application Default Credentials
// (`gcloud auth application-default login`).
//
// Replaces the whole list. Prints a count, never the addresses.
import { initializeApp, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeError } from './public-log.mjs';

const USAGE = 'usage: node scripts/set-bootstrap-admins.mjs --project <id> <email> [<email>...]';

/** The project must be named: writing admins to a default project is a trap. */
export function parseArgs(argv) {
  const [flag, projectId, ...rest] = argv;
  if (flag !== '--project' || !projectId || projectId.includes('@')) throw new Error(USAGE);
  const adminEmails = [...new Set(rest.map((e) => e.trim().toLowerCase()))];
  if (!adminEmails.length || !adminEmails.every((e) => /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(e))) {
    throw new Error(USAGE);
  }
  return { projectId, adminEmails };
}

async function main() {
  const { projectId, adminEmails } = parseArgs(process.argv.slice(2));
  if (!getApps().length) initializeApp({ projectId });
  await getFirestore().collection('portal_config').doc('bootstrap').set({ adminEmails });
  console.log(`portal_config/bootstrap in ${projectId}: ${adminEmails.length} bootstrap admin(s) set`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((error) => {
    console.error(error.message === USAGE ? USAGE : `set-bootstrap-admins: FAILED — ${describeError(error)}`);
    process.exit(1);
  });
}
