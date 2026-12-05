#!/usr/bin/env node
// Release retention for the Mesh Gateway folder in the storage (plan 8.3): keep the version that was just published and ONE previous version, delete every
// older version folder. Used by scripts/publish.sh and by nothing else; publish.sh itself never deletes.
//
//   node scripts/prune.mjs --keep 1.2.3 --post-checks passed [--apply]
//
// What it never does:
//   * it deletes nothing unless --post-checks passed (publish.sh passes it only after the read-back of every file succeeded);
//   * it is a DRY RUN unless --apply is given: it prints what it would delete. publish.sh adds --apply only when the repository variable MESH_RETENTION is "on",
//     so the owner decides when the first deletion happens, after reading one dry-run list;
//   * it refuses to delete anything unless latest.json at the folder root names the version it was told to keep and that version's folder is whole;
//   * it touches only objects under releases/mesh-gateway/<x.y.z>/ . The root files (latest.json, latest.json.sig, latest.tgz) and the per-platform latest
//     files are never candidates.
//   * a version marked bad (WITHDRAWN.json in its folder) is never kept as "previous"; the newest earlier good version is.
// Needs the aws CLI with CF_ACCOUNT_ID and the storage credentials in the environment (AWS_BIN overrides `aws`).
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const BUCKET = 'stagerage-apps';
export const PREFIX = 'releases/mesh-gateway/';
const VERSION = /^\d+\.\d+\.\d+$/;
export const WITHDRAWN_FILE = 'WITHDRAWN.json';

export const compareVersions = (a, b) => {
  const left = a.split('.').map(Number); const right = b.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) if (left[i] !== right[i]) return left[i] - right[i];
  return 0;
};

// Pure planning step. versions: the version folders found; filesByVersion: their file names; latestVersion: what latest.json names.
export function plan({ versions, filesByVersion, latestVersion, keep }) {
  if (!VERSION.test(keep || '')) throw new Error(`--keep ${keep} is not a version like 1.2.3 — nothing is deleted`);
  if (latestVersion !== keep) throw new Error(`latest.json names ${latestVersion || 'nothing'}, not ${keep} — nothing is deleted`);
  if (!versions.includes(keep)) throw new Error(`version ${keep} has no folder in the storage — nothing is deleted`);
  if (!(filesByVersion[keep] || []).length) throw new Error(`version ${keep} has no stored files — nothing is deleted`);
  const withdrawn = version => (filesByVersion[version] || []).includes(WITHDRAWN_FILE);
  const earlier = versions.filter(version => version !== keep && compareVersions(version, keep) < 0 && !withdrawn(version)).sort((a, b) => compareVersions(b, a));
  const kept = [keep, ...earlier.slice(0, 1)];
  const deleteVersions = versions.filter(version => !kept.includes(version));
  const deleteKeys = deleteVersions.flatMap(version => (filesByVersion[version] || []).map(name => `${PREFIX}${version}/${name}`));
  for (const key of deleteKeys) {
    const version = key.slice(PREFIX.length).split('/')[0];
    if (!key.startsWith(PREFIX) || key.includes('..') || !VERSION.test(version) || kept.includes(version)) throw new Error(`refusing to delete ${key}`);
  }
  return { kept, deleteVersions, deleteKeys };
}

function createAws(env = process.env) {
  const bin = env.AWS_BIN || 'aws';
  const endpoint = `https://${env.CF_ACCOUNT_ID}.r2.cloudflarestorage.com`;
  const run = args => execFileSync(bin, [...args, '--endpoint-url', endpoint], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env });
  return {
    list: (prefix, delimiter) => {
      const out = run(['s3api', 'list-objects-v2', '--bucket', BUCKET, '--prefix', prefix, ...(delimiter ? ['--delimiter', delimiter] : []), '--output', 'json']).trim();
      const body = out ? JSON.parse(out) : {};
      return { keys: (body.Contents || []).map(item => item.Key), prefixes: (body.CommonPrefixes || []).map(item => item.Prefix) };
    },
    read: key => run(['s3', 'cp', `s3://${BUCKET}/${key}`, '-', '--only-show-errors']),
    remove: key => run(['s3api', 'delete-object', '--bucket', BUCKET, '--key', key]),
  };
}

export function prune({ aws, keep, postChecks, apply = false, log = console.log }) {
  if (postChecks !== 'passed') { log(`[prune] the post-publish checks did not pass (${postChecks || 'not given'}): nothing is deleted`); return { deleted: [], skipped: true }; }
  const versions = aws.list(PREFIX, '/').prefixes.map(item => item.slice(PREFIX.length).replace(/\/$/, '')).filter(version => VERSION.test(version));
  const filesByVersion = {};
  for (const version of versions) filesByVersion[version] = aws.list(`${PREFIX}${version}/`).keys.map(key => key.slice(`${PREFIX}${version}/`.length)).filter(Boolean);
  let latestVersion;
  try { latestVersion = JSON.parse(aws.read(`${PREFIX}latest.json`)).version; } catch { latestVersion = undefined; }
  const result = plan({ versions, filesByVersion, latestVersion, keep });
  log(`[prune] keeping ${result.kept.join(', ')}`);
  if (!result.deleteKeys.length) { log('[prune] nothing older to delete'); return { ...result, deleted: [] }; }
  if (!apply) {
    for (const key of result.deleteKeys) log(`[prune] DRY RUN, would delete ${key}`);
    log(`[prune] DRY RUN: ${result.deleteKeys.length} objects in ${result.deleteVersions.length} old versions. Set the repository variable MESH_RETENTION to "on" to delete them on the next release.`);
    return { ...result, deleted: [] };
  }
  const deleted = [];
  for (const key of result.deleteKeys) { aws.remove(key); deleted.push(key); log(`[prune] deleted ${key}`); }
  return { ...result, deleted };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const value = name => { const index = args.indexOf(name); return index === -1 ? undefined : args[index + 1]; };
  try {
    if (!process.env.CF_ACCOUNT_ID) throw new Error('CF_ACCOUNT_ID is not set');
    prune({ aws: createAws(), keep: value('--keep'), postChecks: value('--post-checks'), apply: args.includes('--apply') });
  } catch (error) {
    console.error(`::error::[prune] ${error.message}`);
    process.exit(1);
  }
}
