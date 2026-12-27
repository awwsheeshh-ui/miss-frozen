import { db, BotApiError } from 'sdk';
import { api } from './message_api.js';
import { sql } from 'sdk/db';
import { ensureSchedulingSchema, classifyError } from './scheduling/jobs.js';
import { unixNow, backoffSec } from './scheduling/time.js';

export const CLEAN_AFTER = 300; // 5 minutes
// Chat IDs whose bot messages are NOT deleted (exception list, add later).
const EXEMPT_CHATS = new Set();

const now = () => unixNow();

export async function trackUser(user) {
  await db.run(sql`INSERT OR IGNORE INTO users (telegram_id, balance) VALUES (${user.id}, 0)`);
  await db.run(sql`UPDATE users SET username = ${user.username ? user.username.toLowerCase() : null}, first_name = ${user.first_name || null} WHERE telegram_id = ${user.id}`);
}

// Group chat IDs are negative; private chats are positive.
async function remember(chatId, sent) {
  if (chatId >= 0 || EXEMPT_CHATS.has(chatId) || !sent || !sent.message_id) return;
  try {
    await db.run(sql`INSERT INTO cleanup (chat_id, message_id, delete_at) VALUES (${chatId}, ${sent.message_id}, ${now() + CLEAN_AFTER})`);
  } catch (e) { console.error(e); }
}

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
  await remember(chatId, sent);
  return sent;
}

export async function sendRich(chatId, params) {
  const extra = deliveryExtra(params);
  const sent = await api.sendRichMessage({ chat_id: chatId, ...extra, ...params });
  await remember(chatId, sent);
  return sent;
}

const CLEANUP_LEASE_SEC = 120;
const CLEANUP_MAX_ATTEMPTS = 5;

/**
 * Delete due bot messages. Runs from the native `processMessageCleanup`
 * schedule (every minute), never from an incoming message.
 *
 * Each row is leased (delete_at pushed forward) before the Telegram call, so
 * two runs cannot delete the same message. Success and permanent failures
 * (already deleted, not allowed) remove the row. Temporary failures back off,
 * honour Telegram's retry_after, and are dropped after a bounded number of
 * attempts. Only rows this bot recorded are ever touched.
 */
export async function processMessageCleanup(limit = 25) {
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
      const cls = classifyError(e);
      const attempts = Number(r.attempts || 0) + 1;
      if (cls.retry && attempts < CLEANUP_MAX_ATTEMPTS) {
        const next = unixNow() + backoffSec(attempts, cls.retryAfter);
        await db.run(sql`UPDATE cleanup SET attempts = ${attempts}, delete_at = ${next} WHERE id = ${r.id}`);
        report.retried += 1;
        // Flood control: stop this run; the next tick continues.
        if (Number(e?.code) === 429) break;
      } else {
        // Already deleted, not permitted, or out of retries: nothing more to do.
        await db.run(sql`DELETE FROM cleanup WHERE id = ${r.id}`);
        report.dropped += 1;
      }
    }
  }
  return report;
}

/** Back-compat name; no longer called per incoming message. */
export const sweepMessages = processMessageCleanup;
