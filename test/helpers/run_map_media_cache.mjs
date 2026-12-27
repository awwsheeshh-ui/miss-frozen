// Map photo cache contract: user taps never forward or copy a storage photo.
// Only the owner `/mapcache` warm-up forwards, once per photo, into the owner DM.
import assert from 'node:assert/strict';
import { api } from 'sdk';
import { db, sql } from './sdk_db_stub.mjs';

await db.run(sql.raw(`CREATE TABLE IF NOT EXISTS map_media_cache (
  storage_message_id INTEGER PRIMARY KEY,
  file_id TEXT NOT NULL
)`));

const calls = { forward: [], copy: [], del: [] };
let nextTemp = 900;
api.forwardMessage = async (p) => {
  calls.forward.push(p);
  return { message_id: nextTemp++, photo: [{ file_id: `F_${p.message_id}` }] };
};
api.copyMessage = async (p) => { calls.copy.push(p); return { message_id: 1 }; };
api.deleteMessage = async (p) => { calls.del.push(p); return {}; };

const media = await import('../../tgcloud/lib/map/media.js');
const refsMod = await import('../../tgcloud/lib/map/media_refs.js');
const { MAP_IMAGE_CHAT_ID } = await import('../../tgcloud/lib/map/constants.js');
const OWNER = 1;
const CHAT = 5;

await db.run(sql`DELETE FROM map_media_cache`);

// 1. A tap on an empty cache reads nothing and forwards/copies nothing.
assert.equal(await media.getMapPhotoFileId(CHAT, 2), null, 'empty cache → no photo');
assert.equal(calls.forward.length + calls.copy.length, 0, 'a tap never forwards or copies');

// 2. Warm-up forwards each photo once into the owner DM, caches it under the
//    negative key and deletes the temporary copy.
const lines = await media.warmStoragePhotos(OWNER, [
  { label: 'a', chat: MAP_IMAGE_CHAT_ID, id: 2 },
  { label: 'b', chat: MAP_IMAGE_CHAT_ID, id: 15 },
]);
assert.equal(calls.forward.length, 2, 'one forward per photo');
assert.ok(calls.forward.every((p) => p.chat_id === OWNER), 'warm-up lands in the owner DM');
assert.equal(calls.del.length, 2, 'every temporary copy is deleted');
assert.equal(lines.filter((l) => l.startsWith('✅')).length, 2, 'both report as saved');
const row = await db.get(sql`SELECT file_id FROM map_media_cache WHERE storage_message_id = -2`);
assert.equal(row?.file_id, 'F_2', 'saved under the negative key for the storage channel');

// 3. After warm-up a tap reads the cache: no new forward, no copy.
assert.equal(await media.getMapPhotoFileId(CHAT, 2), 'F_2', 'tap uses the cached file_id');
assert.equal(calls.forward.length, 2, 'no forward on the tap');
assert.equal(calls.copy.length, 0, 'no copy on the tap');

// 4. A second warm-up skips photos that are already cached.
const again = await media.warmStoragePhotos(OWNER, [{ label: 'a', chat: MAP_IMAGE_CHAT_ID, id: 2 }]);
assert.equal(calls.forward.length, 2, 'cached photos are not forwarded again');
assert.match(again[0], /already cached/);

// 5. A storage message that is not a photo is reported, not cached, and its
//    temporary copy is still removed.
api.forwardMessage = async (p) => { calls.forward.push(p); return { message_id: 950, text: 'x' }; };
const bad = await media.warmStoragePhotos(OWNER, [{ label: 'doc', chat: MAP_IMAGE_CHAT_ID, id: 99 }]);
assert.equal(bad[0], '❌ doc (99): not a photo', 'the reason is reported');
const none = await db.get(sql`SELECT file_id FROM map_media_cache WHERE storage_message_id = -99`);
assert.ok(!none, 'nothing cached for a non-photo');
assert.equal(calls.del.at(-1).message_id, 950, 'temporary copy deleted for the non-photo too');

// 6. The warm-up covers every photo the bot shows, and the discovery ids match rpg.
const ids = new Set(refsMod.storagePhotoRefs().map((r) => r.id));
for (const id of [2, 3, 4, 5, 6, 8, 10, 12, 14, 15, 16]) {
  assert.ok(ids.has(id), `warm-up covers storage message ${id}`);
}
assert.deepEqual(refsMod.DISCOVERY_PHOTO_IDS, { tsunade: 3, jiraiya: 4 });

console.log('map media cache: OK');
