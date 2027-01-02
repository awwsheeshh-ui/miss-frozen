// Pinterest scheduler persistence. Lightweight metadata only: originals live in
// the private storage channel. Tables are created at runtime, the same way
// scheduling/jobs.js does, so schema.js compilation is not affected.
import { db } from 'sdk';
import { sql } from 'sdk/db';
import { unixNow } from '../scheduling/time.js';
import { PUBLISH_LEASE_SEC } from './config.js';

let schemaReady = false;

export async function ensurePinterestSchema() {
  if (schemaReady) return;
  await db.run(sql.raw(`CREATE TABLE IF NOT EXISTS pinterest_settings (
    k TEXT PRIMARY KEY,
    v TEXT NOT NULL,
    updated_at INTEGER NOT NULL DEFAULT 0
  )`));
  await db.run(sql.raw(`CREATE TABLE IF NOT EXISTS pinterest_pins (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    file_unique_id TEXT NOT NULL,
    file_id TEXT NOT NULL,
    storage_chat_id INTEGER,
    storage_message_id INTEGER,
    media_group_id TEXT,
    caption TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    board_id TEXT,
    board_name TEXT,
    status TEXT NOT NULL DEFAULT 'draft',
    scheduled_at INTEGER NOT NULL DEFAULT 0,
    lease_until INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    pin_id TEXT,
    pin_url TEXT,
    published_at INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL DEFAULT 0
  )`));
  // One row per physical image: a second copy of the same image is refused.
  await db.run(sql.raw('CREATE UNIQUE INDEX IF NOT EXISTS uidx_pinterest_pins_file ON pinterest_pins (file_unique_id)'));
  await db.run(sql.raw('CREATE INDEX IF NOT EXISTS idx_pinterest_pins_due ON pinterest_pins (status, scheduled_at)'));
  schemaReady = true;
}

// ---- settings (JSON values, owner-only keys) -------------------------------

export async function getSetting(key) {
  await ensurePinterestSchema();
  const row = await db.get(sql`SELECT v FROM pinterest_settings WHERE k = ${key}`);
  if (!row) return null;
  try { return JSON.parse(row.v); } catch (_) { return null; }
}

export async function setSetting(key, value, nowSec = unixNow()) {
  await ensurePinterestSchema();
  const v = JSON.stringify(value);
  await db.run(sql`
    INSERT INTO pinterest_settings (k, v, updated_at) VALUES (${key}, ${v}, ${nowSec})
    ON CONFLICT(k) DO UPDATE SET v = excluded.v, updated_at = excluded.updated_at
  `);
}

export async function clearSetting(key) {
  await ensurePinterestSchema();
  await db.run(sql`DELETE FROM pinterest_settings WHERE k = ${key}`);
}

// ---- pins ------------------------------------------------------------------

const PIN_COLS = `id, file_unique_id, file_id, storage_chat_id, storage_message_id, media_group_id,
  caption, title, description, board_id, board_name, status, scheduled_at, lease_until, attempts,
  next_attempt_at, last_error, pin_id, pin_url, published_at, created_at, updated_at`;

export async function getPin(id) {
  await ensurePinterestSchema();
  return (await db.get(sql.raw(`SELECT ${PIN_COLS} FROM pinterest_pins WHERE id = ${Number(id) | 0}`))) || null;
}

export async function findPinByFile(fileUniqueId) {
  await ensurePinterestSchema();
  return (await db.get(sql`SELECT * FROM pinterest_pins WHERE file_unique_id = ${fileUniqueId}`)) || null;
}

/** Inserts a draft. Returns { ok: true, id } or { ok: false, existing } for a duplicate image. */
export async function insertDraft(fields, nowSec = unixNow()) {
  await ensurePinterestSchema();
  const existing = await findPinByFile(fields.fileUniqueId);
  if (existing) return { ok: false, existing };
  const res = await db.run(sql`
    INSERT OR IGNORE INTO pinterest_pins
      (file_unique_id, file_id, storage_chat_id, storage_message_id, media_group_id, caption, title,
       description, board_id, board_name, status, created_at, updated_at)
    VALUES (${fields.fileUniqueId}, ${fields.fileId}, ${fields.storageChatId ?? null},
      ${fields.storageMessageId ?? null}, ${fields.mediaGroupId ?? null}, ${fields.caption || ''},
      ${fields.title || ''}, ${fields.description || ''}, ${fields.boardId ?? null},
      ${fields.boardName ?? null}, 'draft', ${nowSec}, ${nowSec})
  `);
  if (!res.rowsAffected) return { ok: false, existing: await findPinByFile(fields.fileUniqueId) };
  const row = await findPinByFile(fields.fileUniqueId);
  return { ok: true, id: row.id };
}

// Field name in code → column in the row (used by updatePin).
const UPDATABLE = {
  title: 'title', description: 'description', caption: 'caption', boardId: 'board_id',
  boardName: 'board_name', status: 'status', scheduledAt: 'scheduled_at', attempts: 'attempts',
  nextAttemptAt: 'next_attempt_at', lastError: 'last_error', pinId: 'pin_id', pinUrl: 'pin_url',
  publishedAt: 'published_at', leaseUntil: 'lease_until',
};

/**
 * Updates the given fields. Reads the row, merges, and writes every column with
 * a plain tagged template (no dynamic SQL, no bound-placeholder assumptions).
 */
export async function updatePin(id, fields, nowSec = unixNow()) {
  const cur = await getPin(id);
  if (!cur) return;
  const next = { ...cur };
  for (const key of Object.keys(fields)) {
    if (UPDATABLE[key]) next[UPDATABLE[key]] = fields[key] === undefined ? null : fields[key];
  }
  await db.run(sql`
    UPDATE pinterest_pins SET
      title = ${next.title ?? ''}, description = ${next.description ?? ''}, caption = ${next.caption ?? ''},
      board_id = ${next.board_id ?? null}, board_name = ${next.board_name ?? null}, status = ${next.status},
      scheduled_at = ${next.scheduled_at ?? 0}, lease_until = ${next.lease_until ?? 0},
      attempts = ${next.attempts ?? 0}, next_attempt_at = ${next.next_attempt_at ?? 0},
      last_error = ${next.last_error ?? null}, pin_id = ${next.pin_id ?? null}, pin_url = ${next.pin_url ?? null},
      published_at = ${next.published_at ?? 0}, updated_at = ${nowSec}
    WHERE id = ${Number(id) | 0}
  `);
}

export async function listPins({ statuses = null, limit = 50 } = {}) {
  await ensurePinterestSchema();
  const rows = await db.all(sql.raw(`SELECT ${PIN_COLS} FROM pinterest_pins ORDER BY scheduled_at = 0, scheduled_at, id LIMIT ${Number(limit) | 0}`));
  return statuses ? rows.filter((r) => statuses.includes(r.status)) : rows;
}

export async function deletePin(id) {
  await ensurePinterestSchema();
  await db.run(sql.raw(`DELETE FROM pinterest_pins WHERE id = ${Number(id) | 0}`));
}

/** Drafts that belong to one album (or the single pin when there is no group). */
export async function draftsForGroup(mediaGroupId, singleId) {
  await ensurePinterestSchema();
  const rows = await db.all(sql.raw(`SELECT ${PIN_COLS} FROM pinterest_pins WHERE status = 'draft' ORDER BY id`));
  return rows.filter((r) => (mediaGroupId ? r.media_group_id === mediaGroupId : r.id === singleId));
}

/** Unix times already used by queued or publishing pins (for slot planning). */
export async function takenTimes() {
  await ensurePinterestSchema();
  const rows = await db.all(sql`SELECT scheduled_at FROM pinterest_pins WHERE status IN ('scheduled', 'publishing') AND scheduled_at > 0`);
  return rows.map((r) => Number(r.scheduled_at));
}

/**
 * Atomically claims one pin for publishing. A pin is claimable when it is
 * scheduled and due, or when an earlier claim's lease has expired (a crash
 * mid-publish). Returns the claimed row, or null.
 */
export async function claimPin(id, nowSec = unixNow()) {
  await ensurePinterestSchema();
  const res = await db.run(sql`
    UPDATE pinterest_pins SET status = 'publishing', lease_until = ${nowSec + PUBLISH_LEASE_SEC}, updated_at = ${nowSec}
    WHERE id = ${id} AND ((status = 'scheduled' AND scheduled_at <= ${nowSec} AND next_attempt_at <= ${nowSec})
      OR (status = 'publishing' AND lease_until <= ${nowSec}))
  `);
  if (!res.rowsAffected) return null;
  return getPin(id);
}

export async function dueCandidates(nowSec = unixNow(), limit = 10) {
  await ensurePinterestSchema();
  return db.all(sql.raw(`SELECT id FROM pinterest_pins
    WHERE (status = 'scheduled' AND scheduled_at <= ${nowSec} AND next_attempt_at <= ${nowSec})
       OR (status = 'publishing' AND lease_until <= ${nowSec})
    ORDER BY scheduled_at LIMIT ${Number(limit) | 0}`));
}
