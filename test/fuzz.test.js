'use strict';

// M1: parser fuzzing. A seeded pseudo-random generator (no new dependency, the same run every time, so a failure can be repeated with its seed) feeds the
// mapping and the gateway's raw-message entry with valid, nearly valid and hostile input. The rules: nothing ever throws; an event that comes out always
// obeys the Bridge's own limits; a hostile frame never changes the gateway's counters in a way that loses an SOS.

const test = require('node:test');
const assert = require('node:assert/strict');
const { toEvent, DEVICE_ID, MAX_TEXT } = require('../src/mapping');
const { createGateway } = require('../src/gateway');

const SEED = Number(process.env.FUZZ_SEED || 20261204);
const ROUNDS = Number(process.env.FUZZ_ROUNDS || 20000);

/** mulberry32: small, fast, and good enough to vary input. */
function prng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const config = { nodes: { '!da5ad5d8': 'radio-sam', '!00000002': 'radio-val' }, sosWords: ['SOS', 'HELP'], positionEverySeconds: 30 };
const NASTY = ['', ' ', 'SOS', 'sos!', 'HELP me', '\u0000\u0001SOS', '​SOS', '‮SOS', 'Ａ'.repeat(10), '\n'.repeat(50), 'x'.repeat(5000), '💥'.repeat(400), '__proto__', 'constructor', '{"a":1}', '%s%s%n', '<script>', "'; drop table"];
const NUMBERS = [0, 1, -1, 0.5, NaN, Infinity, -Infinity, 2 ** 31, 2 ** 32, 2 ** 53, -(2 ** 53), 463598000, 1800000001, -900000001, 900000001, 1e308, '1', null, true, [], {}];

function pick(rand, list) { return list[Math.floor(rand() * list.length)]; }
function anyValue(rand, depth = 0) {
  const k = rand();
  if (k < 0.3) return pick(rand, NUMBERS);
  if (k < 0.6) return pick(rand, NASTY);
  if (k < 0.7) return null;
  if (depth > 2) return undefined;
  if (k < 0.85) return Array.from({ length: Math.floor(rand() * 4) }, () => anyValue(rand, depth + 1));
  const o = {}; for (let i = 0, n = Math.floor(rand() * 5); i < n; i += 1) o[pick(rand, ['type', 'from', 'sender', 'id', 'payload', 'text', '__proto__', 'constructor', 'latitude_i'])] = anyValue(rand, depth + 1);
  return o;
}
function nearlyValid(rand) {
  const type = pick(rand, ['text', 'position', 'nodeinfo', 'telemetry', pick(rand, NASTY)]);
  const message = { type, from: rand() < 0.5 ? 0xda5ad5d8 : pick(rand, NUMBERS), id: pick(rand, [1, 2, 3, pick(rand, NUMBERS)]), payload: {} };
  if (rand() < 0.3) message.sender = pick(rand, ['!da5ad5d8', '!DA5AD5D8', '!zzzzzzzz', pick(rand, NASTY)]);
  if (type === 'text' || rand() < 0.2) message.payload.text = rand() < 0.7 ? pick(rand, NASTY) : anyValue(rand);
  if (type === 'position' || rand() < 0.2) { message.payload.latitude_i = pick(rand, NUMBERS); message.payload.longitude_i = pick(rand, NUMBERS); message.payload.precision_bits = pick(rand, [0, 10, 16, 32, 33, -1, NaN, 1.5, 'x']); }
  if (rand() < 0.1) message.payload = anyValue(rand);
  return message;
}

function assertSafeEvent(mapped, where) {
  if (mapped === null) return;
  const { event } = mapped;
  assert.match(event.deviceId, DEVICE_ID, `${where}: device id obeys the Bridge rule`);
  assert.ok(['sos', 'text', 'position'].includes(event.kind), `${where}: kind`);
  if (event.kind === 'text') {
    assert.equal(typeof event.text, 'string'); assert.ok(event.text.length > 0 && event.text.length <= MAX_TEXT, `${where}: text length`);
    assert.doesNotMatch(event.text, /[\u0000-\u001f\u007f]/, `${where}: no control characters`);
  }
  if (event.kind === 'position') {
    assert.ok(event.lat >= -90 && event.lat <= 90 && event.lon >= -180 && event.lon <= 180, `${where}: coordinates in range`);
    assert.ok(!(event.lat === 0 && event.lon === 0), `${where}: 0,0 is "no fix"`);
    assert.ok(Number.isFinite(event.accuracy) && event.accuracy >= 1 && event.accuracy <= 5000, `${where}: accuracy in range`);
  }
  assert.equal(Object.getPrototypeOf(event), Object.prototype, `${where}: a plain object`);
}

test(`M1: toEvent never throws and only returns events within the Bridge's limits (seed ${SEED}, ${ROUNDS} rounds)`, () => {
  const rand = prng(SEED);
  let events = 0;
  for (let i = 0; i < ROUNDS; i += 1) {
    const input = rand() < 0.5 ? nearlyValid(rand) : anyValue(rand);
    let mapped;
    try { mapped = toEvent(input, config); } catch (error) { assert.fail(`toEvent threw on round ${i} (seed ${SEED}): ${error.message}\n${JSON.stringify(input)}`); }
    assertSafeEvent(mapped, `round ${i}`);
    if (mapped) events += 1;
  }
  assert.ok(events > ROUNDS / 50, 'the generator reaches the valid paths too, or the test proves nothing');
});

test('M1: the raw entry point survives broken, huge and hostile frames and keeps its books straight', async () => {
  const rand = prng(SEED + 1);
  const sent = [];
  const gw = createGateway({ config, client: { postEvent: async event => { sent.push(event); return { status: 202, body: {} }; } }, logger: { warn() {}, error() {} }, now: () => 1_000_000 + sent.length * 60_000 });
  const frames = [];
  for (let i = 0; i < 4000; i += 1) {
    const k = rand();
    if (k < 0.2) frames.push(Buffer.from(Array.from({ length: Math.floor(rand() * 64) }, () => Math.floor(rand() * 256))));
    else if (k < 0.3) frames.push(Buffer.alloc(8193 + Math.floor(rand() * 2000), 0x20));
    else if (k < 0.4) frames.push(Buffer.from('{"type":"text","from":3668333016,"id":1,"payload":{"text":"SOS"'.slice(0, Math.floor(rand() * 60))));
    else if (k < 0.5) frames.push(Buffer.from(JSON.stringify(anyValue(rand))));
    else frames.push(Buffer.from(JSON.stringify(nearlyValid(rand))));
  }
  for (const frame of frames) { assert.doesNotThrow(() => gw.onMessage(frame)); }
  await new Promise(r => setImmediate(r));
  const stats = gw.stats();
  assert.equal(stats.received, frames.length);
  assert.equal(stats.received, stats.ignored + stats.sent + stats.refused + stats.dropped + stats.waiting, 'every frame ends in exactly one of: ignored, sent, refused, dropped, waiting');
  for (const event of sent) assertSafeEvent({ event }, 'sent event');
  // A real SOS after all that noise still goes out.
  const before = sent.length;
  gw.onMessage(Buffer.from(JSON.stringify({ type: 'text', from: 0xda5ad5d8, id: 987654321, payload: { text: 'SOS' } })));
  await new Promise(r => setImmediate(r));
  assert.equal(sent.slice(before).filter(e => e.kind === 'sos').length, 1, 'the SOS is delivered after the noise');
});

test('M1: the generator itself is repeatable (the same seed gives the same input)', () => {
  const a = prng(7); const b = prng(7);
  for (let i = 0; i < 50; i += 1) assert.equal(JSON.stringify(nearlyValid(a)), JSON.stringify(nearlyValid(b)));
});
