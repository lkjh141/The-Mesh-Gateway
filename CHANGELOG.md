# Changelog

## 0.1.0

- First version, as one program for Windows, macOS (Apple Silicon and Intel) and Linux (x86-64 and ARM64), with Node.js inside:
  - the radio's SOS calls, texts and positions go to the Crew Control Bridge's `/v1/device-events`;
  - repeated messages are sent once, positions are paced, SOS calls go first;
  - TLS trusts only the Bridge's own certificate authority, and the key is read from the environment only.
