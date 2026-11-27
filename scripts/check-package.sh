#!/usr/bin/env bash
# The package a person downloads holds the program and its documentation only: never a config file, a certificate, a key, an .env file or a test.
set -euo pipefail
list="$(npm pack --dry-run --json 2>/dev/null | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{for(const f of JSON.parse(s)[0].files)console.log(f.path)})")"
echo "$list"
bad="$(echo "$list" | grep -E '(^|/)(config\.json|.*\.pem|.*\.key|\.env.*|test/.*|node_modules/.*)$' || true)"
if [ -n "$bad" ]; then echo "The package would hold files it must not: $bad" >&2; exit 1; fi
for need in bin/mesh-gateway.js src/gateway.js src/mapping.js src/config.js src/bridgeClient.js LICENSE README.md config.example.json; do
  echo "$list" | grep -qx "$need" || { echo "The package is missing $need" >&2; exit 1; }
done
echo "The package holds only the program."
