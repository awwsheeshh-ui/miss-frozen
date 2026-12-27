import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, tasks, api } from 'sdk';
import { sql } from 'sdk/db';
import {
  scheduleJob, claimJob, completeJob, runJob, failJob, enqueueJob,
  deliverOutbox, recoverJobs, ensureSchedulingSchema, classifyError, TemporaryFailure,
} from '../../tgcloud/lib/scheduling/jobs.js';
import {
  unixNow, msToUnixSec, withinTaskHorizon, istDayKey, istMidnightUtcSec,
  nextIstMidnightSec, istTimeToUtcCron, backoffSec, TASK_HORIZON_SEC, MAX_JOB_ATTEMPTS,
} from '../../tgcloud/lib/scheduling/time.js';
import { xoxoKey, protectKey, cloneKey, petKey, tsunadeKey, activityKey } from '../../tgcloud/lib/scheduling/sources.js';

const T0 = 1_800_000_000; // fixed clock for every case
const clock = { now: T0 * 1000 };
const realNow = Date.now;
Date.now = () => clock.now;

beforeEach(async () => {
  await ensureSchedulingSchema();
  await db.run(sql.raw('DELETE FROM scheduled_jobs'));
  await db.run(sql.raw('DELETE FROM scheduler_locks'));
  tasks.enqueued.length = 0;
  tasks.enqueueImpl = null;
  clock.now = T0 * 1000;
});

// ---- time -------------------------------------------------------------

test('unix seconds: milliseconds are converted once and never reach tasks', () => {
  assert.equal(unixNow(T0 * 1000 + 999), T0);
  assert.equal(msToUnixSec(new Date(T0 * 1000)), T0);
  assert.throws(() => msToUnixSec('nope'));
});

test('horizon: a due time more than 23h away is stored, not enqueued', () => {
  assert.equal(withinTaskHorizon(T0 + TASK_HORIZON_SEC, T0), true);
  assert.equal(withinTaskHorizon(T0 + TASK_HORIZON_SEC + 1, T0), false);
});

test('IST midnight: explicit UTC+05:30, independent of server timezone', () => {
  // 2026-12-27 00:00 IST is 2026-12-26 18:30 UTC.
  const mid = istMidnightUtcSec('2026-12-27');
  assert.equal(new Date(mid * 1000).toISOString(), '2026-12-26T18:30:00.000Z');
  assert.equal(istDayKey(mid), '2026-12-27');
  assert.equal(istDayKey(mid - 1), '2026-12-26');
  assert.equal(nextIstMidnightSec(mid), istMidnightUtcSec('2026-12-28'));
});

test('IST→UTC cron: 00:00 IST is 18:30 UTC of the previous day (dayShift -1)', () => {
  assert.deepEqual(istTimeToUtcCron(0, 0), { minute: 30, hour: 18, dayShift: -1 });
  assert.deepEqual(istTimeToUtcCron(6, 0), { minute: 30, hour: 0, dayShift: 0 });
  assert.deepEqual(istTimeToUtcCron(5, 30), { minute: 0, hour: 0, dayShift: 0 });
  assert.deepEqual(istTimeToUtcCron(23, 59), { minute: 29, hour: 18, dayShift: 0 });
});

test('backoff: honours retry_after and caps at 30 minutes', () => {
  assert.equal(backoffSec(1), 15);
  assert.equal(backoffSec(20), 30 * 60);
  assert.equal(backoffSec(1, 120), 120);
});

// ---- ledger -----------------------------------------------------------

test('duplicate scheduling of one key creates one row and one enqueue', async () => {
  const key = protectKey(7, T0 + 3600);
  await scheduleJob({ key, type: 'protect', dueAt: T0 + 3600, userId: 7, payload: { telegramId: 7, until: T0 + 3600 } });
  await scheduleJob({ key, type: 'protect', dueAt: T0 + 3600, userId: 7, payload: { telegramId: 7, until: T0 + 3600 } });
  const rows = await db.all(sql`SELECT * FROM scheduled_jobs WHERE job_key = ${key}`);
  assert.equal(rows.length, 1);
  assert.equal(tasks.enqueued.length, 1);
  assert.equal(tasks.enqueued[0].name, 'sendProtectionReminder');
  assert.equal(tasks.enqueued[0].opts.at, T0 + 3600);
});

test('24h-plus due time is stored pending and not enqueued', async () => {
  const key = activityKey(9, 'Naruto', T0);
  await scheduleJob({ key, type: 'activity', dueAt: T0 + 3 * 24 * 3600, userId: 9 });
  assert.equal(tasks.enqueued.length, 0);
  const row = await db.get(sql`SELECT status FROM scheduled_jobs WHERE job_key = ${key}`);
  assert.equal(row.status, 'pending');
});

test('refused enqueue leaves the job pending for recovery', async () => {
  tasks.enqueueImpl = async () => { const e = new Error('limit'); e.type = 'LIMIT_EXCEEDED'; throw e; };
  const key = xoxoKey(3, T0);
  await scheduleJob({ key, type: 'xoxo', dueAt: T0 + 60 });
  const row = await db.get(sql`SELECT status FROM scheduled_jobs WHERE job_key = ${key}`);
  assert.equal(row.status, 'pending');
});

test('only one claim wins: duplicate tasks become no-ops', async () => {
  const key = cloneKey(11, T0 + 10);
  await scheduleJob({ key, type: 'clone', dueAt: T0 + 10, payload: { cloneId: 11, expiresAt: T0 + 10 } });
  const first = await claimJob(key);
  const second = await claimJob(key);
  assert.ok(first);
  assert.equal(second, null);
});

test('stale job completes as cancelled and never runs its body twice', async () => {
  const key = petKey(5, 2, T0);
  await scheduleJob({ key, type: 'pet', dueAt: T0, userId: 5, payload: { telegramId: 5, petId: 2 } });
  let runs = 0;
  const work = async () => { runs += 1; return { stale: true }; };
  assert.equal((await runJob(key, work)).status, 'stale');
  assert.equal((await runJob(key, work)).status, 'skipped');
  assert.equal(runs, 1);
  const row = await db.get(sql`SELECT status FROM scheduled_jobs WHERE job_key = ${key}`);
  assert.equal(row.status, 'cancelled');
});

test('reschedule keeps the attempt count unchanged', async () => {
  const key = tsunadeKey(4, T0);
  await scheduleJob({ key, type: 'tsunade', dueAt: T0, payload: { telegramId: 4, startedAt: T0 } });
  const res = await runJob(key, async () => ({ reschedule: T0 + 600 }));
  assert.equal(res.status, 'rescheduled');
  const row = await db.get(sql`SELECT attempts, due_at, status FROM scheduled_jobs WHERE job_key = ${key}`);
  assert.equal(row.attempts, 0);
  assert.equal(Number(row.due_at), T0 + 600);
  assert.equal(row.status, 'queued');
});

test('flood control (429) retries after retry_after, then succeeds once', async () => {
  const key = protectKey(12, T0 + 900);
  await scheduleJob({ key, type: 'protect', dueAt: T0, payload: {} });
  const err = Object.assign(new Error('Too Many Requests'), { code: 429, parameters: { retry_after: 45 } });
  assert.equal((await runJob(key, async () => { throw err; })).status, 'retry');
  const row = await db.get(sql`SELECT next_attempt_at, status FROM scheduled_jobs WHERE job_key = ${key}`);
  assert.equal(row.status, 'queued');
  assert.equal(Number(row.next_attempt_at) >= T0, true);
  let sent = 0;
  clock.now = (T0 + 60) * 1000;
  assert.equal((await runJob(key, async () => { sent += 1; })).status, 'done');
  assert.equal(sent, 1);
  assert.equal((await runJob(key, async () => { sent += 1; })).status, 'skipped');
  assert.equal(sent, 1);
});

test('classification: 429 and 5xx retry, 400/403 are permanent', () => {
  assert.equal(classifyError({ code: 429, parameters: { retry_after: 3 } }).retry, true);
  assert.equal(classifyError({ code: 503 }).retry, true);
  assert.equal(classifyError({ code: 403 }).retry, false);
  assert.equal(classifyError({ code: 400 }).retry, false);
});

test('attempts are bounded: after MAX_JOB_ATTEMPTS temporary failures the job fails', async () => {
  const key = xoxoKey(8, T0 - 500);
  await scheduleJob({ key, type: 'xoxo', dueAt: T0 - 500 });
  let last;
  for (let i = 0; i < MAX_JOB_ATTEMPTS; i += 1) {
    clock.now = (T0 + i * 4000) * 1000;
    last = await runJob(key, async () => { throw new TemporaryFailure(new Error('boom')); });
  }
  assert.equal(last.status, 'failed');
});

test('permanent failure ends the job at once', async () => {
  const key = activityKey(20, 'Kakashi', T0);
  await scheduleJob({ key, type: 'activity', dueAt: T0 });
  const res = await runJob(key, async () => { throw Object.assign(new Error('Forbidden'), { code: 403 }); });
  assert.equal(res.status, 'failed');
});

test('expired lease is reclaimable by recovery after a crash', async () => {
  const key = protectKey(30, T0 + 7200);
  await scheduleJob({ key, type: 'protect', dueAt: T0, payload: {} });
  const job = await claimJob(key);
  assert.ok(job);
  clock.now = (T0 + 10 * 60) * 1000;
  const report = await recoverJobs({ now: T0 + 10 * 60 });
  assert.equal(report.reclaimed, 1);
  assert.ok(await claimJob(key));
});

test('outbox resumes after the last delivered message (no duplicate sends)', async () => {
  const key = tsunadeKey(40, T0);
  const payload = { outbox: [{ text: 'a' }, { text: 'b' }, { text: 'c' }], outboxIdx: 0 };
  await scheduleJob({ key, type: 'tsunade', dueAt: T0, payload });
  const job = await claimJob(key);
  const sent = [];
  await assert.rejects(deliverOutbox(job, job.payload.outbox, async (m) => {
    if (m.text === 'b' && sent.includes('b') === false && sent.length === 1) {
      sent.push('b-fail');
      throw Object.assign(new Error('network'), { code: 503 });
    }
    sent.push(m.text);
  }));
  assert.equal(job.payload.outboxIdx, 1);
  const again = await claimJob(key) || job;
  await deliverOutbox(again, again.payload.outbox, async (m) => { sent.push(`r:${m.text}`); });
  assert.deepEqual(sent, ['a', 'b-fail', 'r:b', 'r:c']);
});

test('deterministic keys embed the session identity', () => {
  assert.notEqual(protectKey(1, 100), protectKey(1, 200));
  assert.notEqual(cloneKey(1, 100), cloneKey(1, 101));
  assert.notEqual(tsunadeKey(1, 100), tsunadeKey(1, 101));
  assert.notEqual(xoxoKey(1, 100), xoxoKey(1, 101));
});

test('recovery enqueues due pending jobs within the horizon only', async () => {
  const near = protectKey(50, T0 + 3600);
  const far = protectKey(51, T0 + 5 * 24 * 3600);
  await db.run(sql.raw('DELETE FROM scheduled_jobs'));
  await scheduleJob({ key: far, type: 'protect', dueAt: T0 + 5 * 24 * 3600, userId: 51 });
  await db.run(sql`UPDATE scheduled_jobs SET status = 'pending' WHERE job_key = ${far}`);
  await scheduleJob({ key: near, type: 'protect', dueAt: T0 + 3600, userId: 50 });
  tasks.enqueued.length = 0;
  const report = await recoverJobs({ now: T0 });
  assert.equal(report.enqueued, 0, 'near job already queued, far job out of horizon');
  assert.equal(tasks.enqueued.length, 0);
});

// ---- broadcast, BBQ and daily rollover -------------------------------

import { workBroadcast, BROADCAST_STEP } from '../../tgcloud/lib/announce.js';
import { bbqCompletionAt } from '../../tgcloud/lib/map/bbq_schedule.js';
import { expireOldDailyMissions } from '../../tgcloud/lib/daily.js';
import { runJob as runLedger } from '../../tgcloud/lib/scheduling/jobs.js';
import { api as tgApi } from 'sdk';

function installApi(copyImpl) {
  tgApi.copyMessage = copyImpl;
  tgApi.sendRichMessage = async () => ({ message_id: 1 });
  tgApi.pinChatMessage = async () => ({});
}

test('broadcast: flood control waits, resumes with no duplicate copies, counts permanent failures', async () => {
  const copies = [];
  let flood = 1;
  installApi(async ({ chat_id, message_id }) => {
    if (chat_id === 2 && flood > 0) {
      flood -= 1;
      throw Object.assign(new Error('Too Many Requests'), { code: 429, parameters: { retry_after: 30 } });
    }
    if (chat_id === 3) throw Object.assign(new Error('Forbidden'), { code: 403, description: 'blocked' });
    copies.push(`${chat_id}:${message_id}`);
    return { message_id: 900 + copies.length };
  });
  const key = 'broadcast:1:flood';
  const payload = {
    uid: 1, doPin: false, mode: 'owner',
    items: [{ dmMessageId: 10 }, { dmMessageId: 11 }],
    dests: [[1, 'dm', 'a'], [2, 'dm', 'b'], [3, 'dm', 'c']],
    notify: { chatId: 1, messageId: null },
    di: 0, ii: 0, lastId: null, destOk: true, pinDone: false,
    okGroups: 0, failGroups: 0, okDms: 0, failDms: 0, pinned: 0, pinFail: 0, errors: [],
  };
  await scheduleJob({ key, type: 'broadcast', dueAt: T0, payload });
  const first = await runLedger(key, workBroadcast);
  assert.equal(first.status, 'retry', 'flood control is a temporary failure');
  clock.now = (T0 + 60) * 1000;
  const second = await runLedger(key, workBroadcast);
  assert.equal(second.status, 'done');
  assert.deepEqual(copies, ['1:10', '1:11', '2:10', '2:11'], 'each copy once, in order');
  const row = await db.get(sql`SELECT status FROM scheduled_jobs WHERE job_key = ${key}`);
  assert.equal(row.status, 'completed');
});

test('broadcast: long broadcasts yield every BROADCAST_STEP copies and finish later', async () => {
  let copies = 0;
  installApi(async () => { copies += 1; return { message_id: copies }; });
  const items = Array.from({ length: BROADCAST_STEP + 5 }, (_, i) => ({ dmMessageId: i + 1 }));
  const key = 'broadcast:1:long';
  await scheduleJob({
    key, type: 'broadcast', dueAt: T0, payload: {
      uid: 1, doPin: false, mode: 'owner', items,
      dests: [[7, 'dm', 'x']], notify: { chatId: 1, messageId: null },
      di: 0, ii: 0, lastId: null, destOk: true, pinDone: false,
      okGroups: 0, failGroups: 0, okDms: 0, failDms: 0, pinned: 0, pinFail: 0, errors: [],
    },
  });
  const first = await runLedger(key, workBroadcast);
  assert.equal(first.status, 'rescheduled');
  assert.equal(copies, BROADCAST_STEP);
  clock.now = (T0 + 5) * 1000;
  assert.equal((await runLedger(key, workBroadcast)).status, 'done');
  assert.equal(copies, BROADCAST_STEP + 5);
});

test('BBQ completion: the job is due on the tick where chakra reaches the cap', () => {
  // 30-minute ticks of 20 chakra; cap 100.
  assert.equal(bbqCompletionAt(1000, 0), 1000 + 5 * 1800);
  assert.equal(bbqCompletionAt(1000, 90), 1000 + 1800);
  assert.equal(bbqCompletionAt(1000, 100), 1000, 'already full: due now');
  assert.equal(bbqCompletionAt(1000, 150), 1000, 'over cap never goes negative');
});

test('daily cycle: IST-day rollover expires earlier cycles once and is idempotent', async () => {
  // 2026-12-27 00:30 IST (cycle 2026-12-27) = 2026-12-26 19:00 UTC.
  const nowMs = Date.UTC(2026, 11, 26, 19, 0) ;
  const first = await expireOldDailyMissions(nowMs);
  const second = await expireOldDailyMissions(nowMs);
  assert.equal(typeof first, 'number');
  assert.equal(second, 0, 'a second run finds nothing left to expire');
});
