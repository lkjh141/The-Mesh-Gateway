'use strict';

// The rule that lets a pull request skip the two macOS builds (scripts/ci-needs-macos.mjs). It must fail closed: anything that could change
// the program, and anything it does not know, builds macOS.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'ci-needs-macos.mjs')).href);

test('documentation, tests and unrelated workflows skip the macOS builds', async () => {
  const { needsMacos } = await load();
  assert.equal(needsMacos(['README.md', 'docs/self-update.md', 'test/gateway.test.js']), false);
  assert.equal(needsMacos(['.github/workflows/security.yml', 'scripts/coverage-floor.mjs', 'CHANGELOG.md']), false);
});

test('anything that can change the program builds macOS', async () => {
  const { needsMacos } = await load();
  for (const file of ['src/gateway.js', 'bin/mesh-gateway.js', 'package.json', 'package-lock.json', 'scripts/build-executable.mjs',
    'scripts/verify-built.mjs', '.github/workflows/ci.yml', '.github/workflows/release.yml', 'config.example.json', 'docs/../src/x.js', 'scripts/ci-needs-macos.mjs']) {
    assert.equal(needsMacos(['README.md', file]), true, file);
  }
});

test('it fails closed: no files, an unknown file or a nested markdown file outside docs builds macOS', async () => {
  const { needsMacos } = await load();
  assert.equal(needsMacos([]), true);
  assert.equal(needsMacos(['', '  ']), true);
  assert.equal(needsMacos(['newfolder/thing.txt']), true);
  assert.equal(needsMacos(['src/notes.md']), true);
});
