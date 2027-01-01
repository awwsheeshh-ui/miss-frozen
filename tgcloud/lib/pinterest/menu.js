// /Pinterest: owner-only inline menu. Every entry point checks that the sender
// is the owner in a private chat. Anyone else gets no reply and no state change.
import { api as telegramApi } from '../message_api.js';
import { OWNER_ID } from '../config.js';
import { unixNow } from '../scheduling/time.js';
import {
  getSetting, setSetting, clearSetting, listPins, getPin, updatePin, deletePin,
  claimPin,
} from './store.js';
import {
  getApp, connectWithCode, getAccessToken, authState, disconnect, PinterestAuthError,
} from './auth.js';
import { listBoards, buildAuthorizeUrl, PinterestError } from './pinterest_api.js';
import { publishOne, setPaused } from './publish.js';
import { parseSlots, parseDailyLimit, parseTimeInput, formatIstWhen, normaliseLimit } from './schedule.js';
import { addModeOn, firstLine, handleOwnerImage } from './intake.js';
import { DEFAULT_SLOTS, TITLE_MAX, DESCRIPTION_MAX } from './config.js';

const isOwnerPrivate = (msg) => msg?.from?.id === OWNER_ID && msg?.chat?.type === 'private';
const CHAT = () => OWNER_ID; // a private chat id equals the user id

const kb = (rows) => ({ inline_keyboard: rows.map((r) => r.map(([text, data]) => ({ text, callback_data: data }))) });

/** Sends a text message to the owner. */
async function say(telegram, text, reply_markup) {
  return telegram.sendMessage({ chat_id: CHAT(), text: text.slice(0, 4000), ...(reply_markup ? { reply_markup } : {}) });
}

async function setState(state) {
  if (state) await setSetting('owner_state', state);
  else await clearSetting('owner_state');
}

async function statusLine(nowSec) {
  const app = await getApp();
  const auth = await authState();
  const storage = await getSetting('storage');
  const board = await getSetting('default_board');
  const paused = (await getSetting('paused'))?.on;
  const pins = await listPins({ limit: 500 });
  const queued = pins.filter((p) => ['draft', 'scheduled', 'publishing'].includes(p.status)).length;
  const failed = pins.filter((p) => p.status === 'failed').length;
  const published = pins.filter((p) => p.status === 'published').length;
  const connected = auth.state === 'ok' ? 'connected' : auth.state === 'expired' ? 'login EXPIRED (reconnect)' : 'not connected';
  return [
    '📌 Pinterest Scheduler',
    `App: ${app ? 'set' : 'not set'} · Login: ${connected}`,
    `Storage channel: ${storage?.chatId ? 'set' : 'not set'} · Default board: ${board?.name || 'not set'}`,
    `Queue: ${queued} · Failed: ${failed} · Published: ${published}${paused ? ' · ⏸ PAUSED' : ''}`,
    `Adding images: ${(await addModeOn(nowSec)) ? 'ON' : 'off'}`,
    '',
    'Publishing needs Pinterest API access (Trial or Standard). Until it is approved, pins cannot go live.',
  ].join('\n');
}

export async function showMenu(telegram, nowSec = unixNow()) {
  await setState(null);
  const addOn = await addModeOn(nowSec);
  return say(telegram, await statusLine(nowSec), kb([
    [['🔧 Setup', 'pin:setup'], ['🔗 Connect', 'pin:connect']],
    [['🗂 Boards', 'pin:boards'], [addOn ? '⏹ Stop adding' : '➕ Add pins', addOn ? 'pin:addoff' : 'pin:add']],
    [['📋 Queue', 'pin:queue'], ['⚙️ Settings', 'pin:settings']],
    [['⏸ Pause', 'pin:pause'], ['▶️ Resume', 'pin:resume']],
    [['🧹 Cancel all', 'pin:cancelall']],
  ]));
}

// ---- text input (owner_state) ----------------------------------------------

const PROMPTS = {
  setup_app_id: 'Step 1 of 4: send the Pinterest app ID (from developers.pinterest.com).',
  setup_secret: 'Step 2 of 4: send the app secret. I will delete your message straight after saving it.',
  setup_redirect: 'Step 3 of 4: send the redirect URI exactly as registered on your Pinterest app (https://…).',
  setup_storage: 'Step 4 of 4: send the numeric ID of your private storage channel (for example -1001234567890). The bot must be an admin there.',
  cap: `Send the new caption. The first line becomes the title (up to ${TITLE_MAX} characters).`,
  time: 'Send the new publish time in IST: HH:MM (next occurrence), or DD.MM HH:MM, or YYYY-MM-DD HH:MM.',
  code: 'Paste the full URL you were redirected to after approving the app (it contains code=…).',
  slots: 'Send the posting times in IST, 24-hour HH:MM, separated by commas. Example: 09:00, 13:00, 19:30',
  limit: 'Send how many pins to publish per day (1 to 50).',
};

/** Handles a text message while the owner is in a prompt. Returns true if consumed. */
export async function handleOwnerText(message, { telegram = telegramApi, nowSec = unixNow(), deps } = {}) {
  const state = await getSetting('owner_state');
  if (!state?.action) return false;
  const text = String(message.text || '').trim();
  if (text === '/cancel') { await setState(null); await say(telegram, 'Cancelled.'); return true; }
  try {
    await runStateAction(state, text, message, telegram, nowSec, deps);
  } catch (e) {
    await say(telegram, `⚠️ ${e?.message || e}`);
  }
  return true;
}

async function runStateAction(state, text, message, telegram, nowSec, deps) {
  switch (state.action) {
    case 'setup_app_id': {
      if (!/^\d{5,}$/.test(text)) throw new Error('That does not look like an app ID (digits only). Send it again.');
      await setSetting('draft_app', { ...(await getSetting('draft_app')), appId: text }, nowSec);
      return next(telegram, 'setup_secret', nowSec);
    }
    case 'setup_secret': {
      if (text.length < 8) throw new Error('That does not look like a secret. Send it again.');
      await setSetting('draft_app', { ...(await getSetting('draft_app')), appSecret: text }, nowSec);
      try { await telegram.deleteMessage({ chat_id: message.chat.id, message_id: message.message_id }); } catch (_) { /* best effort */ }
      return next(telegram, 'setup_redirect', nowSec);
    }
    case 'setup_redirect': {
      if (!/^https:\/\/\S+$/.test(text)) throw new Error('The redirect URI must start with https://');
      await setSetting('draft_app', { ...(await getSetting('draft_app')), redirectUri: text }, nowSec);
      return next(telegram, 'setup_storage', nowSec);
    }
    case 'setup_storage': {
      if (!/^-100\d{5,}$/.test(text)) throw new Error('Send the channel ID, which starts with -100.');
      try { await telegram.getChat({ chat_id: text }); } catch (_) {
        throw new Error('The bot cannot see that channel. Add the bot as an admin there, then send the ID again.');
      }
      await setSetting('storage', { chatId: Number(text) }, nowSec);
      const draft = await getSetting('draft_app');
      if (draft?.appId && draft?.appSecret && draft?.redirectUri) {
        await setSetting('app', draft, nowSec);
        await clearSetting('draft_app');
      }
      await setState(null);
      return say(telegram, '✅ Setup saved. Next: tap Connect in /Pinterest to log in to Pinterest.');
    }
    case 'code': {
      await connectWithCode(text, nowSec, deps?.connect);
      await setState(null);
      return say(telegram, '✅ Connected to Pinterest. Next: tap Boards to pick a default board.');
    }
    case 'cap': {
      const pin = await getPin(state.pinId);
      if (!pin) throw new Error('That pin no longer exists.');
      const caption = text.slice(0, 2000);
      await updatePin(pin.id, { caption, title: firstLine(caption), description: caption.slice(0, DESCRIPTION_MAX) }, nowSec);
      await setState(null);
      return say(telegram, `✅ Caption updated. Title: ${firstLine(caption)}`);
    }
    case 'time': {
      const pin = await getPin(state.pinId);
      if (!pin) throw new Error('That pin no longer exists.');
      if (pin.status === 'publishing' || pin.status === 'published') throw new Error('This pin can no longer be rescheduled.');
      const when = parseTimeInput(text, nowSec);
      if (!when) throw new Error('Use a future time: HH:MM, DD.MM HH:MM or YYYY-MM-DD HH:MM (IST).');
      await updatePin(pin.id, { status: 'scheduled', scheduledAt: when, nextAttemptAt: 0, lastError: null }, nowSec);
      await setState(null);
      return say(telegram, `✅ Rescheduled to ${formatIstWhen(when)}.`);
    }
    case 'slots': {
      const slots = parseSlots(text);
      await setSetting('slots', slots, nowSec);
      await setState(null);
      return say(telegram, `✅ Posting times: ${slots.join(', ')} IST.`);
    }
    case 'limit': {
      const limit = parseDailyLimit(text);
      await setSetting('limit', limit, nowSec);
      await setState(null);
      return say(telegram, `✅ Daily limit: ${limit} pins.`);
    }
    default:
      await setState(null);
  }
}

async function next(telegram, action, nowSec) {
  await setState({ action, at: nowSec });
  return say(telegram, PROMPTS[action]);
}

// ---- callbacks ---------------------------------------------------------------

export async function handlePinterestCallback(cq, { telegram = telegramApi, nowSec = unixNow(), deps } = {}) {
  if (!String(cq?.data || '').startsWith('pin:')) return false;
  const ack = (text, alert = false) => telegram.answerCallbackQuery({
    callback_query_id: cq.id, ...(text ? { text, show_alert: alert } : {}),
  }).catch(() => {});
  // Non-owners and group taps get a silent ack: no reply, no state change.
  if (cq.from?.id !== OWNER_ID || cq.message?.chat?.type !== 'private') { await ack(); return true; }
  await ack();
  const parts = cq.data.split(':');
  const [, action, arg1, arg2] = parts;
  try {
    await routeCallback(action, arg1, arg2, telegram, nowSec, deps);
  } catch (e) {
    await say(telegram, `⚠️ ${e?.message || e}`);
  }
  return true;
}

async function routeCallback(action, arg1, arg2, telegram, nowSec, deps) {
  switch (action) {
    case 'menu': return showMenu(telegram, nowSec);
    case 'setup': return next(telegram, 'setup_app_id', nowSec);
    case 'connect': {
      const app = await getApp();
      if (!app) return say(telegram, 'Set up the app first: tap Setup.');
      const url = buildAuthorizeUrl({ appId: app.appId, redirectUri: app.redirectUri, state: String(nowSec) });
      await setState({ action: 'code', at: nowSec });
      return say(telegram,
        `1) Open this link and approve the app:\n${url}\n\n2) Pinterest redirects you to your redirect URI. Copy the full address from the browser bar and send it here.`);
    }
    case 'boards': return showBoards(telegram, nowSec, deps);
    case 'setboard': {
      const cache = (await getSetting('boards')) || { items: [] };
      const board = cache.items[Number(arg1)];
      if (!board) throw new Error('That board list is out of date. Tap Boards again.');
      await setSetting('default_board', board, nowSec);
      // Fill in the board for queued pins that have none yet.
      for (const p of await listPins({ limit: 500 })) {
        if (!p.board_id && ['draft', 'scheduled', 'failed'].includes(p.status)) {
          await updatePin(p.id, { boardId: board.id, boardName: board.name }, nowSec);
        }
      }
      return say(telegram, `✅ Default board: ${board.name}`);
    }
    case 'add': {
      await setSetting('add_mode', { on: true, at: nowSec }, nowSec);
      return say(telegram,
        'Adding images is ON. Send photos or image files (albums work). Put a caption on a photo to set its title and description. Tap ⏹ Stop adding when done.',
        kb([[['⏹ Stop adding', 'pin:addoff']]]));
    }
    case 'addoff': {
      await setSetting('add_mode', { on: false, at: nowSec }, nowSec);
      return showMenu(telegram, nowSec);
    }
    case 'queue': return showQueue(telegram, nowSec);
    case 'view': return showPin(telegram, Number(arg1), nowSec);
    case 'preview': {
      const pin = await getPin(Number(arg1));
      if (!pin) throw new Error('That pin no longer exists.');
      const caption = `${pin.title || 'Untitled'}\n\n${pin.description || ''}`.slice(0, 1024);
      return telegram.sendPhoto({ chat_id: CHAT(), photo: pin.file_id, caption });
    }
    case 'cap': return setState({ action: 'cap', pinId: Number(arg1), at: nowSec }).then(() => say(telegram, PROMPTS.cap));
    case 'time': return setState({ action: 'time', pinId: Number(arg1), at: nowSec }).then(() => say(telegram, PROMPTS.time));
    case 'pboard': {
      const cache = (await getSetting('boards')) || { items: [] };
      if (!cache.items.length) throw new Error('No board list yet. Tap Boards first.');
      return say(telegram, 'Choose a board for this pin:', kb(cache.items.slice(0, 20).map((b, i) => [[b.name.slice(0, 40), `pin:pset:${arg1}:${i}`]])));
    }
    case 'pset': {
      const cache = (await getSetting('boards')) || { items: [] };
      const board = cache.items[Number(arg2)];
      if (!board) throw new Error('That board list is out of date. Tap Boards again.');
      await updatePin(Number(arg1), { boardId: board.id, boardName: board.name }, nowSec);
      return showPin(telegram, Number(arg1), nowSec);
    }
    case 'del': {
      await deletePin(Number(arg1));
      return say(telegram, 'Removed from the queue. (A pin that is already on Pinterest stays there.)');
    }
    case 'now': return publishNow(telegram, Number(arg1), nowSec, deps);
    case 'retry': {
      const pin = await getPin(Number(arg1));
      if (!pin) throw new Error('That pin no longer exists.');
      await updatePin(pin.id, { status: 'scheduled', attempts: 0, nextAttemptAt: 0, lastError: null, scheduledAt: nowSec }, nowSec);
      return say(telegram, 'Queued to retry. It will publish on the next check (within 5 minutes), unless the queue is paused.');
    }
    case 'settings': {
      const slots = (await getSetting('slots')) || DEFAULT_SLOTS;
      const limit = normaliseLimit(await getSetting('limit'));
      return say(telegram, `⚙️ Settings\nDaily limit: ${limit}\nPosting times (IST): ${slots.join(', ')}`,
        kb([[['Change limit', 'pin:limit'], ['Change times', 'pin:slots']], [['Back', 'pin:menu']]]));
    }
    case 'limit': return setState({ action: 'limit', at: nowSec }).then(() => say(telegram, PROMPTS.limit));
    case 'slots': return setState({ action: 'slots', at: nowSec }).then(() => say(telegram, PROMPTS.slots));
    case 'pause': await setPaused(true, nowSec); return say(telegram, '⏸ Publishing paused. Tap Resume to continue.');
    case 'resume': await setPaused(false, nowSec); return say(telegram, '▶️ Publishing resumed.');
    case 'cancelall': return say(telegram, 'Delete every queued pin? Published pins are kept. This cannot be undone.',
      kb([[['Yes, delete queued pins', 'pin:cancelall_yes']], [['No', 'pin:menu']]]));
    case 'cancelall_yes': {
      const pins = await listPins({ limit: 500 });
      let n = 0;
      for (const p of pins) {
        if (['draft', 'scheduled', 'failed'].includes(p.status)) { await deletePin(p.id); n += 1; }
      }
      return say(telegram, `🧹 Deleted ${n} queued pin${n === 1 ? '' : 's'}. Published pins were kept.`);
    }
    case 'disconnect': await disconnect(); return say(telegram, 'Disconnected from Pinterest. Queued pins are kept but will not publish until you reconnect.');
    default:
      return showMenu(telegram, nowSec);
  }
}

async function showBoards(telegram, nowSec, deps) {
  let token;
  try {
    token = await (deps?.getAccessToken || getAccessToken)(nowSec);
  } catch (e) {
    if (e instanceof PinterestAuthError) return say(telegram, `⚠️ ${e.message}`);
    throw e;
  }
  let boards;
  try {
    boards = await (deps?.listBoards || listBoards)(token);
  } catch (e) {
    if (e instanceof PinterestError) return say(telegram, `⚠️ Could not load boards. ${e.message}`);
    throw e;
  }
  await setSetting('boards', { items: boards, at: nowSec }, nowSec);
  if (!boards.length) return say(telegram, 'No boards found on this Pinterest account. Create one on Pinterest, then tap Boards again.');
  const current = await getSetting('default_board');
  return say(telegram, `Pick the default board${current ? ` (now: ${current.name})` : ''}:`,
    kb(boards.slice(0, 20).map((b, i) => [[b.name.slice(0, 40), `pin:setboard:${i}`]])));
}

async function showQueue(telegram, nowSec) {
  const pins = await listPins({ limit: 30 });
  const open = pins.filter((p) => p.status !== 'published');
  const published = pins.filter((p) => p.status === 'published').length;
  if (!open.length) return say(telegram, `📋 Queue is empty.${published ? ` ${published} published so far.` : ''}`);
  const lines = open.map((p) => `#${p.id} ${p.title || 'Untitled'} · ${p.status}${p.scheduled_at ? ` · ${formatIstWhen(p.scheduled_at)}` : ''}`);
  const rows = [];
  for (let i = 0; i < open.length && i < 12; i += 2) {
    rows.push(open.slice(i, i + 2).map((p) => [`#${p.id}`, `pin:view:${p.id}`]));
  }
  void nowSec;
  return say(telegram, `📋 Queue (${open.length})\n${lines.join('\n')}`, kb(rows));
}

async function showPin(telegram, id, nowSec) {
  const p = await getPin(id);
  if (!p) throw new Error('That pin no longer exists.');
  const text = [
    `#${p.id} ${p.title || 'Untitled'}`,
    p.description ? `\n${p.description.slice(0, 400)}` : '',
    '',
    `Status: ${p.status}`,
    `Board: ${p.board_name || 'not set'}`,
    `Time: ${p.scheduled_at ? formatIstWhen(p.scheduled_at) : 'not scheduled'}`,
    p.attempts ? `Attempts: ${p.attempts}` : '',
    p.last_error ? `Last error: ${p.last_error}` : '',
    p.pin_url ? `Link: ${p.pin_url}` : '',
  ].filter((l) => l !== '').join('\n');
  const rows = [
    [['Preview', `pin:preview:${id}`], ['Edit caption', `pin:cap:${id}`]],
    [['Reschedule', `pin:time:${id}`], ['Change board', `pin:pboard:${id}`]],
  ];
  if (p.status === 'failed') rows.push([['Retry', `pin:retry:${id}`], ['Delete', `pin:del:${id}`]]);
  else if (p.status !== 'published') rows.push([['Publish now', `pin:now:${id}`], ['Delete', `pin:del:${id}`]]);
  rows.push([['Back to queue', 'pin:queue']]);
  void nowSec;
  return say(telegram, text, kb(rows));
}

async function publishNow(telegram, id, nowSec, deps) {
  const pin = await getPin(id);
  if (!pin) throw new Error('That pin no longer exists.');
  if (pin.status === 'published') throw new Error('Already published.');
  await updatePin(id, { status: 'scheduled', scheduledAt: nowSec, nextAttemptAt: 0 }, nowSec);
  let token;
  try {
    token = await (deps?.getAccessToken || getAccessToken)(nowSec);
  } catch (e) {
    if (e instanceof PinterestAuthError) return say(telegram, `⚠️ ${e.message}`);
    throw e;
  }
  const claimed = await claimPin(id, nowSec);
  if (!claimed) return say(telegram, 'This pin is already being published.');
  const result = await publishOne(claimed, token, { telegram, nowSec, pinterest: deps?.pinterest });
  if (result === 'published') return; // publishOne already messaged the owner
  if (result === 'retried') return say(telegram, 'Pinterest is busy or unreachable. The pin stays queued and will retry.');
  return undefined;
}

// ---- entry point -----------------------------------------------------------

/**
 * Entry point for the message router. Returns true when the message was handled
 * so no other handler runs. Non-owner and group messages are never consumed.
 */
export async function handlePinterestMessage(message, { telegram = telegramApi, nowSec = unixNow(), deps } = {}) {
  if (!isOwnerPrivate(message)) return false;
  const text = String(message.text || '').trim();
  if (/^\/pinterest(@\w+)?$/i.test(text)) {
    await showMenu(telegram, nowSec);
    return true;
  }
  if (text && /^\/cancel(@\w+)?$/i.test(text) && await getSetting('owner_state')) {
    await setState(null);
    await say(telegram, 'Cancelled.');
    return true;
  }
  if (message.photo || message.document) {
    if (!(await addModeOn(nowSec))) return false;
    const reply = await handleOwnerImage(message, { telegram, nowSec });
    if (reply) await say(telegram, reply);
    return true;
  }
  if (text && !text.startsWith('/') && await getSetting('owner_state')) {
    return handleOwnerText(message, { telegram, nowSec, deps });
  }
  return false;
}
