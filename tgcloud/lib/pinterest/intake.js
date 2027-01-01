// Bulk image intake (owner only, Add pins mode). Originals are copied into the
// private storage channel; only scheduling metadata is kept in the database.
import { tasks } from 'sdk';
import { api as telegramApi } from '../message_api.js';
import { unixNow } from '../scheduling/time.js';
import { insertDraft, draftsForGroup, takenTimes, updatePin, getSetting } from './store.js';
import { planTimes, formatIstWhen, normaliseLimit } from './schedule.js';
import { ALBUM_QUIET_SEC, ADD_MODE_TTL_SEC, MAX_IMAGE_BYTES, TITLE_MAX, DEFAULT_SLOTS } from './config.js';

const FINALIZE_TASK = 'pinterestFinalizeAlbum';

export function firstLine(text) {
  return String(text || '').split('\n')[0].trim().slice(0, TITLE_MAX);
}

export async function addModeOn(nowSec = unixNow()) {
  const mode = await getSetting('add_mode');
  return !!(mode?.on && nowSec - Number(mode.at || 0) <= ADD_MODE_TTL_SEC);
}

/** Picks the image out of a photo or document message. Null when not an image. */
export function imageFrom(message) {
  if (Array.isArray(message.photo) && message.photo.length) {
    const largest = message.photo[message.photo.length - 1];
    return { file: largest, kind: 'photo' };
  }
  const doc = message.document;
  if (doc && /^image\//.test(String(doc.mime_type || ''))) return { file: doc, kind: 'document' };
  return null;
}

/** Handles one image from the owner. Returns a short reply for the owner. */
export async function handleOwnerImage(message, { telegram = telegramApi, nowSec = unixNow() } = {}) {
  const storage = await getSetting('storage');
  if (!storage?.chatId) return 'Set the storage channel first: /Pinterest → Setup.';
  const image = imageFrom(message);
  if (!image) return 'Only photos and image files can be added. Send a photo or a JPEG, PNG or WebP file.';
  if (Number(image.file.file_size || 0) > MAX_IMAGE_BYTES) return 'That image is larger than 20 MB, which the bot cannot download.';

  let copy;
  try {
    copy = await telegram.copyMessage({
      chat_id: storage.chatId, from_chat_id: message.chat.id, message_id: message.message_id,
    });
  } catch (e) {
    return `Could not save the original to the storage channel: ${e?.message || e}`;
  }

  const caption = String(message.caption || '').trim();
  const res = await insertDraft({
    fileUniqueId: image.file.file_unique_id,
    fileId: image.file.file_id,
    storageChatId: storage.chatId,
    storageMessageId: copy?.message_id ?? null,
    mediaGroupId: message.media_group_id ? String(message.media_group_id) : null,
    caption,
    title: firstLine(caption),
    description: caption,
  }, nowSec);
  if (!res.ok) {
    const s = res.existing.status;
    const where = s === 'published' ? 'already published' : s === 'draft' ? 'waiting to be scheduled' : `already in the queue (${s})`;
    return `Skipped: this image is ${where}. Each image is only added once.`;
  }
  await tasks.enqueue(FINALIZE_TASK, {
    mediaGroupId: message.media_group_id ? String(message.media_group_id) : null,
    pinId: res.id,
  }, { delay: ALBUM_QUIET_SEC });
  return null; // accepted silently; the schedule confirmation follows the album
}

/**
 * Runs once an album has been quiet for ALBUM_QUIET_SEC. Assigns IST times to
 * every draft in the album and returns the confirmation lines for the owner.
 */
export async function finalizeDrafts({ mediaGroupId = null, pinId = null, nowSec = unixNow() } = {}) {
  const drafts = await draftsForGroup(mediaGroupId, pinId);
  if (!drafts.length) return { status: 'none' };
  const newest = Math.max(...drafts.map((d) => Number(d.updated_at || 0)));
  if (nowSec - newest < ALBUM_QUIET_SEC) {
    return { status: 'waiting', delaySec: ALBUM_QUIET_SEC - (nowSec - newest) + 1 };
  }

  const slots = (await getSetting('slots')) || DEFAULT_SLOTS;
  const limit = normaliseLimit((await getSetting('limit')) ?? undefined);
  const defaultBoard = await getSetting('default_board');
  const times = planTimes({
    nowSec, afterSec: nowSec, slots: Array.isArray(slots) ? slots : DEFAULT_SLOTS, limit,
    count: drafts.length, taken: await takenTimes(),
  });

  const lines = [];
  for (let i = 0; i < drafts.length; i += 1) {
    const d = drafts[i];
    const boardId = d.board_id || defaultBoard?.id || null;
    const boardName = d.board_name || defaultBoard?.name || null;
    await updatePin(d.id, { status: 'scheduled', scheduledAt: times[i], boardId, boardName, attempts: 0 }, nowSec);
    lines.push(`${i + 1}. ${d.title || 'Untitled'} — ${formatIstWhen(times[i])}`);
  }
  const header = `🗓 Scheduled ${drafts.length} pin${drafts.length === 1 ? '' : 's'} (IST, ${limit} a day):`;
  const note = defaultBoard ? '' : '\n\n⚠️ No default board yet. These pins will not publish until you set one in /Pinterest → Boards.';
  return { status: 'scheduled', text: `${header}\n${lines.join('\n')}${note}` };
}

export { FINALIZE_TASK };
