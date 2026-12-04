#!/usr/bin/env node
'use strict';

// Starts the gateway: reads the config file, connects to the mesh node's MQTT broker, and sends its messages to the Crew Control Bridge.
//   MESH_GATEWAY_API_KEY=... mesh-gateway ./config.json
// Stops cleanly on Ctrl-C (SIGINT) or SIGTERM. Prints a one-line count every minute.

const mqtt = require('mqtt');
const { loadConfig } = require('../src/config');
const { createBridgeClient } = require('../src/bridgeClient');
const { createGateway } = require('../src/gateway');

const VERSION = '0.1.0';   // kept equal to package.json by scripts/build-executable.mjs and the release workflow

const startedAt = Date.now();

// `mesh-gateway --self-test [config.json]`: the checks a new program must pass before it may replace the running one (src/update/selfTest.js).
// Exit code 0 only when all pass. It never sends an event and never prints the API key.
async function selfTest(file) {
  const { runSelfTest } = require('../src/update/selfTest');
  const tls = require('node:tls');
  const probeBroker = mqttSettings => new Promise((resolve, reject) => {
    const client = mqtt.connect(mqttSettings.url, { reconnectPeriod: 0, connectTimeout: 8000, clean: true });
    const fail = error => { client.end(true); reject(error); };
    client.once('connect', () => client.end(false, () => resolve()));
    client.once('error', fail);
  });
  const probeBridge = bridge => new Promise((resolve, reject) => {
    const socket = tls.connect({ host: bridge.host, port: bridge.port, ca: bridge.ca, rejectUnauthorized: true, timeout: 8000 }, () => { socket.end(); resolve(); });
    socket.once('timeout', () => { socket.destroy(); reject(new Error('the Bridge did not answer in time')); });
    socket.once('error', reject);
  });
  const result = await runSelfTest({ loadConfig: () => loadConfig(file), probeBroker, probeBridge, startedAt });
  for (const r of result.results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.detail ? `: ${r.detail}` : ''}`);
  process.exit(result.ok ? 0 : 1);
}

function main() {
  if (process.argv[2] === '--self-test') { void selfTest(process.argv[3] || 'config.json'); return; }
  if (process.argv[2] === '--version') { console.log(VERSION); return; }
  if (process.argv[2] === '--help' || process.argv[2] === '-h') { console.log('Usage: MESH_GATEWAY_API_KEY=<key> mesh-gateway [config.json]\n       MESH_GATEWAY_API_KEY=<key> mesh-gateway --self-test [config.json]\nSends SOS calls, messages and positions from a mesh radio network to the StageRage Crew Control Bridge. See README.md.'); return; }
  const file = process.argv[2] || 'config.json';
  let config;
  try { config = loadConfig(file); } catch (error) { console.error(error.message); process.exit(2); }
  const gateway = createGateway({ config, client: createBridgeClient(config.bridge, config.apiKey) });
  const broker = mqtt.connect(config.mqtt.url, { reconnectPeriod: 5000, connectTimeout: 10_000, clean: true });
  broker.on('connect', () => { console.log(`Connected to the mesh broker. Listening on ${config.mqtt.topic} for ${Object.keys(config.nodes).length} node(s); sending to the Bridge at ${config.bridge.url}.`); broker.subscribe(config.mqtt.topic, { qos: 0 }); });
  broker.on('error', error => console.warn(`Mesh broker: ${error.message}`));
  broker.on('message', (_topic, payload) => gateway.onMessage(payload));
  const tick = setInterval(() => { const s = gateway.stats(); console.log(`received ${s.received}, sent ${s.sent}, ignored ${s.ignored}, refused ${s.refused}, dropped ${s.dropped}, waiting ${s.waiting}`); if (s.stopped) shutdown(1); }, 60_000);
  tick.unref();
  function shutdown(code = 0) { clearInterval(tick); gateway.stop(); broker.end(true, () => process.exit(code)); }
  process.on('SIGINT', () => shutdown(0));
  process.on('SIGTERM', () => shutdown(0));
}

main();
