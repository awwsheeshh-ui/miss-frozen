/**
 * Map photos from the private storage channel, served by cached Telegram file_id.
 *
 * Private t.me/c/… links are NOT public HTTP URLs, and copyMessage returns only a
 * message id, so a file_id can only be learned by forwarding a storage photo once.
 * That forward happens ONLY in the owner warm-up (`/mapcache`, see
 * storeStoragePhoto / warmStoragePhotos). Every user-facing path (map taps,
 * discovery messages, pet cards) reads the cache and never forwards or copies:
 * on a miss it sends the text without the photo.
 */

import { api } from '../message_api.js';
import { db } from 'sdk';
import { sql } from 'sdk/db';
import { MAP_IMAGE_CHAT_ID, MAP_IMAGE_MESSAGE_ID, LOCATION_IMAGES } from './constants.js';

const memCache = new Map();

/**
 * Cache key for a storage photo. Entries from the current storage channel are
 * stored under negative ids, which keeps them apart from legacy positive ids.
 * Reads and writes must both use this key.
 */
export function cacheKeyFor(storageChatId, storageMessageId) {
  return storageChatId === MAP_IMAGE_CHAT_ID ? -storageMessageId : storageMessageId;
}

async function readCachedFileId(key) {
  if (memCache.has(key)) return memCache.get(key);
  try {
    const row = await db.get(
      sql`SELECT file_id FROM map_media_cache WHERE storage_message_id = ${key}`,
    );
    if (row?.file_id) {
      memCache.set(key, row.file_id);
      return row.file_id;
    }
  } catch (e) {
    console.error('[map cache read]', key, e?.message || e);
  }
  return null;
}

/** Writes the cache. Throws on failure so the owner warm-up can report it. */
async function writeCachedFileId(key, fileId) {
  await db.run(sql`
    INSERT INTO map_media_cache (storage_message_id, file_id)
    VALUES (${key}, ${fileId})
    ON CONFLICT(storage_message_id) DO UPDATE SET file_id = excluded.file_id
  `);
  memCache.set(key, fileId);
}

function extractFileId(result) {
  try {
    const msg = result?.result || result;
    const photos = msg?.photo;
    if (Array.isArray(photos) && photos.length) {
      return photos[photos.length - 1].file_id;
    }
  } catch (_) {}
  return null;
}

/**
 * Cached file_id for a storage photo, or null. Read-only: never forwards.
 */
export async function getStoragePhotoFileId(_chatId, storageChatId, storageMessageId) {
  if (!storageMessageId) return null;
  return readCachedFileId(cacheKeyFor(storageChatId, storageMessageId));
}

/** Cached file_id for a map-channel photo (defaults to the main map). Read-only. */
export async function getMapPhotoFileId(chatId, storageMessageId) {
  return getStoragePhotoFileId(chatId, MAP_IMAGE_CHAT_ID, storageMessageId || MAP_IMAGE_MESSAGE_ID);
}

/**
 * Owner warm-up only. Forwards one storage photo into `chatId`, saves its
 * file_id and deletes the temporary copy. Returns { ok, fileId } or
 * { ok: false, reason }.
 */
export async function storeStoragePhoto(chatId, storageChatId, storageMessageId) {
  let temporaryMessageId = null;
  try {
    const forwarded = await api.forwardMessage({
      chat_id: chatId,
      from_chat_id: storageChatId,
      message_id: storageMessageId,
      disable_notification: true,
    });
    temporaryMessageId = forwarded?.message_id ?? forwarded?.result?.message_id ?? null;
    const fileId = extractFileId(forwarded);
    if (!fileId) return { ok: false, reason: 'not a photo' };
    await writeCachedFileId(cacheKeyFor(storageChatId, storageMessageId), fileId);
    return { ok: true, fileId };
  } catch (e) {
    const reason = e?.description || e?.message || String(e);
    console.error('[map photo warm-up]', storageMessageId, reason);
    return { ok: false, reason };
  } finally {
    if (temporaryMessageId) {
      try {
        await api.deleteMessage({ chat_id: chatId, message_id: temporaryMessageId });
      } catch (e) {
        console.error('[map photo temporary delete]', e?.description || e?.message || e);
      }
    }
  }
}

/**
 * Owner warm-up over a list of { label, chat, id } refs. Photos already cached
 * are not forwarded again. Returns one report line per ref.
 */
export async function warmStoragePhotos(chatId, refs) {
  const lines = [];
  for (const ref of refs) {
    const cached = await getStoragePhotoFileId(chatId, ref.chat, ref.id);
    if (cached) {
      lines.push(`✅ ${ref.label} (${ref.id}) already cached`);
      continue;
    }
    const r = await storeStoragePhoto(chatId, ref.chat, ref.id);
    lines.push(r.ok
      ? `✅ ${ref.label} (${ref.id}) saved`
      : `❌ ${ref.label} (${ref.id}): ${String(r.reason).replace(/[<>&]/g, '')}`);
  }
  return lines;
}

export function storageIdForLocation(locKey) {
  if (locKey == null || locKey === 'home') return MAP_IMAGE_MESSAGE_ID;
  const mid = LOCATION_IMAGES[locKey];
  if (mid == null) return MAP_IMAGE_MESSAGE_ID;
  return mid;
}

export { MAP_IMAGE_MESSAGE_ID, MAP_IMAGE_CHAT_ID };
