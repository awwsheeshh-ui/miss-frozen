/**
 * Timestamp and calendar helpers for scheduling.
 *
 * Units, used everywhere in the bot:
 *   - Unix SECONDS for every persisted due time and every `tasks` value
 *     (`tasks.enqueue(..., { at })` is refused for milliseconds).
 *   - JavaScript `Date.now()` is milliseconds: convert it once, here.
 *   - IST (UTC+05:30, no DST) is computed from an explicit offset. Native
 *     cron schedules are UTC, so IST wall-clock times are converted with
 *     `istTimeToUtcCron` before they are written to tgcloud.jsonc.
 *   - Nothing here reads the server's local timezone.
 */

/** Telegram's task horizon is 24 h; keep a margin for clock skew. */
export const TASK_HORIZON_SEC = 23 * 3600;

/** How long a claimed job may run before recovery treats it as abandoned. */
export const JOB_LEASE_SEC = 300;

/** Bounded application-level retries for temporary failures. */
export const MAX_JOB_ATTEMPTS = 5;

export const IST_OFFSET_SEC = 5 * 3600 + 30 * 60;

/** Values above this are milliseconds, not seconds (year ≈ 5138 in seconds). */
const MILLISECOND_THRESHOLD = 1e11;

/** Unix seconds for "now" (or for an explicit millisecond clock reading). */
export function unixNow(nowMs = Date.now()) {
  return Math.floor(nowMs / 1000);
}

/** Convert a millisecond timestamp (or Date) to Unix seconds. */
export function msToUnixSec(value) {
  const ms = value instanceof Date ? value.getTime() : Number(value);
  if (!Number.isFinite(ms)) throw new TypeError(`not a timestamp: ${value}`);
  return Math.floor(ms / 1000);
}

/**
 * Validate a value that must be Unix seconds before it reaches a task or a
 * database due column. Returns the integer; throws on milliseconds, NaN and
 * negative values so a unit mistake fails loudly in tests instead of firing
 * years late in production.
 */
export function assertUnixSeconds(value, label = 'timestamp') {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new TypeError(`${label} must be a non-negative integer (unix seconds)`);
  if (n >= MILLISECOND_THRESHOLD) throw new TypeError(`${label} looks like milliseconds: ${n}`);
  return n;
}

/** True when a due time can be handed to a native task right now. */
export function withinTaskHorizon(dueSec, nowSec) {
  return dueSec - nowSec <= TASK_HORIZON_SEC;
}

/** `YYYY-MM-DD` of the IST calendar day that contains `unixSec`. */
export function istDayKey(unixSec) {
  return new Date((unixSec + IST_OFFSET_SEC) * 1000).toISOString().slice(0, 10);
}

/**
 * Unix seconds of IST midnight that starts the IST day `dayKey`
 * (`YYYY-MM-DD`). Example: '2026-12-27' → 18:30 UTC on 2026-12-26.
 */
export function istMidnightUtcSec(dayKey) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dayKey));
  if (!m) throw new TypeError(`bad day key: ${dayKey}`);
  const utcMidnight = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 1000;
  return utcMidnight - IST_OFFSET_SEC;
}

/** Unix seconds of the next IST midnight strictly after `unixSec`. */
export function nextIstMidnightSec(unixSec) {
  const next = addDays(istDayKey(unixSec), 1);
  return istMidnightUtcSec(next);
}

function addDays(dayKey, days) {
  const [y, mo, d] = dayKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, mo - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

/**
 * Convert an IST wall-clock time to the UTC minute/hour of a native daily cron.
 * IST is UTC+05:30, so the UTC clock time can fall on the previous UTC day
 * (IST 00:00 → 18:30 UTC the day before). `dayShift` is -1 in that case. A
 * daily cron ignores the day, so `hour`/`minute` alone is the schedule; a
 * weekday- or day-of-month-restricted schedule must apply `dayShift` itself.
 */
export function istTimeToUtcCron(istHour, istMinute = 0) {
  if (!Number.isInteger(istHour) || istHour < 0 || istHour > 23) throw new RangeError('istHour');
  if (!Number.isInteger(istMinute) || istMinute < 0 || istMinute > 59) throw new RangeError('istMinute');
  const raw = istHour * 60 + istMinute - 330;
  const total = ((raw % 1440) + 1440) % 1440;
  return {
    minute: total % 60,
    hour: Math.floor(total / 60),
    dayShift: raw < 0 ? -1 : 0,
  };
}

/**
 * Retry delay for a temporary failure. Telegram's `retry_after` wins when it
 * is larger; otherwise exponential backoff capped at 30 minutes.
 */
export function backoffSec(attempts, retryAfterSec = 0) {
  const exp = Math.min(30 * 60, 15 * 2 ** Math.max(0, attempts - 1));
  return Math.max(Number(retryAfterSec) || 0, exp);
}
