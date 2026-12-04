'use strict';

// The waiting events are written to disk before an update restarts the gateway, so a restart loses no message (plan 8.2, tested). The write is atomic:
// a temporary file in the same folder, flushed, then renamed over the old one, so a power cut leaves either the old file or the new one, never half of one.

const fs = require('node:fs');
const path = require('node:path');

const MAX_BYTES = 1_000_000;

function saveQueue(file, events, ops = fs) {
  const tmp = `${file}.${process.pid}.tmp`;
  const data = JSON.stringify({ version: 1, events });
  if (Buffer.byteLength(data) > MAX_BYTES) throw new Error('The waiting events are too large to save.');
  const fd = ops.openSync(tmp, 'w', 0o600);
  try { ops.writeSync(fd, data); ops.fsyncSync(fd); } finally { ops.closeSync(fd); }
  ops.renameSync(tmp, file);
  return events.length;
}

/** Returns the saved events and removes the file, so they are restored once. A missing or damaged file gives []. */
function takeQueue(file, ops = fs) {
  let text;
  try { text = ops.readFileSync(file, 'utf8'); } catch { return []; }
  try { ops.unlinkSync(file); } catch { /* already gone */ }
  try {
    const parsed = JSON.parse(text);
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.events)) return [];
    return parsed.events.filter(e => e && typeof e === 'object' && ['sos', 'text', 'position'].includes(e.kind) && typeof e.deviceId === 'string').slice(0, 100);
  } catch { return []; }
}

module.exports = { saveQueue, takeQueue, queueFileIn: dir => path.join(dir, 'waiting-events.json') };
