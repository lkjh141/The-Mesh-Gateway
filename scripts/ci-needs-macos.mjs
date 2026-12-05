#!/usr/bin/env node
// Does a pull request need the two macOS builds (owner answer 2026-12-05: "when it needs to be run, not on every pull")?
// macOS minutes cost ten times Linux minutes, so a pull request that cannot change the program skips them. Fail-closed: the builds are
// skipped only when every changed file is on the list below; any other file, an empty list or any doubt builds macOS. A push to main, the
// weekly run, a manual run and every release always build all five platforms (ci.yml decides that, not this script).
//
//   git diff --name-only -z BASE HEAD | node scripts/ci-needs-macos.mjs     -> prints macos=true|false (for $GITHUB_OUTPUT)
import { pathToFileURL } from 'node:url';

// Paths that cannot change what the macOS build produces or whether it starts.
const CANNOT_CHANGE_THE_PROGRAM = [
  /^docs\//,
  /^test\//,
  /^[^/]+\.md$/,               // README, CHANGELOG, SECURITY, AGENTS at the top level
  /^LICENSE$/,
  /^\.gitignore$/,
  /^\.github\/workflows\/(security|scorecard|soak)\.yml$/,
  /^scripts\/(coverage-floor|soak|prune|sign-manifest)\.mjs$/,
  /^scripts\/(check-package|publish)\.sh$/,
];

/** @param {string[]} files @returns {boolean} true when the macOS builds must run */
export function needsMacos(files) {
  const list = files.map(file => file.trim()).filter(Boolean);
  if (!list.length) return true;
  return list.some(file => /(^|\/)\.\.?(\/|$)/.test(file) || !CANNOT_CHANGE_THE_PROGRAM.some(rule => rule.test(file)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let input = '';
  process.stdin.on('data', chunk => { input += chunk; });
  process.stdin.on('end', () => {
    const files = input.split('\0');
    const result = needsMacos(files);
    console.error(`${files.filter(Boolean).length} changed files; macOS builds ${result ? 'needed' : 'not needed'}`);
    console.log(`macos=${result}`);
  });
}
