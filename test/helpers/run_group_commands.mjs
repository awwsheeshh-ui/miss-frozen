// Group commands addressed to this bot (/cmd@Konohalife_bot) must reach their
// handler. The bot username is mixed case in config, and the @suffix used to be
// compared against it without lowercasing, so every group command was dropped.
import assert from 'node:assert/strict';
import { api } from 'sdk';
import { db, sql } from './sdk_db_stub.mjs';

// Tables the group path touches (same shapes as the production schema).
await db.run(sql.raw(`CREATE TABLE IF NOT EXISTS group_members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id INTEGER NOT NULL,
  telegram_id INTEGER NOT NULL
)`));
await db.run(sql.raw('CREATE UNIQUE INDEX IF NOT EXISTS uidx_group_members ON group_members (chat_id, telegram_id)'));
await db.run(sql.raw(`CREATE TABLE IF NOT EXISTS group_settings (
  chat_id INTEGER PRIMARY KEY,
  economy_enabled INTEGER NOT NULL DEFAULT 1
)`));
await db.run(sql.raw(`CREATE TABLE IF NOT EXISTS announce_sessions (
  user_id INTEGER PRIMARY KEY,
  chat_id INTEGER NOT NULL,
  chat_title TEXT,
  mode TEXT NOT NULL DEFAULT 'admin',
  state TEXT NOT NULL DEFAULT 'collecting',
  send_groups INTEGER NOT NULL DEFAULT 1,
  send_dms INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER
)`));
await db.run(sql.raw(`CREATE TABLE IF NOT EXISTS topic_settings (setting_key TEXT PRIMARY KEY, setting_value TEXT NOT NULL)`));
await db.run(sql.raw(`CREATE TABLE IF NOT EXISTS cleanup (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id INTEGER NOT NULL,
  message_id INTEGER NOT NULL,
  delete_at INTEGER NOT NULL
)`));

const sent = [];
const rec = (kind) => async (payload) => { sent.push([kind, payload]); return { message_id: 9 }; };
api.sendMessage = rec('send');
api.sendRichMessage = rec('rich');
api.forwardMessage = rec('forward');
api.copyMessage = rec('copy');
api.answerCallbackQuery = rec('answer');
api.deleteMessage = rec('delete');

const { default: route } = await import('../../tgcloud/handlers/message.js');

const group = { id: -100123, type: 'supergroup', title: 'Shinobi Life' };
const from = { id: 4242, first_name: 'Kakashi', username: 'kakashi', is_bot: false };
const run = async (text) => {
  sent.length = 0;
  await route({ message_id: 10, chat: group, from, text }, {});
  return sent.slice();
};

const inventory = await run('/inventory@Konohalife_bot');
assert.ok(inventory.length > 0, 'group /inventory@Konohalife_bot gets a reply');
assert.ok(inventory.every(([, p]) => p.chat_id === group.id), 'the reply goes to the group');

const lowerSuffix = await run('/inventory@konohalife_bot');
assert.ok(lowerSuffix.length > 0, 'the @suffix is matched case-insensitively');

assert.equal((await run('/inventory@SomeOtherBot')).length, 0, 'a command for another bot is ignored');
assert.equal((await run('Hi')).length, 0, 'plain "Hi" in a group is not a command and is not forwarded');

// /claim must answer in a group whether or not it is addressed to the bot. Both
// forms get the same prompt, with the group claim button.
for (const text of ['/claim', '/claim@Konohalife_bot', '/daily', '/daily@Konohalife_bot']) {
  const replies = await run(text);
  assert.equal(replies.length, 1, `group ${text} gets exactly one reply`);
  assert.equal(replies[0][1].chat_id, group.id, `group ${text} replies in the group`);
  assert.match(replies[0][1].rich_message?.html || '', /tg-button/, `group ${text} has the claim button`);
}

// /kill answers in a group in both forms.
for (const text of ['/kill', '/kill@Konohalife_bot']) {
  const replies = await run(text);
  assert.ok(replies.length > 0, `group ${text} gets a reply`);
  assert.ok(replies.every(([, p]) => p.chat_id === group.id), `group ${text} replies in the group`);
}

// The DM path keeps working.
sent.length = 0;
await route({ message_id: 11, chat: { id: from.id, type: 'private' }, from, text: '/inventory' }, {});
assert.ok(sent.length > 0, 'DM /inventory still replies');

console.log('group commands: OK');
