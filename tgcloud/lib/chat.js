import { db, BotApiError } from 'sdk';
import { api } from './message_api.js';
import { sql } from 'sdk/db';
import { ensureSchedulingSchema, classifyError } from './scheduling/jobs.js';
import { unixNow, backoffSec } from './scheduling/time.js';
import { CLEAN_AFTER } from './cleanup_track.js';

export { CLEAN_AFTER };

export async function trackUser(user) {
  await db.run(sql`INSERT OR IGNORE INTO users (telegram_id, balance) VALUES (${user.id}, 0)`);
  await db.run(sql`UPDATE users SET username = ${user.username ? user.username.toLowerCase() : null}, first_name = ${user.first_name || null} WHERE telegram_id = ${user.id}`);
}

// Deletion scheduling for bot messages lives in the API wrapper (message_api.js),
// which records every successful group send, so nothing here records again.

function deliveryExtra(params) {
  const extra = {};
  if (params.reply_parameters) extra.reply_parameters = params.reply_parameters;
  if (params.message_thread_id) extra.message_thread_id = params.message_thread_id;
  if (params.ephemeral_message_parameters) extra.ephemeral_message_parameters = params.ephemeral_message_parameters;
  // Background sends (activity reminders) must not become replies.
  if (params.disable_reply_target) extra.disable_reply_target = params.disable_reply_target;
  return extra;
}
function toRichHtml(text) {
  const para = (s) => s.split('\n').map((l) => l.trim()).filter(Boolean)
    .map((l) => `<p>${l}</p>`).join('');
  return text.split(/(<blockquote>[\s\S]*?<\/blockquote>)/).map((seg) => {
    const m = seg.match(/^<blockquote>([\s\S]*?)<\/blockquote>$/);
    return m ? `<blockquote>${para(m[1])}</blockquote>` : para(seg);
  }).join('');
}

// Every HTML text without an inline keyboard goes out as a rich message.
// If Telegram refuses it, the classic message is sent instead.
// `classic: true` keeps a message on the plain Bot API path (e.g. /balance needs
// its tg:// mention and blank lines inside <blockquote> to render exactly).
export async function send(chatId, params) {
  const { classic, ...message } = params;
  let sent;
  if (!classic && message.parse_mode === 'HTML' && message.text && !message.reply_markup) {
    try {
      const extra = deliveryExtra(message);
      sent = await api.sendRichMessage({
        chat_id: chatId, rich_message: { html: toRichHtml(message.text) }, ...extra,
      });
    } catch (e) {
      if (!(e instanceof BotApiError)) throw e;
      console.error(e);
    }
  }
  if (!sent) sent = await api.sendMessage({ chat_id: chatId, ...message });
  return sent;
}

export async function sendRich(chatId, params) {
  const extra = deliveryExtra(params);
  return api.sendRichMessage({ chat_id: chatId, ...extra, ...params });
}

const CLEANUP_LEASE_SEC = 120;
const CLEANUP_MAX_ATTEMPTS = 5;
const CLEANUP_BATCH = 50;

const describeError = (e) => e?.description || e?.message || String(e);

/**
 * Delete due bot messages and command messages. Runs from the native
 * `processMessageCleanup` schedule (every minute), never from an incoming message.
 *
 * Each row is leased (delete_at pushed forward) before the Telegram call, so
 * two runs cannot delete the same message. Success and permanent failures
 * remove the row. Temporary failures back off, honour Telegram's retry_after,
 * and are dropped after CLEANUP_MAX_ATTEMPTS. Every failure is logged with the
 * chat, the message and Telegram's reason, and the last reason is kept on the
 * row while it waits. A heartbeat records each run for /cleanup.
 */
export async function processMessageCleanup(limit = CLEANUP_BATCH) {
  await ensureSchedulingSchema();
  const report = { deleted: 0, dropped: 0, retried: 0 };
  const t = unixNow();
  const due = await db.all(sql`
    SELECT id, chat_id, message_id, attempts FROM cleanup
    WHERE delete_at <= ${t} ORDER BY delete_at ASC LIMIT ${limit}
  `);
  for (const r of due || []) {
    const lease = await db.run(sql`
      UPDATE cleanup SET delete_at = ${t + CLEANUP_LEASE_SEC}
      WHERE id = ${r.id} AND delete_at <= ${t}
    `);
    if (lease.rowsAffected === 0) continue;
    try {
      await api.deleteMessage({ chat_id: r.chat_id, message_id: r.message_id });
      await db.run(sql`DELETE FROM cleanup WHERE id = ${r.id}`);
      report.deleted += 1;
    } catch (e) {
      const reason = describeError(e);
      const cls = classifyError(e);
      const attempts = Number(r.attempts || 0) + 1;
      if (cls.retry && attempts < CLEANUP_MAX_ATTEMPTS) {
        const wait = backoffSec(attempts, cls.retryAfter);
        const next = unixNow() + wait;
        await db.run(sql`UPDATE cleanup SET attempts = ${attempts}, delete_at = ${next}, last_error = ${reason} WHERE id = ${r.id}`);
        console.error(`[cleanup] retry in ${wait}s (attempt ${attempts}/${CLEANUP_MAX_ATTEMPTS}) chat=${r.chat_id} message=${r.message_id}: ${reason}`);
        report.retried += 1;
        // Flood control: stop this run; the next tick continues.
        if (Number(e?.code) === 429) break;
      } else {
        // Already deleted, not permitted (e.g. no delete right), or out of retries.
        console.error(`[cleanup] dropped chat=${r.chat_id} message=${r.message_id} after ${attempts} attempt(s): ${reason}`);
        await db.run(sql`DELETE FROM cleanup WHERE id = ${r.id}`);
        report.dropped += 1;
      }
    }
  }
  await db.run(sql`INSERT OR REPLACE INTO scheduler_locks (name, lease_until) VALUES ('message_cleanup:last_run', ${t})`);
  console.log(`[cleanup] run deleted=${report.deleted} retried=${report.retried} dropped=${report.dropped} due=${(due || []).length}`);
  return report;
}
