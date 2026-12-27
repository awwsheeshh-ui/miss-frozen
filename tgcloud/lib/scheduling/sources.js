/**
 * Job identities, task names and backfill sources.
 *
 * A job key is deterministic from the domain record it wakes up for, and it
 * embeds that record's session identity (start time, expiry, turn start). A
 * new session therefore gets a new key, and a task left over from an older
 * session cannot touch it: it fails its domain check and completes as stale.
 *
 * Keep the task names and the payload shapes backward-compatible. A queued
 * task runs the code deployed when it starts, so renaming a task module while
 * jobs are pending strands them.
 */

import { db } from 'sdk';
import { sql } from 'sdk/db';
import { unixNow, TASK_HORIZON_SEC, assertUnixSeconds } from './time.js';
import { bbqCompletionAt } from '../map/bbq_schedule.js';
import { LOBBY_IDLE_SEC } from '../games/constants.js';

const bbqDueAt = (lastRecoveryAt, chakra) => bbqCompletionAt(Number(lastRecoveryAt), chakra);

const IDLE_LOBBY_STATUSES = ['stake_select', 'custom_stake', 'challenge_pending', 'waiting'];

/** Jobs that a lobby row needs right now (idle expiry, XOXO turn, RPS round). */
export function lobbyJobsFor(r) {
  const out = [];
  if (IDLE_LOBBY_STATUSES.includes(r.status)) {
    out.push({
      key: lobbyIdleKey(r.id), type: 'lobbyidle', dueAt: Number(r.updated_at) + LOBBY_IDLE_SEC,
      userId: r.player_x_id ?? null, chatId: r.chat_id, payload: { lobbyId: Number(r.id) },
    });
    return out;
  }
  if (r.status !== 'playing' || !r.turn_started_at) return out;
  const turnStartedAt = Number(r.turn_started_at);
  if ((r.game_type || 'xoxo') === 'xoxo') {
    out.push({
      key: xoxoKey(r.id, turnStartedAt), type: 'xoxo', dueAt: turnStartedAt + XOXO_TURN_SEC,
      chatId: r.chat_id, payload: { lobbyId: Number(r.id), turnStartedAt },
    });
  } else {
    let phase = 'choosing';
    try { phase = JSON.parse(r.game_state || '{}').phase || 'choosing'; } catch (_) {}
    if (phase !== 'choosing' && phase !== 'revealed') return out;
    out.push({
      key: rpsKey(r.id, phase, turnStartedAt), type: 'rps', dueAt: turnStartedAt + XOXO_TURN_SEC,
      chatId: r.chat_id, payload: { lobbyId: Number(r.id), phase, turnStartedAt },
    });
  }
  return out;
}

/** Must equal PROTECTION_REMINDER_WINDOW_SEC in rpg/protect_reminder.js. */
export const PROTECTION_LEAD_SEC = 3 * 3600;
/** Must equal the pet rest session length in pet/store.js. */
export const PET_REST_OPEN_SEC = 30 * 60;
/** Must equal TURN_TIMEOUT_SEC in games/constants.js. */
export const XOXO_TURN_SEC = 120;

export const TASK_FOR_TYPE = Object.freeze({
  activity: 'completeActivity',
  clone: 'resolveCloneTimeout',
  protect: 'sendProtectionReminder',
  tsunade: 'completeTsunadeSearch',
  pet: 'completePetActivity',
  xoxo: 'expireXoxoTurn',
  broadcast: 'runBroadcast',
  bbq: 'completeBbqRecovery',
  rps: 'expireRpsRound',
  lobbyidle: 'expireLobbyIdle',
});

export const activityKey = (telegramId, shinobi, startedAt) => `activity:${telegramId}:${shinobi}:${startedAt}`;
export const cloneKey = (pendingId, expiresAt) => `clone:${pendingId}:${expiresAt}`;
export const protectKey = (telegramId, until) => `protect:${telegramId}:${until}`;
export const tsunadeKey = (telegramId, startedAt) => `tsunade:${telegramId}:${startedAt}`;
export const petKey = (telegramId, petId, startedAt) => `pet:${telegramId}:${petId}:${startedAt}`;
export const bbqKey = (telegramId, shinobi, startedAt) => `bbq:${telegramId}:${shinobi}:${startedAt}`;
export const broadcastKey = (userId, stampMs) => `broadcast:${userId}:${stampMs}`;
export const rpsKey = (lobbyId, phase, turnStartedAt) => `rps:${lobbyId}:${phase}:${turnStartedAt}`;
export const lobbyIdleKey = (lobbyId) => `lobbyidle:${lobbyId}`;
export const xoxoKey = (lobbyId, turnStartedAt) => `xoxo:${lobbyId}:${turnStartedAt}`;

/** The moment a protection reminder should fire for a shield ending at `until`. */
export function protectionDueAt(until, now = unixNow()) {
  return Math.max(now, Number(until) - PROTECTION_LEAD_SEC);
}

/** The moment a pet session is finished (rest is open-ended: 30 minutes). */
export function petDueAt(row) {
  const endsAt = Number(row.ends_at || 0);
  if (endsAt > 0) return endsAt;
  return Number(row.started_at) + PET_REST_OPEN_SEC;
}

/** Insert ledger rows without enqueueing; recovery enqueues them. */
async function scheduleJobRows(rows) {
  const t = unixNow();
  let inserted = 0;
  for (const r of rows) {
    const due = assertUnixSeconds(r.dueAt, 'dueAt');
    const res = await db.run(sql`
      INSERT OR IGNORE INTO scheduled_jobs
        (job_key, job_type, user_id, chat_id, due_at, status, payload, created_at, updated_at)
      VALUES (${r.key}, ${r.type}, ${r.userId ?? null}, ${r.chatId ?? null}, ${due}, 'pending',
        ${JSON.stringify(r.payload || {})}, ${t}, ${t})
    `);
    inserted += res.rowsAffected || 0;
  }
  return inserted;
}

/**
 * Find active domain records whose duty is due within the task horizon and
 * make sure each has a ledger row. Rows created here are `pending`; the
 * recovery pass enqueues them. Bounded per source. Returns rows inserted.
 */
export async function backfillDomainJobs(now = unixNow()) {
  const horizon = now + TASK_HORIZON_SEC;
  let inserted = 0;
  const add = async (rows) => { inserted += await scheduleJobRows(rows); };

  const activities = await db.all(sql`
    SELECT telegram_id, shinobi, kind, started_at, ends_at, chat_id FROM activities
    WHERE status = 'active' AND kind <> 'pet' AND ends_at > 0 AND ends_at <= ${horizon}
    LIMIT 25
  `);
  await add((activities || []).map((r) => ({
    key: activityKey(r.telegram_id, r.shinobi, r.started_at),
    type: 'activity', dueAt: r.ends_at, userId: r.telegram_id, chatId: r.chat_id,
    payload: { telegramId: r.telegram_id, shinobi: r.shinobi, startedAt: r.started_at, endsAt: r.ends_at, chatId: r.chat_id, kind: r.kind },
  })));

  const clones = await db.all(sql`
    SELECT id, attacker_id, expires_at FROM clone_pending
    WHERE status = 'pending' AND expires_at > 0 AND expires_at <= ${horizon}
    LIMIT 25
  `);
  await add((clones || []).map((r) => ({
    key: cloneKey(r.id, r.expires_at),
    type: 'clone', dueAt: r.expires_at, userId: r.attacker_id,
    payload: { cloneId: r.id, expiresAt: r.expires_at },
  })));

  const shields = await db.all(sql`
    SELECT telegram_id, protected_until FROM user_skills
    WHERE protected_until > ${now} AND protected_until - ${PROTECTION_LEAD_SEC} <= ${horizon}
    LIMIT 25
  `);
  await add((shields || []).map((r) => ({
    key: protectKey(r.telegram_id, r.protected_until),
    type: 'protect', dueAt: protectionDueAt(r.protected_until, now), userId: r.telegram_id,
    payload: { telegramId: r.telegram_id, until: r.protected_until },
  })));

  const searches = await db.all(sql`
    SELECT telegram_id, started_at, ends_at FROM tsunade_search
    WHERE status = 'active' AND ends_at > 0 AND ends_at <= ${horizon}
    LIMIT 25
  `);
  await add((searches || []).map((r) => ({
    key: tsunadeKey(r.telegram_id, r.started_at),
    type: 'tsunade', dueAt: r.ends_at, userId: r.telegram_id,
    payload: { telegramId: r.telegram_id, startedAt: r.started_at, endsAt: r.ends_at },
  })));

  const bbq = await db.all(sql`
    SELECT b.telegram_id, b.shinobi, b.bbq_start, b.last_recovery_at,
      COALESCE((SELECT i.qty FROM inventory i WHERE i.telegram_id = b.telegram_id AND i.item_name = 'Chakra'), 0) AS chakra
    FROM bbq_sessions b
    LIMIT 25
  `);
  await add((bbq || []).map((r) => {
    const chakra = Number(r.chakra || 0);
    return {
      key: bbqKey(r.telegram_id, r.shinobi, r.bbq_start), type: 'bbq',
      dueAt: bbqDueAt(r.last_recovery_at, chakra), userId: r.telegram_id,
      payload: { telegramId: r.telegram_id, shinobi: r.shinobi, startedAt: r.bbq_start },
    };
  }).filter((j) => j.dueAt <= horizon));

  // Game lobbies: idle expiry for unstarted lobbies, turn/round timers for live matches.
  const lobbies = await db.all(sql`
    SELECT id, status, game_type, game_state, turn_started_at, updated_at, chat_id, player_x_id, player_o_id
    FROM game_lobbies
    WHERE status IN ('stake_select', 'custom_stake', 'challenge_pending', 'waiting', 'playing')
    LIMIT 50
  `);
  await add((lobbies || []).flatMap((r) => lobbyJobsFor(r)).filter((j) => j.dueAt <= horizon));

  const pets = await db.all(sql`
    SELECT telegram_id, pet_id, activity_type, started_at, ends_at FROM pet_activity
    WHERE status = 'active' AND (
      (ends_at > 0 AND ends_at <= ${horizon})
      OR (activity_type = 'rest' AND ends_at = 0 AND started_at + ${PET_REST_OPEN_SEC} <= ${horizon})
    )
    LIMIT 25
  `);
  await add((pets || []).map((r) => ({
    key: petKey(r.telegram_id, r.pet_id, r.started_at),
    type: 'pet', dueAt: petDueAt(r), userId: r.telegram_id,
    payload: { telegramId: r.telegram_id, petId: r.pet_id, startedAt: r.started_at },
  })));

  const turns = await db.all(sql`
    SELECT lobby_id, turn_started_at, chat_id FROM game_lobbies
    WHERE status = 'playing' AND game_type = 'xoxo'
      AND turn_started_at > 0 AND turn_started_at + ${XOXO_TURN_SEC} <= ${horizon}
    LIMIT 25
  `);
  await add((turns || []).map((r) => ({
    key: xoxoKey(r.lobby_id, r.turn_started_at),
    type: 'xoxo', dueAt: Number(r.turn_started_at) + XOXO_TURN_SEC, chatId: r.chat_id,
    payload: { lobbyId: r.lobby_id, turnStartedAt: r.turn_started_at },
  })));

  return inserted;
}

