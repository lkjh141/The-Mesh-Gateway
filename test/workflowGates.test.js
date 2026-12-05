'use strict';

// The workflow rules that keep the release safe, pinned so a later edit cannot loosen them quietly. Plain text checks, no YAML library (this repository has
// one dependency). Each rule is a sentence in the comment above its test.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const dir = path.join(__dirname, '..', '.github', 'workflows');
const files = fs.readdirSync(dir).filter(f => f.endsWith('.yml'));
const read = f => fs.readFileSync(path.join(dir, f), 'utf8');

/** { name: block text } for each job of a workflow. */
function jobs(text) {
  const start = text.indexOf('\njobs:\n');
  const body = text.slice(start + 6);
  const out = {}; const re = /^  ([a-z][a-z0-9-]*):\n/gm; const marks = [];
  let m; while ((m = re.exec(body))) marks.push({ name: m[1], at: m.index, end: m.index + m[0].length });
  marks.forEach((mark, i) => { out[mark.name] = body.slice(mark.end, i + 1 < marks.length ? marks[i + 1].at : body.length); });
  return out;
}

test('every action is pinned to a full commit SHA with a version comment', () => {
  for (const f of files) for (const line of read(f).split('\n')) {
    const m = /^\s*(?:- )?uses:\s*(\S+)(.*)$/.exec(line);
    if (!m || m[1].startsWith('./')) continue;
    assert.match(m[1], /@[0-9a-f]{40}$/, `${f}: ${m[1]} is not pinned to a SHA`);
    assert.match(m[2], /#\s*v\d/, `${f}: ${m[1]} has no version comment`);
  }
});

test('every job has a timeout, and no workflow grants write permissions at the top', () => {
  for (const f of files) {
    const text = read(f);
    assert.doesNotMatch(text.split('\njobs:\n')[0], /^permissions:[ \t]*\n(?:[ \t]*\n|[ \t]+\S.*\n)*?[ \t]+\w[\w-]*: write/m, `${f}: top-level write permission`);
    for (const [name, block] of Object.entries(jobs(text))) assert.match(block, /^    timeout-minutes: \d+/m, `${f}: job ${name} has no timeout`);
  }
});

test('harden-runner (audit only) is the first step of every job; where the job also runs on Windows or macOS it is Linux-only', () => {
  for (const f of files) for (const [name, block] of Object.entries(jobs(read(f)))) {
    const steps = block.slice(block.indexOf('    steps:\n') + 11);
    assert.match(steps.trimStart(), /^- name: Watch the runner's network connections[\s\S]*?\n\s+uses: step-security\/harden-runner@[0-9a-f]{40} # v\d/, `${f}: job ${name} does not start with harden-runner`);
    assert.match(steps.slice(0, steps.indexOf('egress-policy:') + 30), /egress-policy: audit/, `${f}: job ${name} is not audit-only`);
    if (/runs-on: \$\{\{ matrix\.runner \}\}/.test(block)) assert.match(steps.slice(0, 400), /if: runner\.os == 'Linux'/, `${f}: job ${name} runs on other systems too`);
  }
});

test('the gates: Verified needs every job of ci.yml, Security verified every job of security.yml, and neither can be skipped', () => {
  for (const [file, gate, label] of [['ci.yml', 'verified', 'Verified'], ['security.yml', 'verified', 'Security verified']]) {
    const all = jobs(read(file)); const block = all[gate];
    assert.match(block, new RegExp(`^    name: ${label}$`, 'm'));
    assert.match(block, /^    if: \$\{\{ always\(\) \}\}$/m, `${file}: the gate must run even when a job fails`);
    const needs = /^    needs: \[(.*)\]$/m.exec(block)[1].split(',').map(s => s.trim());
    assert.deepEqual(needs.sort(), Object.keys(all).filter(j => j !== gate).sort(), `${file}: the gate misses a job`);
    assert.match(block, /jq -e 'all\(\.\[\]; \.result == "success" or \.result == "skipped"\)'/);
  }
});

test('publish needs verify, every build and every verify-built; verify-built needs build and runs the checking script', () => {
  const release = jobs(read('release.yml'));
  assert.match(release.publish, /^    needs: \[verify, build, verify-built, verify-content, checks-passed\]$/m);
  assert.match(release['verify-built'], /^    needs: build$/m);
  assert.match(release['verify-built'], /node scripts\/verify-built\.mjs \$\{\{ matrix\.platform \}\} built/);
  const platforms = (block) => [...block.matchAll(/platform: ([a-z0-9-]+),/g)].map(m => m[1]).sort();
  assert.deepEqual(platforms(release['verify-built']), platforms(release.build), 'the same five platforms are built and verified');
  assert.equal(platforms(release.build).length, 5);
});

test('the release is signed or unsigned only on purpose; nothing is uploaded before the verify stage; the storage is only written by the publish job', () => {
  const release = jobs(read('release.yml'));
  assert.match(release.verify, /ALLOW_UNSIGNED_RELEASE/);
  for (const [name, block] of Object.entries(release)) if (name !== 'publish') assert.doesNotMatch(block, /publish\.sh|R2_ACCESS_KEY_ID|CF_ACCOUNT_ID/, `job ${name} must not touch the release storage`);
  assert.match(release.publish, /bash scripts\/publish\.sh artifacts/);
  const publish = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'publish.sh'), 'utf8');
  assert.doesNotMatch(publish, /\baws s3 (rm|rb|sync)\b|--delete/, 'the publish script never deletes');
  assert.ok(publish.includes('node scripts/sign-manifest.mjs latest.json'), 'the manifest is signed in the publish script');
  assert.ok(publish.indexOf('sign-manifest.mjs') < publish.indexOf('put latest.json "$base/latest.json"'), 'the manifest is signed before it is uploaded');
  assert.ok(publish.indexOf('put latest.json "$base/latest.json"') < publish.indexOf('Post-publish check'), 'the read-back check runs after the upload');
});

test('retention (plan 8.3) is its own step after the publish step, is a dry run unless MESH_RETENTION is on, and deletes only through scripts/prune.mjs after the post-checks', () => {
  const release = jobs(read('release.yml'));
  const steps = release.publish.split(/^      - /m);
  const at = needle => steps.findIndex(step => step.includes(needle));
  assert.ok(at('bash scripts/publish.sh artifacts') !== -1 && at('scripts/prune.mjs') > at('bash scripts/publish.sh artifacts'), 'retention runs after the publish step');
  const retention = steps[at('scripts/prune.mjs')];
  assert.match(retention, /--post-checks passed/, 'the cleanup is told the post-checks passed');
  assert.match(retention, /\[ "\$\{MESH_RETENTION:-off\}" = "on" \]/, 'deleting is switched on only by MESH_RETENTION=on, off when unset');
  assert.doesNotMatch(retention, /continue-on-error|\|\| true/, 'a failed cleanup is not hidden');
  const publish = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'publish.sh'), 'utf8');
  assert.doesNotMatch(publish, /prune|delete-object/, 'the publish script does not call or contain the cleanup');
  const prune = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'prune.mjs'), 'utf8');
  assert.match(prune, /apply\s*=\s*false/, 'prune.mjs is a dry run by default');
  assert.match(prune, /postChecks\s*!==\s*'passed'/, 'prune.mjs refuses to delete unless the post-checks passed');
  assert.doesNotMatch(prune.replace(/^\s*\/\/.*$/gm, ''), /\bs3 (rb|sync)\b|--recursive/, 'prune.mjs deletes single objects under releases/mesh-gateway/<x.y.z>/ only');
});

test('the soak is not part of the gates and the update loop stays switched off while no public key is built in', () => {
  assert.doesNotMatch(read('ci.yml'), /scripts\/soak/);
  assert.match(read('soak.yml'), /schedule:/);
  const { PUBLIC_KEYS } = require('../src/update/keys');
  const bin = fs.readFileSync(path.join(__dirname, '..', 'bin', 'mesh-gateway.js'), 'utf8');
  if (PUBLIC_KEYS.length === 0) assert.doesNotMatch(bin, /createUpdater/, 'the update loop must not be wired in before the real public keys are');
});

test('B1: the storage and signing secrets are read only by a job that names the `release` environment, and no other secret is used outside an environment', () => {
  const release = jobs(read('release.yml'));
  assert.match(release.publish, /^    environment: release$/m, 'publish must name the release environment');
  const allowedOutside = new Set(['GITHUB_TOKEN', 'MAC_SIGN_IDENTITY']);   // MAC_SIGN_IDENTITY stays a repository secret until signing is switched on
  for (const f of files) for (const [name, block] of Object.entries(jobs(read(f)))) {
    const used = [...block.matchAll(/secrets\.([A-Z0-9_]+)/g)].map(m => m[1]).filter(n => !allowedOutside.has(n));
    if (used.length) assert.match(block, /^    environment: \S+$/m, `${f}: job ${name} uses ${used.join(', ')} without an environment`);
  }
  for (const secret of ['R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'CF_ACCOUNT_ID', 'UPDATE_SIGNING_KEY']) for (const [name, block] of Object.entries(release)) if (name !== 'publish') assert.doesNotMatch(block, new RegExp(secret), `job ${name} must not read ${secret}`);
});

// The macOS builds (owner answer 2026-12-05): a pull request may skip them only through the `changes` job; a push to main, the weekly run and a
// manual run always build them, and a release always builds and verifies all five platforms. Every runner is a named image, never -latest.
test('macOS is skipped only on a pull request that cannot change the program; releases build every platform on named images', () => {
  const ci = jobs(read('ci.yml'));
  assert.match(ci['build-macos'], /^    if: needs\.changes\.outputs\.macos == 'true'$/m);
  assert.match(ci['build-macos'], /runner: macos-26 \}/); assert.match(ci['build-macos'], /runner: macos-15-intel \}/);
  assert.doesNotMatch(ci.build, /^    if:/m, 'the Windows and Linux builds always run');
  assert.match(ci.changes, /if \[ "\$EVENT_NAME" != 'pull_request' \]; then\n\s+echo "macos=true"/, 'anything but a pull request builds macOS');
  const release = jobs(read('release.yml'));
  for (const job of ['build', 'verify-built']) {
    assert.doesNotMatch(release[job], /^    if:/m, `release ${job} always runs`);
    for (const platform of ['windows', 'macos', 'macos-intel', 'linux', 'linux-arm64']) assert.match(release[job], new RegExp(`platform: ${platform},`), `release ${job} builds ${platform}`);
  }
  for (const f of ['ci.yml', 'release.yml']) assert.doesNotMatch(read(f), /runner: [a-z]+-latest/, `${f}: a build runs on a -latest label`);
});

// What the release carries, and what it waits for. verify-content unpacks the source package and checks the bundle inside every program (it must be the code the
// program runs), then pinned gitleaks scans them after catching a canary; checks-passed waits for CI and the security scans of this exact commit with a read-only
// token. Publish needs both. Each rule below has a mutation that must break it.
function contentProblems(text) {
  const found = [];
  const release = jobs(text);
  const content = release['verify-content'] || '';
  const build = release.build || '';
  const checks = release['checks-passed'] || '';
  if (!/^    needs: \[verify, build\]$/m.test(content)) found.push('verify-content must need verify and build');
  if (/secrets\.|^    environment:/m.test(content + checks)) found.push('verify-content and checks-passed read no secret and name no environment');
  const steps = content.split(/^      - /m);
  const at = re => steps.findIndex(step => re.test(step));
  const unpack = at(/node scripts\/verify-content\.mjs artifacts "\$RUNNER_TEMP\/content"/);
  const leaks = at(/gitleaks" dir "\$RUNNER_TEMP\/content" --no-banner --redact --exit-code 1/);
  if (unpack < 0 || leaks < 0 || leaks < unpack) found.push('verify-content must unpack and check, then run gitleaks over the unpacked files');
  const leakStep = steps[leaks] || '';
  if (!/sha256sum -c -/.test(leakStep) || !/did not catch the synthetic canary/.test(leakStep) || leakStep.indexOf('canary') > leakStep.indexOf('"$RUNNER_TEMP/content"')) found.push('gitleaks must be hash-checked and catch a canary before the scan');
  if (!/name: bundle-\$\{\{ matrix\.platform \}\}\n {10}path: dist-bundle\//.test(build)) found.push('every build must keep its bundle as bundle-<platform>');
  if (!/node scripts\/wait-for-checks\.mjs --sha "\$SHA" --workflows \.github\/workflows\/ci\.yml,\.github\/workflows\/security\.yml --minutes \d+/.test(checks) || !/SHA: \$\{\{ github\.sha \}\}/.test(checks)) found.push('checks-passed must wait for ci.yml and security.yml on github.sha');
  const permissions = (/^    permissions:\n((?: {6}.*\n)+)/m.exec(checks) || [])[1] || '';
  if (!/actions: read/.test(permissions) || /write/.test(permissions)) found.push('checks-passed reads the runs and writes nothing');
  if (/continue-on-error/.test(content + checks)) found.push('neither may fail quietly');
  if (!/^    needs: \[[^\]]*\bverify-content\b[^\]]*\bchecks-passed\b[^\]]*\]$/m.test(release.publish || '')) found.push('publish must need verify-content and checks-passed');
  return found;
}

test('verify-content checks what the release carries, checks-passed waits for the commit\'s checks, and publish needs both', () => {
  const good = read('release.yml');
  assert.deepEqual(contentProblems(good), []);
  for (const [name, mutate, expected] of [
    ['publish without the content check', t => t.replace(', verify-content, checks-passed]', ', checks-passed]'), /publish must need/],
    ['publish without the wait', t => t.replace(', verify-content, checks-passed]', ', verify-content]'), /publish must need/],
    ['the content script is dropped', t => t.replace('node scripts/verify-content.mjs artifacts', 'node scripts/other.mjs artifacts'), /unpack and check/],
    ['gitleaks is dropped', t => t.replace('dir "$RUNNER_TEMP/content" --no-banner', 'version --no-banner'), /unpack and check/],
    ['gitleaks is not hash-checked', t => t.replace(' | sha256sum -c -\n          mkdir -p "$RUNNER_TEMP/gitleaks-bin"', '\n          mkdir -p "$RUNNER_TEMP/gitleaks-bin"'), /hash-checked/],
    ['the canary is dropped', t => t.replace('did not catch the synthetic canary', 'said hello'), /canary/],
    ['a build does not keep its bundle', t => t.replace('path: dist-bundle/', 'path: dist-other/'), /keep its bundle/],
    ['the wait leaves out the security scans', t => t.replace('.github/workflows/ci.yml,.github/workflows/security.yml --minutes', '.github/workflows/ci.yml --minutes'), /wait for ci\.yml and security\.yml/],
    ['the wait reads another commit', t => t.replace('SHA: ${{ github.sha }}', 'SHA: ${{ github.event.before }}'), /github\.sha/],
    ['the wait can write', t => t.replace('      contents: read\n      actions: read\n', '      contents: write\n      actions: read\n'), /writes nothing/],
    ['the wait may fail quietly', t => t.replace('      - name: Wait for this commit\'s CI and security scans to pass\n', '      - name: Wait for this commit\'s CI and security scans to pass\n        continue-on-error: true\n'), /fail quietly/],
    ['the content job reads a secret', t => t.replace('        run: node scripts/verify-content.mjs', '        env:\n          K: ${{ secrets.R2_ACCESS_KEY_ID }}\n        run: node scripts/verify-content.mjs'), /no secret/],
  ]) {
    const mutated = mutate(good);
    assert.notEqual(mutated, good, `mutation "${name}" changed nothing`);
    assert.ok(contentProblems(mutated).some(line => expected.test(line)), `"${name}" was not caught: ${contentProblems(mutated).join('; ') || '(nothing)'}`);
  }
});
