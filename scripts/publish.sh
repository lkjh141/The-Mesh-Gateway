#!/usr/bin/env bash
# Uploads one packed release to the StageRage release storage: releases/mesh-gateway/<version>/<file> (kept), then latest.tgz and latest.json, which
# stagerage.online reads to send people to the newest. The versioned copy is written first, so "latest" never points at a file that is not there.
set -euo pipefail
file="$1"
: "${CF_ACCOUNT_ID:?CF_ACCOUNT_ID is not set}" "${AWS_ACCESS_KEY_ID:?R2_ACCESS_KEY_ID is not set}" "${AWS_SECRET_ACCESS_KEY:?R2_SECRET_ACCESS_KEY is not set}"
endpoint="https://${CF_ACCOUNT_ID}.r2.cloudflarestorage.com"
version="$(node -p "require('./package.json').version")"
base="s3://stagerage-apps/releases/mesh-gateway"
aws s3 cp "$file" "$base/$version/$file" --endpoint-url "$endpoint" --content-type application/gzip --only-show-errors
aws s3 cp "$file" "$base/latest.tgz" --endpoint-url "$endpoint" --content-type application/gzip --cache-control "public, max-age=300" --only-show-errors
aws s3 cp latest.json "$base/latest.json" --endpoint-url "$endpoint" --content-type application/json --cache-control "public, max-age=60" --only-show-errors
echo "Published $file as version $version."
