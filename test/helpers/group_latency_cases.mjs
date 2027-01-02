// Regression cases for the group-command latency fixes. Runs under the sdk loader.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, database } from 'sdk';
import { db, sql } from 'sdk/db';
import { ensureSchedulingSchema } from '../../tgcloud/lib/scheduling/jobs.js';

for (const text of [
  `CREATE TABLE IF NOT EXISTS cleanup (id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id INTEGER NOT NULL, message_id INTEGER NOT NULL, delete_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS group_members (id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id INTEGER NOT NULL, telegram_id INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS group_settings (chat_id INTEGER PRIMARY KEY, economy_enabled INTEGER NOT NULL DEFAULT 1)`,
  `CREATE TABLE IF NOT EXISTS announce_sessions (user_id INTEGER PRIMARY KEY, chat_id INTEGER NOT NULL, chat_title TEXT, mode TEXT NOT NULL DEFAULT 'admin', state TEXT NOT NULL DEFAULT 'collecting', send_groups INTEGER NOT NULL DEFAULT 1, send_dms INTEGER NOT NULL DEFAULT 0, created_at INTEGER)`,
]) await db.run(sql.raw(text));
await ensureSchedulingSchema();

const { default: route } = await import('../../tgcloud/handlers/message.js');
const { handleGroupReplyToBot } = await import('../../tgcloud/lib/replybridge.js');
const { trackGroup } = await import('../../tgcloud/lib/balance.js');

const GROUP = -1007777;
const USER = { id: 4242, first_name: 'Kakashi', username: 'kakashi', is_bot: false };
const TARGET = { id: 5151, first_name: 'Naruto', username: 'naruto', is_bot: false };

let getMeCalls = 0;
let sends = [];
api.getMe = async () => { getMeCalls += 1; return { id: 999, username: 'konoha_bot', is_bot: true }; };
api.sendMessage = async (p) => { sends.push(p); return { message_id: 9000 + sends.length, chat: { id: p.chat_id }, date: 1 }; };
api.sendRichMessage = api.sendMessage;
api.answerCallbackQuery = async () => true;
api.getChatMember = async () => ({ status: 'member' });

const groupMsg = (text, extra = {}) => ({
  message_id: 100 + Math.floor(Math.random() * 100000), date: 1, from: USER, text,
  chat: { id: GROUP, type: 'supergroup', title: 'G' }, ...extra,
});

test('a reply to a person makes no getMe call (only bot messages can be announce posts)', async () => {
  getMeCalls = 0;
  const handled = await handleGroupReplyToBot(groupMsg('hi', {
    reply_to_message: { message_id: 7, from: TARGET, chat: { id: GROUP, type: 'supergroup' }, date: 1, text: 'x' },
  }));
  assert.equal(handled, false);
  assert.equal(getMeCalls, 0);
});

test('a reply to a bot message still checks the bot id (announce bridge kept)', async () => {
  getMeCalls = 0;
  await handleGroupReplyToBot(groupMsg('hi', {
    reply_to_message: { message_id: 7, from: { id: 999, is_bot: true, username: 'konoha_bot' }, chat: { id: GROUP, type: 'supergroup' }, date: 1, text: 'x' },
  }));
  assert.equal(getMeCalls, 1);
});

test('group membership is written once per user per process', async () => {
  const before = Number(database.prepare('SELECT COUNT(*) AS n FROM group_members WHERE chat_id = ? AND telegram_id = ?').get(GROUP, 31337).n);
  const msg = groupMsg('hello', { from: { id: 31337, first_name: 'Y', is_bot: false } });
  await trackGroup(msg);
  await trackGroup(msg);
  await trackGroup(msg);
  const after = Number(database.prepare('SELECT COUNT(*) AS n FROM group_members WHERE chat_id = ? AND telegram_id = ?').get(GROUP, 31337).n);
  assert.equal(after - before, 1);
});

test('a group command is still recorded for auto-deletion, and still answered', async () => {
  sends = [];
  await route(groupMsg('/help'), {});
  assert.ok(sends.length >= 1, 'group /help is answered');
  const row = database.prepare('SELECT COUNT(*) AS n FROM cleanup WHERE chat_id = ?').get(GROUP);
  assert.ok(Number(row.n) >= 1, 'command and reply are recorded for deletion');
});
