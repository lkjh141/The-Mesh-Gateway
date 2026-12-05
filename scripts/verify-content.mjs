// What a release carries (the release's verify-content job, before publish): the source package exactly as it was packed, and the script each program runs.
// The program is Node.js with one bundled script injected as a single-executable blob (scripts/build-executable.mjs), stored without compression, so the
// bundle the build job kept is checked to sit byte for byte inside the program it ships in; then the scanned bundle is the shipped code.
//   node scripts/verify-content.mjs <artifacts folder> <output folder>
// The artifacts folder holds source/*.tgz, build-<platform>/mesh-gateway-<platform>[.exe] and bundle-<platform>/bundle.cjs for all five platforms.
// It unpacks the source package and copies the bundles into the output folder (for gitleaks, which the workflow runs next), refuses what a release must not
// carry (an .env file, a source map, a key or certificate, a test or sample folder, a cache, a private key inside any file), prints one ::error:: line per
// finding and exits 1 on any. The same rules as the StageRage Bridges' packages/bridge-core/verifyPackagedContent.mjs; nothing is uploaded or changed.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const PLATFORMS = ['windows', 'macos', 'macos-intel', 'linux', 'linux-arm64'];
export const RULES = [
  { id: 'env-file', test: rel => rel.split('/').some(part => /^\.env(\..*)?$/.test(part)), why: 'an .env file' },
  { id: 'source-map', test: rel => /\.map$/i.test(rel), why: 'a source map' },
  { id: 'key-file', test: rel => /\.(pem|key|p12|pfx|crt|cer)$/i.test(rel), why: 'a key or certificate file' },
  { id: 'test-folder', test: rel => rel.split('/').slice(0, -1).some(part => part === 'test' || part === '__tests__'), why: 'a test folder' },
  { id: 'samples', test: rel => rel.split('/').slice(0, -1).includes('samples'), why: 'a samples folder' },
  { id: 'cache', test: rel => /(^|\/)node_modules\/\.cache\//.test(rel), why: 'a build cache' },
];
const PRIVATE_KEY = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----(?:\r?\n|(?:\\r)?\\n)[A-Za-z0-9+/=]{40,}/;
const MAX_READ = 32 * 1024 * 1024;

// One descriptor per file: the size is checked and the bytes are read from the same open file, so nothing can swap it in between.
// -> the bytes, or null when the file is larger than max (or missing, with missingOk).
function readSmall(file, max, { missingOk = false } = {}) {
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch (error) { if (missingOk && error.code === 'ENOENT') return null; throw error; }
  try { return fs.fstatSync(fd).size <= max ? fs.readFileSync(fd) : null; } finally { fs.closeSync(fd); }
}

export const refusals = rel => RULES.filter(rule => rule.test(rel)).map(rule => rule.why);

function* walk(dir, root = dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full, root);
    else if (entry.isFile()) yield path.relative(root, full).split(path.sep).join('/');   // links are never followed
  }
}

/** -> the problems in one unpacked folder, as sentences. */
export function scan(root) {
  const problems = [];
  for (const rel of walk(root)) {
    for (const why of refusals(rel)) problems.push(`${rel}: ${why}`);
    const text = readSmall(path.join(root, rel), MAX_READ);
    if (text !== null && PRIVATE_KEY.test(text.toString('latin1'))) problems.push(`${rel}: holds a private key`);
  }
  return problems;
}

const single = (dir, pattern, what) => {
  const found = fs.existsSync(dir) ? fs.readdirSync(dir).filter(name => pattern.test(name)) : [];
  if (found.length !== 1) throw new Error(`expected one ${what} in ${dir}, found ${found.length}`);
  return path.join(dir, found[0]);
};

/** Unpacks and copies into out; -> the problems, as sentences. Throws when a part of the release is missing. */
export function prepare(artifacts, out, { tar = 'tar' } = {}) {
  const problems = [];
  fs.rmSync(out, { recursive: true, force: true });
  const source = path.join(out, 'source');
  fs.mkdirSync(source, { recursive: true });
  const tgz = single(path.join(artifacts, 'source'), /\.tgz$/, 'source package');
  const unpacked = spawnSync(tar, ['-xzf', tgz, '-C', source], { encoding: 'utf8' });
  if (unpacked.status !== 0) throw new Error(`the source package could not be unpacked: ${unpacked.stderr || unpacked.error}`);
  if (![...walk(source)].length) throw new Error('the source package is empty');
  for (const platform of PLATFORMS) {
    const program = single(path.join(artifacts, `build-${platform}`), new RegExp(`^mesh-gateway-${platform}(\\.exe)?$`), `program for ${platform}`);
    const bundle = path.join(artifacts, `bundle-${platform}`, 'bundle.cjs');
    const code = readSmall(bundle, MAX_READ * 8, { missingOk: true });
    if (code === null || code.length < 1000) throw new Error(`the bundle the ${platform} program was built from is missing`);
    if (readSmall(program, Number.MAX_SAFE_INTEGER).indexOf(code) < 0) problems.push(`${platform}: the kept bundle is not the code inside mesh-gateway-${platform}; the scan would not cover what ships`);
    fs.mkdirSync(path.join(out, `bundle-${platform}`), { recursive: true });
    fs.writeFileSync(path.join(out, `bundle-${platform}`, 'bundle.cjs'), code);
  }
  return problems;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const [artifacts, out] = process.argv.slice(2);
  if (!artifacts || !out) { console.error('Usage: node scripts/verify-content.mjs <artifacts folder> <output folder>'); process.exit(2); }
  let problems;
  try { problems = [...prepare(artifacts, out), ...scan(out)]; } catch (error) { console.log(`::error::${error.message}`); process.exit(1); }
  for (const problem of problems) console.log(`::error::${problem}`);
  if (problems.length) { console.log(`${problems.length} problem(s): nothing is published.`); process.exit(1); }
  console.log(`The source package and the five programs' bundles carry nothing a release must not, and each bundle is the code inside its program.`);
}
