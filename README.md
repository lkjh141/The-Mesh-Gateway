# The Mesh Gateway

**SOS calls, messages and positions from a mesh radio network, on the StageRage Crew Control Bridge.**

Crew who carry a mesh radio (a small LoRa node, no phone network needed) can press SOS, send a short text or share where they are. The Mesh Gateway runs on a
computer at the venue, next to the radio's MQTT broker, and hands each of those to the [StageRage](https://stagerage.online) Crew Control Bridge on the same network:

| On the radio | On the Crew Control Bridge |
| --- | --- |
| A text that starts with `SOS`, `HELP` or `MAYDAY` | A critical alert to everyone, that needs an answer |
| Any other text | A message to everyone |
| A position | The person's place on the map, only while that person shares their position |

Nothing goes to the internet. The gateway talks to the broker on the computer and to the Bridge on the venue network, and to nothing else.

## What you need

- A computer at the venue: Windows 10 or later (64-bit), macOS (Apple Silicon or Intel), or Linux (x86-64 or ARM64). Nothing else to install: the program
  has Node.js inside.
- **A mesh node with MQTT JSON output on**, publishing to a broker the computer can reach (for example Mosquitto on the same computer, `mqtt://127.0.0.1:1883`).
- **The StageRage Crew Control Bridge** with a session open, on the same network.

## Set it up

1. **Download** the program for your computer. It is one file:

   | Computer | Download |
   | --- | --- |
   | Windows 10 or later, 64-bit | <https://stagerage.online/api/downloads/mesh-gateway-windows> |
   | macOS, Apple Silicon (M1 and later) | <https://stagerage.online/api/downloads/mesh-gateway-macos> |
   | macOS, Intel | <https://stagerage.online/api/downloads/mesh-gateway-macos-intel> |
   | Linux, x86-64 | <https://stagerage.online/api/downloads/mesh-gateway-linux> |
   | Linux, ARM64 (for example a Raspberry Pi 4 or 5 with a 64-bit system) | <https://stagerage.online/api/downloads/mesh-gateway-linux-arm64> |

   - On macOS and Linux, make it runnable: `chmod +x mesh-gateway-*`.
   - On macOS the first start may be blocked as "from an unidentified developer" until the builds are signed with a Developer ID. Allow it once in System
     Settings, Privacy & Security.
   - Windows SmartScreen may ask once; choose *More info*, then *Run anyway*.
   - The source code of every release is at <https://stagerage.online/api/downloads/mesh-gateway> (GPL-3.0 gives you the right to it).
2. **In the Bridge window, under Other programs:**
   - turn other programs on;
   - make a key with the **device** permission, and copy it once (it is shown only then);
   - register each radio as a device (an id such as `radio-sam`, and the person it belongs to if their position should show);
   - save the Bridge's certificate authority as `bridge-ca.pem` next to the gateway's config.
3. **Write `config.json`** from [`config.example.json`](config.example.json): the Bridge's address on the venue network, the certificate file, the broker, and
   which mesh node (`!` and 8 hex digits, as the node shows it) is which device on the Bridge.
4. **Start it**, with the key in the environment only (never in a file):
   ```sh
   MESH_GATEWAY_API_KEY='<the key from the Bridge>' ./mesh-gateway-linux config.json
   ```
   On Windows PowerShell: `$env:MESH_GATEWAY_API_KEY='<key>'; .\mesh-gateway-windows.exe config.json`. `--version` prints the version.

Every minute it prints how many messages it received, sent, ignored and refused. A wrong setting stops it at once with one sentence that says what to fix.

## How it behaves

- **The mesh repeats messages:** each one is sent once.
- **Positions:** one per radio every 30 seconds at most (`positionEverySeconds`). An SOS or a text is never held back by that.
- **When the Bridge cannot be reached:** events wait, up to 100, and are retried with growing pauses. SOS calls go first. When the queue is full, old positions go first, then old texts; an SOS is dropped only for a newer SOS when the whole queue is SOS calls.
- **When the Bridge refuses an event** (an unregistered radio, for example): it is logged once and not retried.
- **When the Bridge refuses the key:** the gateway stops and says so. Make a new key in the Bridge window and start it again.

## Security

- **Only the Bridge's own certificate authority is trusted.** No system certificates, and no "accept any certificate".
- **Only the address in the config is used,** and it must be private (10.x, 172.16–31.x, 192.168.x).
- **The API key is read only from `MESH_GATEWAY_API_KEY`.** It is sent only to the Bridge and never logged.
- **Only the radios listed in the config are passed on.** Text is cleaned and cut to 300 characters before it leaves.
- **One runtime dependency:** [`mqtt`](https://www.npmjs.com/package/mqtt) (MIT), pinned to an exact version and audited in CI.

See [SECURITY.md](SECURITY.md) to report a problem.

## Develop

```sh
npm ci
npm test          # the rules, the queue, the config check, TLS against a real local server, the SOS tests and the update safeguards
npm run check     # syntax
npm run build -- linux   # the one-file program for this computer (windows, macos, macos-intel, linux or linux-arm64), into dist/
```

**On every pull request and every push to `main`, CI:**
- runs the tests on Node 22 and 24;
- audits the dependency;
- checks that the package holds only the program;
- builds the program for all five platforms on their own machines, and each build must start;
- runs the SOS tests on their own: parser fuzzing, SOS delivery against a fake Bridge, and a coverage floor on the SOS path;
- runs the self-update safeguard tests (the update itself is switched off, see [docs/self-update.md](docs/self-update.md));
- scans the history for secrets (gitleaks);
- ends in one check, `Verified`, that needs all of the above (`Security verified` does the same for the Security workflow).

A 30-minute soak (`npm run soak`) runs weekly and on request ([`.github/workflows/soak.yml`](.github/workflows/soak.yml)); it is not part of `Verified`.

**The Security workflow, on every pull request and every push to `main`, and weekly:**
- CodeQL on the code and on the workflows, with the security-and-quality queries;
- dependency review on pull requests: a dependency with a known vulnerability, or a licence that does not fit GPL-3.0, is refused;
- actionlint and shellcheck on the workflows and scripts.

**Releases:** a tag `vX.Y.Z` that matches `package.json` builds the five programs and the source package, and publishes them
([`.github/workflows/release.yml`](.github/workflows/release.yml)). Each program is first run on a fresh machine of its kind (same SHA-256 as the build, starts, prints its version, `--self-test` works); only then is anything published, and every published file is read back and compared. The download links above then serve the new version.

## Licence

GPL-3.0-only (see [LICENSE](LICENSE)). The mesh radio project this works with is GPL-3.0, so this gateway is free software of its own, kept apart from StageRage.
It reads the radio's MQTT JSON output and contains none of the radio project's code. It talks to StageRage only through the Crew Control Bridge's documented
integration API.
