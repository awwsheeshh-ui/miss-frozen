import { finalizeDrafts } from '../lib/pinterest/intake.js';
import { api } from '../lib/message_api.js';
import { OWNER_ID } from '../lib/config.js';
import { tasks } from 'sdk';

// Enqueued per image once the album may have settled. Idempotent: it only
// schedules drafts, so duplicate runs are harmless.
export default async function (input) {
  const res = await finalizeDrafts({ mediaGroupId: input?.mediaGroupId || null, pinId: input?.pinId || null });
  if (res.status === 'waiting') {
    await tasks.enqueue('pinterestFinalizeAlbum', input, { delay: res.delaySec });
    return res;
  }
  if (res.status === 'scheduled') {
    await api.sendMessage({ chat_id: OWNER_ID, text: res.text });
  }
  return res;
}
