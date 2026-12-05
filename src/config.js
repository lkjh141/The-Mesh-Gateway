'use strict';

// The gateway's settings: a JSON file the operator writes (see config.example.json) and ONE secret, the Bridge API key, read only from the environment
// (MESH_GATEWAY_API_KEY) so it is never in a file that could be committed or shared. Everything is checked before the gateway starts; a wrong setting stops it
// with one plain sentence.

const fs = require('node:fs');
const path = require('node:path');
const { DEVICE_ID, NODE_ID } = require('./mapping');
const { parseQuietHours } = require('./update/safeMoment');

const KEY_SHAPE = /^[A-Za-z0-9._~-]{20,200}$/;
const PRIVATE_V4 = /^(10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|127\.0\.0\.1)$/;

function fail(message) { const error = new Error(message); error.code = 'CONFIG'; throw error; }

/** @param {string} file the config file @param {NodeJS.ProcessEnv} env */
function loadConfig(file, env = process.env) {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (error) { fail(`The config file ${file} could not be read as JSON: ${error.message}`); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('The config file holds one JSON object.');
  const allowed = ['bridge', 'mqtt', 'nodes', 'sosWords', 'positionEverySeconds', 'autoUpdate', 'quietHours'];
  const extra = Object.keys(raw).filter(k => !allowed.includes(k));
  if (extra.length) fail(`Unknown settings in the config file: ${extra.join(', ')}. The settings are ${allowed.join(', ')}.`);

  const bridge = raw.bridge || {};
  let url;
  try { url = new URL(String(bridge.url || '')); } catch { fail('bridge.url is the Crew Control Bridge address, for example https://192.168.1.20:57521'); }
  if (url.protocol !== 'https:') fail('bridge.url must start with https: the Bridge only answers over TLS.');
  if (!PRIVATE_V4.test(url.hostname)) fail('bridge.url must be the Bridge\'s address on the venue network (10.x, 172.16-31.x or 192.168.x), never a public address.');
  if (url.pathname !== '/' || url.search || url.hash || url.username || url.password) fail('bridge.url is only the address and port, with no path.');
  if (typeof bridge.caFile !== 'string' || !bridge.caFile) fail('bridge.caFile is the Bridge\'s certificate authority file (PEM), saved from the Bridge window.');
  const caPath = path.resolve(path.dirname(file), bridge.caFile);
  let ca;
  try { ca = fs.readFileSync(caPath, 'utf8'); } catch { fail(`The certificate authority file ${caPath} could not be read.`); }
  if (!/-----BEGIN CERTIFICATE-----/.test(ca)) fail(`${caPath} is not a PEM certificate.`);

  const apiKey = String(env.MESH_GATEWAY_API_KEY || '').trim();
  if (!KEY_SHAPE.test(apiKey)) fail('Set MESH_GATEWAY_API_KEY to the key made in the Bridge window (Other programs → Make a key, with the "device" permission). It is never read from a file.');

  const mqtt = raw.mqtt || {};
  let mqttUrl;
  try { mqttUrl = new URL(String(mqtt.url || 'mqtt://127.0.0.1:1883')); } catch { fail('mqtt.url is the broker the mesh node publishes to, for example mqtt://127.0.0.1:1883'); }
  if (!['mqtt:', 'mqtts:'].includes(mqttUrl.protocol)) fail('mqtt.url starts with mqtt: or mqtts:.');
  const topic = typeof mqtt.topic === 'string' && mqtt.topic ? mqtt.topic : 'msh/+/2/json/#';
  if (topic.length > 200 || /[\u0000-\u001f]/.test(topic)) fail('mqtt.topic is a short MQTT topic filter.');

  if (!raw.nodes || typeof raw.nodes !== 'object' || Array.isArray(raw.nodes) || !Object.keys(raw.nodes).length) fail('nodes lists each mesh node and the device id it has on the Bridge, for example { "!da5ad5d8": "radio-sam" }.');
  const nodes = {};
  for (const [node, device] of Object.entries(raw.nodes)) {
    const id = node.toLowerCase();
    if (!NODE_ID.test(id)) fail(`${node} is not a mesh node id (an exclamation mark and 8 hex digits, as the node shows it).`);
    if (typeof device !== 'string' || !DEVICE_ID.test(device)) fail(`The device id for ${node} is 4 to 40 letters, digits, - or _ (the id registered in the Bridge window).`);
    nodes[id] = device;
  }
  if (Object.keys(nodes).length > 200) fail('At most 200 nodes.');
  const sosWords = (Array.isArray(raw.sosWords) && raw.sosWords.length ? raw.sosWords : ['SOS', 'HELP', 'MAYDAY']).map(w => String(w).replace(/[^A-Za-z]/g, '').toUpperCase()).filter(Boolean).slice(0, 20);
  const positionEverySeconds = Number.isInteger(raw.positionEverySeconds) ? Math.min(3600, Math.max(5, raw.positionEverySeconds)) : 30;

  // autoUpdate: off | notify | install (default install, the owner's decision). It has no effect until update public keys are built in (src/update/keys.js).
  const autoUpdate = raw.autoUpdate === undefined ? 'install' : raw.autoUpdate;
  if (!['off', 'notify', 'install'].includes(autoUpdate)) fail('autoUpdate is off, notify or install.');
  let quietHours = null;
  if (raw.quietHours !== undefined) { try { parseQuietHours(raw.quietHours); } catch (error) { fail(error.message); } quietHours = String(raw.quietHours); }

  return Object.freeze({ autoUpdate, quietHours, bridge: Object.freeze({ url: url.origin, host: url.hostname, port: Number(url.port || 443), ca }), apiKey, mqtt: Object.freeze({ url: mqttUrl.href, topic }), nodes: Object.freeze(nodes), sosWords, positionEverySeconds });
}

module.exports = { loadConfig };
