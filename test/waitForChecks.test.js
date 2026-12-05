'use strict';
// scripts/wait-for-checks.mjs (the release's checks-passed job): publish only when the newest run of every required workflow passed on this exact commit.
const test = require('node:test');
const assert = require('node:assert/strict');
const load = () => import('../scripts/wait-for-checks.mjs');
const SHA = 'a'.repeat(40);
const WF = ['.github/workflows/ci.yml', '.github/workflows/security.yml'];
const run = (path, extra = {}) => ({ id: 1, head_sha: SHA, path: `${path}@refs/heads/main`, event: 'push', status: 'completed', conclusion: 'success', created_at: '2026-12-05T10:00:00Z', ...extra });

test('success, waiting and failed, and the newest run decides', async () => {
  const { judge } = await load();
  assert.equal(judge([run(WF[0]), run(WF[1])], WF, SHA).state, 'success');
  assert.equal(judge([run(WF[0])], WF, SHA).state, 'waiting', 'no run of security.yml yet');
  assert.equal(judge([run(WF[0]), run(WF[1], { status: 'in_progress', conclusion: null })], WF, SHA).state, 'waiting');
  assert.equal(judge([run(WF[0]), run(WF[1], { conclusion: 'failure' })], WF, SHA).state, 'failed');
  assert.equal(judge([run(WF[0]), run(WF[1], { conclusion: 'cancelled' })], WF, SHA).state, 'failed', 'a cancelled run is not a pass');
  assert.equal(judge([run(WF[0]), run(WF[1], { conclusion: 'failure' }), run(WF[1], { id: 2, created_at: '2026-12-05T11:00:00Z' })], WF, SHA).state, 'success', 'a re-run that passed counts');
  assert.equal(judge([run(WF[0]), run(WF[1]), run(WF[1], { id: 2, conclusion: 'failure', created_at: '2026-12-05T11:00:00Z' })], WF, SHA).state, 'failed', 'a newer failed run counts');
});

test('runs of a pull request or of another commit do not count', async () => {
  const { judge } = await load();
  assert.equal(judge([run(WF[0]), run(WF[1], { event: 'pull_request' })], WF, SHA).state, 'waiting');
  assert.equal(judge([run(WF[0]), run(WF[1], { head_sha: 'b'.repeat(40) })], WF, SHA).state, 'waiting');
});

test('the wait polls until the deadline, and refuses on a failure, on the deadline and on repeated read errors', async () => {
  const { waitForChecks } = await load();
  let clock = 0; const sleep = async ms => { clock += ms; }; const now = () => clock; const log = () => {};
  let calls = 0;
  const later = await waitForChecks({ sha: SHA, workflows: WF, minutes: 10, every: 30, sleep, now, log, list: async () => (++calls < 3 ? [run(WF[0])] : [run(WF[0]), run(WF[1])]) });
  assert.equal(later, true); assert.equal(calls, 3);
  assert.equal(await waitForChecks({ sha: SHA, workflows: WF, minutes: 10, every: 30, sleep, now, log, list: async () => [run(WF[0]), run(WF[1], { conclusion: 'failure' })] }), false);
  clock = 0;
  assert.equal(await waitForChecks({ sha: SHA, workflows: WF, minutes: 2, every: 30, sleep, now, log, list: async () => [run(WF[0])] }), false);
  assert.equal(await waitForChecks({ sha: SHA, workflows: WF, minutes: 60, every: 30, sleep, now, log, list: async () => { throw new Error('503'); } }), false);
  await assert.rejects(waitForChecks({ sha: 'abc', workflows: WF, list: async () => [] }), /not a full commit id/);
  await assert.rejects(waitForChecks({ sha: SHA, workflows: ['ci.yml'], list: async () => [] }), /must be workflow files/);
});

test('listRuns sends the token and pages', async () => {
  const { listRuns } = await load();
  const seen = [];
  const pages = [Array.from({ length: 100 }, (_, i) => run(WF[0], { id: i })), [run(WF[1])]];
  const runs = await listRuns({ api: 'https://api.example', repository: 'o/r', token: 't', sha: SHA, fetchImpl: async (url, options) => { seen.push([url, options.headers.Authorization]); return { ok: true, json: async () => ({ workflow_runs: pages[seen.length - 1] }) }; } });
  assert.equal(runs.length, 101);
  assert.deepEqual(seen.map(([, auth]) => auth), ['Bearer t', 'Bearer t']);
  assert.match(seen[1][0], /head_sha=a{40}&per_page=100&page=2$/);
  await assert.rejects(listRuns({ api: 'x', repository: 'o/r', token: 't', sha: SHA, fetchImpl: async () => ({ ok: false, status: 403 }) }), /403/);
});
