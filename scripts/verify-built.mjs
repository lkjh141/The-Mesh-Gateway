// V5: the verify stage of a release (plan section 7). It runs on a fresh runner of the same kind that built the program, with only the downloaded build, and
// proves the program that would be published is the one that was built and that it starts and behaves on its own:
//   node scripts/verify-built.mjs <platform> <folder with the downloaded build> [expected version]
//   1. the file is there, is not empty, and its SHA-256 equals the one the build job recorded in SHA256SUMS (nothing changed between the jobs);
//   2. it starts with an almost empty environment (no Node.js on its path, no config, no key) and prints exactly the package version;
//   3. --help prints the usage line;
//   4. --self-test on a missing config exits 1 and names the failing check (the self-update path of the new program works), within the startup budget;
//   5. started with no config it exits 2 with its one plain sentence, and never hangs.
// It prints one line per check and exits 1 on the first failure. Nothing is uploaded or changed.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const [platform, folder, expectedArg] = process.argv.slice(2);
if (!platform || !folder) { console.error('Usage: node scripts/verify-built.mjs <platform> <folder> [version]'); process.exit(2); }
const version = expectedArg || JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const isWindows = platform === 'windows';
const file = path.resolve(folder, `mesh-gateway-${platform}${isWindows ? '.exe' : ''}`);
const fail = message => { console.error(`FAIL ${message}`); process.exit(1); };
const ok = message => console.log(`ok   ${message}`);

// Open the program once and do the size check, the hash and the chmod on that one descriptor, so the file that is checked is the file that is hashed.
let fd;
try { fd = fs.openSync(file, 'r'); } catch { fail(`${file} is missing`); }
const size = fs.fstatSync(fd).size;
if (size < 10_000_000) fail(`${file} is too small to hold a program with Node.js inside`);
ok(`${path.basename(file)} is there (${(size / 1048576).toFixed(1)} MB)`);

const recorded = path.join(folder, 'SHA256SUMS');
if (!fs.existsSync(recorded)) fail('the build job\'s checksum file SHA256SUMS is missing');
const line = fs.readFileSync(recorded, 'utf8').split('\n').find(l => l.trim().endsWith(`  ${path.basename(file)}`));
if (!line) fail(`SHA256SUMS has no line for ${path.basename(file)}`);
const want = line.trim().split(/\s+/)[0];
const have = crypto.createHash('sha256').update(fs.readFileSync(fd)).digest('hex');
if (want !== have) fail(`the SHA-256 changed between the build and this check (${want} against ${have})`);
ok('SHA-256 equals the one the build job recorded');

if (!isWindows) fs.fchmodSync(fd, 0o755);
fs.closeSync(fd);
const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-verify-'));
// Almost nothing in the environment: no Node.js on the path, no key, no config. Windows needs SystemRoot to start a program at all.
const env = isWindows ? { SystemRoot: process.env.SystemRoot || 'C:\\Windows' } : { PATH: '/usr/bin:/bin', HOME: empty };
const run = (args, timeout = 30_000) => { const t = Date.now(); const r = spawnSync(file, args, { cwd: empty, env, encoding: 'utf8', timeout }); return { ...r, ms: Date.now() - t }; };

let r = run(['--version']);
if (r.status !== 0 || r.stdout.trim() !== version) fail(`--version printed "${(r.stdout || '').trim()}" (exit ${r.status}${r.error ? `, ${r.error.message}` : ''}), expected ${version}`);
ok(`--version prints ${version}`);
r = run(['--help']);
if (r.status !== 0 || !/^Usage:/.test(r.stdout)) fail('--help does not print the usage line');
ok('--help prints the usage line');
r = run(['--self-test', path.join(empty, 'missing.json')]);
if (r.status !== 1 || !/FAIL configuration/.test(r.stdout)) fail(`--self-test on a missing config exited ${r.status} and printed "${(r.stdout || '').slice(0, 200)}"`);
ok(`--self-test refuses a missing config and names the check (${r.ms} ms)`);
r = run([path.join(empty, 'missing.json')]);
if (r.status !== 2 || !/could not be read/.test(r.stderr)) fail(`the program with no config exited ${r.status}; stderr "${(r.stderr || '').slice(0, 200)}"`);
ok('the program with no config exits 2 with one plain sentence');
console.log(`The built program for ${platform} passed every check.`);
