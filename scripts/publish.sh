#!/usr/bin/env bash
# Publishes one release to the StageRage release storage (bucket stagerage-apps, releases/mesh-gateway/):
#   <version>/<file>                         every file of every version, kept
#   <platform>/latest-mesh-gateway[.exe]     the newest program for each of the five desktop platforms
#   latest.tgz                               the newest source package (GPL-3.0: the source goes with the program)
#   latest.json                              the newest version, each file and its SHA-256 (stagerage.online reads it)
# The versioned copies are written first and latest.json last, so the download links never point at a file that is not there.
set -euo pipefail
dir="$1"
: "${CF_ACCOUNT_ID:?CF_ACCOUNT_ID is not set}" "${AWS_ACCESS_KEY_ID:?R2_ACCESS_KEY_ID is not set}" "${AWS_SECRET_ACCESS_KEY:?R2_SECRET_ACCESS_KEY is not set}"
endpoint="https://${CF_ACCOUNT_ID}.r2.cloudflarestorage.com"
version="$(node -p "require('./package.json').version")"
base="s3://stagerage-apps/releases/mesh-gateway"
put() { aws s3 cp "$1" "$2" --endpoint-url "$endpoint" --only-show-errors "${@:3}"; }
src="$(ls "$dir"/source/*.tgz)"
declare -A files
for p in windows macos macos-intel linux linux-arm64; do
  f="$(ls "$dir/build-$p"/mesh-gateway-"$p"* | head -1)"
  [ -f "$f" ] || { echo "No build for $p" >&2; exit 1; }
  files[$p]="$f"
done
put "$src" "$base/$version/$(basename "$src")" --content-type application/gzip
for p in "${!files[@]}"; do put "${files[$p]}" "$base/$version/$(basename "${files[$p]}")" --content-type application/octet-stream; done
for p in "${!files[@]}"; do
  ext=""; [ "$p" = windows ] && ext=".exe"
  put "${files[$p]}" "$base/$p/latest-mesh-gateway$ext" --content-type application/octet-stream --cache-control "public, max-age=300"
done
put "$src" "$base/latest.tgz" --content-type application/gzip --cache-control "public, max-age=300"
node - "$version" "$src" windows "${files[windows]}" macos "${files[macos]}" macos-intel "${files[macos-intel]}" linux "${files[linux]}" linux-arm64 "${files[linux-arm64]}" <<'JS'
const fs = require('fs'); const crypto = require('crypto'); const path = require('path');
const [version, src, ...pairs] = process.argv.slice(2);
const sha = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const platforms = {};
for (let i = 0; i < pairs.length; i += 2) platforms[pairs[i]] = { file: path.basename(pairs[i + 1]), sha256: sha(pairs[i + 1]) };
fs.writeFileSync('latest.json', JSON.stringify({ version, source: { file: path.basename(src), sha256: sha(src) }, platforms }, null, 2) + '\n');
const lines = [`The Mesh Gateway ${version}.`, '', 'Download from https://stagerage.online/api/downloads/mesh-gateway-<platform> (windows, macos, macos-intel, linux, linux-arm64).', '', 'SHA-256:', ...Object.entries(platforms).map(([p, f]) => `- ${p}: ${f.sha256}`), `- source: ${sha(src)}`];
fs.writeFileSync('release-notes.md', lines.join('\n') + '\n');
JS
put latest.json "$base/latest.json" --content-type application/json --cache-control "public, max-age=60"
echo "Published version $version for five platforms and the source."
