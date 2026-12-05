'use strict';
// scripts/verify-content.mjs (the release's verify-content job): the source package and the code each program runs carry nothing a release must not, and
// the scanned bundle is the code inside its program. Every key here is made up at run time; nothing touches the network.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const load = () => import('../scripts/verify-content.mjs');
const script = path.join(__dirname, '..', 'scripts', 'verify-content.mjs');
const BUNDLE = `// bundle\n${'console.log("the gateway");\n'.repeat(100)}`;
// A private key shape built at run time, so no key-like text sits in this file.
const fakeKey = () => ['-----BEGIN', ' PRIVATE KEY-----\n', 'A'.repeat(64), '\n-----END', ' PRIVATE KEY-----\n'].join('');

function release({ sourceFiles = { 'package/bin/mesh-gateway.js': 'x', 'package/README.md': 'r' }, bundle = BUNDLE, program = p => `NODEBINARY${BUNDLE}TAIL${p}`, drop = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-content-'));
  const staging = path.join(dir, 'staging');
  for (const [rel, text] of Object.entries(sourceFiles)) { fs.mkdirSync(path.dirname(path.join(staging, rel)), { recursive: true }); fs.writeFileSync(path.join(staging, rel), text); }
  fs.mkdirSync(path.join(dir, 'artifacts', 'source'), { recursive: true });
  assert.equal(spawnSync('tar', ['-czf', path.join(dir, 'artifacts', 'source', 'mesh-gateway-0.1.0.tgz'), '-C', staging, 'package']).status, 0);
  for (const p of ['windows', 'macos', 'macos-intel', 'linux', 'linux-arm64']) {
    if (drop.includes(p)) continue;
    fs.mkdirSync(path.join(dir, 'artifacts', `build-${p}`), { recursive: true });
    fs.writeFileSync(path.join(dir, 'artifacts', `build-${p}`, `mesh-gateway-${p}${p === 'windows' ? '.exe' : ''}`), program(p));
    fs.mkdirSync(path.join(dir, 'artifacts', `bundle-${p}`), { recursive: true });
    fs.writeFileSync(path.join(dir, 'artifacts', `bundle-${p}`, 'bundle.cjs'), bundle);
  }
  return { artifacts: path.join(dir, 'artifacts'), out: path.join(dir, 'out') };
}
const runCli = ({ artifacts, out }) => spawnSync(process.execPath, [script, artifacts, out], { encoding: 'utf8' });

test('a clean release passes, and the output holds the unpacked source and the five bundles for gitleaks', () => {
  const r = release();
  const result = runCli(r);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.ok(fs.existsSync(path.join(r.out, 'source', 'package', 'bin', 'mesh-gateway.js')));
  for (const p of ['windows', 'macos', 'macos-intel', 'linux', 'linux-arm64']) assert.equal(fs.readFileSync(path.join(r.out, `bundle-${p}`, 'bundle.cjs'), 'utf8'), BUNDLE);
});

test('each thing a release must not carry is refused', () => {
  for (const [rel, text, why] of [
    ['package/.env', 'A=1', /an \.env file/], ['package/.env.production', 'A=1', /an \.env file/], ['package/bin/x.js.map', '{}', /a source map/],
    ['package/key.pem', 'x', /key or certificate/], ['package/id.p12', 'x', /key or certificate/], ['package/test/a.js', 'x', /a test folder/],
    ['package/src/__tests__/a.js', 'x', /a test folder/], ['package/samples/a.txt', 'x', /a samples folder/], ['package/node_modules/.cache/a', 'x', /a build cache/],
    ['package/src/conf.js', `const k = \`${fakeKey()}\`;`, /holds a private key/], ['package/src/esc.js', `const k = "${fakeKey().replace(/\n/g, '\\n')}";`, /holds a private key/],
  ]) {
    const result = runCli(release({ sourceFiles: { 'package/README.md': 'r', [rel]: text } }));
    assert.equal(result.status, 1, `${rel} was not refused`);
    assert.match(result.stdout, why, rel);
  }
});

test('a private key inside a bundle is refused, and a bundle that is not the code inside its program is refused', () => {
  const keyed = `${BUNDLE}${fakeKey()}`;
  const withKey = runCli(release({ bundle: keyed, program: () => `NODE${keyed}` }));
  assert.equal(withKey.status, 1);
  assert.match(withKey.stdout, /bundle-linux\/bundle\.cjs: holds a private key/);
  const other = runCli(release({ program: p => `NODEBINARY-other-code-${p}` }));
  assert.equal(other.status, 1);
  assert.match(other.stdout, /the kept bundle is not the code inside mesh-gateway-linux/);
});

test('a missing part of the release fails closed', () => {
  for (const drop of ['windows', 'linux-arm64']) {
    const result = runCli(release({ drop: [drop] }));
    assert.equal(result.status, 1);
    assert.match(result.stdout, new RegExp(`expected one program for ${drop}`));
  }
  const noSource = release(); fs.rmSync(path.join(noSource.artifacts, 'source'), { recursive: true });
  assert.match(runCli(noSource).stdout, /expected one source package/);
  const noBundle = release(); fs.rmSync(path.join(noBundle.artifacts, 'bundle-macos'), { recursive: true });
  assert.match(runCli(noBundle).stdout, /bundle the macos program was built from is missing/);
  assert.equal(spawnSync(process.execPath, [script], { encoding: 'utf8' }).status, 2);
});

test('links are not followed out of the unpacked tree', { skip: process.platform === 'win32' }, async () => {
  const { scan } = await load();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-scan-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-outside-'));
  fs.writeFileSync(path.join(outside, '.env'), 'A=1');
  fs.symlinkSync(outside, path.join(root, 'linked'));
  fs.writeFileSync(path.join(root, 'ok.js'), 'x');
  assert.deepEqual(scan(root), []);
});
