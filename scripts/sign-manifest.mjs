// Signs a release's latest.json with the update signing key, in the release job only: `node scripts/sign-manifest.mjs latest.json`.
// The private key comes from the environment (UPDATE_SIGNING_KEY, a secret of the `release` environment), never from a file in the repository, and is never
// printed. Without that variable nothing is signed and the release is published unsigned (the gateways then refuse to update themselves, which is safe).
// With the variable set but unreadable the script FAILS, so a release can never go out unsigned by mistake. Output: latest.json.sig next to the manifest, the
// base64 of the Ed25519 signature over the exact bytes of latest.json.
import fs from 'node:fs';
import { createRequire } from 'node:module';

const { signManifest, verifyManifest } = createRequire(import.meta.url)('../src/update/signing.js');
const file = process.argv[2];
if (!file) { console.error('Usage: node scripts/sign-manifest.mjs latest.json'); process.exit(2); }
const pem = process.env.UPDATE_SIGNING_KEY;
if (!pem) { console.log('UPDATE_SIGNING_KEY is not set: latest.json is not signed.'); process.exit(0); }
try {
  const bytes = fs.readFileSync(file);
  const signature = signManifest(bytes, pem);
  // prove the signature with the matching public key before anything is uploaded
  const { createPublicKey, createPrivateKey } = await import('node:crypto');
  const publicPem = createPublicKey(createPrivateKey(pem)).export({ type: 'spki', format: 'pem' });
  verifyManifest(bytes, signature, [publicPem]);
  fs.writeFileSync(`${file}.sig`, `${signature}\n`);
  console.log(`Signed ${file} (${signature.length} characters of signature).`);
} catch (error) {
  console.error(`The manifest could not be signed: ${error.message}`);
  process.exit(1);
}
