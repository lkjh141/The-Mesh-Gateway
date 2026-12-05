'use strict';

// The signed manifest: latest.json is signed with an Ed25519 key that only the release job holds (UPDATE_SIGNING_KEY). The signature is a separate file,
// latest.json.sig, holding the base64 of the signature over the exact bytes of latest.json. The gateway checks it against the public keys built into it, so
// whoever holds the storage keys but not the signing key cannot make a gateway install anything.

const crypto = require('node:crypto');

class UpdateRefused extends Error {
  constructor(code, message) { super(message); this.name = 'UpdateRefused'; this.code = code; }
}

/** Signs manifest bytes with a PEM private key. Used by the release job only (scripts/sign-manifest.mjs). */
function signManifest(manifestBytes, privateKeyPem) {
  return crypto.sign(null, Buffer.from(manifestBytes), crypto.createPrivateKey(privateKeyPem)).toString('base64');
}

/**
 * True only when one of the public keys verifies the signature. Never throws for bad input: a wrong, empty or malformed signature is "no".
 * @param {Buffer|string} manifestBytes @param {string|Buffer|null|undefined} signature base64 @param {string[]} publicKeys PEM
 */
function verifyManifest(manifestBytes, signature, publicKeys) {
  if (!Array.isArray(publicKeys) || publicKeys.length === 0) throw new UpdateRefused('KEYS_NOT_SET', 'No update public key is built in, so updates are switched off.');
  const text = signature == null ? '' : Buffer.from(signature).toString('utf8').trim();
  if (!text) throw new UpdateRefused('SIGNATURE_MISSING', 'The release has no signature.');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(text) || text.length > 200) throw new UpdateRefused('SIGNATURE_BAD', 'The signature is not valid.');
  const sig = Buffer.from(text, 'base64');
  for (const pem of publicKeys) {
    try { if (crypto.verify(null, Buffer.from(manifestBytes), crypto.createPublicKey(pem), sig)) return true; } catch { /* a malformed key or signature is a "no" for this key */ }
  }
  throw new UpdateRefused('SIGNATURE_BAD', 'The signature does not match any built-in update key.');
}

/** @returns {number} -1, 0 or 1; compares x.y.z numerically. A version that is not x.y.z is refused. */
function compareVersions(a, b) {
  const parse = v => { const m = /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/.exec(String(v)); if (!m) throw new UpdateRefused('VERSION_BAD', `"${v}" is not a version (x.y.z).`); return [Number(m[1]), Number(m[2]), Number(m[3])]; };
  const x = parse(a); const y = parse(b);
  for (let i = 0; i < 3; i += 1) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}

const SHA256 = /^[0-9a-f]{64}$/;

/** Verifies bytes against the SHA-256 the signed manifest names. */
function verifyFileHash(bytes, expected) {
  if (!SHA256.test(String(expected))) throw new UpdateRefused('HASH_BAD', 'The manifest holds no valid SHA-256 for this file.');
  const actual = crypto.createHash('sha256').update(bytes).digest('hex');
  const a = Buffer.from(actual); const b = Buffer.from(String(expected));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw new UpdateRefused('HASH_MISMATCH', 'The downloaded file does not match the signed SHA-256. It is refused.');
  return true;
}

/**
 * Everything checked before anything is downloaded or installed (plan 8.2 safeguard 1): signature, newer version, this platform.
 * @returns {{ version: string, file: string, sha256: string }}
 */
function chooseUpdate({ manifestBytes, signature, publicKeys, currentVersion, platform, badVersions = [] }) {
  verifyManifest(manifestBytes, signature, publicKeys);
  let manifest;
  try { manifest = JSON.parse(Buffer.from(manifestBytes).toString('utf8')); } catch { throw new UpdateRefused('MANIFEST_BAD', 'The manifest is not valid JSON.'); }
  if (!manifest || typeof manifest !== 'object' || typeof manifest.version !== 'string') throw new UpdateRefused('MANIFEST_BAD', 'The manifest has no version.');
  if (compareVersions(manifest.version, currentVersion) <= 0) throw new UpdateRefused('NOT_NEWER', `Version ${manifest.version} is not newer than ${currentVersion}; a downgrade is never installed.`);
  if (badVersions.includes(manifest.version)) throw new UpdateRefused('KNOWN_BAD', `Version ${manifest.version} failed on this gateway before and is not tried again automatically.`);
  const entry = manifest.platforms && Object.prototype.hasOwnProperty.call(manifest.platforms, platform) ? manifest.platforms[platform] : null;
  if (!entry || typeof entry.file !== 'string' || !/^[A-Za-z0-9._-]{1,100}$/.test(entry.file)) throw new UpdateRefused('UNSUPPORTED_PLATFORM', `The release has no program for ${platform}.`);
  return { version: manifest.version, file: entry.file, sha256: entry.sha256 };
}

module.exports = { UpdateRefused, signManifest, verifyManifest, compareVersions, verifyFileHash, chooseUpdate };
