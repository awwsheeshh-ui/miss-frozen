// Pinterest scheduler: non-secret constants only.
//
// Credentials are NOT in this file. The owner enters the Pinterest app id and
// secret, the storage channel id and the OAuth tokens with owner-only commands,
// and they are kept in `pinterest_settings` (an owner-only table). Nothing here
// or anywhere in the repo holds a secret.

export const PINTEREST_API = 'https://api.pinterest.com/v5';
export const PINTEREST_AUTH_URL = 'https://www.pinterest.com/oauth/';
export const PINTEREST_TOKEN_URL = `${PINTEREST_API}/oauth/token`;
// The redirect URI is not a constant: the owner sets it during /Pinterest setup,
// and it must match the one registered on the Pinterest developer app.
export const PINTEREST_SCOPES = 'boards:read,pins:read,pins:write';
export const PIN_PUBLIC_URL = 'https://www.pinterest.com/pin/';

// Scheduling is always Indian Standard Time: UTC+05:30, no daylight saving.
export const TIMEZONE = 'Asia/Kolkata';
export const IST_OFFSET_SEC = 5 * 3600 + 30 * 60;

export const DEFAULT_DAILY_LIMIT = 3;
export const DEFAULT_SLOTS = ['09:00', '13:00', '19:30'];
export const MAX_DAILY_LIMIT = 50;
export const MAX_SLOTS = 12;
export const MAX_PUBLISH_ATTEMPTS = 5;

// Pinterest's own limits for a pin.
export const TITLE_MAX = 100;
export const DESCRIPTION_MAX = 800;
// Telegram's getFile cap; larger originals cannot be downloaded to publish.
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
export const SUPPORTED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

// An album is "complete" once no new item has arrived for this many seconds.
export const ALBUM_QUIET_SEC = 4;
// Add Pins mode ends itself after this much inactivity.
export const ADD_MODE_TTL_SEC = 60 * 60;
// A pin claimed for publishing is released after this lease if not finished.
export const PUBLISH_LEASE_SEC = 180;
// Token refresh happens this long before the access token expires.
export const TOKEN_REFRESH_MARGIN_SEC = 5 * 60;
