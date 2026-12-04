'use strict';

// The self-update, with the five safeguards of plan 8.2. Every outside effect (the network, the clock, the file system, the restart, the self-test, the
// health check) is passed in, so each safeguard is tested without a network and without restarting anything.
//
// One update, in order:
//   check     fetch latest.json and its signature; refuse unless signed by a built-in key, newer, and for this platform
//   wait      install only at a safe moment (no SOS open, nothing queued, quiet for 10 minutes); otherwise try again in 15 minutes
//   download  the file must match the signed SHA-256; it is written NEXT TO the running program as <program>.new, never over it
//   self-test the new program runs once in --self-test mode; if it fails the update is dropped, reported, and never retried
//   switch    the waiting events are saved to disk, then two renames: running -> <program>.previous, new -> running; then the program restarts
//   confirm   within 2 minutes after the restart the radio link and the Bridge must be up and memory within +20 %; else it switches back and restarts
//
// A journal file (<program>.update.json) records where an update stopped, so a power cut at any point leaves a program that starts normally:
//   state "staged"   the file is downloaded but not switched: the next start deletes it and runs the old version
//   state "switched" the new version runs but is not confirmed: the next start keeps checking, and rolls back at the deadline

const fs = require('node:fs');
const path = require('node:path');
const { UpdateRefused, chooseUpdate, verifyFileHash } = require('./signing');
const { isSafeMoment } = require('./safeMoment');

const CONFIRM_WITHIN_MS = 2 * 60_000;
const MEMORY_BUDGET = 1.2;
const MODES = ['off', 'notify', 'install'];

function createUpdater(options) {
  const {
    programPath, currentVersion, platform, publicKeys, mode = 'install', quietHours = null, windowsWait = false,
    fetchBuffer, runSelfTest, healthCheck, restart, saveQueue, facts, report = () => {}, now = Date.now, ops = fs,
  } = options;
  if (!MODES.includes(mode)) throw new Error(`autoUpdate is one of ${MODES.join(', ')}.`);
  const journalFile = `${programPath}.update.json`;
  const newPath = `${programPath}.new`;
  const previousPath = `${programPath}.previous`;
  const badFile = `${programPath}.bad-versions.json`;

  const readJson = (file, fallback) => { try { return JSON.parse(ops.readFileSync(file, 'utf8')); } catch { return fallback; } };
  const writeJson = (file, value) => {
    const tmp = `${file}.tmp`; const fd = ops.openSync(tmp, 'w', 0o600);
    try { ops.writeSync(fd, JSON.stringify(value)); ops.fsyncSync(fd); } finally { ops.closeSync(fd); }
    ops.renameSync(tmp, file);
  };
  const remove = file => { try { ops.unlinkSync(file); } catch { /* not there */ } };
  const badVersions = () => { const v = readJson(badFile, []); return Array.isArray(v) ? v.filter(x => typeof x === 'string') : []; };
  const markBad = version => { const list = badVersions(); if (!list.includes(version)) { list.push(version); writeJson(badFile, list); } };

  /** One pass of the update loop. Returns a short status; every step is reported. */
  async function check() {
    if (mode === 'off') return 'off';
    let chosen;
    try {
      const manifestBytes = await fetchBuffer('latest.json');
      let signature = null;
      try { signature = await fetchBuffer('latest.json.sig'); } catch { signature = null; }
      chosen = chooseUpdate({ manifestBytes, signature, publicKeys, currentVersion, platform, badVersions: badVersions() });
    } catch (error) {
      if (error instanceof UpdateRefused) {
        if (error.code === 'NOT_NEWER' || error.code === 'KNOWN_BAD' || error.code === 'KEYS_NOT_SET') return 'current';
        report({ step: 'refused', code: error.code, message: error.message }); return 'refused';
      }
      report({ step: 'unreachable', message: String(error && error.message || error) }); return 'unreachable';
    }
    report({ step: 'available', version: chosen.version });
    if (mode === 'notify') return 'available';
    const facts1 = facts();
    const safe = isSafeMoment({ ...facts1, now: now(), quietHours, windowsWait });
    if (!safe.ok) { report({ step: 'waiting', version: chosen.version, reason: safe.reason }); return 'waiting'; }

    report({ step: 'downloading', version: chosen.version });
    let bytes;
    try { bytes = Buffer.from(await fetchBuffer(chosen.file)); verifyFileHash(bytes, chosen.sha256); } catch (error) {
      report({ step: 'refused', code: error.code || 'DOWNLOAD', message: String(error.message || error) }); return 'refused';
    }
    ops.writeFileSync(newPath, bytes, { mode: 0o755, flag: 'w' });
    writeJson(journalFile, { state: 'staged', from: currentVersion, to: chosen.version });

    const test = await runSelfTest(newPath);
    if (!test.ok) {
      remove(newPath); remove(journalFile); markBad(chosen.version);
      report({ step: 'dropped', version: chosen.version, message: 'The new version failed its self-test and was not installed.', detail: test.results });
      return 'dropped';
    }

    // From here the switch is two renames; the waiting events are on disk first, so the restart loses none.
    saveQueue();
    report({ step: 'installing', version: chosen.version });
    try {
      ops.renameSync(programPath, previousPath);
      try { ops.renameSync(newPath, programPath); } catch (error) { ops.renameSync(previousPath, programPath); throw error; }
    } catch (error) {
      remove(newPath); remove(journalFile);
      report({ step: 'failed', version: chosen.version, message: `The switch failed (${error.message}); the old version is untouched.` }); return 'failed';
    }
    writeJson(journalFile, { state: 'switched', from: currentVersion, to: chosen.version, at: now() });
    await restart();
    return 'installed';
  }

  /** Called once at every start. Cleans up after a power cut, and tells the caller whether a new version still has to be confirmed. */
  function onStart() {
    const journal = readJson(journalFile, null);
    if (!journal) return { pending: false };
    if (journal.state === 'staged') { remove(newPath); remove(journalFile); report({ step: 'cleaned', message: 'An unfinished update was removed; the running version is unchanged.' }); return { pending: false }; }
    if (journal.state === 'switched') return { pending: true, version: journal.to, from: journal.from, deadline: journal.at + CONFIRM_WITHIN_MS };
    remove(journalFile); return { pending: false };
  }

  /** Called after the restart of a switched version, until it confirms or the deadline passes. */
  async function confirm(pending) {
    let health = { ok: false };
    try { health = await healthCheck(); } catch (error) { health = { ok: false, detail: String(error && error.message || error) }; }
    if (health.ok) { remove(journalFile); report({ step: 'done', version: pending.version }); return 'confirmed'; }
    if (now() < pending.deadline) return 'waiting';
    return rollback(pending, health.detail || 'the radio link or the Bridge connection was not up, or memory was over the budget');
  }

  async function rollback(pending, why) {
    const failed = `${programPath}.failed`;
    try {
      remove(failed);
      ops.renameSync(programPath, failed);
      ops.renameSync(previousPath, programPath);
    } catch (error) { report({ step: 'rollback-failed', version: pending.version, message: `Could not switch back: ${error.message}` }); return 'rollback-failed'; }
    markBad(pending.version); remove(journalFile);
    report({ step: 'rolled-back', version: pending.version, from: pending.from, message: `Update to ${pending.version} failed (${why}); back on ${pending.from}.` });
    await restart();
    return 'rolled-back';
  }

  return { check, onStart, confirm, _paths: { newPath, previousPath, journalFile, badFile } };
}

/** The health rule of safeguard 4: radio link up, Bridge connected, memory within +20 % of the version before. */
function healthWithinBudget({ radioUp, bridgeUp, rssBytes, baselineRssBytes }) {
  if (!radioUp) return { ok: false, detail: 'the radio link is down' };
  if (!bridgeUp) return { ok: false, detail: 'the Bridge connection is down' };
  if (baselineRssBytes > 0 && rssBytes > baselineRssBytes * MEMORY_BUDGET) return { ok: false, detail: 'memory is over the +20 % budget' };
  return { ok: true };
}

module.exports = { createUpdater, healthWithinBudget, CONFIRM_WITHIN_MS, MODES };
