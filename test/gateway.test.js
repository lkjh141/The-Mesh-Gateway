'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGateway, QUEUE_MAX } = require('../src/gateway');

const config = { nodes: { '!da5ad5d8': 'radio-sam', '!00000002': 'radio-val' }, sosWords: ['SOS'], positionEverySeconds: 30 };
const buf = o => Buffer.from(JSON.stringify(o));
const text = (t, id, from = 0xda5ad5d8) => buf({ type: 'text', from, id, payload: { text: t } });
const pos = (id, from = 0xda5ad5d8) => buf({ type: 'position', from, id, payload: { latitude_i: 463598000, longitude_i: 146234000 } });
const quiet = { warn() {}, error() {} };
const flush = () => new Promise(r => setImmediate(r));

function harness(answers = []) {
  const sent = []; let clock = 1_000_000; const timers = [];
  const client = { postEvent: async event => { sent.push(event); const a = answers.length ? answers.shift() : { status: 202, body: {} }; if (a instanceof Error) throw a; return a; } };
  const gw = createGateway({ config, client, logger: quiet, now: () => clock, setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; } });
  return { gw, sent, timers, tick: ms => { clock += ms; } };
}

test('a repeated mesh message is sent once; positions are held to one per device per interval; SOS is never held back', async () => {
  const { gw, sent, tick } = harness();
  gw.onMessage(text('Doors', 1)); gw.onMessage(text('Doors', 1));
  gw.onMessage(pos(2)); gw.onMessage(pos(3)); tick(31_000); gw.onMessage(pos(4));
  gw.onMessage(text('SOS', 5)); gw.onMessage(text('SOS', 6));
  await flush();
  assert.deepEqual(sent.map(e => e.kind), ['text', 'sos', 'sos', 'position', 'position'], 'the SOS calls go ahead of the waiting positions, in their own order, and the event in flight is never lost');
  assert.equal(gw.stats().ignored, 2);
});

test('the Bridge unreachable: events wait and are retried with growing pauses, the SOS first', async () => {
  const { gw, sent, timers } = harness([new Error('ECONNREFUSED'), new Error('ECONNREFUSED')]);
  gw.onMessage(text('Doors', 1)); await flush();
  gw.onMessage(text('SOS', 2)); await flush();
  assert.equal(timers.length, 1); assert.equal(timers[0].ms, 1000);
  timers.shift().fn(); await flush();
  assert.equal(timers[0].ms, 2000, 'the pause grows');
  timers.shift().fn(); await flush();
  assert.deepEqual(sent.slice(-2).map(e => e.kind), ['sos', 'text'], 'once the Bridge answers, the SOS goes first');
  assert.equal(gw.stats().waiting, 0);
});

test('a refused event is dropped and not retried; a refused key stops the gateway', async () => {
  const refused = harness([{ status: 403, body: { error: 'unknown_device' } }]);
  refused.gw.onMessage(text('Doors', 1)); await flush();
  assert.equal(refused.gw.stats().refused, 1); assert.equal(refused.gw.stats().waiting, 0); assert.equal(refused.timers.length, 0);
  const revoked = harness([{ status: 401, body: {} }]);
  revoked.gw.onMessage(text('Doors', 1)); await flush();
  assert.equal(revoked.gw.stats().stopped, true);
  revoked.gw.onMessage(text('again', 2)); await flush();
  assert.equal(revoked.sent.length, 1, 'nothing more is sent after the key is refused');
});

test('a full queue makes room by dropping old positions, never an SOS; oversized and broken frames are ignored', async () => {
  const { gw, tick } = harness([new Error('down')]);
  gw.onMessage(text('first', 0)); await flush();
  for (let i = 1; i < QUEUE_MAX + 20; i += 1) { tick(31_000); gw.onMessage(pos(i, i % 2 ? 0xda5ad5d8 : 2)); }
  gw.onMessage(text('SOS', 999));
  assert.equal(gw._queue.length, QUEUE_MAX);
  assert.equal(gw._queue[0].kind, 'sos');
  gw.onMessage(Buffer.alloc(9000, 0x7b)); gw.onMessage(Buffer.from('not json'));
  assert.ok(gw.stats().dropped > 0);
});
