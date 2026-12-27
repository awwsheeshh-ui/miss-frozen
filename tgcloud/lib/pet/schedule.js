/**
 * Native completion for pet sessions (play, train, feed, rest).
 *
 * `startPetActivity` records a `pet` job due when the session ends. The
 * `completePetActivity` task calls `workPetActivity`, which settles the due
 * sessions of that owner (guarded by settlePetActivities' DELETE claim) and
 * delivers the completion DM. The DM text is stored in the job before it is
 * sent, so a retry never settles twice.
 */

import { render } from '../texts.js';
import { settlePetActivities } from './store.js';
import { activityCompleteText } from './text.js';
import { deliverOutbox, persistPayload } from '../scheduling/jobs.js';
import { send } from '../chat.js';

function petKeyboard(userId) {
  return {
    inline_keyboard: [[{ text: '🐾 Open Pets', callback_data: `pet_me:${userId}`, style: 'success' }]],
  };
}

async function sendPetMessage(m) {
  return send(m.chatId, { text: m.text, parse_mode: 'HTML', reply_markup: m.kb, disable_reply_target: true });
}

export async function workPetActivity(job) {
  const userId = Number(job.payload.telegramId);
  if (Array.isArray(job.payload.outbox)) {
    await deliverOutbox(job, job.payload.outbox, sendPetMessage);
    return {};
  }
  const done = await settlePetActivities(userId);
  if (!done || done.length === 0) {
    // Not due yet (reschedule) or already settled by an earlier run.
    return { stale: true };
  }
  job.payload.outbox = done.map((p) => {
    const body = `🐾 <b>PET ${String(p.activityType || 'activity').toUpperCase()}</b>\n\n`
      + activityCompleteText(p);
    return {
      kind: 'dm',
      chatId: userId,
      text: render({ id: userId, first_name: 'Shinobi' }, body),
      kb: petKeyboard(userId),
    };
  });
  job.payload.outboxIdx = 0;
  await persistPayload(job);
  await deliverOutbox(job, job.payload.outbox, sendPetMessage);
  return {};
}

