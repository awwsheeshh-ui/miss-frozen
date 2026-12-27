// Auto-deletion bookkeeping for group chats.
//
// Every message the bot sends to a group, and every group command addressed to
// this bot, is recorded in `cleanup` with delete_at = sent time + CLEAN_AFTER.
// The native `processMessageCleanup` task (tgcloud.jsonc, every minute) deletes
// the due rows. Nothing here touches Telegram, so this module can be imported
// from the API wrapper without a cycle.
//
// Never recorded: private chats, ordinary (non-command) user messages, commands
// addressed to another bot, and the support group (its threads must persist).

import { db } from 'sdk';
import { sql } from 'sdk/db';
import { unixNow } from './scheduling/time.js';
import { ensureSchedulingSchema } from './scheduling/jobs.js';
import { SUPPORT_GROUP_ID } from './topic_config.js';
import { BOT_USERNAME } from './config.js';

export const CLEAN_AFTER = 600; // 10 minutes, measured from the sending time

/** Bot API methods whose result is a sent Message (or an array of them). */
export const TRACKED_SEND_METHODS = new Set([
  'sendMessage', 'sendRichMessage', 'sendPhoto', 'sendVideo', 'sendAnimation',
  'sendAudio', 'sendDocument', 'sendVoice', 'sendVideoNote', 'sendSticker',
  'sendMediaGroup', 'sendLocation', 'sendVenue', 'sendContact', 'sendPoll',
  'sendDice', 'sendGame', 'sendInvoice',
]);

const describe = (e) => e?.description || e?.message || String(e);

/** Only real group chats (negative ids) other than the support group. */
export function isCleanableChat(chatId) {
  const id = Number(chatId);
  return Number.isInteger(id) && id < 0 && id !== Number(SUPPORT_GROUP_ID);
}

/** Record one message for deletion. Idempotent per (chat, message). */
export async function trackGroupMessage(chatId, messageId, { nowSec = unixNow(), delaySec = CLEAN_AFTER } = {}) {
  const chat = Number(chatId);
  const msg = Number(messageId);
  if (!isCleanableChat(chat) || !Number.isInteger(msg) || msg <= 0) return false;
  await db.run(sql`
    INSERT INTO cleanup (chat_id, message_id, delete_at)
    SELECT ${chat}, ${msg}, ${nowSec + delaySec}
    WHERE NOT EXISTS (SELECT 1 FROM cleanup WHERE chat_id = ${chat} AND message_id = ${msg})
  `);
  return true;
}

/** Record the result of a successful outbound send. Never throws. */
export async function trackSentMessages(chatId, result) {
  const messages = Array.isArray(result) ? result : [result];
  for (const m of messages) {
    if (!m || !m.message_id) continue;
    try {
      await trackGroupMessage(chatId, m.message_id);
    } catch (e) {
      console.error(`[cleanup] could not schedule deletion chat=${chatId} message=${m.message_id}: ${describe(e)}`);
    }
  }
}

/** A group command addressed to this bot (`/cmd` or `/cmd@<this bot>`). */
export function isGroupCommandForThisBot(message) {
  if (!message || !['group', 'supergroup'].includes(message.chat?.type)) return false;
  const text = String(message.text || '').trim();
  if (!text.startsWith('/')) return false;
  const [, target] = text.split(/\s+/)[0].slice(1).split('@');
  return !target || target.toLowerCase() === String(BOT_USERNAME).toLowerCase();
}

/** Record a group command so it is removed with the bot's replies. */
export async function trackUserCommand(message) {
  if (!isGroupCommandForThisBot(message)) return false;
  try {
    return await trackGroupMessage(message.chat.id, message.message_id);
  } catch (e) {
    console.error(`[cleanup] could not schedule command deletion chat=${message.chat.id}: ${describe(e)}`);
    return false;
  }
}

/** Owner status: what is pending, what is overdue, and when the task last ran. */
export async function cleanupStatus(nowSec = unixNow()) {
  await ensureSchedulingSchema(); // adds the cleanup columns this query reads
  const pending = await db.get(sql`SELECT COUNT(*) AS n FROM cleanup`);
  const due = await db.get(sql`SELECT COUNT(*) AS n FROM cleanup WHERE delete_at <= ${nowSec}`);
  const oldestDue = await db.get(sql`SELECT MIN(delete_at) AS t FROM cleanup WHERE delete_at <= ${nowSec}`);
  const lastRun = await db.get(sql`SELECT lease_until AS t FROM scheduler_locks WHERE name = 'message_cleanup:last_run'`);
  const lastError = await db.get(sql`SELECT chat_id, message_id, last_error FROM cleanup WHERE last_error IS NOT NULL ORDER BY id DESC LIMIT 1`);
  return {
    pending: Number(pending?.n || 0),
    due: Number(due?.n || 0),
    overdueSec: oldestDue?.t ? Math.max(0, nowSec - Number(oldestDue.t)) : 0,
    lastRunAt: lastRun?.t ? Number(lastRun.t) : null,
    lastError: lastError || null,
  };
}
