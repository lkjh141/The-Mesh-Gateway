'use strict';

// The public keys that check a release's signed manifest (plan 8.2). Two are built in, the current key and the next one, so the key can be replaced
// without stranding gateways that are already installed. Public keys are not secret.
//
// THIS LIST IS EMPTY ON PURPOSE. While it is empty the self-update is switched off: every check refuses with KEYS_NOT_SET and nothing is ever downloaded or
// installed. The owner makes the two key pairs (docs/self-update.md), sends the two PUBLIC files, and they are pasted here in one change that also turns
// the update loop on. Never put a private key here.
const PUBLIC_KEYS = Object.freeze([]);

module.exports = { PUBLIC_KEYS };
