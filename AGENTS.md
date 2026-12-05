# Instructions for LLM agents

This repository is the Mesh Gateway: one program that takes SOS calls, texts and positions from a mesh radio network and sends them to the StageRage
Crew Control Bridge. SOS calls are the reason it exists, so a change here must never make one slower, rarer or easier to lose. Read `README.md`
and `SECURITY.md` first. This file is short on purpose: it holds the rules that apply to every change. The owner's longer rules live in the StageRage
repository's `AGENTS.md`; where the two differ, this file wins here.

## Hard rules

1. **Work only on the branch you were given.** Never commit or push to `main`. A tag `v*.*.*` publishes a release; never push one.
2. **Never write a secret value anywhere**: not in code, tests, logs, commit messages, pull request text or comments. Name a secret by its variable name
   only (`MESH_GATEWAY_API_KEY`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `CF_ACCOUNT_ID`, `MAC_SIGN_IDENTITY`, `UPDATE_SIGNING_KEY`). Keys in tests are
   generated at run time in a temporary folder. The storage and signing secrets exist only in the `release` environment and are read only by the
   `publish` job, which names it.
3. **Do not weaken a control.** Do not remove or relax: the `Verified` and `Security verified` checks and the jobs they need, the pinned action SHAs
   (every `uses:` is a full 40-character SHA with a version comment), gitleaks, CodeQL, zizmor, actionlint, dependency review, the SOS tests (`test/fuzz.test.js`,
   `test/sosDelivery.test.js`) and the coverage floor in `scripts/coverage-floor.mjs` (it only goes up), the verify stage (`verify-built`), the content check (`verify-content`: the source
   package and the bundle inside each program, then gitleaks after a canary), the wait for the commit's CI and security scans (`checks-passed`), the post-publish
   check, or the update safeguards (`src/update/`, tested by `test/update.test.js`). A required check name must not change.
4. **An SOS is never dropped for something less important.** The queue makes room from positions first, then texts, and drops an SOS only for a newer SOS
   when the whole queue is SOS calls. A change to that order needs a test that proves it.
5. **The self-update is switched off until the owner's public keys are built in** (`src/update/keys.js` is empty on purpose). Do not wire the update loop
   into `bin/mesh-gateway.js`, and never put a private key anywhere. The owner makes the keys offline (`docs/self-update.md`).
6. **Do not skip or disable a test to get green.** A failing test means the change is wrong or the test is out of date.
7. **Every workflow job has `timeout-minutes` and the narrowest `permissions`.** Checkout uses `persist-credentials: false` unless a later step needs the
   token, and a comment says why.
8. **No scanner, fuzzer or load test runs against any host that is not this process or this runner's loopback address.** The soak and the fuzz touch no network.
9. **A release is signed, or is published unsigned only through the repository variable `ALLOW_UNSIGNED_RELEASE`.** Nothing reaches the release storage
   unless every platform passed `verify-built`, and nothing in the release storage is ever deleted by the publish script. Old versions are removed only by the separate retention step (`scripts/prune.mjs`, run after the publish step, a dry run unless the repository variable `MESH_RETENTION` is `on`); it keeps the new version and the newest earlier one that is not withdrawn, and deletes only single objects under `releases/mesh-gateway/<x.y.z>/`.
10. **Name no AI model anywhere in repository content.**
11. **A change to the build or the release, or to their tests, adds release verification for what it changed.** Whatever it builds or ships (a new file in
    the package or the program, a new platform, a new dependency inside the bundle, a new step in a release job), the same pull request adds the check that
    proves it on the built program (`scripts/verify-built.mjs`, `scripts/verify-content.mjs`) and its rule in `test/workflowGates.test.js` with a mutation that
    breaks it. Run each new check against a deliberately broken build and say what it caught. A check is never removed or weakened to get green.

## Merge process (owner decision, 2026-12-04)

Applies to every pull request. `main` allows no admin bypass.

1. **Local checks first**, on the branch, with the real output: `actionlint` and `shellcheck` (the versions `security.yml` pins), `zizmor`, a YAML parse of
   every workflow, and the repository's own tests (`npm ci --ignore-scripts && npm run check && npm test && npm run test:coverage`). If one fails, no pull
   request is opened.
2. **Open the pull request** with every section filled in. Then cancel the runs that your own push started, and only those, and only while they are
   `queued` or `in_progress`. Report the link, the head SHA, the local results and the cancelled run IDs.
3. **Wait.** The owner says "run the required jobs"; only the required checks of that pull request are re-run.
4. **The owner approves and merges** with a merge commit and the tested head SHA. If the head changed, stop and report.
5. **After the merge** nothing is released: a release needs a tag, and only the owner pushes one. A release run is never cancelled by an agent, least of all
   in its upload step.
6. **Never:** an admin bypass, a branch-protection change, a direct push to `main`, a force push, a disabled test, or a run on `main` cancelled by an agent.

## Commands

```sh
npm ci --ignore-scripts        # install the locked dependencies
npm run check                  # syntax check of every source file
npm test                       # every suite (about 40 tests, a few seconds)
npm run test:sos               # parser fuzzing (M1) and SOS delivery (M2)
npm run test:update            # the self-update safeguards
npm run test:coverage          # the coverage floor on the SOS path (M4)
npm run soak                   # the 30-minute soak (M3); SOAK_SECONDS=30 for a short local run
node scripts/build-executable.mjs linux && node scripts/verify-built.mjs linux dist   # build and verify one program (needs the SHA256SUMS the release job writes)
```
