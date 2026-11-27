'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { toEvent, nodeIdOf, accuracyFromPrecision } = require('../src/mapping');

const config = { nodes: { '!da5ad5d8': 'radio-sam' }, sosWords: ['SOS', 'HELP', 'MAYDAY'] };
const text = (t, extra = {}) => ({ type: 'text', from: 0xda5ad5d8, sender: '!da5ad5d8', id: 42, payload: { text: t }, ...extra });

test('a text whose first word is an SOS word is an SOS; any other text is a message', () => {
  assert.deepEqual(toEvent(text('SOS at the FOH riser'), config).event, { deviceId: 'radio-sam', kind: 'sos' });
  assert.deepEqual(toEvent(text('help!'), config).event, { deviceId: 'radio-sam', kind: 'sos' }, 'case and punctuation do not matter');
  assert.deepEqual(toEvent(text('Doors in 5'), config).event, { deviceId: 'radio-sam', kind: 'text', text: 'Doors in 5' });
  assert.equal(toEvent(text('I need no help'), config).event.kind, 'text', 'only the first word counts');
});

test('a text is cleaned and capped; control and direction characters never reach the Bridge', () => {
  assert.equal(toEvent(text('a\u0000b‮c   d'), config).event.text, 'a b c d');
  assert.equal(toEvent(text('x'.repeat(1000)), config).event.text.length, 300);
  assert.equal(toEvent(text('   '), config), null);
});

test('a position becomes degrees with an accuracy from the precision bits; 0,0 (no fix) and impossible places are dropped', () => {
  const pos = (p) => ({ type: 'position', from: 0xda5ad5d8, id: 7, payload: p });
  assert.deepEqual(toEvent(pos({ latitude_i: 463598000, longitude_i: 146234000, precision_bits: 32 }), config).event, { deviceId: 'radio-sam', kind: 'position', lat: 46.3598, lon: 14.6234, accuracy: 1 });
  assert.equal(toEvent(pos({ latitude_i: 463598000, longitude_i: 146234000 }), config).event.accuracy, 30, 'no precision given: a cautious default');
  assert.equal(toEvent(pos({ latitude_i: 0, longitude_i: 0 }), config), null);
  assert.equal(toEvent(pos({ latitude_i: 950000000, longitude_i: 0 }), config), null);
  assert.equal(toEvent(pos({ latitude_i: '46', longitude_i: 14 }), config), null);
  assert.equal(accuracyFromPrecision(13), 5000, 'a coarse position is capped at what the Bridge accepts');
});

test('only configured nodes, only known message types, never a throw on junk', () => {
  assert.equal(toEvent(text('SOS', { sender: '!00000001', from: 1 }), config), null, 'a node that is not in the config sends nothing');
  for (const junk of [null, [], 'SOS', 42, {}, { type: 'text' }, { type: 'telemetry', from: 0xda5ad5d8, payload: { battery: 3 } }, text(42), { type: 'text', sender: '!da5ad5d8', payload: 'SOS' }]) assert.equal(toEvent(junk, config), null, JSON.stringify(junk));
  assert.equal(toEvent(text('SOS'), { ...config, nodes: { '!da5ad5d8': 'bad id!' } }), null, 'a device id the Bridge would refuse is not sent');
  assert.equal(nodeIdOf({ from: 255 }), '!000000ff');
  assert.equal(toEvent(text('SOS'), config).messageId, '!da5ad5d8:42');
});
