'use strict';

// When the gateway may install (plan 8.2 safeguard 2): no SOS or alert is open, no message is queued, nothing was received for 10 minutes, and, if the
// operator set quiet hours, it is inside them. Otherwise it waits and asks again in 15 minutes. Pure: the caller passes the facts.

const QUIET_FOR_MS = 10 * 60_000;
const RETRY_MS = 15 * 60_000;

/** "04:00-06:00" -> { from, to } in minutes; null for no window. A bad value is an error, never "always". */
function parseQuietHours(text) {
  if (text == null || text === '') return null;
  const m = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/.exec(String(text));
  if (!m) throw new Error('quietHours is a window like "04:00-06:00".');
  return { from: Number(m[1]) * 60 + Number(m[2]), to: Number(m[3]) * 60 + Number(m[4]) };
}

function insideQuietHours(window, date) {
  if (!window) return true;
  const minute = date.getHours() * 60 + date.getMinutes();
  return window.from <= window.to ? minute >= window.from && minute < window.to : minute >= window.from || minute < window.to;
}

/** @returns {{ ok: true } | { ok: false, reason: string }} */
function isSafeMoment({ openSos, queued, lastReceivedAt, now, quietHours = null, windowsWait = false }) {
  if (openSos) return { ok: false, reason: 'an SOS or alert is open' };
  if (queued > 0) return { ok: false, reason: 'messages are waiting to be sent' };
  if (Number.isFinite(lastReceivedAt) && now - lastReceivedAt < QUIET_FOR_MS) return { ok: false, reason: 'a message arrived in the last 10 minutes' };
  if (!insideQuietHours(quietHours, new Date(now))) return { ok: false, reason: 'outside the quiet hours' };
  if (windowsWait) return { ok: false, reason: 'waiting for the Windows 10 record of this version' };
  return { ok: true };
}

module.exports = { isSafeMoment, parseQuietHours, insideQuietHours, QUIET_FOR_MS, RETRY_MS };
