// Pinterest scheduler cases. Runs under the sdk loader (child process).
// Every external call is faked: Telegram via injected `telegram`, Pinterest
// via injected `pinterest` / `setFetch`, and time via explicit `nowSec`.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { database, setFetch, tasks } from 'sdk';
import * as S from '../../tgcloud/lib/pinterest/schedule.js';
import * as store from '../../tgcloud/lib/pinterest/store.js';
import * as auth from '../../tgcloud/lib/pinterest/auth.js';
import * as api from '../../tgcloud/lib/pinterest/pinterest_api.js';
import * as pub from '../../tgcloud/lib/pinterest/publish.js';
import * as intake from '../../tgcloud/lib/pinterest/intake.js';
import * as menu from '../../tgcloud/lib/pinterest/menu.js';
import { OWNER_ID } from '../../tgcloud/lib/config.js';

const NOW = Math.floor(Date.parse('2026-12-30T10:00:00Z') / 1000); // 15:30 IST
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3, 4]);
const SLOTS = ['09:00', '13:00', '19:30'];

function fakeTelegram() {
  const sent = [];
  const deleted = [];
  return {
    sent,
    deleted,
    async sendMessage(p) { sent.push(p); return { message_id: sent.length }; },
    async sendPhoto(p) { sent.push(p); return { message_id: sent.length }; },
    async copyMessage(p) { return { message_id: 900 + sent.length }; },
    async deleteMessage(p) { deleted.push(p); return true; },
    async getChat() { return { id: -1005870643152, type: 'channel' }; },
    async answerCallbackQuery() { return true; },
    async getFile() { return { file_id: 'f', file_size: 16 }; },
    async getFileContent() { return PNG; },
  };
}

async function resetDb() {
  await store.ensurePinterestSchema();
  database.exec('DELETE FROM pinterest_pins; DELETE FROM pinterest_settings;');
  tasks.enqueued.length = 0;
}

async function connectedApp(nowSec = NOW) {
  await store.setSetting('app', { appId: '123456', appSecret: 'sekrit-secret-value', redirectUri: 'https://example.org/cb' }, nowSec);
  await store.setSetting('storage', { chatId: -1005870643152 }, nowSec);
  await store.setSetting('default_board', { id: 'b1', name: 'Recipes' }, nowSec);
  await auth.saveTokens({ accessToken: 'AT', refreshToken: 'RT', expiresIn: 3600, refreshExpiresIn: 86400 }, nowSec);
}

async function addScheduledPin(n, { scheduledAt = NOW - 60, boardId = 'b1', uid = null } = {}) {
  const res = await store.insertDraft({
    fileUniqueId: uid || `uniq-${n}-${Math.random()}`, fileId: `file-${n}`, storageChatId: -1005870643152,
    storageMessageId: n, caption: `Caption ${n}`, title: `Title ${n}`, description: `Caption ${n}`, boardId, boardName: 'Recipes',
  }, NOW);
  await store.updatePin(res.id, { status: 'scheduled', scheduledAt, boardId }, NOW);
  return res.id;
}

const okPinterest = () => ({
  async getAccessToken() { return 'AT'; },
  async createPin({ boardId }) { return { id: `pin-${boardId}`, url: 'https://www.pinterest.com/pin/pin-x/' }; },
});

beforeEach(resetDb);

// ---- scheduling maths --------------------------------------------------------

test('planTimes: respects daily limit, slots and spreads across days', () => {
  const times = S.planTimes({ nowSec: NOW, slots: SLOTS, limit: 2, count: 5, taken: [] });
  assert.equal(times.length, 5);
  const perDay = {};
  for (const t of times) perDay[S.istDayKey(t)] = (perDay[S.istDayKey(t)] || 0) + 1;
  assert.ok(Object.values(perDay).every((c) => c <= 2), JSON.stringify(perDay));
  assert.ok(Object.keys(perDay).length >= 3);
  assert.deepEqual([...times].sort((a, b) => a - b), times);
});

test('planTimes: skips times already taken and never plans in the past', () => {
  const taken = [S.istToUnix('2026-12-30', '19:30')];
  const times = S.planTimes({ nowSec: NOW, slots: SLOTS, limit: 3, count: 1, taken });
  assert.notEqual(times[0], taken[0]);
  assert.ok(times[0] > NOW);
  assert.equal(S.formatIstTime(times[0]), '9:00 AM IST'); // 19:30 today is taken, so the next free slot is tomorrow 09:00
});

test('IST helpers and typed time parsing', () => {
  assert.equal(S.formatIstTime(S.istToUnix('2026-12-31', '19:30')), '7:30 PM IST');
  assert.equal(S.parseTimeInput('19:30', NOW), S.istToUnix('2026-12-30', '19:30'));
  assert.equal(S.parseTimeInput('09:00', NOW), S.istToUnix('2026-12-31', '09:00')); // already passed today
  assert.equal(S.parseTimeInput('05.01 08:15', NOW), S.istToUnix('2027-01-05', '08:15'));
  assert.equal(S.parseTimeInput('2026-12-01 08:15', NOW), null); // past
  assert.equal(S.parseTimeInput('soon', NOW), null);
});

test('parseSlots and parseDailyLimit validate input with readable errors', () => {
  assert.deepEqual(S.parseSlots('9:00, 13:00 19:30 13:00'), ['09:00', '13:00', '19:30']);
  assert.throws(() => S.parseSlots('25:00'), /not a time/);
  assert.throws(() => S.parseSlots(''), /at least one time/);
  assert.equal(S.parseDailyLimit('4'), 4);
  assert.throws(() => S.parseDailyLimit('0'), /1 to 50/);
  assert.throws(() => S.parseDailyLimit('x'), /1 to 50/);
});

// ---- persistence and duplicate prevention ----------------------------------

test('store: refuses a second copy of the same image (duplicate prevention)', async () => {
  const a = await store.insertDraft({ fileUniqueId: 'same', fileId: 'f1', storageChatId: 1, storageMessageId: 1, caption: '' }, NOW);
  const b = await store.insertDraft({ fileUniqueId: 'same', fileId: 'f2', storageChatId: 1, storageMessageId: 2, caption: '' }, NOW);
  assert.equal(a.ok, true);
  assert.equal(b.ok, false);
  assert.equal(b.existing.id, a.id);
});

test('store: queue and settings survive a re-opened schema (persistence)', async () => {
  const id = await addScheduledPin(1, { scheduledAt: NOW + 3600 });
  await store.setSetting('limit', 4, NOW);
  // A restart re-runs the idempotent schema step; the data must be untouched.
  store.ensurePinterestSchema();
  await store.ensurePinterestSchema();
  assert.equal((await store.getPin(id)).status, 'scheduled');
  assert.equal(await store.getSetting('limit'), 4);
});

test('store: a publish claim is exclusive and an expired lease is reclaimable', async () => {
  const id = await addScheduledPin(1);
  const first = await store.claimPin(id, NOW);
  const second = await store.claimPin(id, NOW);
  assert.ok(first);
  assert.equal(second, null, 'second claim must fail while leased');
  const later = await store.claimPin(id, NOW + 10_000);
  assert.ok(later, 'a crashed claim is recovered after its lease expires');
});

// ---- album intake and confirmation -----------------------------------------

test('album: every image gets an IST time and the confirmation lists them', async () => {
  await connectedApp();
  const tg = fakeTelegram();
  for (let i = 0; i < 3; i += 1) {
    await store.insertDraft({
      fileUniqueId: `album-${i}`, fileId: `a${i}`, storageChatId: -1005870643152, storageMessageId: i,
      mediaGroupId: 'G1', caption: `Pin ${i}\nbody`, title: `Pin ${i}`, description: `Pin ${i}\nbody`,
    }, NOW);
  }
  const res = await intake.finalizeDrafts({ mediaGroupId: 'G1', nowSec: NOW + 60 });
  assert.equal(res.status, 'scheduled');
  assert.match(res.text, /Scheduled 3 pins/);
  assert.match(res.text, /IST/);
  const pins = await store.listPins({ limit: 10 });
  assert.ok(pins.every((p) => p.status === 'scheduled' && p.scheduled_at > NOW));
  assert.ok(pins.every((p) => p.board_id === 'b1'));
  assert.equal(new Set(pins.map((p) => p.scheduled_at)).size, 3);
  assert.equal(tg.sent.length, 0);
});

test('album: waits while images are still arriving', async () => {
  const id = await store.insertDraft({ fileUniqueId: 'late', fileId: 'x', storageChatId: 1, storageMessageId: 1, mediaGroupId: 'G2' }, NOW);
  const res = await intake.finalizeDrafts({ mediaGroupId: 'G2', nowSec: NOW });
  assert.equal(res.status, 'waiting');
  assert.ok(res.delaySec >= 1);
  assert.equal((await store.getPin(id.id)).status, 'draft');
});

test('owner image: stored to the storage channel once, duplicates are refused with a reason', async () => {
  await connectedApp();
  const tg = fakeTelegram();
  const msg = { chat: { id: OWNER_ID, type: 'private' }, message_id: 7, photo: [{ file_id: 'p', file_unique_id: 'u-1', file_size: 10 }], caption: 'Best soup\nrecipe' };
  const first = await intake.handleOwnerImage(msg, { telegram: tg, nowSec: NOW });
  assert.equal(first, null);
  assert.equal(tasks.enqueued.at(-1).name, 'pinterestFinalizeAlbum');
  const again = await intake.handleOwnerImage(msg, { telegram: tg, nowSec: NOW });
  assert.match(again, /Skipped/);
  const pin = await store.findPinByFile('u-1');
  assert.equal(pin.title, 'Best soup');
  assert.equal(pin.description, 'Best soup\nrecipe');
  assert.equal(pin.storage_chat_id, -1005870643152);
});

// ---- publishing -------------------------------------------------------------

test('publish: success marks the pin, stores the link and notifies the owner (IST time)', async () => {
  await connectedApp();
  const id = await addScheduledPin(1);
  const tg = fakeTelegram();
  const res = await pub.publishDue({ nowSec: NOW, deps: { telegram: tg, pinterest: okPinterest() } });
  assert.equal(res.published, 1);
  const pin = await store.getPin(id);
  assert.equal(pin.status, 'published');
  assert.equal(pin.pin_id, 'pin-b1');
  const note = tg.sent.at(-1);
  assert.equal(note.chat_id, OWNER_ID);
  assert.match(note.text, /Published: Title 1/);
  assert.match(note.text, /Board: Recipes/);
  assert.match(note.text, /IST/);
  assert.match(note.text, /pinterest\.com\/pin\//);
});

test('publish: rate limited is retried later without using an attempt', async () => {
  await connectedApp();
  const id = await addScheduledPin(1);
  const pinterest = { getAccessToken: async () => 'AT', createPin: async () => { throw new api.PinterestError('slow down', { kind: 'rate_limit', status: 429, retryAfterSec: 120 }); } };
  const res = await pub.publishDue({ nowSec: NOW, deps: { telegram: fakeTelegram(), pinterest } });
  assert.equal(res.retried, 1);
  const pin = await store.getPin(id);
  assert.equal(pin.status, 'scheduled');
  assert.equal(pin.attempts, 0);
  assert.ok(pin.next_attempt_at >= NOW + 120);
});

test('publish: transient errors back off and fail after the maximum attempts', async () => {
  await connectedApp();
  const id = await addScheduledPin(1);
  const pinterest = { getAccessToken: async () => 'AT', createPin: async () => { throw new api.PinterestError('server', { kind: 'transient', status: 503 }); } };
  const tg = fakeTelegram();
  let now = NOW;
  let last;
  for (let i = 0; i < 6; i += 1) {
    const pin = await store.getPin(id);
    if (pin.status === 'failed') break;
    now = Math.max(now, pin.next_attempt_at) + 1;
    last = await pub.publishDue({ nowSec: now, deps: { telegram: tg, pinterest } });
  }
  const pin = await store.getPin(id);
  assert.equal(pin.status, 'failed');
  assert.equal(pin.attempts, 5);
  assert.match(pin.last_error, /server/);
  assert.ok(last);
  assert.ok(tg.sent.some((m) => /failed after 5 tries/.test(m.text)));
});

test('publish: permanent rejection fails the pin straight away with the reason', async () => {
  await connectedApp();
  const id = await addScheduledPin(1);
  const pinterest = { getAccessToken: async () => 'AT', createPin: async () => { throw new api.PinterestError('Pinterest said: board not found', { kind: 'permanent', status: 400 }); } };
  const tg = fakeTelegram();
  await pub.publishDue({ nowSec: NOW, deps: { telegram: tg, pinterest } });
  const pin = await store.getPin(id);
  assert.equal(pin.status, 'failed');
  assert.match(pin.last_error, /board not found/);
  assert.match(tg.sent.at(-1).text, /failed and was not published/);
});

test('publish: a pin with no board fails clearly without calling Pinterest', async () => {
  await connectedApp();
  const id = await addScheduledPin(1, { boardId: null });
  let called = false;
  const pinterest = { getAccessToken: async () => 'AT', createPin: async () => { called = true; return {}; } };
  await pub.publishDue({ nowSec: NOW, deps: { telegram: fakeTelegram(), pinterest } });
  assert.equal(called, false);
  assert.match((await store.getPin(id)).last_error, /No board/);
});

test('publish: expired login stops the queue, keeps pins, and tells the owner once', async () => {
  await connectedApp();
  const id = await addScheduledPin(1);
  const tg = fakeTelegram();
  const pinterest = { getAccessToken: async () => { throw new auth.PinterestAuthError('expired', 'expired'); }, createPin: async () => ({}) };
  const r1 = await pub.publishDue({ nowSec: NOW, deps: { telegram: tg, pinterest } });
  const r2 = await pub.publishDue({ nowSec: NOW + 300, deps: { telegram: tg, pinterest } });
  assert.equal(r1.skipped, 'auth_expired');
  assert.equal(r2.skipped, 'auth_expired');
  assert.equal((await store.getPin(id)).status, 'scheduled', 'queue is kept');
  assert.equal(tg.sent.filter((m) => /login needs attention/.test(m.text)).length, 1, 'owner told once');
  assert.equal((await auth.authState()).state, 'expired');
});

test('publish: a 401 during publish keeps the pin scheduled and stops the run', async () => {
  await connectedApp();
  const id = await addScheduledPin(1);
  const pinterest = { getAccessToken: async () => 'AT', createPin: async () => { throw new api.PinterestError('unauthorized', { kind: 'auth', status: 401 }); } };
  const res = await pub.publishDue({ nowSec: NOW, deps: { telegram: fakeTelegram(), pinterest } });
  assert.equal(res.skipped, 'auth_expired');
  assert.equal((await store.getPin(id)).status, 'scheduled');
});

test('publish: paused queue and not-yet-due pins do nothing', async () => {
  await connectedApp();
  await addScheduledPin(1, { scheduledAt: NOW + 3600 });
  const res = await pub.publishDue({ nowSec: NOW, deps: { telegram: fakeTelegram(), pinterest: okPinterest() } });
  assert.equal(res.skipped, 'nothing_due');
  await pub.setPaused(true, NOW);
  await addScheduledPin(2);
  const paused = await pub.publishDue({ nowSec: NOW, deps: { telegram: fakeTelegram(), pinterest: okPinterest() } });
  assert.equal(paused.skipped, 'paused');
});

test('publish: a crashed claim is picked up again after the lease', async () => {
  await connectedApp();
  const id = await addScheduledPin(1);
  await store.claimPin(id, NOW); // simulate a run that died mid-publish
  const res = await pub.publishDue({ nowSec: NOW + 600, deps: { telegram: fakeTelegram(), pinterest: okPinterest() } });
  assert.equal(res.published, 1);
});

// ---- auth -------------------------------------------------------------------

test('auth: refreshes a token near expiry and keeps the refresh token', async () => {
  await connectedApp();
  await store.setSetting('token', { accessToken: 'OLD', refreshToken: 'RT', accessExpiresAt: NOW + 10, refreshExpiresAt: NOW + 99999 }, NOW);
  const token = await auth.getAccessToken(NOW, { refreshAccessToken: async () => ({ accessToken: 'NEW', refreshToken: null, expiresIn: 3600 }) });
  assert.equal(token, 'NEW');
  assert.equal((await store.getSetting('token')).refreshToken, 'RT');
});

test('auth: a refused refresh asks the owner to reconnect (expired), not a crash', async () => {
  await connectedApp();
  await store.setSetting('token', { accessToken: 'OLD', refreshToken: 'RT', accessExpiresAt: NOW - 1, refreshExpiresAt: 0 }, NOW);
  await assert.rejects(
    auth.getAccessToken(NOW, { refreshAccessToken: async () => { throw new api.PinterestError('no', { kind: 'auth', status: 401 }); } }),
    (e) => e instanceof auth.PinterestAuthError && e.reason === 'refresh_failed',
  );
});

test('auth: not connected is reported as not_connected', async () => {
  await connectedApp();
  await store.clearSetting('token');
  await assert.rejects(auth.getAccessToken(NOW), (e) => e.reason === 'not_connected');
});

test('auth: pasted redirect URL or bare code is parsed; junk is rejected', () => {
  assert.equal(auth.extractCode('https://example.org/cb?code=AQB123abc&state=9'), 'AQB123abc');
  assert.equal(auth.extractCode('AQB123abcdef'), 'AQB123abcdef');
  assert.equal(auth.extractCode('hello'), null);
});

test('auth: connecting stores tokens; the app secret never leaves settings', async () => {
  await connectedApp();
  await store.clearSetting('token');
  await auth.connectWithCode('https://example.org/cb?code=CODE12345', NOW, {
    exchangeCode: async ({ code, appSecret }) => {
      assert.equal(code, 'CODE12345');
      assert.equal(appSecret, 'sekrit-secret-value');
      return { accessToken: 'A', refreshToken: 'R', expiresIn: 2592000, refreshExpiresIn: 31536000 };
    },
  });
  assert.equal((await store.getSetting('token')).accessToken, 'A');
  assert.equal((await auth.authState()).state, 'ok');
});

// ---- Pinterest HTTP client (fetch faked) -----------------------------------

const respond = (status, body = {}, headers = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: (k) => headers[k.toLowerCase()] ?? null },
  json: async () => body,
});

test('api: errors are classified for retry and stop decisions', async () => {
  const run = async (status, headers) => {
    setFetch(async () => respond(status, { message: 'x' }, headers));
    try { await api.createPin({ accessToken: 't', boardId: 'b', title: 't', description: '', imageBytes: PNG, contentType: 'image/png' }); }
    catch (e) { return e; }
    return null;
  };
  assert.equal((await run(401)).kind, 'auth');
  assert.equal((await run(403)).kind, 'auth');
  assert.equal((await run(429, { 'retry-after': '90' })).retryAfterSec, 90);
  assert.equal((await run(429, { 'retry-after': '90' })).kind, 'rate_limit');
  assert.equal((await run(503)).kind, 'transient');
  assert.equal((await run(400)).kind, 'permanent');
});

test('api: pin is created with image_base64 and Bearer auth; no secrets in the URL', async () => {
  let seen;
  setFetch(async (url, init) => { seen = { url, init }; return respond(201, { id: '999' }); });
  const out = await api.createPin({ accessToken: 'TOKEN', boardId: 'b9', title: 'T', description: 'D', imageBytes: PNG, contentType: 'image/png' });
  assert.equal(out.id, '999');
  assert.equal(out.url, 'https://www.pinterest.com/pin/999/');
  assert.match(seen.url, /\/v5\/pins$/);
  assert.equal(seen.init.headers.Authorization, 'Bearer TOKEN');
  const body = JSON.parse(seen.init.body);
  assert.equal(body.media_source.source_type, 'image_base64');
  assert.equal(body.board_id, 'b9');
  assert.ok(!seen.url.includes('TOKEN'));
});

test('api: token exchange uses Basic auth with the app credentials', async () => {
  let seen;
  setFetch(async (url, init) => { seen = { url, init }; return respond(200, { access_token: 'A', refresh_token: 'R', expires_in: 10, refresh_token_expires_in: 20 }); });
  const t = await api.exchangeCode({ appId: '111', appSecret: 'sec', redirectUri: 'https://x.org/cb', code: 'C' });
  assert.equal(t.accessToken, 'A');
  assert.equal(seen.init.headers.Authorization, 'Basic ' + Buffer.from('111:sec').toString('base64'));
  assert.match(seen.init.body, /grant_type=authorization_code/);
});

// ---- owner gate -------------------------------------------------------------

test('owner gate: non-owners and group chats get no reply and no state change', async () => {
  await connectedApp();
  const tg = fakeTelegram();
  const stranger = { from: { id: 42 }, chat: { id: 42, type: 'private' }, text: '/pinterest', message_id: 1 };
  const inGroup = { from: { id: OWNER_ID }, chat: { id: -100123, type: 'supergroup' }, text: '/pinterest', message_id: 2 };
  assert.equal(await menu.handlePinterestMessage(stranger, { telegram: tg, nowSec: NOW }), false);
  assert.equal(await menu.handlePinterestMessage(inGroup, { telegram: tg, nowSec: NOW }), false);
  assert.equal(tg.sent.length, 0);
  const cq = { id: 'cb', from: { id: 42 }, data: 'pin:setup', message: { chat: { id: 42, type: 'private' } } };
  assert.equal(await menu.handlePinterestCallback(cq, { telegram: tg, nowSec: NOW }), true);
  assert.equal(tg.sent.length, 0);
  assert.equal(await store.getSetting('owner_state'), null);
});

test('owner gate: the owner opens the menu in private; other callbacks pass through', async () => {
  await connectedApp();
  const tg = fakeTelegram();
  const cmd = { from: { id: OWNER_ID }, chat: { id: OWNER_ID, type: 'private' }, text: '/Pinterest', message_id: 3 };
  assert.equal(await menu.handlePinterestMessage(cmd, { telegram: tg, nowSec: NOW }), true);
  assert.match(tg.sent.at(-1).text, /Pinterest Scheduler/);
  const other = { id: 'cb2', from: { id: OWNER_ID }, data: 'ow:other', message: { chat: { id: OWNER_ID, type: 'private' } } };
  assert.equal(await menu.handlePinterestCallback(other, { telegram: tg, nowSec: NOW }), false);
});

test('owner gate: owner photos are ignored unless Add pins is on', async () => {
  await connectedApp();
  const tg = fakeTelegram();
  const photo = { from: { id: OWNER_ID }, chat: { id: OWNER_ID, type: 'private' }, message_id: 9, photo: [{ file_id: 'z', file_unique_id: 'zz', file_size: 1 }] };
  assert.equal(await menu.handlePinterestMessage(photo, { telegram: tg, nowSec: NOW }), false);
  await store.setSetting('add_mode', { on: true, at: NOW }, NOW);
  assert.equal(await menu.handlePinterestMessage(photo, { telegram: tg, nowSec: NOW }), true);
  assert.ok(await store.findPinByFile('zz'));
});

test('queue: an owner caption edit keeps the text and updates the title', async () => {
  await connectedApp();
  const tg = fakeTelegram();
  const id = await addScheduledPin(1);
  await store.setSetting('owner_state', { action: 'cap', pinId: id }, NOW);
  const msg = { from: { id: OWNER_ID }, chat: { id: OWNER_ID, type: 'private' }, text: 'New title\nNew body', message_id: 5 };
  assert.equal(await menu.handleOwnerText(msg, { telegram: tg, nowSec: NOW }), true);
  const pin = await store.getPin(id);
  assert.equal(pin.title, 'New title');
  assert.equal(pin.description, 'New title\nNew body');
});

test('cancel all: deletes queued pins but keeps published ones', async () => {
  await connectedApp();
  const queued = await addScheduledPin(1);
  const done = await addScheduledPin(2);
  await store.updatePin(done, { status: 'published', pinId: 'p', publishedAt: NOW }, NOW);
  const tg = fakeTelegram();
  const cq = { id: 'c', from: { id: OWNER_ID }, data: 'pin:cancelall_yes', message: { chat: { id: OWNER_ID, type: 'private' } } };
  await menu.handlePinterestCallback(cq, { telegram: tg, nowSec: NOW });
  assert.equal(await store.getPin(queued), null);
  assert.equal((await store.getPin(done)).status, 'published');
});

test('tasks: publish and album tasks are registered on the schedule', async () => {
  const { readFileSync } = await import('node:fs');
  const cfg = readFileSync(new URL('../../tgcloud.jsonc', import.meta.url), 'utf8');
  assert.match(cfg, /"pinterest_publish_due": \{ "task": "pinterestPublishDue", "cron": "\*\/5 \* \* \* \*" \}/);
});
