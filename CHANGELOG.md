# Changelog

## Unreleased

- An SOS call is never pushed out of the waiting queue by a newer text: the queue makes room from positions, then texts, and drops an SOS only for a newer SOS when the whole queue is SOS calls. (Before, a text arriving at a full queue with no positions in it removed the oldest waiting item, which could be an SOS.)
- `mesh-gateway --self-test [config.json]` checks the configuration, the radio link, the Bridge address and the start-up time, and exits 1 on the first failure.
- The self-update safeguards are built and tested but switched off (`docs/self-update.md`).
- Release retention (plan 8.3): after a release is published and read back, `scripts/prune.mjs` keeps the new version and the newest earlier one that is not withdrawn, and deletes older `releases/mesh-gateway/<x.y.z>/` folders. It is a dry run until the repository variable `MESH_RETENTION` is `on`, and it never touches the root pointer files or the per-platform latest files.
- The release verifies each built program on a fresh runner before anything is published, reads every published file back, and signs `latest.json` when the signing key exists.
- Before anything is published, the release checks what it carries (the source package as packed, and the bundled script inside each program, proved to be the code the program runs) for `.env` files, source maps, keys, test and sample folders and private keys, and runs gitleaks over them after a canary it must catch; and it waits until CI and the security scans passed on the exact commit being released.

## 0.1.0

- First version, as one program for Windows, macOS (Apple Silicon and Intel) and Linux (x86-64 and ARM64), with Node.js inside:
  - the radio's SOS calls, texts and positions go to the Crew Control Bridge's `/v1/device-events`;
  - repeated messages are sent once, positions are paced, SOS calls go first;
  - TLS trusts only the Bridge's own certificate authority, and the key is read from the environment only.
