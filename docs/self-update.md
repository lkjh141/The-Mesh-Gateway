# Self-update of the Mesh Gateway (plan 8.2): what is built, and what is still switched off

**Status: built and tested, switched off.** `src/update/keys.js` holds no public key, so every update check refuses with `KEYS_NOT_SET` and nothing is
downloaded or installed. `bin/mesh-gateway.js` does not start the update loop. Both change in one pull request, once the owner has made the keys.

## What is built

| Safeguard | Where | Test |
| --- | --- | --- |
| 1. Signed manifest: Ed25519 signature over the bytes of `latest.json`, two built-in public keys (current and next); the file's SHA-256 against the signed manifest; no downgrade; this platform supported | `src/update/signing.js`, `scripts/sign-manifest.mjs` | `update 1`, `update 2`, `update 2b`, `update 3`, the signing script test |
| 2. Only at a safe moment: no SOS open, nothing queued, nothing received for 10 minutes, optional quiet hours, a Windows wait; retry every 15 minutes; the queue is written to disk before the switch | `src/update/safeMoment.js`, `src/update/queueStore.js`, `gateway.snapshot()`, `gateway.restore()` | `update 6`, `update 8`, M2 "survive a restart" |
| 3. Self-test before switching: `mesh-gateway --self-test [config.json]` (configuration, radio link, Bridge address, startup time) | `src/update/selfTest.js`, `bin/mesh-gateway.js` | `self-test`, `update 4` |
| 4. Atomic switch, then 2 minutes to prove health (radio link, Bridge connection, memory within +20 %), else rollback; a failed version is never tried again | `src/update/updater.js` | `update 5`, `update 5b`, `update 7` |
| 5. Visible: every step goes through the `report` callback (log and the Crew Control Bridge) | `src/update/updater.js` | every update test reads the reported steps |

`autoUpdate` in the config is `off`, `notify` or `install` (default `install`, the owner's decision); `quietHours` is a window such as `"04:00-06:00"`.
Neither does anything while the key list is empty.

## What is not built yet

- The loop that calls `check()` every 15 minutes and `confirm()` after a restart, the real `fetchBuffer` (HTTPS to the release storage), the health
  probes that feed `healthWithinBudget()`, and the report to the Crew Control Bridge. They are wired in the same pull request that embeds the public keys.
- The Windows wait for the "passed on Windows 10" record (plan 7.8): `windowsWait` is a parameter of the safe-moment rule and nothing sets it yet.
- The restart itself (`restart` is passed in). On Windows a running program can be renamed but not overwritten; the switch is two renames, as in the plan.

## The owner's steps (plan 8.2.1)

1. On your own computer, in Git Bash: `mkdir ~/mesh-key && cd ~/mesh-key`.
2. `openssl genpkey -algorithm ed25519 -out current.pem` and `openssl genpkey -algorithm ed25519 -out next.pem`.
3. `openssl pkey -in current.pem -pubout -out current.pub.pem` and `openssl pkey -in next.pem -pubout -out next.pub.pem`.
4. Back up both private keys in your password manager.
5. GitHub, this repository, Settings, Environments, `release`, add the environment secret `UPDATE_SIGNING_KEY` with the whole content of `current.pem`.
   Do not store `next.pem` in GitHub.
6. Send the two **public** files. They are not secret.
7. `cd ~ && rm -rf ~/mesh-key`.

Until the secret exists the release job publishes `latest.json` without a signature (`scripts/sign-manifest.mjs` says so in its log), which is safe: a
gateway refuses an unsigned manifest.
