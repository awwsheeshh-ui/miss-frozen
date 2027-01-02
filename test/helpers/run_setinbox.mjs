// /setinbox: the owner registers a forum group as the support inbox. Runs under the
// SDK loader; prints "setinbox: OK" when every assertion holds.
import assert from 'node:assert/strict';
import { api, database } from 'sdk';

database.exec(`
  CREATE TABLE IF NOT EXISTS topic_settings (setting_key TEXT PRIMARY KEY, setting_value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS support_conversations (
    user_id INTEGER PRIMARY KEY, thread_id INTEGER, status TEXT NOT NULL DEFAULT 'stopped',
    intro_message_id INTEGER, last_confirmation_message_id INTEGER, updated_at INTEGER NOT NULL DEFAULT 0);
`);

const OWNER = 9169241929;
const sent = [];
const topics = [];
let forumGroups = new Set([-100555]);
let topicFails = false;
api.sendMessage = async (p) => { sent.push(p); return { message_id: 1 }; };
api.getChat = async ({ chat_id }) => ({ id: chat_id, type: 'supergroup', is_forum: forumGroups.has(Number(chat_id)) });
api.createForumTopic = async ({ chat_id, name }) => {
  if (topicFails) throw new Error('Not enough rights to manage topics');
  topics.push({ chat_id, name });
  return { message_thread_id: 700 + topics.length };
};

const support = await import('../../tgcloud/lib/support_inbox.js');
const group = await import('../../tgcloud/lib/support_group.js');
const { handleSetInboxCommand } = support;
const { BOT_USERNAME } = await import('../../tgcloud/lib/config.js');

const owner = { id: OWNER, first_name: 'Owner' };
const stranger = { id: 4242, first_name: 'Kakashi' };
const supergroup = { id: -100555, type: 'supergroup', title: 'Inbox' };
const msg = (text, from = owner, chat = supergroup, extra = {}) => ({ message_id: 1, text, from, chat, ...extra });
const setting = (key) => database.prepare('SELECT setting_value AS v FROM topic_settings WHERE setting_key = ?').get(key)?.v ?? null;
const resetState = () => {
  sent.length = 0;
  topics.length = 0;
  topicFails = false;
  database.exec(`DELETE FROM topic_settings; DELETE FROM support_conversations;`);
};

// Defaults before any /setinbox: the hardcoded fallback group.
await group.loadSupportGroup(Date.now() + 1e9);
assert.equal(group.supportGroupId(), -1003990910649, 'fallback group before /setinbox');

// Non-owner: silent, never saves.
resetState();
assert.equal(await handleSetInboxCommand(msg('/setinbox', stranger)), true);
assert.equal(sent.length, 0, 'non-owner gets no reply');
assert.equal(setting(group.GROUP_KEY), null, 'non-owner does not change the inbox');

// Replies are house-style text (small caps), so the checks below look at state and send count, not wording.
// Owner in private: explains, saves nothing.
sent.length = 0;
assert.equal(await handleSetInboxCommand(msg('/setinbox', owner, { id: OWNER, type: 'private' })), true);
assert.equal(sent.length, 1, 'owner gets a hint in private');
assert.equal(setting(group.GROUP_KEY), null);

// Another bot's /setinbox@Other is not ours.
assert.equal(await handleSetInboxCommand(msg('/setinbox@SomeOtherBot')), false);

// Owner in a group without Topics: asks to turn Topics on, saves nothing.
forumGroups = new Set();
sent.length = 0;
assert.equal(await handleSetInboxCommand(msg('/setinbox')), true);
assert.equal(sent.length, 1, 'owner is told to enable Topics');
assert.equal(setting(group.GROUP_KEY), null);
forumGroups = new Set([-100555]);

// Owner in a forum group where the bot cannot create topics: reports it, saves nothing.
topicFails = true;
sent.length = 0;
assert.equal(await handleSetInboxCommand(msg('/setinbox')), true);
assert.equal(sent.length, 1, 'owner is told what rights are missing');
assert.equal(setting(group.GROUP_KEY), null);
topicFails = false;

// Existing user topic from the old group.
database.exec(`INSERT INTO support_conversations (user_id, thread_id, status) VALUES (11, 55, 'active');
  INSERT INTO topic_settings (setting_key, setting_value) VALUES ('support.shared_group_topic_thread_id', '9');`);

// Owner, forum group: saves the inbox and creates the owner topic.
sent.length = 0;
assert.equal(await handleSetInboxCommand(msg('/setinbox')), true);
assert.equal(setting(group.GROUP_KEY), '-100555');
assert.equal(setting(group.OWNER_TOPIC_KEY), '701');
assert.equal(group.supportGroupId(), -100555, 'applied to this instance at once');
assert.equal(group.supportOwnerTopicId(), 701);
assert.deepEqual(topics, [{ chat_id: -100555, name: 'Owner requests' }]);
assert.equal(sent.length, 1, 'owner gets the confirmation');
assert.equal(database.prepare('SELECT thread_id AS t, status AS s FROM support_conversations WHERE user_id = 11').get().t, null,
  'old user topics are cleared so the next message opens a topic in the new group');
assert.equal(setting('support.shared_group_topic_thread_id'), null, 'old shared-group topic is forgotten');

// Running it again in the same group reuses the owner topic.
sent.length = 0;
assert.equal(await handleSetInboxCommand(msg('/setinbox')), true);
assert.equal(topics.length, 1, 'no second "Owner requests" topic');
assert.equal(group.supportOwnerTopicId(), 701);

// /setinbox@ThisBot works; a reply inside a topic stays in that topic.
assert.equal(await handleSetInboxCommand(msg(`/setinbox@${BOT_USERNAME}`, owner, supergroup, { message_thread_id: 3 })), true);
assert.equal(sent.at(-1).message_thread_id, 3);

// Another instance sees the saved group once its cache expires.
database.exec(`UPDATE topic_settings SET setting_value = '-100777' WHERE setting_key = '${group.GROUP_KEY}'`);
await group.loadSupportGroup(Date.now() + 1e9);
assert.equal(group.supportGroupId(), -100777, 'cache refresh reads the saved inbox');

// Nothing in the group path is swallowed by a different command.
assert.equal(await handleSetInboxCommand(msg('/setinboxnow')), false);
assert.equal(await handleSetInboxCommand(msg('/claim')), false);
console.log('setinbox: OK');
