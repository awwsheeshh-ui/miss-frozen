/**
 * Durable job ledger for Telegram-native scheduling.
 *
 * Why a ledger at all: native tasks cannot be cancelled, listed or retried,
 * run at most once, and vanish if they cannot be enqueued. So every scheduled
 * duty is also a row here, keyed by a deterministic `job_key` (unique), and:
 *   - a task only does work after it wins an atomic claim on the row
 *     (duplicate, stale or cancelled tasks become no-ops);
 *   - the domain row (activities, clone_pending, …) stays the source of truth,
 *     re-checked by the work function (session version, due time, status);
 *   - Telegram messages a job must send are stored in its payload outbox, so
 *     a retry resends only what did not go out and never settles twice;
 *   - the recovery task re-enqueues pending jobs, reclaims expired leases and
 *     backfills duties from the domain tables after an interruption.
 *
 * Enqueueing and updating this table are two steps and are NOT atomic. The
 * ledger row is written first (durable intent); if the enqueue fails, the row
 * stays `pending` and recovery enqueues it later.
 */

import { db, tasks } from 'sdk';
import { sql } from 'sdk/db';
import {
  unixNow, withinTaskHorizon, backoffSec, assertUnixSeconds, TASK_HORIZON_SEC,
  JOB_LEASE_SEC, MAX_JOB_ATTEMPTS,
} from './time.js';
import { TASK_FOR_TYPE } from './sources.js';

const RECOVERY_ENQUEUE_LIMIT = 8;   // native limit is 10 enqueues per run
const STALE_QUEUED_SEC = 30 * 60;
const PRUNE_AFTER_SEC = 7 * 24 * 3600;

let schemaReady = false;

/** Idempotent DDL, mirrors tgcloud/schema.js (the deploy migration applies it). */
export async function ensureSchedulingSchema() {
  if (schemaReady) return;
  await db.run(sql.raw(`CREATE TABLE IF NOT EXISTS scheduled_jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_key TEXT NOT NULL,
    job_type TEXT NOT NULL,
    user_id INTEGER,
    chat_id INTEGER,
    due_at INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    payload TEXT NOT NULL DEFAULT '{}',
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at INTEGER NOT NULL DEFAULT 0,
    lease_until INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    created_at INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL DEFAULT 0,
    completed_at INTEGER NOT NULL DEFAULT 0
  )`));
  await db.run(sql.raw('CREATE UNIQUE INDEX IF NOT EXISTS uidx_scheduled_jobs_key ON scheduled_jobs (job_key)'));
  await db.run(sql.raw('CREATE INDEX IF NOT EXISTS idx_scheduled_jobs_due ON scheduled_jobs (status, due_at)'));
  await db.run(sql.raw(`CREATE TABLE IF NOT EXISTS scheduler_locks (
    name TEXT PRIMARY KEY,
    lease_until INTEGER NOT NULL DEFAULT 0
  )`));
  // `cleanup.attempts` was added after the table existed; add it once.
  try {
    await db.run(sql.raw('ALTER TABLE cleanup ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0'));
  } catch (_) { /* column already present */ }
  // Last Telegram refusal for a row waiting to be deleted (shown by /cleanup).
  try {
    await db.run(sql.raw('ALTER TABLE cleanup ADD COLUMN last_error TEXT'));
  } catch (_) { /* column already present */ }
  schemaReady = true;
}

/** Error classification shared by every scheduled Telegram call. */
export function classifyError(error) {
  const code = Number(error?.code || 0);
  if (code === 429) {
    return { retry: true, retryAfter: Math.max(1, Number(error?.parameters?.retry_after || 0)) };
  }
  // 5xx and transport failures (no HTTP code) are temporary.
  if (!code || code >= 500) return { retry: true, retryAfter: 0 };
  // 400/403 and friends are permanent: blocked bot, deleted message, bad id.
  return { retry: false, retryAfter: 0 };
}

/** Marks a failure as temporary so the job is retried later. */
export class TemporaryFailure extends Error {
  constructor(cause) {
    super(cause?.description || cause?.message || 'temporary failure');
    this.name = 'TemporaryFailure';
    this.cause = cause;
    this.retryAfter = Number(cause?.parameters?.retry_after || 0);
  }
}

/**
 * Deliver a list of messages exactly as far as they have gone out. Each
 * successful send advances `payload.outboxIdx` and persists it, so a retry
 * resumes after the last delivered message. Permanent failures (blocked bot,
 * deleted chat) skip that message; temporary ones throw TemporaryFailure.
 */
export async function deliverOutbox(job, messages, sendOne) {
  const payload = job.payload;
  let idx = Number(payload.outboxIdx || 0);
  for (; idx < messages.length; idx += 1) {
    try {
      await sendOne(messages[idx]);
    } catch (e) {
      if (classifyError(e).retry) {
        await persistPayload(job);
        throw new TemporaryFailure(e);
      }
      console.error('[scheduling] permanent delivery failure, skipped', messages[idx].kind, e?.code || '', e?.description || e?.message || e);
    }
    payload.outboxIdx = idx + 1;
    await persistPayload(job);
  }
}

/** Persist the job's payload (outbox progress, prepared messages). */
export async function persistPayload(job) {
  await db.run(sql`
    UPDATE scheduled_jobs SET payload = ${JSON.stringify(job.payload)}, updated_at = ${unixNow()}
    WHERE job_key = ${job.key}
  `);
}

function parse(row) {
  let payload = {};
  try { payload = JSON.parse(row.payload || '{}'); } catch (_) { payload = {}; }
  return {
    key: row.job_key,
    type: row.job_type,
    userId: row.user_id,
    chatId: row.chat_id,
    dueAt: Number(row.due_at),
    status: row.status,
    attempts: Number(row.attempts || 0),
    payload,
  };
}

/**
 * Record a duty and, when it falls inside the task horizon, enqueue it now.
 * Idempotent: the same key is never inserted twice, and a finished job is
 * never reopened by a second call. Never throws to the caller; a failure is
 * logged and the row is left for recovery.
 */
export async function scheduleJob({ key, type, dueAt, userId = null, chatId = null, payload = {} }) {
  const t = unixNow();
  try {
    await ensureSchedulingSchema();
    const due = assertUnixSeconds(dueAt, 'dueAt');
    const ins = await db.run(sql`
      INSERT OR IGNORE INTO scheduled_jobs
        (job_key, job_type, user_id, chat_id, due_at, status, payload, created_at, updated_at)
      VALUES (${key}, ${type}, ${userId}, ${chatId}, ${due}, 'pending', ${JSON.stringify(payload)}, ${t}, ${t})
    `);
    // Enqueue when the row is new, or when an earlier enqueue was refused and
    // the job is still pending. A duplicate of a queued/finished job is a no-op.
    const isNew = (ins.rowsAffected || 0) > 0;
    const row = isNew ? null : await db.get(sql`SELECT status FROM scheduled_jobs WHERE job_key = ${key}`);
    if (withinTaskHorizon(due, t) && (isNew || (row && row.status === 'pending'))) {
      await enqueueJob(key, type, due);
    }
    return { key, queued: true };
  } catch (e) {
    console.error('[scheduling] schedule failed; recovery will reconcile', key, e?.message || e);
    return { key, queued: false };
  }
}

/** Enqueue one pending job. Returns false (row stays pending) when refused. */
export async function enqueueJob(key, type, dueAt) {
  const task = TASK_FOR_TYPE[type];
  if (!task) throw new Error(`no task for job type ${type}`);
  const t = unixNow();
  try {
    await tasks.enqueue(task, { jobKey: key }, { at: Math.max(dueAt, t) });
  } catch (e) {
    console.error('[scheduling] enqueue refused', task, e?.type || '', e?.message || e);
    return false;
  }
  await db.run(sql`
    UPDATE scheduled_jobs SET status = 'queued', updated_at = ${t}
    WHERE job_key = ${key} AND status = 'pending'
  `);
  return true;
}

/**
 * Win the right to run a job. Exactly one caller gets the row; the others
 * (duplicate tasks, retries of completed jobs, cancelled jobs) get null.
 * An expired lease is claimable again, which is how crashed runs recover.
 */
export async function claimJob(key) {
  const t = unixNow();
  const won = await db.run(sql`
    UPDATE scheduled_jobs
    SET status = 'processing', attempts = attempts + 1,
        lease_until = ${t + JOB_LEASE_SEC}, updated_at = ${t}
    WHERE job_key = ${key} AND next_attempt_at <= ${t} AND (
      status IN ('pending', 'queued')
      OR (status = 'processing' AND lease_until < ${t})
    )
  `);
  if (won.rowsAffected === 0) return null;
  const row = await db.get(sql`SELECT * FROM scheduled_jobs WHERE job_key = ${key}`);
  return row ? parse(row) : null;
}

export async function completeJob(key, status = 'completed') {
  const t = unixNow();
  await db.run(sql`
    UPDATE scheduled_jobs
    SET status = ${status}, completed_at = ${t}, updated_at = ${t}, lease_until = 0
    WHERE job_key = ${key} AND status = 'processing'
  `);
}

/** Leave the job pending for a later due time (session not due yet). */
export async function rescheduleJob(job, dueAt) {
  const t = unixNow();
  const due = assertUnixSeconds(dueAt, 'dueAt');
  await db.run(sql`
    UPDATE scheduled_jobs
    SET status = 'pending', due_at = ${due}, next_attempt_at = 0, lease_until = 0, updated_at = ${t},
        attempts = CASE WHEN attempts > 0 THEN attempts - 1 ELSE 0 END
    WHERE job_key = ${job.key} AND status = 'processing'
  `);
  if (withinTaskHorizon(due, t)) await enqueueJob(job.key, job.type, due);
}

/**
 * Record a failed attempt. Temporary failures back off (respecting Telegram's
 * retry_after) until MAX_JOB_ATTEMPTS; permanent failures end at once.
 */
export async function failJob(job, error, { retry, retryAfter = 0 }) {
  const t = unixNow();
  const message = String(error?.message || error?.description || error).slice(0, 300);
  if (retry && job.attempts < MAX_JOB_ATTEMPTS) {
    const next = t + backoffSec(job.attempts, retryAfter);
    await db.run(sql`
      UPDATE scheduled_jobs
      SET status = 'pending', next_attempt_at = ${next}, lease_until = 0,
          last_error = ${message}, updated_at = ${t}
      WHERE job_key = ${job.key} AND status = 'processing'
    `);
    return { final: false, nextAttemptAt: next };
  }
  await db.run(sql`
    UPDATE scheduled_jobs
    SET status = 'failed', last_error = ${message}, lease_until = 0, updated_at = ${t}, completed_at = ${t}
    WHERE job_key = ${job.key} AND status = 'processing'
  `);
  return { final: true };
}

/** Logical cancellation: the duty is obsolete (session replaced or finished). */
export async function cancelJob(key) {
  const t = unixNow();
  await db.run(sql`
    UPDATE scheduled_jobs SET status = 'cancelled', completed_at = ${t}, updated_at = ${t}
    WHERE job_key = ${key} AND status IN ('pending', 'queued')
  `);
}

/**
 * Run one job body under the ledger. `work(job)` returns:
 *   - undefined / {} → the job completes;
 *   - { stale: true } → nothing left to do, the job completes;
 *   - { reschedule: dueSec } → the domain row is not due yet.
 * Errors are classified: temporary ones retry, permanent ones fail the job.
 */
export async function runJob(key, work) {
  const job = await claimJob(key);
  if (!job) return { status: 'skipped' };
  try {
    const out = (await work(job)) || {};
    if (out.reschedule) {
      await rescheduleJob(job, out.reschedule);
      return { status: 'rescheduled' };
    }
    await completeJob(key, out.stale ? 'cancelled' : 'completed');
    return { status: out.stale ? 'stale' : 'done' };
  } catch (e) {
    const cls = e instanceof TemporaryFailure
      ? { retry: true, retryAfter: e.retryAfter }
      : classifyError(e);
    const result = await failJob(job, e, cls);
    console.error('[scheduling] job failed', key, result.final ? 'final' : 'will retry', e?.message || e);
    if (!result.final) {
      // Re-enqueue at the backoff time; recovery is only the safety net.
      await enqueueJob(key, job.type, result.nextAttemptAt);
    }
    return { status: result.final ? 'failed' : 'retry' };
  }
}

/** Single-run lease so overlapping recovery ticks cannot both act. */
export async function acquireLock(name, ttlSec = JOB_LEASE_SEC) {
  const t = unixNow();
  await db.run(sql`INSERT OR IGNORE INTO scheduler_locks (name, lease_until) VALUES (${name}, 0)`);
  const won = await db.run(sql`
    UPDATE scheduler_locks SET lease_until = ${t + ttlSec}
    WHERE name = ${name} AND lease_until < ${t}
  `);
  return won.rowsAffected > 0;
}

export async function releaseLock(name) {
  await db.run(sql`UPDATE scheduler_locks SET lease_until = 0 WHERE name = ${name}`);
}

/**
 * Recovery pass: reclaim abandoned work, re-enqueue due pending jobs (bounded),
 * drop finished records older than a week. Indexed queries only.
 */
export async function recoverJobs({ now = unixNow() } = {}) {
  await ensureSchedulingSchema();
  const report = { reclaimed: 0, staleQueued: 0, enqueued: 0, pruned: 0 };

  const expired = await db.run(sql`
    UPDATE scheduled_jobs SET status = 'pending', lease_until = 0, updated_at = ${now}
    WHERE status = 'processing' AND lease_until < ${now} AND attempts < ${MAX_JOB_ATTEMPTS}
  `);
  report.reclaimed = expired.rowsAffected || 0;
  await db.run(sql`
    UPDATE scheduled_jobs SET status = 'failed', lease_until = 0, completed_at = ${now}, updated_at = ${now}
    WHERE status = 'processing' AND lease_until < ${now} AND attempts >= ${MAX_JOB_ATTEMPTS}
  `);

  // A queued task that never ran (lost to a redeploy) becomes pending again.
  const stale = await db.run(sql`
    UPDATE scheduled_jobs SET status = 'pending', updated_at = ${now}
    WHERE status = 'queued' AND due_at < ${now - STALE_QUEUED_SEC}
  `);
  report.staleQueued = stale.rowsAffected || 0;

  const due = await db.all(sql`
    SELECT job_key, job_type, due_at FROM scheduled_jobs
    WHERE status = 'pending' AND next_attempt_at <= ${now} AND due_at <= ${now + TASK_HORIZON_SEC}
    ORDER BY due_at ASC LIMIT ${RECOVERY_ENQUEUE_LIMIT}
  `);
  for (const row of due || []) {
    if (await enqueueJob(row.job_key, row.job_type, Number(row.due_at))) report.enqueued += 1;
  }

  const pruned = await db.run(sql`
    DELETE FROM scheduled_jobs
    WHERE status IN ('completed', 'cancelled', 'failed') AND updated_at < ${now - PRUNE_AFTER_SEC}
  `);
  report.pruned = pruned.rowsAffected || 0;
  return report;
}
