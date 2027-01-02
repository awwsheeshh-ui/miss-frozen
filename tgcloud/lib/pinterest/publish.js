// Publishes due pins. Safe to run every few minutes and after restarts:
// each pin is claimed with a lease before any Pinterest call, and every
// outcome is written back before the next pin starts.
import { api as telegramApi } from '../message_api.js';
import { OWNER_ID } from '../config.js';
import { asUint8Array } from '../base64.js';
import { unixNow, backoffSec } from '../scheduling/time.js';
import { claimPin, updatePin, dueCandidates, getSetting, setSetting } from './store.js';
import { getAccessToken, markAuthExpired, authState, PinterestAuthError } from './auth.js';
import { createPin as apiCreatePin, PinterestError } from './pinterest_api.js';
import { MAX_PUBLISH_ATTEMPTS, MAX_IMAGE_BYTES, SUPPORTED_IMAGE_TYPES } from './config.js';
import { formatIstWhen } from './schedule.js';

const defaultDeps = {
  telegram: telegramApi,
  pinterest: { getAccessToken, createPin: apiCreatePin },
};

/** Sends a plain text note to the owner's private chat. Never throws. */
export async function notifyOwner(telegram, text, extra = {}) {
  try {
    await telegram.sendMessage({ chat_id: OWNER_ID, text, ...extra });
  } catch (e) {
    console.error('[pinterest notify]', e?.message || e);
  }
}

/** Publishes every due pin. Returns a summary for logs and tests. */
export async function publishDue({ nowSec = unixNow(), deps = defaultDeps, batch = 5 } = {}) {
  const summary = { published: 0, retried: 0, failed: 0, skipped: '' };
  if ((await getSetting('paused'))?.on) return { ...summary, skipped: 'paused' };

  const due = await dueCandidates(nowSec, batch);
  if (!due.length) return { ...summary, skipped: 'nothing_due' };

  let token;
  try {
    token = await deps.pinterest.getAccessToken(nowSec);
  } catch (e) {
    if (e instanceof PinterestAuthError) {
      // Stop the queue and tell the owner once per expiry, not once per pin.
      const state = await authState();
      if (state.state !== 'expired') {
        await markAuthExpired(e.reason, nowSec);
        await notifyOwner(deps.telegram, `⚠️ Pinterest login needs attention: ${e.message}\nPublishing is paused until you reconnect in /Pinterest.`);
      }
      return { ...summary, skipped: 'auth_expired' };
    }
    throw e;
  }

  for (const row of due) {
    const pin = await claimPin(row.id, nowSec);
    if (!pin) continue; // another run claimed it first
    const result = await publishOne(pin, token, { ...deps, nowSec });
    summary[result] = (summary[result] || 0) + 1;
    if (result === 'auth') return { ...summary, skipped: 'auth_expired' };
  }
  return summary;
}

/** Publishes one claimed pin. Returns 'published' | 'retried' | 'failed' | 'auth'. */
export async function publishOne(pin, token, { telegram = telegramApi, pinterest = defaultDeps.pinterest, nowSec = unixNow() } = {}) {
  const fail = async (message) => {
    await updatePin(pin.id, { status: 'failed', lastError: message, leaseUntil: 0 }, nowSec);
    await notifyOwner(telegram, `❌ Pin "${pin.title || 'Untitled'}" failed and was not published.\n${message}\nOpen /Pinterest → Queue to retry or delete it.`);
    return 'failed';
  };

  if (!pin.board_id) return fail('No board is set for this pin. Choose a board first.');

  let bytes;
  let contentType;
  try {
    const file = await telegram.getFile({ file_id: pin.file_id });
    if (Number(file?.file_size || 0) > MAX_IMAGE_BYTES) return fail('The image is larger than 20 MB, which the bot cannot download.');
    bytes = asUint8Array(await telegram.getFileContent(pin.file_id));
    contentType = sniffType(bytes);
    if (!SUPPORTED_IMAGE_TYPES.includes(contentType)) return fail('That file is not a JPEG, PNG or WebP image.');
  } catch (e) {
    return retryOrFail(pin, `Could not download the image from Telegram: ${e?.message || e}`, nowSec, telegram);
  }

  try {
    const pinned = await pinterest.createPin({
      accessToken: token,
      boardId: pin.board_id,
      title: pin.title,
      description: pin.description,
      imageBytes: bytes,
      contentType,
    });
    await updatePin(pin.id, {
      status: 'published', pinId: pinned.id, pinUrl: pinned.url, publishedAt: nowSec,
      lastError: null, leaseUntil: 0,
    }, nowSec);
    await notifyOwner(telegram,
      `✅ Published: ${pin.title || 'Untitled'}\nBoard: ${pin.board_name || pin.board_id}\nTime: ${formatIstWhen(nowSec)}\nLink: ${pinned.url}`);
    return 'published';
  } catch (e) {
    if (!(e instanceof PinterestError)) throw e;
    if (e.kind === 'auth') {
      // Expired or revoked login: keep the pin scheduled, stop the queue.
      await updatePin(pin.id, { status: 'scheduled', leaseUntil: 0, lastError: e.message }, nowSec);
      await markAuthExpired('expired', nowSec);
      await notifyOwner(telegram, `⚠️ Pinterest login expired while publishing. Reconnect in /Pinterest. Your queue is kept.`);
      return 'auth';
    }
    if (e.kind === 'rate_limit') {
      // Not the pin's fault: wait the server's Retry-After and do not count an attempt.
      const wait = Math.max(e.retryAfterSec || 0, backoffSec(1));
      await updatePin(pin.id, { status: 'scheduled', leaseUntil: 0, nextAttemptAt: nowSec + wait, lastError: e.message }, nowSec);
      return 'retried';
    }
    if (e.kind === 'transient') return retryOrFail(pin, e.message, nowSec, telegram);
    return fail(e.message);
  }
}

async function retryOrFail(pin, message, nowSec, telegram) {
  const attempts = Number(pin.attempts || 0) + 1;
  if (attempts >= MAX_PUBLISH_ATTEMPTS) {
    await updatePin(pin.id, { status: 'failed', attempts, lastError: message, leaseUntil: 0 }, nowSec);
    await notifyOwner(telegram, `❌ Pin "${pin.title || 'Untitled'}" failed after ${attempts} tries.\n${message}\nOpen /Pinterest → Queue to retry.`);
    return 'failed';
  }
  await updatePin(pin.id, {
    status: 'scheduled', attempts, leaseUntil: 0, nextAttemptAt: nowSec + backoffSec(attempts), lastError: message,
  }, nowSec);
  return 'retried';
}

/** Detects the real image type from its first bytes (never trusts file names). */
export function sniffType(bytes) {
  if (!bytes || bytes.length < 12) return 'application/octet-stream';
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg';
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[8] === 0x57 && bytes[9] === 0x45) return 'image/webp';
  return 'application/octet-stream';
}

export async function setPaused(on, nowSec = unixNow()) {
  await setSetting('paused', { on: !!on, at: nowSec }, nowSec);
}


