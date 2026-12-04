'use strict';

// The gateway: mesh messages in, Bridge events out, with the rules that keep it calm on a busy mesh:
//   - a message seen twice (the mesh repeats them) is sent once (10 minutes of memory, at most 2,000 ids);
//   - a device's position is sent at most once per positionEverySeconds; an SOS or a text is never held back by that;
//   - at most 100 events wait; when the Bridge is unreachable they are retried with growing pauses, SOS first; when full the oldest positions go first, then the
//     oldest texts, and a waiting SOS only for a newer SOS when the whole queue is SOS calls;
//   - an answer the Bridge refused (400, 403, 409) is not retried, and is logged once with its reason; 401 stops the gateway (the key is wrong or revoked).

const { toEvent } = require('./mapping');

const SEEN_MS = 10 * 60_000;
const SEEN_MAX = 2000;
const QUEUE_MAX = 100;
const BACKOFF_MS = [1000, 2000, 5000, 10_000, 30_000];

function createGateway({ config, client, logger = console, now = Date.now, setTimer = setTimeout }) {
  const seen = new Map();
  const lastPosition = new Map();
  const queue = [];
  let sending = false; let attempt = 0; let stopped = false; let timer = null;
  const stats = { received: 0, ignored: 0, sent: 0, refused: 0, dropped: 0 };
  let lastReceivedAt = null;

  const remember = id => {
    const at = now();
    for (const [key, when] of seen) { if (at - when > SEEN_MS || seen.size > SEEN_MAX) seen.delete(key); else break; }
    seen.set(id, at);
  };

  function enqueue(event) {
    if (queue.length >= QUEUE_MAX) {
      // Room is made from the least important event: the oldest position first, then (for a text or an SOS) the oldest text. A waiting SOS is only ever
      // dropped for a newer SOS when the whole queue is SOS calls. A newer position or text that finds no room is the one dropped.
      let i = queue.findIndex(e => e.kind === 'position');
      if (i < 0 && event.kind !== 'position') i = queue.findIndex(e => e.kind === 'text');
      if (i >= 0) queue.splice(i, 1);
      else if (event.kind === 'sos') queue.shift();
      else { stats.dropped += 1; return; }
      stats.dropped += 1;
    }
    // an SOS goes ahead of everything but the SOS calls already waiting, so they keep their order
    if (event.kind === 'sos') { let i = 0; while (i < queue.length && queue[i].kind === 'sos') i += 1; queue.splice(i, 0, event); } else queue.push(event);
    if (!timer) void drain();   // during a pause after a failure, the pause decides when to try again
  }

  async function drain() {
    if (sending || stopped || !queue.length) return;
    sending = true;
    try {
      while (queue.length && !stopped) {
        // the event leaves the queue while it is being sent, so one that arrives meanwhile can never take its place; a failed send puts it back first
        const event = queue.shift();
        let answer;
        try { answer = await client.postEvent(event); } catch (error) {
          queue.unshift(event);
          const pause = BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)]; attempt += 1;
          logger.warn(`The Bridge could not be reached (${error.message}); trying again in ${pause / 1000} s. ${queue.length} waiting.`);
          timer = setTimer(() => { timer = null; void drain(); }, pause);
          return;
        }
        attempt = 0;
        if (answer.status === 202 || answer.status === 200) { stats.sent += 1; continue; }
        if (answer.status === 401) { queue.unshift(event); stopped = true; logger.error('The Bridge refused the API key (expired, revoked or for another session). Make a new key in the Bridge window and start the gateway again.'); return; }
        if (answer.status === 429) { queue.unshift(event); timer = setTimer(() => { timer = null; void drain(); }, 5000); return; }
        stats.refused += 1;
        logger.warn(`The Bridge refused a ${event.kind} event from ${event.deviceId}: ${answer.status} ${answer.body && answer.body.error ? answer.body.error : ''}. Is the device registered in the Bridge window?`);
      }
    } finally { sending = false; }
  }

  /** One raw MQTT message (a Buffer). Never throws. */
  function onMessage(buffer) {
    stats.received += 1; lastReceivedAt = now();
    let message;
    try { if (buffer.length > 8192) throw new Error('too large'); message = JSON.parse(buffer.toString('utf8')); } catch { stats.ignored += 1; return; }
    const mapped = toEvent(message, config);
    if (!mapped) { stats.ignored += 1; return; }
    if (mapped.messageId) { if (seen.has(mapped.messageId)) { stats.ignored += 1; return; } remember(mapped.messageId); }
    if (mapped.event.kind === 'position') {
      const at = now(); const last = lastPosition.get(mapped.event.deviceId) ?? -Infinity;
      if (at - last < config.positionEverySeconds * 1000) { stats.ignored += 1; return; }
      lastPosition.set(mapped.event.deviceId, at);
    }
    enqueue(mapped.event);
  }

  /** The waiting events, copied: written to disk before an update restarts the gateway. */
  const snapshot = () => queue.map(event => ({ ...event }));
  /** Puts events saved before a restart back, in their order; an SOS still goes ahead of the rest. */
  function restore(events) { for (const event of events) enqueue({ ...event }); }

  return {
    onMessage,
    snapshot,
    restore,
    openSos: () => queue.some(e => e.kind === 'sos'),
    lastReceivedAt: () => lastReceivedAt,
    stats: () => ({ ...stats, waiting: queue.length, stopped }),
    stop() { stopped = true; if (timer) clearTimeout(timer); },
    _queue: queue,
  };
}

module.exports = { createGateway, QUEUE_MAX };
