'use strict';

// Release retention (plan 8.3) for the Mesh Gateway folder: the real scripts/prune.mjs against a stub `aws` that keeps objects in a folder and logs every
// delete. It proves: the version just published and one previous stay, older ones go, nothing goes before the post-publish checks passed, it is a dry run unless
// told otherwise, a bad release is never the previous one, and the root files and the per-platform latest files are never touched.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const script = path.join(__dirname, '..', 'scripts', 'prune.mjs');
const PREFIX = 'releases/mesh-gateway/';
const STUB = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const store = process.env.STUB_STORE;
const objects = path.join(store, 'objects');
const keys = () => fs.existsSync(objects) ? fs.readdirSync(objects).map(decodeURIComponent).sort() : [];
const argv = process.argv.slice(2);
const flag = name => { const i = argv.indexOf(name); return i === -1 ? undefined : argv[i + 1]; };
if (argv[0] === 's3api' && argv[1] === 'list-objects-v2') {
  const prefix = flag('--prefix') || ''; const delimiter = flag('--delimiter');
  const Contents = []; const groups = new Set();
  for (const key of keys()) {
    if (!key.startsWith(prefix)) continue;
    const rest = key.slice(prefix.length);
    if (delimiter && rest.includes(delimiter)) groups.add(prefix + rest.slice(0, rest.indexOf(delimiter) + 1)); else Contents.push({ Key: key });
  }
  const out = {}; if (Contents.length) out.Contents = Contents; if (groups.size) out.CommonPrefixes = [...groups].map(Prefix => ({ Prefix }));
  process.stdout.write(Object.keys(out).length ? JSON.stringify(out) : '');
} else if (argv[0] === 's3' && argv[1] === 'cp' && argv[3] === '-') {
  const key = argv[2].replace(/^s3:\\/\\/[^/]+\\//, '');
  if (!keys().includes(key)) { process.stderr.write('NoSuchKey'); process.exit(1); }
  process.stdout.write(fs.readFileSync(path.join(objects, encodeURIComponent(key))));
} else if (argv[0] === 's3api' && argv[1] === 'delete-object') {
  fs.rmSync(path.join(objects, encodeURIComponent(flag('--key'))), { force: true });
  fs.appendFileSync(path.join(store, 'ops.log'), 'delete ' + flag('--key') + '\\n');
} else { process.stderr.write('unsupported ' + argv.join(' ')); process.exit(2); }
`;

function world(versions, { latest = versions[versions.length - 1], extra = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-prune-'));
  const bin = path.join(dir, 'bin'); const store = path.join(dir, 'store'); const objects = path.join(store, 'objects');
  fs.mkdirSync(bin); fs.mkdirSync(objects, { recursive: true });
  fs.writeFileSync(path.join(bin, 'aws'), STUB, { mode: 0o755 });
  const put = (key, data = 'x') => fs.writeFileSync(path.join(objects, encodeURIComponent(key)), data);
  for (const version of versions) { put(`${PREFIX}${version}/mesh-gateway-linux-${version}`); put(`${PREFIX}${version}/mesh-gateway-source-${version}.tgz`); }
  for (const key of extra) put(key);
  put(`${PREFIX}latest.json`, JSON.stringify({ version: latest }));
  put(`${PREFIX}latest.json.sig`); put(`${PREFIX}latest.tgz`); put(`${PREFIX}linux/latest-mesh-gateway`); put(`${PREFIX}windows/latest-mesh-gateway.exe`);
  const keys = () => fs.readdirSync(objects).map(decodeURIComponent).sort();
  const ops = () => (fs.existsSync(path.join(store, 'ops.log')) ? fs.readFileSync(path.join(store, 'ops.log'), 'utf8').split('\n').filter(Boolean) : []);
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, AWS_BIN: path.join(bin, 'aws'), STUB_STORE: store, CF_ACCOUNT_ID: 'stub' } });
  return { keys, ops, run };
}
const versionsLeft = w => [...new Set(w.keys().filter(key => /^releases\/mesh-gateway\/\d/.test(key)).map(key => key.split('/')[2]))];
const ROOT = [`${PREFIX}latest.json`, `${PREFIX}latest.json.sig`, `${PREFIX}latest.tgz`, `${PREFIX}linux/latest-mesh-gateway`, `${PREFIX}windows/latest-mesh-gateway.exe`];

test('with --apply it keeps the new version and one previous one, deletes every older folder, and never touches the root files or the per-platform latest files', () => {
  const w = world(['1.0.0', '1.1.0', '1.2.0', '1.3.0']);
  const result = w.run('--keep', '1.3.0', '--post-checks', 'passed', '--apply');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(versionsLeft(w), ['1.2.0', '1.3.0']);
  for (const key of ROOT) assert.ok(w.keys().includes(key), `${key} is untouched`);
  assert.equal(w.ops().length, 4, 'two old versions of two files each');
  assert.ok(w.ops().every(line => /^delete releases\/mesh-gateway\/1\.[01]\.0\//.test(line)));
});

test('by default it is a dry run: it lists what it would delete and deletes nothing', () => {
  const w = world(['1.0.0', '1.1.0', '1.2.0']);
  const result = w.run('--keep', '1.2.0', '--post-checks', 'passed');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /DRY RUN, would delete releases\/mesh-gateway\/1\.0\.0\//);
  assert.match(result.stdout, /MESH_RETENTION/);
  assert.deepEqual(w.ops(), []);
  assert.deepEqual(versionsLeft(w), ['1.0.0', '1.1.0', '1.2.0']);
});

test('it deletes nothing unless the post-publish checks passed', () => {
  for (const flag of [[], ['--post-checks', 'failed'], ['--post-checks', 'PASSED'], ['--post-checks', '']]) {
    const w = world(['1.0.0', '1.1.0', '1.2.0']);
    const result = w.run('--keep', '1.2.0', ...flag, '--apply');
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(w.ops(), [], `no delete with ${JSON.stringify(flag)}`);
  }
});

test('it refuses to delete when latest.json does not name the version it was told to keep, or that version is not whole, or the name is not a version', () => {
  const stale = world(['1.0.0', '1.1.0', '1.2.0'], { latest: '1.1.0' });
  const a = stale.run('--keep', '1.2.0', '--post-checks', 'passed', '--apply');
  assert.equal(a.status, 1);
  assert.match(a.stderr, /latest\.json names 1\.1\.0, not 1\.2\.0/);
  assert.deepEqual(stale.ops(), []);
  const missing = world(['1.0.0', '1.1.0'], { latest: '1.2.0' });
  assert.equal(missing.run('--keep', '1.2.0', '--post-checks', 'passed', '--apply').status, 1, 'no folder for the version to keep');
  assert.deepEqual(missing.ops(), []);
  for (const bad of ['', 'latest', '1.2', '../1.2.0', '1.2.0/']) {
    const w = world(['1.0.0', '1.2.0']);
    assert.equal(w.run('--keep', bad, '--post-checks', 'passed', '--apply').status, 1, `--keep ${JSON.stringify(bad)}`);
    assert.deepEqual(w.ops(), []);
  }
});

test('a bad release is never the previous one, and names that are not versions are never touched', () => {
  const w = world(['1.0.0', '1.1.0', '1.2.0', '1.3.0'], { extra: [`${PREFIX}1.2.0/WITHDRAWN.json`, `${PREFIX}notes/readme.txt`, `${PREFIX}1.2/odd.bin`, `${PREFIX}2.0.0-beta/x.bin`] });
  const result = w.run('--keep', '1.3.0', '--post-checks', 'passed', '--apply');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(versionsLeft(w).filter(version => /^\d+\.\d+\.\d+$/.test(version)), ['1.1.0', '1.3.0'], '1.2.0 is withdrawn, so 1.1.0 is the one kept before it');
  for (const key of [`${PREFIX}notes/readme.txt`, `${PREFIX}1.2/odd.bin`, `${PREFIX}2.0.0-beta/x.bin`, ...ROOT]) assert.ok(w.keys().includes(key), `${key} is untouched`);
});

test('re-running for an older build does not delete the newer one: only the version latest.json names can be kept', () => {
  const w = world(['1.0.0', '1.1.0', '1.2.0']);
  const result = w.run('--keep', '1.1.0', '--post-checks', 'passed', '--apply');
  assert.equal(result.status, 1);
  assert.deepEqual(w.ops(), []);
});

test('the planning step is pure and compares versions as numbers', async () => {
  const { plan, compareVersions } = await import(pathToFileURL(script).href);
  assert.ok(compareVersions('1.10.0', '1.9.0') > 0, '1.10.0 is newer than 1.9.0');
  const files = { '1.9.0': ['a'], '1.10.0': ['a'], '1.8.0': ['a'] };
  const result = plan({ versions: ['1.8.0', '1.9.0', '1.10.0'], filesByVersion: files, latestVersion: '1.10.0', keep: '1.10.0' });
  assert.deepEqual(result.kept, ['1.10.0', '1.9.0']);
  assert.deepEqual(result.deleteVersions, ['1.8.0']);
  assert.throws(() => plan({ versions: ['1.0.0'], filesByVersion: { '1.0.0': [] }, latestVersion: '1.0.0', keep: '1.0.0' }), /no stored files/);
});
