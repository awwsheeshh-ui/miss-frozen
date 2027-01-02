// Token storage, refresh and expiry handling. Tokens live in pinterest_settings
// (owner-only, set through /Pinterest). They are never printed or logged.
import { getSetting, setSetting, clearSetting } from './store.js';
import { refreshAccessToken, exchangeCode, PinterestError } from './pinterest_api.js';
import { TOKEN_REFRESH_MARGIN_SEC } from './config.js';
import { unixNow } from '../scheduling/time.js';

export class PinterestAuthError extends Error {
  constructor(message, reason) {
    super(message);
    this.name = 'PinterestAuthError';
    this.reason = reason; // 'not_connected' | 'expired' | 'refresh_failed' | 'no_app'
  }
}

export async function getApp() {
  const app = await getSetting('app');
  return app && app.appId && app.appSecret && app.redirectUri ? app : null;
}

export async function saveTokens(tokens, nowSec = unixNow()) {
  await setSetting('token', {
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    accessExpiresAt: nowSec + (tokens.expiresIn || 0),
    refreshExpiresAt: tokens.refreshExpiresIn ? nowSec + tokens.refreshExpiresIn : 0,
  }, nowSec);
  await setSetting('auth', { state: 'ok', reason: '', at: nowSec }, nowSec);
}

/** Connects the account from the code the owner copied from the redirect URL. */
export async function connectWithCode(codeOrUrl, nowSec = unixNow(), deps = { exchangeCode }) {
  const app = await getApp();
  if (!app) throw new PinterestAuthError('Set the app ID, secret and redirect URI first.', 'no_app');
  const code = extractCode(codeOrUrl);
  if (!code) throw new PinterestAuthError('No authorization code found. Paste the full redirect URL.', 'bad_code');
  const tokens = await deps.exchangeCode({ appId: app.appId, appSecret: app.appSecret, redirectUri: app.redirectUri, code });
  await saveTokens(tokens, nowSec);
  return true;
}

export function extractCode(text) {
  const s = String(text || '').trim();
  const m = /[?&]code=([^&\s#]+)/.exec(s);
  if (m) return decodeURIComponent(m[1]);
  return /^[\w.-]{8,}$/.test(s) ? s : null;
}

/**
 * Returns a usable access token, refreshing it when it is close to expiry.
 * Throws PinterestAuthError when the owner must reconnect.
 */
export async function getAccessToken(nowSec = unixNow(), deps = { refreshAccessToken }) {
  const app = await getApp();
  const token = await getSetting('token');
  if (!app || !token?.accessToken) throw new PinterestAuthError('Not connected to Pinterest.', 'not_connected');
  if (token.accessExpiresAt - nowSec > TOKEN_REFRESH_MARGIN_SEC) return token.accessToken;
  if (!token.refreshToken || (token.refreshExpiresAt && token.refreshExpiresAt <= nowSec)) {
    throw new PinterestAuthError('The Pinterest login has expired. Reconnect in /Pinterest.', 'expired');
  }
  try {
    const fresh = await deps.refreshAccessToken({
      appId: app.appId, appSecret: app.appSecret, refreshToken: token.refreshToken,
    });
    await saveTokens({ ...fresh, refreshToken: fresh.refreshToken || token.refreshToken }, nowSec);
    return fresh.accessToken;
  } catch (e) {
    if (e instanceof PinterestError && e.kind === 'auth') {
      throw new PinterestAuthError('Pinterest refused the refresh. Reconnect in /Pinterest.', 'refresh_failed');
    }
    throw e; // transient problems are retried by the publisher
  }
}

export async function markAuthExpired(reason, nowSec = unixNow()) {
  await setSetting('auth', { state: 'expired', reason, at: nowSec }, nowSec);
}

export async function authState() {
  return (await getSetting('auth')) || { state: 'none', reason: '' };
}

export async function disconnect() {
  await clearSetting('token');
  await setSetting('auth', { state: 'none', reason: '', at: unixNow() });
}
