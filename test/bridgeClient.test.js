'use strict';

// The HTTPS client against a real TLS server on 127.0.0.1: it trusts the Bridge's own certificate authority and nothing else, sends the key only in the
// Authorization header, and posts only to /v1/device-events. The certificates are made here with openssl; the test is skipped where openssl is missing.
const test = require('node:test');
const assert = require('node:assert/strict');
const https = require('node:https');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createBridgeClient } = require('../src/bridgeClient');

let openssl = true;
try { execFileSync('openssl', ['version'], { stdio: 'ignore' }); } catch { openssl = false; }

function makeCa(dir, name) {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-days', '1', '-subj', `/CN=${name}`, '-keyout', path.join(dir, `${name}.key`), '-out', path.join(dir, `${name}.pem`)], { stdio: 'ignore' });
}
function makeLeaf(dir, ca) {
  fs.writeFileSync(path.join(dir, 'ext.cnf'), 'subjectAltName=IP:127.0.0.1\n');
  execFileSync('openssl', ['req', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-subj', '/CN=bridge', '-keyout', path.join(dir, 'leaf.key'), '-out', path.join(dir, 'leaf.csr')], { stdio: 'ignore' });
  execFileSync('openssl', ['x509', '-req', '-in', path.join(dir, 'leaf.csr'), '-CA', path.join(dir, `${ca}.pem`), '-CAkey', path.join(dir, `${ca}.key`), '-CAcreateserial', '-days', '1', '-extfile', path.join(dir, 'ext.cnf'), '-out', path.join(dir, 'leaf.pem')], { stdio: 'ignore' });
}

test('posts to the Bridge over TLS with its own authority, and refuses a server signed by any other', { skip: !openssl && 'openssl is not installed' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-gw-tls-'));
  makeCa(dir, 'bridgeca'); makeCa(dir, 'otherca'); makeLeaf(dir, 'bridgeca');
  const seen = [];
  const server = https.createServer({ key: fs.readFileSync(path.join(dir, 'leaf.key')), cert: fs.readFileSync(path.join(dir, 'leaf.pem')) }, (req, res) => {
    let body = ''; req.on('data', c => { body += c; }); req.on('end', () => { seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: JSON.parse(body) }); res.writeHead(202, { 'Content-Type': 'application/json' }); res.end('{"ok":true}'); });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    const good = createBridgeClient({ host: '127.0.0.1', port, ca: fs.readFileSync(path.join(dir, 'bridgeca.pem'), 'utf8') }, 'test_key_not_a_real_secret_0123456789');
    const answer = await good.postEvent({ deviceId: 'radio-sam', kind: 'sos' });
    assert.equal(answer.status, 202);
    assert.deepEqual(seen, [{ method: 'POST', url: '/v1/device-events', auth: 'Bearer test_key_not_a_real_secret_0123456789', body: { deviceId: 'radio-sam', kind: 'sos' } }]);
    const wrong = createBridgeClient({ host: '127.0.0.1', port, ca: fs.readFileSync(path.join(dir, 'otherca.pem'), 'utf8') }, 'test_key_not_a_real_secret_0123456789');
    await assert.rejects(wrong.postEvent({ deviceId: 'radio-sam', kind: 'sos' }), /certificate|self.signed|unable to verify/i);
    assert.equal(seen.length, 1, 'nothing reached a server the gateway does not trust');
  } finally { server.close(); }
});
