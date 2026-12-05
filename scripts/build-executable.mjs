// Builds the gateway as ONE executable file for the computer it runs on, with Node.js inside: nothing else to install.
// Node's own single-executable feature (https://nodejs.org/api/single-executable-applications.html): the program and its one dependency are bundled into
// one script (esbuild), turned into a blob, and injected into a copy of this Node binary (postject). On macOS the copy is signed again (ad hoc, or with the
// signing identity in MAC_SIGN_IDENTITY). Output: dist/mesh-gateway-<platform>[.exe] (and the bundle it runs, in dist-bundle/), and a smoke test that it starts and prints its version.
//   node scripts/build-executable.mjs <platform>      platform: windows | macos | macos-intel | linux | linux-arm64
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';

const PLATFORMS = { windows: ['win32', 'x64'], macos: ['darwin', 'arm64'], 'macos-intel': ['darwin', 'x64'], linux: ['linux', 'x64'], 'linux-arm64': ['linux', 'arm64'] };
const platform = process.argv[2];
if (!PLATFORMS[platform]) { console.error(`Name the platform: ${Object.keys(PLATFORMS).join(', ')}`); process.exit(2); }
const [os, arch] = PLATFORMS[platform];
if (process.platform !== os || process.arch !== arch) { console.error(`This builds ${platform} only on ${os}/${arch}; this computer is ${process.platform}/${process.arch}.`); process.exit(2); }

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const dist = path.join(root, 'dist');
fs.rmSync(dist, { recursive: true, force: true }); fs.mkdirSync(dist);
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const binSource = fs.readFileSync(path.join(root, 'bin', 'mesh-gateway.js'), 'utf8');
if (!binSource.includes(`const VERSION = '${version}';`)) { console.error(`bin/mesh-gateway.js says another version than package.json (${version}). Change both together.`); process.exit(1); }

// 1. one script with the dependency inside
await build({ entryPoints: [path.join(root, 'bin', 'mesh-gateway.js')], bundle: true, platform: 'node', target: 'node22', format: 'cjs', outfile: path.join(dist, 'bundle.cjs'), legalComments: 'eof', logLevel: 'warning' });
// 2. the blob
fs.writeFileSync(path.join(dist, 'sea-config.json'), JSON.stringify({ main: path.join(dist, 'bundle.cjs'), output: path.join(dist, 'sea.blob'), disableExperimentalSEAWarning: true, useCodeCache: false }));
execFileSync(process.execPath, ['--experimental-sea-config', path.join(dist, 'sea-config.json')], { stdio: 'inherit' });
// 3. a copy of this Node with the blob inside
const out = path.join(dist, `mesh-gateway-${platform}${os === 'win32' ? '.exe' : ''}`);
fs.copyFileSync(process.execPath, out);
if (os === 'darwin') execFileSync('codesign', ['--remove-signature', out], { stdio: 'inherit' });
const postject = path.join(root, 'node_modules', 'postject', 'dist', 'cli.js');
execFileSync(process.execPath, [postject, out, 'NODE_SEA_BLOB', path.join(dist, 'sea.blob'), '--sentinel-fuse', 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2', ...(os === 'darwin' ? ['--macho-segment-name', 'NODE_SEA'] : [])], { stdio: 'inherit' });
if (os === 'darwin') execFileSync('codesign', ['--sign', process.env.MAC_SIGN_IDENTITY || '-', '--force', ...(process.env.MAC_SIGN_IDENTITY ? ['--options', 'runtime', '--timestamp'] : []), out], { stdio: 'inherit' });
if (os !== 'win32') fs.chmodSync(out, 0o755);
// 4. it starts, and it is this version
const said = execFileSync(out, ['--version'], { encoding: 'utf8' }).trim();
if (said !== version) { console.error(`The built program says ${said}, not ${version}.`); process.exit(1); }
// The bundle is kept OUTSIDE dist/ (dist-bundle/bundle.cjs, its own artifact, never published): the release's verify-content job checks that it is the code
// inside the program and scans it, so what ships is what was scanned.
const kept = path.join(root, 'dist-bundle');
fs.rmSync(kept, { recursive: true, force: true }); fs.mkdirSync(kept);
fs.renameSync(path.join(dist, 'bundle.cjs'), path.join(kept, 'bundle.cjs'));
for (const f of ['sea.blob', 'sea-config.json']) fs.rmSync(path.join(dist, f), { force: true });
console.log(`Built ${path.basename(out)} (${(fs.statSync(out).size / 1048576).toFixed(1)} MB), version ${said}.`);
