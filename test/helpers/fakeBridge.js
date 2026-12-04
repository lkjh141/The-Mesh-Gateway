'use strict';

// A stand-in for the Crew Control Bridge's POST /v1/device-events, shaped like https.request so the REAL bridge client runs against it (the TLS part has its
// own test). It can be down, can answer a chosen status, checks the API key, and records every event it accepted in the order it accepted them.

const { EventEmitter } = require('node:events');

function createFakeBridge({ apiKey = 'test_key_not_a_real_secret_0123456789' } = {}) {
  const accepted = [];
  const state = { down: false, status: null, requests: 0 };
  const request = (options, onResponse) => {
    const req = new EventEmitter();
    req.destroy = error => { if (error) setImmediate(() => req.emit('error', error)); };
    req.end = body => {
      state.requests += 1;
      setImmediate(() => {
        if (state.down) { req.emit('error', new Error('connect ECONNREFUSED')); return; }
        let status = state.status;
        if (status === null) {
          if (options.path !== '/v1/device-events' || options.method !== 'POST') status = 404;
          else if (options.headers.Authorization !== `Bearer ${apiKey}`) status = 401;
          else { try { accepted.push(JSON.parse(body)); status = 202; } catch { status = 400; } }
        }
        const res = new EventEmitter();
        res.statusCode = status; res.setEncoding = () => {};
        onResponse(res);
        res.emit('data', JSON.stringify(status === 202 ? { ok: true } : { error: 'refused' }));
        res.emit('end');
      });
    };
    return req;
  };
  return { request, accepted, state, apiKey };
}

/** The part of bin/mesh-gateway.js that connects a broker to the gateway, without a network: emit('message', topic, buffer). */
function createFakeBroker(gateway) {
  const broker = new EventEmitter();
  broker.on('message', (_topic, payload) => gateway.onMessage(payload));
  broker.publish = (message, topic = 'msh/EU_868/2/json/LongFast/!da5ad5d8') => broker.emit('message', topic, Buffer.from(JSON.stringify(message)));
  return broker;
}

const flush = async (n = 400) => { for (let i = 0; i < n; i += 1) await new Promise(r => setImmediate(r)); };

module.exports = { createFakeBridge, createFakeBroker, flush };
