#!/usr/bin/env node
// A release waits for the commit's own checks. A release starts on a tag or by hand and does not wait for CI and the security scans of that commit,
// so without this a release could be published from a commit whose tests or scans failed or never ran. The release's checks-passed job runs this: it
// reads, through the GitHub API with the job's read-only token, the runs of each required workflow for this exact commit, waits while the newest of
// them is still running, and refuses (exit 1) unless the newest run of every one of them finished with success. A commit with no run of a required
// workflow is refused too, once the wait is over. Pull-request runs do not count: they tested a merge, not this commit.
//
//   wait-for-checks.mjs --sha <commit> --workflows .github/workflows/ci.yml,.github/workflows/security.yml,... [--minutes 75] [--every 30]
//
// It reads GITHUB_TOKEN, GITHUB_REPOSITORY and GITHUB_API_URL from the environment, writes nothing anywhere, and needs `actions: read`.
// A copy of packages/bridge-core/waitForChecks.mjs in the StageRage repository (the canonical file); change both together. test/waitForChecks.test.js
// checks this copy. It has no dependencies, so it runs before any `npm ci`.
import { pathToFileURL } from 'node:url';

// -> { state: 'success' | 'waiting' | 'failed', lines: [...] } for one look at the runs of this commit.
// runs: the API's workflow_runs for head_sha; workflows: the required workflow files.
export function judge(runs, workflows, sha) {
  const lines = [];
  let waiting = false;
  let failed = false;
  for (const file of workflows) {
    const mine = runs
      // A pull request's run tested a merge of its branch, not this commit, so only the runs of this commit itself count.
      .filter(run => run.head_sha === sha && String(run.path || '').split('@')[0] === file && !String(run.event).startsWith('pull_request'))
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id);
    const newest = mine[0];
    if (!newest) { waiting = true; lines.push(`${file}: no run for this commit yet`); continue; }
    const where = `run ${newest.id} (${newest.event}, attempt ${newest.run_attempt || 1})`;
    if (newest.status !== 'completed') { waiting = true; lines.push(`${file}: ${where} is ${newest.status}`); continue; }
    if (newest.conclusion === 'success') { lines.push(`${file}: ${where} passed`); continue; }
    failed = true;
    lines.push(`${file}: ${where} finished ${newest.conclusion}`);
  }
  return { state: failed ? 'failed' : waiting ? 'waiting' : 'success', lines };
}

export async function listRuns({ api, repository, token, sha, fetchImpl = fetch }) {
  const runs = [];
  for (let page = 1; page <= 10; page += 1) {
    const url = `${api}/repos/${repository}/actions/runs?head_sha=${encodeURIComponent(sha)}&per_page=100&page=${page}`;
    const response = await fetchImpl(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' } });
    if (!response.ok) throw new Error(`GitHub answered ${response.status} for the runs of ${sha}`);
    const body = await response.json();
    runs.push(...(body.workflow_runs || []));
    if (!body.workflow_runs || body.workflow_runs.length < 100) break;
  }
  return runs;
}

// -> true when every required workflow passed on the commit; false when one failed or the wait ran out.
export async function waitForChecks({ sha, workflows, minutes = 75, every = 30, list, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now, log = console.log }) {
  if (!/^[0-9a-f]{40}$/.test(sha || '')) throw new Error(`not a full commit id: ${JSON.stringify(sha)}`);
  if (!workflows.length || workflows.some(file => !/^\.github\/workflows\/[\w.-]+\.ya?ml$/.test(file))) throw new Error(`the required workflows must be workflow files: ${workflows.join(', ')}`);
  const deadline = now() + minutes * 60_000;
  let lastErrors = 0;
  for (;;) {
    let verdict;
    try {
      verdict = judge(await list(), workflows, sha);
      lastErrors = 0;
    } catch (error) {
      // A passing answer is never assumed: a few failed reads in a row end the wait as a refusal.
      lastErrors += 1;
      log(`could not read the runs (${error.message})`);
      if (lastErrors >= 5) { log(`::error::the checks of ${sha} could not be read; nothing is published`); return false; }
      verdict = { state: 'waiting', lines: [] };
    }
    for (const line of verdict.lines) log(line);
    if (verdict.state === 'success') { log(`Every required check passed on ${sha}.`); return true; }
    if (verdict.state === 'failed') { log(`::error::a required check did not pass on ${sha}; nothing is published`); return false; }
    if (now() + every * 1000 > deadline) { log(`::error::the required checks of ${sha} did not finish within ${minutes} minutes; nothing is published`); return false; }
    await sleep(every * 1000);
  }
}

async function main(argv) {
  const flag = name => { const at = argv.indexOf(name); return at >= 0 ? argv[at + 1] : undefined; };
  const { GITHUB_TOKEN: token, GITHUB_REPOSITORY: repository, GITHUB_API_URL: api = 'https://api.github.com' } = process.env;
  try {
    if (!token || !repository) throw new Error('GITHUB_TOKEN and GITHUB_REPOSITORY must be set');
    const sha = flag('--sha');
    const workflows = String(flag('--workflows') || '').split(',').map(item => item.trim()).filter(Boolean);
    const ok = await waitForChecks({
      sha, workflows,
      minutes: Number(flag('--minutes') || 75), every: Number(flag('--every') || 30),
      list: () => listRuns({ api, repository, token, sha }),
    });
    return ok ? 0 : 1;
  } catch (error) {
    console.log(`::error::${error.message}`);
    return 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) process.exitCode = await main(process.argv.slice(2));
