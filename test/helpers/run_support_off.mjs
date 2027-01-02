// Contact-owner command is on; group forwarding is off. Group @mentions and replies
// are never forwarded, and /owner in a group is not swallowed.
import assert from 'node:assert/strict';
import { api } from 'sdk';
import { db, sql } from './sdk_db_stub.mjs';

const sent = [];
api.forwardMessage = async (p) => { sent.push(['forward', p]); return { message_id: 1 }; };
api.copyMessage = async (p) => { sent.push(['copy', p]); return { message_id: 1 }; };
api.sendMessage = async (p) => { sent.push(['send', p]); return { message_id: 2 }; };
api.sendRichMessage = async (p) => { sent.push(['rich', p]); return { message_id: 3 }; };

const support = await import('../../tgcloud/lib/support_inbox.js');
assert.equal(support.SUPPORT_INBOX_ENABLED, true, 'contact-owner command is on');
assert.equal(support.SUPPORT_GROUP_FORWARDING_ENABLED, false, 'group forwarding stays off');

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
assert.equal(await support.handleSupportCommand({ ...base, text: '/owner' }), false,
  '/owner in a group is not swallowed');
assert.equal(await support.handleSupportCommand({ ...base, text: '/owner@Konohalife_bot' }), false,
  '/owner@bot in a group is not swallowed');
assert.equal(await support.handleSupportCommand({ ...base, chat: { id: 4242, type: 'private' }, text: '/owner' }), true,
  '/owner in private opens the contact menu');
assert.equal(await support.handleSupportCommand({ ...base, chat: { id: 4242, type: 'private' }, text: '/claim' }), false,
  'other commands in private are not intercepted');
assert.equal(await support.handleSupportAdminReply({ ...base, text: 'reply' }), false,
  'support admin replies are not intercepted');
// The si: prefix belongs to the contact system: a tap from a non-owner or a group
// is answered with a refusal and nothing else. No other feature uses si:.
assert.equal(await support.handleSupportCallback({ id: 'cb', data: 'si:menu', from, message: { message_id: 1, chat: group } }), true,
  'si: taps are answered by the contact system');

// Nothing may be forwarded, copied or sent to the support group by the group events above.
assert.equal(sent.filter((s) => s[0] === 'forward' || s[0] === 'copy').length, 0,
  `no group content forwarded or copied (got ${sent.map((s) => s[0]).join(',')})`);
console.log('support off: OK');
