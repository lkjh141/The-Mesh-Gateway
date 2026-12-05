// M3: the soak. The real gateway and the real bridge client run for SOAK_MINUTES (30 by default; SOAK_SECONDS for a short local run) against a fake Bridge
// that goes down and comes back at random, with a steady stream of radio messages and a numbered SOS call now and then. Seeded, so a run can be repeated.
// It fails when: an SOS is lost or sent twice; the queue ever grows past its limit; the gateway stops; or the memory in use grows more than 25 % between
// the end of the first minute (or the first tenth of a short run) and the end, measured after a garbage collection (run with --expose-gc).
// It touches no network: no broker, no Bridge, nothing outside this process. It is not part of the required checks (.github/workflows/soak.yml).
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createGateway, QUEUE_MAX } = require('../src/gateway.js');
const { createBridgeClient } = require('../src/bridgeClient.js');
const { createFakeBridge, createFakeBroker } = require('../test/helpers/fakeBridge.js');

const seconds = Number(process.env.SOAK_SECONDS || (Number(process.env.SOAK_MINUTES || 30) * 60));
const seed = Number(process.env.SOAK_SEED || 20261204);
let a = seed >>> 0;
const rand = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

const config = { nodes: { '!da5ad5d8': 'radio-sam', '!00000002': 'radio-val', '!00000003': 'radio-kim' }, sosWords: ['SOS', 'HELP'], positionEverySeconds: 5 };
const froms = [0xda5ad5d8, 2, 3];
const bridge = createFakeBridge();
let worstQueue = 0;
const gateway = createGateway({ config, client: createBridgeClient({ host: '192.168.1.20', port: 57521, ca: 'unused' }, bridge.apiKey, bridge.request), logger: { warn() {}, error() {} } });
const broker = createFakeBroker(gateway);

let id = 1; let sosSent = 0; const sosIds = new Set();
const sosCount = () => bridge.accepted.filter(e => e.kind === 'sos').length;
const tick = setInterval(() => {
  for (let i = 0; i < 20; i += 1) {   // about 200 messages a second: far more than a real mesh
    const from = froms[Math.floor(rand() * froms.length)];
    if (rand() < 0.5) broker.publish({ type: 'position', from, id: id++, payload: { latitude_i: 463598000 + Math.floor(rand() * 1e5), longitude_i: 146234000, precision_bits: 16 } });
    else broker.publish({ type: 'text', from, id: id++, payload: { text: `message ${id}` } });
  }
  worstQueue = Math.max(worstQueue, gateway.snapshot().length);
}, 100);
const sosTimer = setInterval(() => { const from = froms[Math.floor(rand() * froms.length)]; sosIds.add(id); broker.publish({ type: 'text', from, id: id++, payload: { text: 'SOS' } }); sosSent += 1; }, 7000);
const outage = setInterval(() => { bridge.state.down = true; setTimeout(() => { bridge.state.down = false; }, 500 + Math.floor(rand() * 4000)); }, 15_000);

const heap = () => { if (global.gc) global.gc(); return process.memoryUsage().heapUsed; };
const warmupMs = Math.min(60_000, seconds * 100);
let baseline = 0;
setTimeout(() => { baseline = heap(); console.log(`baseline heap ${(baseline / 1048576).toFixed(1)} MB after ${(warmupMs / 1000).toFixed(0)} s`); }, warmupMs);

setTimeout(async () => {
  clearInterval(tick); clearInterval(sosTimer); clearInterval(outage);
  bridge.state.down = false;
  // let the queue drain: the longest retry pause is 30 s
  for (let i = 0; i < 400 && gateway.snapshot().length > 0; i += 1) await new Promise(r => setTimeout(r, 100));
  await new Promise(r => setTimeout(r, 300));
  const end = heap(); const stats = gateway.stats();
  const delivered = sosCount();
  const failures = [];
  if (delivered !== sosSent) failures.push(`SOS calls: ${sosSent} raised, ${delivered} delivered`);
  if (worstQueue > QUEUE_MAX) failures.push(`the queue reached ${worstQueue}, over its limit of ${QUEUE_MAX}`);
  if (stats.stopped) failures.push('the gateway stopped');
  if (stats.waiting > 0) failures.push(`${stats.waiting} events still waiting after the Bridge came back`);
  if (baseline && global.gc && end > baseline * 1.25) failures.push(`memory grew from ${(baseline / 1048576).toFixed(1)} MB to ${(end / 1048576).toFixed(1)} MB (over +25 %)`);
  console.log(`soak ${seconds} s: received ${stats.received}, sent ${stats.sent}, ignored ${stats.ignored}, dropped ${stats.dropped}; SOS ${delivered}/${sosSent}; worst queue ${worstQueue}; heap ${(baseline / 1048576).toFixed(1)} -> ${(end / 1048576).toFixed(1)} MB`);
  if (failures.length) { for (const f of failures) console.error(`FAIL: ${f}`); process.exit(1); }
  console.log('The soak passed.'); process.exit(0);
}, seconds * 1000);
