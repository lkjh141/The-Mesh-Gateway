'use strict';

// The CI tests that must pass before the self-update is switched on (plan 8.2). Keys are generated here, in a temporary folder, for each run: no key in the
// repository is real, and the built-in public key list (src/update/keys.js) stays empty until the owner sends the real public keys.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { signManifest, verifyManifest, chooseUpdate, UpdateRefused } = require('../src/update/signing');
const { createUpdater, healthWithinBudget } = require('../src/update/updater');
const { isSafeMoment, parseQuietHours } = require('../src/update/safeMoment');
const { saveQueue, takeQueue } = require('../src/update/queueStore');
const { runSelfTest } = require('../src/update/selfTest');
const { createGateway } = require('../src/gateway');
const { PUBLIC_KEYS } = require('../src/update/keys');

const pair = () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return { publicPem: publicKey.export({ type: 'spki', format: 'pem' }), privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
};
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

/** A fake release: the signed manifest and the files, served from memory. */
function release({ keys = pair(), version = '0.2.0', platform = 'linux', file = Buffer.from('NEW PROGRAM 0.2.0'), tamper = false, sign = true, wrongKey = false } = {}) {
  const manifest = Buffer.from(JSON.stringify({ version, platforms: { [platform]: { file: `mesh-gateway-${platform}`, sha256: sha(file) } } }));
  const signer = wrongKey ? pair() : keys;
  const served = { 'latest.json': manifest, [`mesh-gateway-${platform}`]: tamper ? Buffer.from('EVIL PROGRAM') : file };
  if (sign) served['latest.json.sig'] = Buffer.from(signManifest(manifest, signer.privatePem));
  return { keys, served, manifest };
}

function rig(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-update-'));
  const programPath = path.join(dir, 'mesh-gateway');
  fs.writeFileSync(programPath, 'OLD PROGRAM 0.1.0', { mode: 0o755 });
  const rel = options.release || release();
  const events = []; const calls = { restart: 0, selfTest: 0, saveQueue: 0 };
  const facts = options.facts || (() => ({ openSos: false, queued: 0, lastReceivedAt: null }));
  const updater = createUpdater({
    programPath, currentVersion: '0.1.0', platform: 'linux', publicKeys: [rel.keys.publicPem], mode: 'install',
    fetchBuffer: async name => { if (!(name in rel.served)) throw new Error(`404 ${name}`); return rel.served[name]; },
    runSelfTest: async () => { calls.selfTest += 1; return options.selfTest || { ok: true, results: [] }; },
    healthCheck: options.healthCheck || (async () => ({ ok: true })),
    restart: async () => { calls.restart += 1; },
    saveQueue: () => { calls.saveQueue += 1; },
    facts, report: e => events.push(e), now: options.now || (() => Date.now()), ops: options.ops || fs,
  });
  return { dir, programPath, updater, events, calls, rel };
}
const program = file => fs.readFileSync(file, 'utf8');

test('update 1: a tampered file is refused and nothing is installed', async () => {
  const r = rig({ release: release({ tamper: true }) });
  assert.equal(await r.updater.check(), 'refused');
  assert.equal(r.events.at(-1).code, 'HASH_MISMATCH');
  assert.equal(program(r.programPath), 'OLD PROGRAM 0.1.0');
  assert.equal(fs.existsSync(r.updater._paths.newPath), false, 'the bad file was never written next to the program');
  assert.equal(r.calls.restart, 0);
});

test('update 2: a bad, a missing or a foreign signature is refused', async () => {
  for (const [name, rel, code] of [['wrong key', release({ wrongKey: true }), 'SIGNATURE_BAD'], ['no signature', release({ sign: false }), 'SIGNATURE_MISSING']]) {
    const r = rig({ release: rel });
    assert.equal(await r.updater.check(), 'refused', name);
    assert.equal(r.events.at(-1).code, code, name);
    assert.equal(program(r.programPath), 'OLD PROGRAM 0.1.0', name);
  }
  const keys = pair(); const rel = release({ keys });
  rel.served['latest.json.sig'] = Buffer.from('AAAA' + Buffer.from(rel.served['latest.json.sig'].toString(), 'base64').toString('base64').slice(4));
  assert.throws(() => verifyManifest(rel.served['latest.json'], rel.served['latest.json.sig'], [keys.publicPem]), e => e instanceof UpdateRefused && e.code === 'SIGNATURE_BAD');
  // a manifest changed after signing no longer verifies
  const changed = Buffer.from(rel.manifest.toString().replace('0.2.0', '9.9.9'));
  assert.throws(() => verifyManifest(changed, release({ keys }).served['latest.json.sig'], [keys.publicPem]), e => e.code === 'SIGNATURE_BAD');
  // with no built-in key at all, updates are off
  assert.throws(() => verifyManifest(rel.manifest, rel.served['latest.json.sig'], []), e => e.code === 'KEYS_NOT_SET');
  assert.deepEqual([...PUBLIC_KEYS], [], 'no public key is built in yet: the self-update is switched off until the owner sends them');
});

test('update 2b: either of the two built-in keys is accepted (current and next)', () => {
  const current = pair(); const next = pair();
  const rel = release({ keys: next });
  assert.equal(verifyManifest(rel.manifest, rel.served['latest.json.sig'], [current.publicPem, next.publicPem]), true);
});

test('update 3: an older or the same version is refused (no downgrade), and a platform without a program is refused', () => {
  const keys = pair();
  for (const version of ['0.1.0', '0.0.9']) {
    const rel = release({ keys, version });
    assert.throws(() => chooseUpdate({ manifestBytes: rel.manifest, signature: rel.served['latest.json.sig'], publicKeys: [keys.publicPem], currentVersion: '0.1.0', platform: 'linux' }), e => e.code === 'NOT_NEWER');
  }
  const rel = release({ keys });
  assert.throws(() => chooseUpdate({ manifestBytes: rel.manifest, signature: rel.served['latest.json.sig'], publicKeys: [keys.publicPem], currentVersion: '0.1.0', platform: 'windows' }), e => e.code === 'UNSUPPORTED_PLATFORM');
  assert.equal(chooseUpdate({ manifestBytes: rel.manifest, signature: rel.served['latest.json.sig'], publicKeys: [keys.publicPem], currentVersion: '0.1.0', platform: 'linux' }).version, '0.2.0');
});

test('update 4: a new version that fails its self-test is not installed, is reported, and is not tried again', async () => {
  const r = rig({ selfTest: { ok: false, results: [{ name: 'bridge address', ok: false }] } });
  assert.equal(await r.updater.check(), 'dropped');
  assert.equal(program(r.programPath), 'OLD PROGRAM 0.1.0');
  assert.equal(fs.existsSync(r.updater._paths.newPath), false);
  assert.equal(r.events.at(-1).step, 'dropped');
  assert.equal(await r.updater.check(), 'current', 'the same version is not tried again');
  assert.equal(r.calls.selfTest, 1); assert.equal(r.calls.restart, 0);
});

test('update 5: a new version that fails its health check within 2 minutes is rolled back, reported, and never tried again', async () => {
  let clock = 1_000_000;
  const r = rig({ healthCheck: async () => ({ ok: false, detail: 'the radio link is down' }), now: () => clock });
  assert.equal(await r.updater.check(), 'installed');
  assert.equal(program(r.programPath), 'NEW PROGRAM 0.2.0'); assert.equal(r.calls.restart, 1); assert.equal(r.calls.saveQueue, 1, 'the queue was saved before the switch');
  // the restart: a fresh start of the new version finds a switched, unconfirmed update
  const pending = r.updater.onStart();
  assert.equal(pending.pending, true); assert.equal(pending.version, '0.2.0');
  assert.equal(await r.updater.confirm(pending), 'waiting', 'still inside the 2 minutes');
  clock += 2 * 60_000 + 1;
  assert.equal(await r.updater.confirm(pending), 'rolled-back');
  assert.equal(program(r.programPath), 'OLD PROGRAM 0.1.0');
  assert.equal(r.calls.restart, 2); assert.match(r.events.at(-1).message, /Update to 0\.2\.0 failed .* back on 0\.1\.0/);
  assert.equal(await r.updater.check(), 'current', 'a rolled-back version is never tried again automatically');
});

test('update 5b: a healthy new version is confirmed and the previous program is kept', async () => {
  const r = rig();
  assert.equal(await r.updater.check(), 'installed');
  const pending = r.updater.onStart();
  assert.equal(await r.updater.confirm(pending), 'confirmed');
  assert.equal(r.updater.onStart().pending, false);
  assert.equal(program(r.updater._paths.previousPath), 'OLD PROGRAM 0.1.0');
  assert.equal(healthWithinBudget({ radioUp: true, bridgeUp: true, rssBytes: 121, baselineRssBytes: 100 }).ok, false, 'memory over +20 % fails');
  assert.equal(healthWithinBudget({ radioUp: true, bridgeUp: true, rssBytes: 119, baselineRssBytes: 100 }).ok, true);
  assert.equal(healthWithinBudget({ radioUp: false, bridgeUp: true, rssBytes: 1, baselineRssBytes: 100 }).ok, false);
  assert.equal(healthWithinBudget({ radioUp: true, bridgeUp: false, rssBytes: 1, baselineRssBytes: 100 }).ok, false);
});

test('update 6: with an SOS open, a message waiting, or traffic in the last 10 minutes, the update waits and nothing is downloaded', async () => {
  const now = 10_000_000;
  for (const facts of [{ openSos: true, queued: 0, lastReceivedAt: null }, { openSos: false, queued: 2, lastReceivedAt: null }, { openSos: false, queued: 0, lastReceivedAt: now - 5 * 60_000 }]) {
    const r = rig({ facts: () => facts, now: () => now });
    assert.equal(await r.updater.check(), 'waiting');
    assert.equal(r.events.at(-1).step, 'waiting');
    assert.equal(program(r.programPath), 'OLD PROGRAM 0.1.0'); assert.equal(fs.existsSync(r.updater._paths.newPath), false);
  }
  assert.equal(isSafeMoment({ openSos: false, queued: 0, lastReceivedAt: now - 11 * 60_000, now }).ok, true);
  // quiet hours: outside the window it waits; inside it goes
  const window = parseQuietHours('04:00-06:00');
  const at = (h, m) => new Date(2026, 11, 4, h, m).getTime();
  assert.equal(isSafeMoment({ openSos: false, queued: 0, lastReceivedAt: null, now: at(12, 0), quietHours: window }).ok, false);
  assert.equal(isSafeMoment({ openSos: false, queued: 0, lastReceivedAt: null, now: at(5, 0), quietHours: window }).ok, true);
  assert.equal(isSafeMoment({ openSos: false, queued: 0, lastReceivedAt: null, now: at(12, 0), windowsWait: true }).ok, false);
  assert.throws(() => parseQuietHours('25:00-26:00'));
  // autoUpdate off installs nothing, notify only announces
  const off = rig(); const offUpdater = createUpdater({ ...{}, programPath: off.programPath, currentVersion: '0.1.0', platform: 'linux', publicKeys: [off.rel.keys.publicPem], mode: 'off', fetchBuffer: async () => { throw new Error('must not fetch'); }, runSelfTest() {}, healthCheck() {}, restart() {}, saveQueue() {}, facts: () => ({}), report() {} });
  assert.equal(await offUpdater.check(), 'off');
  const notify = rig(); const noteEvents = [];
  const notifier = createUpdater({ programPath: notify.programPath, currentVersion: '0.1.0', platform: 'linux', publicKeys: [notify.rel.keys.publicPem], mode: 'notify', fetchBuffer: async n => notify.rel.served[n], runSelfTest() { throw new Error('no'); }, healthCheck() {}, restart() {}, saveQueue() {}, facts: () => ({}), report: e => noteEvents.push(e) });
  assert.equal(await notifier.check(), 'available'); assert.equal(program(notify.programPath), 'OLD PROGRAM 0.1.0');
});

test('update 7: a power cut between the download and the switch leaves the old version, which starts normally', async () => {
  // The switch is two renames; the power fails at the first one. A fresh process then starts with the same folder.
  const failingOps = Object.create(fs);
  failingOps.renameSync = (from, to) => { if (String(to).endsWith('.previous')) throw Object.assign(new Error('power cut'), { code: 'EIO' }); return fs.renameSync(from, to); };
  const r = rig({ ops: failingOps });
  assert.equal(await r.updater.check(), 'failed');
  assert.equal(program(r.programPath), 'OLD PROGRAM 0.1.0');
  // and a cut BEFORE the switch even began (the file downloaded, the journal says staged): the next start cleans up and runs the old version
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-update-cut-'));
  const programPath = path.join(dir, 'mesh-gateway');
  fs.writeFileSync(programPath, 'OLD PROGRAM 0.1.0'); fs.writeFileSync(`${programPath}.new`, 'HALF A DOWNLOAD'); fs.writeFileSync(`${programPath}.update.json`, JSON.stringify({ state: 'staged', from: '0.1.0', to: '0.2.0' }));
  const events = [];
  const fresh = createUpdater({ programPath, currentVersion: '0.1.0', platform: 'linux', publicKeys: [], mode: 'install', fetchBuffer() {}, runSelfTest() {}, healthCheck() {}, restart() {}, saveQueue() {}, facts: () => ({}), report: e => events.push(e) });
  assert.deepEqual(fresh.onStart(), { pending: false });
  assert.equal(program(programPath), 'OLD PROGRAM 0.1.0'); assert.equal(fs.existsSync(`${programPath}.new`), false); assert.equal(fs.existsSync(`${programPath}.update.json`), false);
});

test('update 8: the waiting events survive the restart: saved before the switch, restored in order after it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-update-queue-'));
  const file = path.join(dir, 'waiting-events.json');
  const config = { nodes: { '!da5ad5d8': 'radio-sam' }, sosWords: ['SOS'], positionEverySeconds: 30 };
  const down = { postEvent: async () => { throw new Error('down'); } };
  const before = createGateway({ config, client: down, logger: { warn() {}, error() {} }, setTimer: () => 1 });
  const msg = (t, id) => Buffer.from(JSON.stringify({ type: 'text', from: 0xda5ad5d8, id, payload: { text: t } }));
  before.onMessage(msg('Doors', 1)); await new Promise(r => setImmediate(r)); before.onMessage(msg('SOS', 2)); before.onMessage(msg('Done', 3));
  const r = rig();
  const updater = createUpdater({ programPath: r.programPath, currentVersion: '0.1.0', platform: 'linux', publicKeys: [r.rel.keys.publicPem], mode: 'install',
    fetchBuffer: async n => r.rel.served[n], runSelfTest: async () => ({ ok: true, results: [] }), healthCheck: async () => ({ ok: true }), restart: async () => {},
    saveQueue: () => saveQueue(file, before.snapshot()), facts: () => ({ openSos: false, queued: 0, lastReceivedAt: null }), report() {} });
  assert.equal(await updater.check(), 'installed');
  const sent = [];
  const after = createGateway({ config, client: { postEvent: async e => { sent.push(e); return { status: 202, body: {} }; } }, logger: { warn() {}, error() {} } });
  after.restore(takeQueue(file));
  await new Promise(r2 => setImmediate(r2)); await new Promise(r2 => setImmediate(r2)); await new Promise(r2 => setImmediate(r2));
  assert.deepEqual(sent.map(e => e.kind), ['sos', 'text', 'text'], 'nothing was lost, and the SOS is first');
  assert.deepEqual(takeQueue(file), [], 'a damaged or missing file gives no events, and a restored one is not restored twice');
});

test('self-test: every check must pass, and a failure names the check', async () => {
  const config = { mqtt: { url: 'mqtt://127.0.0.1:1883' }, bridge: { host: '192.168.1.20', port: 57521 } };
  const ok = await runSelfTest({ loadConfig: () => config, probeBroker: async () => {}, probeBridge: async () => {}, startedAt: 1000, now: () => 1500 });
  assert.equal(ok.ok, true);
  const noBridge = await runSelfTest({ loadConfig: () => config, probeBroker: async () => {}, probeBridge: async () => { throw new Error('ECONNREFUSED'); }, startedAt: 1000, now: () => 1500 });
  assert.equal(noBridge.ok, false); assert.equal(noBridge.results.find(x => !x.ok).name, 'bridge address');
  const slow = await runSelfTest({ loadConfig: () => config, probeBroker: async () => {}, probeBridge: async () => {}, startedAt: 1000, now: () => 9000 });
  assert.equal(slow.ok, false); assert.equal(slow.results.find(x => !x.ok).name, 'startup time');
  const noConfig = await runSelfTest({ loadConfig: () => { throw new Error('unreadable'); }, probeBroker: async () => { throw new Error('unused'); }, probeBridge: async () => {}, startedAt: 1, now: () => 2 });
  assert.equal(noConfig.ok, false); assert.equal(noConfig.results[0].name, 'configuration');
});

test('the release signing script signs only when UPDATE_SIGNING_KEY exists, and what it signs verifies', () => {
  const { execFileSync } = require('node:child_process');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-sign-'));
  const script = path.join(__dirname, '..', 'scripts', 'sign-manifest.mjs');
  const keys = pair();
  fs.writeFileSync(path.join(dir, 'latest.json'), JSON.stringify({ version: '0.2.0', platforms: {} }));
  const none = execFileSync(process.execPath, [script, path.join(dir, 'latest.json')], { env: { PATH: process.env.PATH }, encoding: 'utf8' });
  assert.match(none, /not signed/); assert.equal(fs.existsSync(path.join(dir, 'latest.json.sig')), false);
  execFileSync(process.execPath, [script, path.join(dir, 'latest.json')], { env: { PATH: process.env.PATH, UPDATE_SIGNING_KEY: keys.privatePem }, encoding: 'utf8' });
  assert.equal(verifyManifest(fs.readFileSync(path.join(dir, 'latest.json')), fs.readFileSync(path.join(dir, 'latest.json.sig')), [keys.publicPem]), true);
  assert.throws(() => execFileSync(process.execPath, [script, path.join(dir, 'latest.json')], { env: { PATH: process.env.PATH, UPDATE_SIGNING_KEY: 'not a key' }, stdio: 'pipe' }), /./, 'a key that cannot be read stops the release instead of publishing unsigned');
});
