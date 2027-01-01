// Official Pinterest REST API v5 client. OAuth only, no browser automation.
// Errors are classified so the publisher can retry, back off, or stop.
import { fetch } from 'sdk';
import { bytesToBase64 } from '../base64.js';
import { PINTEREST_API, PINTEREST_TOKEN_URL, PINTEREST_AUTH_URL, PINTEREST_SCOPES, PIN_PUBLIC_URL } from './config.js';

export class PinterestError extends Error {
  /** kind: 'auth' | 'rate_limit' | 'transient' | 'permanent' */
  constructor(message, { kind, status = 0, retryAfterSec = 0 } = {}) {
    super(message);
    this.name = 'PinterestError';
    this.kind = kind;
    this.status = status;
    this.retryAfterSec = retryAfterSec;
  }
}

export function classifyStatus(status) {
  if (status === 401 || status === 403) return 'auth';
  if (status === 429) return 'rate_limit';
  if (status >= 500) return 'transient';
  return 'permanent';
}

function basicAuth(appId, appSecret) {
  return 'Basic ' + btoa(`${appId}:${appSecret}`);
}

async function call(url, { method = 'GET', headers = {}, body } = {}) {
  let res;
  try {
    res = await fetch(url, { method, headers, body });
  } catch (e) {
    throw new PinterestError(`Network error talking to Pinterest: ${e?.message || e}`, { kind: 'transient' });
  }
  let data = null;
  try { data = await res.json(); } catch (_) { data = null; }
  if (!res.ok) {
    const detail = (data && (data.message || data.error_description || data.error)) || `HTTP ${res.status}`;
    const retry = Number(res.headers?.get?.('retry-after')) || 0;
    throw new PinterestError(`Pinterest said: ${detail}`, {
      kind: classifyStatus(res.status), status: res.status, retryAfterSec: retry,
    });
  }
  return data;
}

/** Authorization URL the owner opens in a browser to approve the app. */
export function buildAuthorizeUrl({ appId, redirectUri, state }) {
  const q = new URLSearchParams({
    client_id: appId, redirect_uri: redirectUri, response_type: 'code', scope: PINTEREST_SCOPES, state,
  });
  return `${PINTEREST_AUTH_URL}?${q.toString()}`;
}

/** Exchanges an authorization code for access and refresh tokens. */
export async function exchangeCode({ appId, appSecret, redirectUri, code }) {
  const body = new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri });
  return tokenRequest(appId, appSecret, body);
}

/** Refreshes the access token using the stored refresh token. */
export async function refreshAccessToken({ appId, appSecret, refreshToken }) {
  const body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken });
  return tokenRequest(appId, appSecret, body);
}

async function tokenRequest(appId, appSecret, body) {
  const data = await call(PINTEREST_TOKEN_URL, {
    method: 'POST',
    headers: {
      Authorization: basicAuth(appId, appSecret),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: body.toString(),
  });
  if (!data?.access_token) throw new PinterestError('Pinterest returned no access token.', { kind: 'auth' });
  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || null,
    expiresIn: Number(data.expires_in) || 0,
    refreshExpiresIn: Number(data.refresh_token_expires_in) || 0,
  };
}

/** Lists the account's boards (follows pagination, capped at 5 pages). */
export async function listBoards(accessToken) {
  const boards = [];
  let bookmark = '';
  for (let page = 0; page < 5; page += 1) {
    const qs = bookmark ? `?bookmark=${encodeURIComponent(bookmark)}` : '';
    const data = await call(`${PINTEREST_API}/boards${qs}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    for (const b of data?.items || []) boards.push({ id: String(b.id), name: String(b.name || 'Untitled board') });
    if (!data?.bookmark) break;
    bookmark = data.bookmark;
  }
  return boards;
}

/** Creates a pin from image bytes (image_base64 source). Returns { id, url }. */
export async function createPin({ accessToken, boardId, title, description, imageBytes, contentType }) {
  const payload = {
    board_id: String(boardId),
    title: String(title || '').slice(0, 100),
    description: String(description || '').slice(0, 800),
    media_source: {
      source_type: 'image_base64',
      content_type: contentType,
      data: bytesToBase64(imageBytes),
    },
  };
  const data = await call(`${PINTEREST_API}/pins`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const id = data?.id ? String(data.id) : null;
  if (!id) throw new PinterestError('Pinterest created no pin id.', { kind: 'transient' });
  return { id, url: `${PIN_PUBLIC_URL}${id}/` };
}
