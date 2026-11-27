'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadConfig } = require('../src/config');

const KEY = 'test_key_not_a_real_secret_0123456789';
function write(obj) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-gw-'));
  fs.writeFileSync(path.join(dir, 'bridge-ca.pem'), '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n');
  const file = path.join(dir, 'config.json'); fs.writeFileSync(file, JSON.stringify(obj)); return file;
}
const good = { bridge: { url: 'https://192.168.1.20:57521', caFile: 'bridge-ca.pem' }, nodes: { '!DA5AD5D8': 'radio-sam' } };

test('a good config loads, with the key from the environment only and safe defaults', () => {
  const c = loadConfig(write(good), { MESH_GATEWAY_API_KEY: KEY });
  assert.equal(c.bridge.host, '192.168.1.20'); assert.equal(c.bridge.port, 57521);
  assert.deepEqual(c.nodes, { '!da5ad5d8': 'radio-sam' });
  assert.equal(c.mqtt.topic, 'msh/+/2/json/#'); assert.deepEqual(c.sosWords, ['SOS', 'HELP', 'MAYDAY']); assert.equal(c.positionEverySeconds, 30);
});

test('every wrong setting stops the gateway with a plain sentence', () => {
  const env = { MESH_GATEWAY_API_KEY: KEY };
  const cases = [
    [{ ...good, bridge: { ...good.bridge, url: 'http://192.168.1.20:57521' } }, env, /https/],
    [{ ...good, bridge: { ...good.bridge, url: 'https://8.8.8.8:57521' } }, env, /venue network/],
    [{ ...good, bridge: { ...good.bridge, url: 'https://192.168.1.20:57521/v1' } }, env, /no path/],
    [{ ...good, bridge: { ...good.bridge, caFile: 'missing.pem' } }, env, /could not be read/],
    [good, {}, /MESH_GATEWAY_API_KEY/],
    [{ ...good, apiKey: KEY }, env, /Unknown settings/],
    [{ ...good, nodes: { abc: 'radio-sam' } }, env, /not a mesh node id/],
    [{ ...good, nodes: { '!da5ad5d8': 'x' } }, env, /4 to 40/],
    [{ ...good, nodes: {} }, env, /nodes lists/],
    [{ ...good, mqtt: { url: 'http://127.0.0.1' } }, env, /mqtt/],
  ];
  for (const [obj, e, re] of cases) assert.throws(() => loadConfig(write(obj), e), re, JSON.stringify(obj).slice(0, 80));
});
