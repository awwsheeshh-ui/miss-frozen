// Where the support inbox lives. Set by the owner with /setinbox inside the group
// that should receive user topics. Stored in topic_settings; topic_config.js is
// only the fallback until /setinbox has been run.
import { db } from 'sdk';
import { sql } from 'sdk/db';
import { SUPPORT_GROUP_ID as DEFAULT_GROUP_ID, SUPPORT_USERS_TOPIC_ID as DEFAULT_OWNER_TOPIC_ID } from './topic_config.js';

export const GROUP_KEY = 'support.inbox_group_id';
export const OWNER_TOPIC_KEY = 'support.inbox_owner_topic_id';
// Settings are read at most once a minute per instance, so group messages do not
// each pay a database round trip. /setinbox updates this instance immediately.
const CACHE_MS = 60_000;

let groupId = DEFAULT_GROUP_ID;
let ownerTopicId = DEFAULT_OWNER_TOPIC_ID;
let loadedAt = 0;

/** The support inbox supergroup id (negative). Call loadSupportGroup() first in a request. */
export const supportGroupId = () => groupId;
/** The "Owner requests" topic inside the inbox group. */
export const supportOwnerTopicId = () => ownerTopicId;

/** Reads the saved inbox settings, at most once a minute. Never throws. */
export async function loadSupportGroup(now = Date.now()) {
  if (now - loadedAt < CACHE_MS) return;
  loadedAt = now;
  try {
    const rows = await db.all(sql`SELECT setting_key AS k, setting_value AS v FROM topic_settings
      WHERE setting_key IN (${GROUP_KEY}, ${OWNER_TOPIC_KEY})`);
    const byKey = Object.fromEntries(rows.map((r) => [r.k, r.v]));
    groupId = byKey[GROUP_KEY] != null ? Number(byKey[GROUP_KEY]) : DEFAULT_GROUP_ID;
    ownerTopicId = byKey[OWNER_TOPIC_KEY] != null ? Number(byKey[OWNER_TOPIC_KEY]) : DEFAULT_OWNER_TOPIC_ID;
  } catch (e) {
    console.error('[support] could not load inbox settings:', e?.message || e);
  }
}

/** Saves the inbox group and its owner topic, and applies them to this instance at once. */
export async function saveSupportGroup({ chatId, ownerTopicThreadId }) {
  await db.run(sql`INSERT INTO topic_settings (setting_key, setting_value) VALUES (${GROUP_KEY}, ${String(chatId)})
    ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value`);
  await db.run(sql`INSERT INTO topic_settings (setting_key, setting_value) VALUES (${OWNER_TOPIC_KEY}, ${String(ownerTopicThreadId)})
    ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value`);
  groupId = Number(chatId);
  ownerTopicId = Number(ownerTopicThreadId);
  loadedAt = Date.now();
}
