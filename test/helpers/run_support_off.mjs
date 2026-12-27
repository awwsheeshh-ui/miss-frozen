// Support inbox is switched off: group @mentions, replies to the bot and
// /owner must not be intercepted, so they reach the normal command handlers.
import assert from 'node:assert/strict';
import { api } from 'sdk';
import { db, sql } from './sdk_db_stub.mjs';

const sent = [];
api.forwardMessage = async (p) => { sent.push(['forward', p]); return { message_id: 1 }; };
api.copyMessage = async (p) => { sent.push(['copy', p]); return { message_id: 1 }; };
api.sendMessage = async (p) => { sent.push(['send', p]); return { message_id: 2 }; };
api.sendRichMessage = async (p) => { sent.push(['rich', p]); return { message_id: 3 }; };

const support = await import('../../tgcloud/lib/support_inbox.js');
assert.equal(support.SUPPORT_INBOX_ENABLED, false, 'support inbox is switched off');

const group = { id: -100123, type: 'supergroup', title: 'Shinobi Life' };
const from = { id: 4242, first_name: 'Kakashi', username: 'kakashi' };
const base = { message_id: 10, chat: group, from };

// The exact messages from the report.
assert.equal(await support.handleSupportMessage({ ...base, text: '/inventory@Konohalife_bot' }), false,
  'a group @mention of the bot is not a support request');
assert.equal(await support.handleSupportMessage({
  ...base, text: 'Hi',
  reply_to_message: { message_id: 5, from: { is_bot: true, username: 'Konohalife_bot' } },
}), false, 'a reply to the bot is not a support request');
assert.equal(await support.handleSupportCommand({ ...base, chat: { id: 4242, type: 'private' }, text: '/owner' }), false,
  '/owner is not intercepted');
assert.equal(await support.handleSupportAdminReply({ ...base, text: 'reply' }), false,
  'support admin replies are not intercepted');
assert.equal(await support.handleSupportCallback({ id: 'cb', data: 'si:menu', from, message: { message_id: 1, chat: group } }), false,
  'support callbacks are not intercepted');

assert.equal(sent.length, 0, `nothing forwarded, copied or sent to support (got ${sent.map((s) => s[0]).join(',')})`);
console.log('support off: OK');
