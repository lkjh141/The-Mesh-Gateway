'use strict';

// M2: SOS delivery. An SOS call from the radio network must reach the Bridge exactly once, first, whatever else is happening: a Bridge that is down, a
// flood of positions and texts, a repeated radio message, a busy Bridge. The REAL bridge client and the REAL gateway run here; only the network (the broker
// and the Bridge) is faked. A refused key stops the gateway but the SOS stays in the queue and is counted, never silently lost.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGateway, QUEUE_MAX } = require('../src/gateway');
const { createBridgeClient } = require('../src/bridgeClient');
const { createFakeBridge, createFakeBroker, flush } = require('./helpers/fakeBridge');

const config = { nodes: { '!da5ad5d8': 'radio-sam', '!00000002': 'radio-val' }, sosWords: ['SOS', 'HELP'], positionEverySeconds: 30 };
const bridgeInfo = { host: '192.168.1.20', port: 57521, ca: 'not used by the fake' };
const quiet = { warn() {}, error() {} };
const text = (t, id, from = 0xda5ad5d8) => ({ type: 'text', from, id, payload: { text: t } });
const position = (id, from) => ({ type: 'position', from, id, payload: { latitude_i: 463598000, longitude_i: 146234000 } });

function setup() {
  const bridge = createFakeBridge();
  let clock = 5_000_000; const timers = [];
  const gateway = createGateway({
    config, client: createBridgeClient(bridgeInfo, bridge.apiKey, bridge.request), logger: quiet,
    now: () => clock, setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
  });
  const broker = createFakeBroker(gateway);
  return { bridge, gateway, broker, timers, advance: ms => { clock += ms; } };
}

test('M2: an SOS during a Bridge outage is kept, goes first when the Bridge is back, and arrives exactly once', async () => {
  const { bridge, gateway, broker, timers, advance } = setup();
  bridge.state.down = true;
  broker.publish(text('Doors in 5', 1)); await flush();
  for (let i = 0; i < 30; i += 1) { advance(31_000); broker.publish(position(100 + i, i % 2 ? 0xda5ad5d8 : 2)); }
  broker.publish(text('SOS', 500)); broker.publish(text('SOS', 500));   // the mesh repeats it
  await flush();
  assert.equal(gateway.stats().waiting > 0, true);
  assert.equal(gateway.openSos(), true, 'the gateway knows an SOS is open (the updater uses this)');
  bridge.state.down = false;
  while (timers.length) { timers.shift().fn(); await flush(); }
  assert.equal(bridge.accepted.filter(e => e.kind === 'sos').length, 1, 'exactly one SOS arrives');
  assert.equal(bridge.accepted[0].kind === 'sos' || bridge.accepted[1].kind === 'sos', true, 'the SOS is among the first events, ahead of the waiting positions');
  assert.equal(bridge.accepted.findIndex(e => e.kind === 'sos') <= 1, true);
  assert.equal(gateway.stats().waiting, 0);
  assert.equal(gateway.openSos(), false);
});

test('M2: a flood of positions and texts beyond the queue never pushes out a waiting SOS', async () => {
  const { bridge, gateway, broker, advance } = setup();
  bridge.state.down = true;
  broker.publish(text('first', 1)); await flush();
  broker.publish(text('SOS', 2)); broker.publish(text('HELP', 3));
  for (let i = 0; i < QUEUE_MAX * 3; i += 1) { advance(31_000); broker.publish(i % 3 ? position(1000 + i, i % 2 ? 0xda5ad5d8 : 2) : text(`message ${i}`, 1000 + i)); }
  const waiting = gateway.snapshot();
  assert.equal(waiting.length <= QUEUE_MAX, true);
  assert.equal(waiting.filter(e => e.kind === 'sos').length, 2, 'both SOS calls are still waiting');
  assert.deepEqual(waiting.slice(0, 2).map(e => e.kind), ['sos', 'sos'], 'and are at the front, in order');
});

test('M2: a busy Bridge (429) keeps the SOS and it is sent after the pause; an unknown device (403) is refused once and counted', async () => {
  const { bridge, gateway, broker, timers } = setup();
  bridge.state.status = 429;
  broker.publish(text('SOS', 1)); await flush();
  assert.equal(gateway.stats().waiting, 1, 'the SOS waits');
  assert.equal(timers.at(-1).ms, 5000);
  bridge.state.status = null;
  timers.pop().fn(); await flush();
  assert.equal(bridge.accepted.length, 1); assert.equal(bridge.accepted[0].kind, 'sos'); assert.equal(gateway.stats().waiting, 0);
  bridge.state.status = 403;
  broker.publish(text('SOS', 2, 0x00000002)); await flush();
  assert.equal(gateway.stats().refused, 1); assert.equal(gateway.stats().waiting, 0);
});

test('M2: a refused API key stops the gateway but the SOS is not lost: it stays counted as waiting', async () => {
  const { bridge, gateway, broker } = setup();
  bridge.state.status = 401;
  broker.publish(text('SOS', 1)); await flush();
  const stats = gateway.stats();
  assert.equal(stats.stopped, true); assert.equal(stats.waiting, 1);
  assert.equal(gateway.snapshot()[0].kind, 'sos');
});

test('M2: the same radio message repeated is one event; the next distinct SOS is a second event', async () => {
  const { bridge, broker } = setup();
  for (let i = 0; i < 5; i += 1) broker.publish(text('SOS', 77));
  broker.publish(text('SOS', 78));
  await flush();
  assert.equal(bridge.accepted.filter(e => e.kind === 'sos').length, 2);
});

test('M2: the SOS reaches the Bridge with the key only in the Authorization header and posts to the one route', async () => {
  const bridge = createFakeBridge();
  bridge.state.status = null;
  const seen = [];
  const client = createBridgeClient(bridgeInfo, bridge.apiKey, (options, cb) => { seen.push(options); return bridge.request(options, cb); });
  const gateway = createGateway({ config, client, logger: quiet });
  createFakeBroker(gateway).publish(text('SOS', 1)); await flush();
  assert.equal(seen[0].path, '/v1/device-events'); assert.equal(seen[0].method, 'POST'); assert.equal(seen[0].rejectUnauthorized, true);
  assert.equal(JSON.stringify(bridge.accepted).includes(bridge.apiKey), false, 'the key is not in the event');
  assert.equal(bridge.accepted[0].deviceId, 'radio-sam');
});

test('M2: the waiting events survive a restart: saved to disk, restored in order, the SOS still first', async () => {
  const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
  const { saveQueue, takeQueue } = require('../src/update/queueStore');
  const first = setup();
  first.bridge.state.down = true;
  first.broker.publish(text('Doors', 1)); await flush();
  first.broker.publish(text('SOS', 2)); first.broker.publish(text('Load-in done', 3)); await flush();
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-queue-')), 'waiting-events.json');
  saveQueue(file, first.gateway.snapshot());
  first.gateway.stop();
  const second = setup();
  second.gateway.restore(takeQueue(file));
  await flush();
  assert.deepEqual(second.bridge.accepted.map(e => e.kind), ['sos', 'text', 'text']);
  assert.equal(fs.existsSync(file), false, 'restored once');
});

test('M2: with the queue full of SOS calls a newer text is dropped, never an SOS; a newer SOS replaces only the oldest SOS', async () => {
  const { bridge, gateway, broker, advance } = setup();
  bridge.state.down = true;
  broker.publish(text('Doors', 1)); await flush();
  for (let i = 0; i < QUEUE_MAX; i += 1) { advance(1000); broker.publish(text('SOS', 10_000 + i)); }
  assert.equal(gateway.snapshot().every(e => e.kind === 'sos'), true);
  const before = gateway.stats().dropped;
  broker.publish(text('just a text', 99_999));
  assert.equal(gateway.snapshot().length, QUEUE_MAX); assert.equal(gateway.snapshot().every(e => e.kind === 'sos'), true, 'the text did not take an SOS place');
  assert.equal(gateway.stats().dropped, before + 1);
  broker.publish(text('SOS', 88_888));
  assert.equal(gateway.snapshot().length, QUEUE_MAX); assert.equal(gateway.snapshot().at(-1).kind, 'sos');
});
