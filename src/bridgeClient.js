'use strict';

// Sends one event to the Crew Control Bridge over HTTPS. The Bridge's own certificate authority is the only one trusted (no system roots, no "accept any
// certificate"), the address is the one in the config, and the API key goes only in the Authorization header. The key is never logged.

const https = require('node:https');

const TIMEOUT_MS = 5000;
const MAX_ANSWER = 4096;

/** @param {{ host: string, port: number, ca: string }} bridge @param {string} apiKey */
function createBridgeClient(bridge, apiKey, request = https.request) {
  /** @returns {Promise<{ status: number, body: any }>} */
  function postEvent(event) {
    const body = JSON.stringify(event);
    return new Promise((resolve, reject) => {
      const req = request({ host: bridge.host, port: bridge.port, method: 'POST', path: '/v1/device-events', ca: bridge.ca, rejectUnauthorized: true, agent: false, timeout: TIMEOUT_MS,
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), Authorization: `Bearer ${apiKey}` } }, res => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', chunk => { if (text.length < MAX_ANSWER) text += chunk; });
        res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve({ status: res.statusCode, body: json }); });
      });
      req.on('timeout', () => req.destroy(new Error('the Bridge did not answer in time')));
      req.on('error', reject);
      req.end(body);
    });
  }
  return { postEvent };
}

module.exports = { createBridgeClient };
