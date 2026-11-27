'use strict';

// From a mesh node's MQTT JSON message to one neutral event for the Crew Control Bridge's integration API (POST /v1/device-events).
// Pure: no network, no clock of its own, so every rule is tested on its own.
//
//   a text message whose first word is one of the SOS words  -> { kind: 'sos' }       (the Bridge raises a critical alert that needs an answer)
//   any other text message                                   -> { kind: 'text' }      (the Bridge posts it to everyone)
//   a position                                               -> { kind: 'position' }  (the Bridge keeps it only for a person who shares their position)
//   anything else, or a node that is not in the config       -> null                  (nothing is sent)
//
// The message format is the mesh firmware's MQTT JSON output: { type, from, sender, id, payload: { text } | { latitude_i, longitude_i, precision_bits } }.

const DEVICE_ID = /^[A-Za-z0-9_-]{4,40}$/;   // the Bridge's own rule for a device id
const NODE_ID = /^![0-9a-f]{8}$/;
const MAX_TEXT = 300;
const MAX_ACCURACY_M = 5000;                  // the Bridge refuses a position less precise than this
const DEFAULT_ACCURACY_M = 30;

/** The node id the firmware uses ("!da5ad5d8"), from the message's `sender` or its numeric `from`. */
function nodeIdOf(message) {
  if (typeof message.sender === 'string' && NODE_ID.test(message.sender.toLowerCase())) return message.sender.toLowerCase();
  if (Number.isInteger(message.from) && message.from >= 0 && message.from <= 0xffffffff) return `!${message.from.toString(16).padStart(8, '0')}`;
  return null;
}

/** Metres of uncertainty from the firmware's precision bits (the low 32-bits bits of a 1e-7 degree coordinate are masked). */
function accuracyFromPrecision(bits) {
  if (!Number.isInteger(bits) || bits <= 0 || bits > 32) return DEFAULT_ACCURACY_M;
  return Math.min(MAX_ACCURACY_M, Math.max(1, Math.round(2 ** (32 - bits) * 1e-7 * 111_320)));
}

const cleanText = value => String(value).normalize('NFC').replace(/[\u0000-\u001f\u007f​-‏‪-‮⁦-⁩]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);

/**
 * @param {unknown} message one parsed MQTT JSON message
 * @param {{ nodes: Record<string, string>, sosWords: string[] }} config which nodes are which devices on the Bridge, and the words that mean "help"
 * @returns {{ nodeId: string, messageId: string | null, event: object } | null}
 */
function toEvent(message, config) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) return null;
  const nodeId = nodeIdOf(message);
  if (!nodeId) return null;
  const deviceId = config.nodes[nodeId];
  if (typeof deviceId !== 'string' || !DEVICE_ID.test(deviceId)) return null;
  const payload = message.payload && typeof message.payload === 'object' && !Array.isArray(message.payload) ? message.payload : null;
  if (!payload) return null;
  const messageId = Number.isInteger(message.id) ? `${nodeId}:${message.id}` : null;
  if (message.type === 'text' && typeof payload.text === 'string') {
    const text = cleanText(payload.text);
    if (!text) return null;
    const first = text.split(' ')[0].replace(/[^A-Za-z]/g, '').toUpperCase();
    if (config.sosWords.includes(first)) return { nodeId, messageId, event: { deviceId, kind: 'sos' } };
    return { nodeId, messageId, event: { deviceId, kind: 'text', text } };
  }
  if (message.type === 'position' && Number.isInteger(payload.latitude_i) && Number.isInteger(payload.longitude_i)) {
    const lat = payload.latitude_i / 1e7; const lon = payload.longitude_i / 1e7;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180 || (lat === 0 && lon === 0)) return null;   // 0,0 is "no fix" on the firmware
    return { nodeId, messageId, event: { deviceId, kind: 'position', lat, lon, accuracy: accuracyFromPrecision(payload.precision_bits) } };
  }
  return null;
}

module.exports = { toEvent, nodeIdOf, accuracyFromPrecision, DEVICE_ID, NODE_ID, MAX_TEXT };
