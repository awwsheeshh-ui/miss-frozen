// Pure scheduling helpers: IST day maths, posting slots and distribution.
// No database, no Telegram, no network. Everything here is unit-tested.

import {
  IST_OFFSET_SEC, DEFAULT_SLOTS, DEFAULT_DAILY_LIMIT, MAX_DAILY_LIMIT, MAX_SLOTS,
} from './config.js';

const HHMM = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Shifts a unix time into IST wall-clock fields (as a Date in UTC space). */
function istDate(unixSec) {
  return new Date((Number(unixSec) + IST_OFFSET_SEC) * 1000);
}

export function istDayKey(unixSec) {
  return istDate(unixSec).toISOString().slice(0, 10);
}

/** Unix seconds at 00:00 IST of the given YYYY-MM-DD key. */
export function istDayStartSec(dayKey) {
  const [y, m, d] = String(dayKey).split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / 1000) - IST_OFFSET_SEC;
}

/** Unix seconds for an IST wall-clock time on a day key. */
export function istToUnix(dayKey, hhmm) {
  const match = HHMM.exec(String(hhmm));
  if (!match) throw new Error(`bad time "${hhmm}"`);
  return istDayStartSec(dayKey) + (Number(match[1]) * 60 + Number(match[2])) * 60;
}

/** "7:30 PM IST", from a unix time. */
export function formatIstTime(unixSec) {
  const d = istDate(unixSec);
  const h24 = d.getUTCHours();
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${h12}:${mm} ${h24 < 12 ? 'AM' : 'PM'} IST`;
}

/** "Sat 2 Jan, 7:30 PM IST", from a unix time. */
export function formatIstWhen(unixSec) {
  const d = istDate(unixSec);
  return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}, ${formatIstTime(unixSec)}`;
}

/**
 * Parses a slot list such as "09:00, 13:00 19:30". Returns sorted unique
 * "HH:MM" strings, or throws with a message the owner can read.
 */
export function parseSlots(text) {
  const parts = String(text || '').split(/[\s,;]+/).filter(Boolean);
  if (!parts.length) throw new Error('Send at least one time, for example 09:00, 13:00, 19:30.');
  if (parts.length > MAX_SLOTS) throw new Error(`Use at most ${MAX_SLOTS} time slots.`);
  const normal = [];
  for (const part of parts) {
    const match = HHMM.exec(part);
    if (!match) throw new Error(`"${part}" is not a time. Use 24-hour HH:MM, for example 19:30.`);
    normal.push(`${match[1].padStart(2, '0')}:${match[2]}`);
  }
  return [...new Set(normal)].sort();
}

/** Parses a daily limit; throws with a readable message when out of range. */
export function parseDailyLimit(text) {
  const n = Number(String(text || '').trim());
  if (!Number.isInteger(n) || n < 1 || n > MAX_DAILY_LIMIT) {
    throw new Error(`The daily limit must be a whole number from 1 to ${MAX_DAILY_LIMIT}.`);
  }
  return n;
}

/**
 * Turns a typed time into unix seconds, in IST.
 *   "19:30"           → the next 19:30 IST that is still in the future
 *   "25.12 19:30"     → that day and time (DD.MM HH:MM, current year or next)
 *   "2027-01-05 09:00" → exact date and time
 * Returns null when the text is not a time or is not in the future.
 */
export function parseTimeInput(text, nowSec) {
  const s = String(text || '').trim();
  let match;
  let dayKey;
  if ((match = /^(\d{4})-(\d{2})-(\d{2})\s+(\d{1,2}:\d{2})$/.exec(s))) {
    dayKey = `${match[1]}-${match[2]}-${match[3]}`;
    const at = istToUnixSafe(dayKey, match[4]);
    return at && at > nowSec ? at : null;
  }
  if ((match = /^(\d{1,2})\.(\d{1,2})\s+(\d{1,2}:\d{2})$/.exec(s))) {
    const year = istDayKey(nowSec).slice(0, 4);
    dayKey = `${year}-${match[2].padStart(2, '0')}-${match[1].padStart(2, '0')}`;
    let at = istToUnixSafe(dayKey, match[3]);
    if (at && at <= nowSec) at = istToUnixSafe(`${Number(year) + 1}${dayKey.slice(4)}`, match[3]);
    return at && at > nowSec ? at : null;
  }
  if ((match = /^(\d{1,2}:\d{2})$/.exec(s))) {
    const today = istToUnixSafe(istDayKey(nowSec), match[1]);
    if (today && today > nowSec) return today;
    // Noon IST of the current day, plus a day, names the next IST day key safely.
    const nextDay = istDayKey(istDayStartSec(istDayKey(nowSec)) + 43200 + 86400);
    return istToUnixSafe(nextDay, match[1]);
  }
  return null;
}

function istToUnixSafe(dayKey, hhmm) {
  try { return istToUnix(dayKey, hhmm); } catch (_) { return null; }
}

/**
 * Plans `count` publish times, in order, after `afterSec` (and after `nowSec`).
 *
 * Each IST day offers the first `min(limit, slots.length)` slots. A slot is
 * skipped if it is already taken by a queued pin, or if that day already holds
 * `limit` pins. Existing schedules are never moved.
 *
 * @param {object} p
 * @param {number} p.nowSec
 * @param {number} [p.afterSec]     the new pins start after this time
 * @param {string[]} p.slots        "HH:MM" IST, sorted
 * @param {number} p.limit          pins per IST day
 * @param {number} p.count          how many times to plan
 * @param {number[]} [p.taken]      unix times already scheduled
 * @returns {number[]} unix seconds, ascending
 */
export function planTimes({ nowSec, afterSec = 0, slots, limit, count, taken = [] }) {
  const n = Math.max(0, Math.floor(count));
  if (!n) return [];
  const usable = (Array.isArray(slots) && slots.length ? [...slots] : [...DEFAULT_SLOTS]).sort();
  const perDay = Math.max(1, Math.min(Number(limit) || DEFAULT_DAILY_LIMIT, usable.length));
  const floor = Math.max(Number(nowSec) || 0, Number(afterSec) || 0);
  const takenSet = new Set(taken.map(Number));
  const perDayCount = new Map();
  for (const t of takenSet) {
    const key = istDayKey(t);
    perDayCount.set(key, (perDayCount.get(key) || 0) + 1);
  }
  const out = [];
  let dayStart = istDayStartSec(istDayKey(floor));
  for (let day = 0; day < 800 && out.length < n; day += 1) {
    const dayKey = istDayKey(dayStart + 43200);
    const used = perDayCount.get(dayKey) || 0;
    if (used < perDay) {
      let room = perDay - used;
      for (const hhmm of usable) {
        if (room <= 0 || out.length >= n) break;
        const at = istToUnix(dayKey, hhmm);
        if (at <= floor || takenSet.has(at)) continue;
        out.push(at);
        takenSet.add(at);
        room -= 1;
      }
    }
    dayStart += 86400;
  }
  if (out.length < n) throw new Error('Could not find free publish times in the next two years.');
  return out;
}

export function normaliseLimit(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= MAX_DAILY_LIMIT ? n : DEFAULT_DAILY_LIMIT;
}
