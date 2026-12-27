// Auto-deletion end to end, against the real router, send wrapper and task.
// Bot messages and group commands are removed 10 minutes after they were sent.
// Ordinary group messages, private chats and the support group are never touched.
import assert from 'node:assert/strict';
import { api } from 'sdk';
import { db, sql } from './sdk_db_stub.mjs';

// Tables the router touches (same shapes as the production schema). `cleanup`
// is created in its original shape, so the column migrations are exercised too.
for (const text of [
  `CREATE TABLE IF NOT EXISTS cleanup (id INTEGER PRIMARY KEY AUTOINCREMENT,
     chat_id INTEGER NOT NULL, message_id INTEGER NOT NULL, delete_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS group_members (id INTEGER PRIMARY KEY AUTOINCREMENT,
     chat_id INTEGER NOT NULL, telegram_id INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS group_settings (chat_id INTEGER PRIMARY KEY,
     economy_enabled INTEGER NOT NULL DEFAULT 1)`,
  `CREATE TABLE IF NOT EXISTS announce_sessions (user_id INTEGER PRIMARY KEY, chat_id INTEGER NOT NULL,
     chat_title TEXT, mode TEXT NOT NULL DEFAULT 'admin', state TEXT NOT NULL DEFAULT 'collecting',
     send_groups INTEGER NOT NULL DEFAULT 1, send_dms INTEGER NOT NULL DEFAULT 0, created_at INTEGER)`,
]) await db.run(sql.raw(text));

const GROUP = -1005555;
const SUPPORT = -1003990910649;
const PRIVATE = 4242;
const USER = { id: 4242, first_name: 'Kakashi', username: 'kakashi', is_bot: false };

// --- Telegram stubs --------------------------------------------------------
let nextId = 1000;
const deletes = [];
let failNext = null; // an error to throw from the next deleteMessage
const apiError = (code, description, parameters = {}) =>
  Object.assign(new Error(description), { code, description, parameters });
const sent = (chatId) => ({ message_id: nextId++, chat: { id: chatId }, date: 1 });
api.sendMessage = async (p) => sent(p.chat_id);
api.sendRichMessage = async (p) => sent(p.chat_id);
api.sendSticker = async (p) => sent(p.chat_id);
api.sendMediaGroup = async (p) => p.media.map(() => sent(p.chat_id));
api.answerCallbackQuery = async () => true;
api.deleteMessage = async (p) => {
  deletes.push(p.message_id);
  if (failNext) { const e = failNext; failNext = null; throw e; }
  return true;
};

const logs = [];
const realError = console.error;
console.error = (...args) => logs.push(args.join(' '));

const chat = await import('../../tgcloud/lib/chat.js');
const tracking = await import('../../tgcloud/lib/cleanup_track.js');
const { default: route } = await import('../../tgcloud/handlers/message.js');
const { default: cleanupTask } = await import('../../tgcloud/tasks/processMessageCleanup.js');
const { handleCleanupStatus } = await import('../../tgcloud/lib/owner_cmds.js');
const { OWNER_ID } = await import('../../tgcloud/lib/config.js');
const { unixNow } = await import('../../tgcloud/lib/scheduling/time.js');
const { ensureSchedulingSchema } = await import('../../tgcloud/lib/scheduling/jobs.js');

// Reads go through the same migration the task runs first, so the added columns exist.
const rows = async () => {
  await ensureSchedulingSchema();
  return db.all(sql.raw('SELECT id, chat_id, message_id, delete_at, attempts, last_error FROM cleanup ORDER BY id'));
};
const rowFor = async (chatId, messageId) => (await rows()).find((r) => r.chat_id === chatId && r.message_id === messageId);
const groupMsg = (messageId, text) => ({ message_id: messageId, chat: { id: GROUP, type: 'supergroup', title: 'Shinobi Life' }, from: USER, text });

// --- 1. Bot messages in groups ---------------------------------------------
const plainId = (await chat.send(GROUP, { text: 'plain bot reply' })).message_id;
const htmlId = (await chat.send(GROUP, { text: '<b>rich bot reply</b>', parse_mode: 'HTML' })).message_id;
const { api: botApi } = await import('../../tgcloud/lib/message_api.js');
const direct = await botApi.sendMessage({ chat_id: GROUP, text: 'sent straight through the wrapper' });
const album = await botApi.sendMediaGroup({ chat_id: GROUP, media: [{ type: 'photo', media: 'a' }, { type: 'photo', media: 'b' }] });
await chat.send(PRIVATE, { text: 'private bot reply', parse_mode: 'HTML' });
await chat.send(SUPPORT, { text: 'support thread reply' });

for (const id of [plainId, htmlId, direct.message_id, album[0].message_id, album[1].message_id]) {
  const row = await rowFor(GROUP, id);
  assert.ok(row, `bot group message ${id} is recorded`);
  const left = row.delete_at - unixNow();
  assert.ok(left >= 599 && left <= 600, `deleted 10 minutes after sending (got ${left}s)`);
}
assert.equal((await rows()).filter((r) => r.chat_id === PRIVATE).length, 0, 'private chat is not recorded');
assert.equal((await rows()).filter((r) => r.chat_id === SUPPORT).length, 0, 'support group is not recorded');

// --- 2. User commands and ordinary messages in groups ----------------------
await route(groupMsg(77, '/inventory@Konohalife_bot'), {});
await route(groupMsg(78, 'Hi'), {});
await route(groupMsg(79, '/inventory@SomeOtherBot'), {});
await route({ message_id: 80, chat: { id: PRIVATE, type: 'private' }, from: USER, text: '/inventory' }, {});
assert.ok(await rowFor(GROUP, 77), 'group command addressed to this bot is recorded');
assert.equal(await rowFor(GROUP, 78), undefined, 'ordinary group message is not recorded');
assert.equal(await rowFor(GROUP, 79), undefined, 'command for another bot is not recorded');
assert.equal((await rows()).filter((r) => r.chat_id === PRIVATE).length, 0, 'private command is not recorded');
const commandRow = await rowFor(GROUP, 77);
assert.ok(commandRow.delete_at - unixNow() >= 599, 'command is deleted 10 minutes after it was sent');

// Recording is idempotent: the same message never gets two rows.
await tracking.trackGroupMessage(GROUP, 77);
await tracking.trackGroupMessage(GROUP, 77);
assert.equal((await rows()).filter((r) => r.message_id === 77).length, 1, 'no duplicate rows');

// --- 3. Nothing is deleted before the delay ---------------------------------
let report = await chat.processMessageCleanup();
assert.equal(report.deleted, 0, 'nothing is due yet');
assert.deepEqual(deletes, [], 'no Telegram deletes before the delay');

// --- 4. After the delay both bot and command messages are deleted ----------
await db.run(sql.raw(`UPDATE cleanup SET delete_at = ${unixNow() - 1}`));
report = await chat.processMessageCleanup();
for (const id of [plainId, htmlId, direct.message_id, album[0].message_id, album[1].message_id, 77]) {
  assert.ok(deletes.includes(id), `message ${id} was deleted`);
}
assert.ok(!deletes.includes(78), 'ordinary user message was never deleted');
assert.ok(!deletes.includes(79), 'other bot\'s command was never deleted');
assert.equal(report.deleted, deletes.length, 'report counts the deletes');
assert.equal((await rows()).length, 0, 'deleted rows are removed');
// A second run finds nothing left to do: no duplicate deletion.
report = await chat.processMessageCleanup();
assert.equal(report.deleted + report.retried + report.dropped, 0, 'a second run does nothing');

// --- 5. Failures: permanent, flood control, server errors ------------------
// Each scenario tracks only the row it tests, so one stubbed error hits that row.
const isolate = async (messageId, error) => {
  await db.run(sql.raw('DELETE FROM cleanup'));
  await tracking.trackGroupMessage(GROUP, messageId);
  await db.run(sql.raw(`UPDATE cleanup SET delete_at = ${unixNow() - 1}`));
  failNext = error;
  return chat.processMessageCleanup();
};

await isolate(900, apiError(403, 'Forbidden: not enough rights to delete messages'));
assert.equal(await rowFor(GROUP, 900), undefined, 'permanent refusal drops the row');
assert.ok(logs.some((l) => l.includes(`dropped chat=${GROUP} message=900`) && l.includes('not enough rights')),
  'permanent refusal is logged with the reason');

await isolate(901, apiError(429, 'Too Many Requests', { retry_after: 30 }));
const flooded = await rowFor(GROUP, 901);
assert.equal(flooded.attempts, 1, 'flood control keeps the row for a retry');
assert.ok(flooded.delete_at - unixNow() >= 29, 'retry honours retry_after');
assert.equal(flooded.last_error, 'Too Many Requests', 'the last reason is kept on the row');
assert.ok(logs.some((l) => l.includes('retry in') && l.includes('message=901')), 'retry is logged');

await isolate(902, apiError(500, 'Internal Server Error'));
const serverRow = await rowFor(GROUP, 902);
assert.equal(serverRow.attempts, 1, 'server error is retried');
assert.ok(serverRow.delete_at - unixNow() >= 14, 'server error backs off');

await isolate(903, apiError(400, 'Bad Request: message to delete not found'));
assert.equal(await rowFor(GROUP, 903), undefined, 'already-deleted message is dropped');

// Retries are bounded: on the last attempt the row is dropped.
await db.run(sql.raw('DELETE FROM cleanup'));
await tracking.trackGroupMessage(GROUP, 904);
await db.run(sql.raw(`UPDATE cleanup SET delete_at = ${unixNow() - 1}, attempts = 4`));
failNext = apiError(500, 'Internal Server Error');
await chat.processMessageCleanup();
assert.equal(await rowFor(GROUP, 904), undefined, 'retries stop after the maximum attempts');
assert.equal(failNext, null, 'the injected error was consumed');

// --- 6. Status, heartbeat, lock --------------------------------------------
await db.run(sql.raw('DELETE FROM cleanup'));
await tracking.trackGroupMessage(GROUP, 990);
await db.run(sql.raw(`UPDATE cleanup SET delete_at = ${unixNow() - 1}`));
const status = await tracking.cleanupStatus();
assert.equal(status.pending, 1, 'status counts pending rows');
assert.equal(status.due, 1, 'status counts due rows');
assert.ok(status.lastRunAt && unixNow() - status.lastRunAt < 60, 'the run heartbeat is recorded');

// The scheduled task refuses to overlap a run that is still in progress.
await db.run(sql.raw(`INSERT OR REPLACE INTO scheduler_locks (name, lease_until) VALUES ('message_cleanup', ${unixNow() + 300})`));
assert.deepEqual(await cleanupTask(), { status: 'busy' }, 'overlapping run is refused');
await db.run(sql.raw(`UPDATE scheduler_locks SET lease_until = 0 WHERE name = 'message_cleanup'`));
assert.equal(failNext, null, 'no stray injected error before the task run');
const taskReport = await cleanupTask();
assert.equal(taskReport.deleted, 1, 'the scheduled task deletes the due row');

// --- 7. Owner status command ------------------------------------------------
const statusSends = [];
const realRich = api.sendRichMessage;
api.sendRichMessage = async (p) => { statusSends.push(p); return sent(p.chat_id); };
await handleCleanupStatus({ message_id: 1, chat: { id: PRIVATE, type: 'private' }, from: { id: OWNER_ID, first_name: 'Owner' }, text: '/cleanup' });
api.sendRichMessage = realRich;
// Labels are restyled by the outgoing-message layer, so check the figures and the block count.
const blocks = statusSends[0]?.rich_message?.blocks || [];
assert.equal(statusSends.length, 1, 'owner gets one status reply');
assert.equal(blocks.length, 6, 'status has a title and five lines');
assert.ok(JSON.stringify(blocks).includes(': 0 ·'), 'status shows the pending and due counts');

console.error = realError;
console.log('message cleanup: OK');
