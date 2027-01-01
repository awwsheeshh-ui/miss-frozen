# Pinterest Scheduler (owner only)

Owner-only `/Pinterest` menu in a private chat with @Konohalife_bot. Send images
(single or albums), each with an optional caption. The bot schedules them in IST,
publishes them to Pinterest through the official API, and keeps the queue.

**Status:** built and tested against mocks. Pinterest **Trial access is pending**,
so live publishing is not yet verified. Do not rely on it until Trial is approved
and a real test pin has gone through.

## Environment variables

**None.** The SDK does not document a runtime secret or environment-variable API,
so nothing is read from the environment and nothing is hardcoded. The owner enters
everything through `/Pinterest`:

| Item | Where it is kept | Notes |
|---|---|---|
| Pinterest app ID | `pinterest_settings` (key `app`) | |
| Pinterest app secret | `pinterest_settings` (key `app`) | Stored in the bot database, **in plaintext** (owner's decision). The setup message is deleted after saving. |
| Redirect URI | `pinterest_settings` (key `app`) | Must match the URI registered on the Pinterest app exactly. |
| OAuth tokens | `pinterest_settings` (key `token`) | Refreshed automatically before expiry. |
| Storage channel ID | `pinterest_settings` (key `storage`) | |

Only scheduling metadata lives in the database. Original images and captions live in
the private storage channel. No Supabase, no paid database, no external servers.

## Pinterest app setup

1. Sign in at developers.pinterest.com and create an app.
2. Add your redirect URI to the app. It must be an `https://` address you control.
3. Request the scopes the bot uses: `boards:read`, `pins:read`, `pins:write`.
4. Wait for **Trial access** to be approved. Until then, pins cannot be published live.
5. In the bot: `/Pinterest` → **Setup** → send the app ID, the secret, then the redirect URI.

## Storage channel setup

1. In Telegram, create a **private** channel (for example "Pin originals").
2. Add @Konohalife_bot as an **administrator** with permission to post messages.
3. Get the channel's numeric ID (it starts with `-100`).
4. In the bot: `/Pinterest` → **Setup** → send the ID as step 4 of 4.

Originals are copied into this channel when they are added. Publishing reads them back
from the bot, not from the channel itself.

## Connecting and using

1. `/Pinterest` → **Connect**. Open the link, approve the app.
2. Pinterest redirects to your redirect URI. Copy the full address from the browser bar
   and send it to the bot (it contains `code=`).
3. `/Pinterest` → **Boards** → choose the default board.
4. `/Pinterest` → **Add pins**, then send images. Put a caption on a photo to set its
   title and description (the first line becomes the title). Albums are detected
   automatically. Tap **Stop adding** when done. The bot confirms the IST times.
5. **Queue** lists pins. Tap one to preview, edit caption, reschedule, change board,
   publish now, retry (failed) or delete.
6. **Settings** sets the daily limit (default 3) and posting times (default 09:00,
   13:00, 19:30 IST).
7. **Pause / Resume**, and **Cancel all** (asks for confirmation; keeps published pins).

## How scheduling works

- A native scheduled task (`pinterestPublishDue`, cron `*/5 * * * *` UTC) publishes due
  pins every 5 minutes, also while the owner's phone is offline.
- Each pin is claimed with a 3-minute lease before any Pinterest call. Overlapping runs
  cannot publish the same pin twice. A crashed run's lease expires and the pin is retried.
- Each image is stored once (unique on the Telegram file ID). A duplicate is refused.
- Rate limits (429) wait the server's `Retry-After` and do not use up an attempt.
  Transient errors back off and fail the pin after 5 attempts. Permanent rejections fail
  the pin straight away with the reason.
- An expired login (401, or refresh refused) pauses the queue and tells the owner once.
  Pins are kept. Reconnect in `/Pinterest`.
- Every publish, failure and expiry is sent to the owner, with title, board, IST time and link.

## Known limits

- Images must be JPEG, PNG or WebP, at most 20 MB (Telegram's download limit).
- Tokens and the app secret are stored in the bot database in plaintext.
- If the bot crashes after Pinterest accepted a pin but before the result is saved, that
  pin could be published twice. The window is a few milliseconds.
- Live publishing is unverified until Pinterest Trial access is approved.

## Tests

```
npm test            # includes test/pinterest_scheduler.test.js
```

The suite covers scheduling math, duplicate prevention, persistence, publish claims and
leases, album confirmation, publish success and each failure path, auth refresh and
expiry, Pinterest error classification, and the owner-only gate.
