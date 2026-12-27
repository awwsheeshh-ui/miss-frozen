# MissFrozen — Gaming Bot 🍥

Independent Telegram **gaming** bot split out of Frozen Blooded.

| | |
|---|---|
| Bot | [@Konohalife_bot](https://t.me/Konohalife_bot) (display name **GRACE**) |
| Owner ID | `9169241929` |
| TGCloud app | `app9091472088` |
| Mini App | https://app9091472088.tgcloud.ai/ |
| CI secret | `TGCLOUD_TOKEN_MISSFROZEN` (issued for **this app only**) |

Gaming features only: `/games` `/xoxo` `/rps` (+ cancels/stats), `/map`
`/mission` `/patrol`, `/shinobi_store` `/buy` `/inventory` `/equip` `/unequip`,
`/ability`, `/claim`+`/daily`, `/balance` `/profile` `/leaderboard` (`/lb`),
`/transfer`, gifts & socials, `/mt` `/kill` `/rob` `/protect` `/byakugan`
`/search_tsuna`, coupons (`/redeem` `/create_cc` `/list_cc` `/edit_cc`),
`/addcoins`, plus common commands. No study features, no `/imfrozen`.

Owner-only previews `/testT` (Tsunade) and `/testJ` (Jiraiya) replay the real
discovery message in the chat where they are typed — same photo, caption and
rich button — so the delivery can be checked without granting anything.

**`/eco on|off`** is available to the bot owner and to **Telegram group admins**
(verified live with `getChatMember`) — no `/imfrozen` registration is needed
or read. Ordinary users cannot change it. While economy is off in a group, the
existing economy-command lock applies unchanged.

## Setup (fresh database — no data is migrated)

```bash
npm ci
npm run validate          # syntax + imports + snapshot + tests
npx tgcloud login         # link THIS folder to app9091472088 / @Konohalife_bot
npx tgcloud status        # confirm the target app before doing anything else
npx tgcloud push          # deploy code + Mini App (web/)
npx tgcloud migrate --safe # create this bot's own tables (push never applies DB changes)
```

⚠️ `push` and `migrate` act on the **live app your token points at**. This
build targets only `app9091472088`; never use a token issued for another app
here. The CI workflow runs `push` and then `migrate --safe` automatically on
every push to `main`.

## Manual checks before first deploy

1. **BotFather** — bot username is `@Konohalife_bot` and display name is
   `GRACE`; Mini App / menu-button URL (if set) is
   `https://app9091472088.tgcloud.ai/`.
2. **GitHub secret** — `TGCLOUD_TOKEN_MISSFROZEN` contains a token issued for
   `app9091472088` only. The workflow refuses tokens embedding a different app id.
3. **Support inbox** — `tgcloud/lib/topic_config.js` still points at the shared
   support supergroup/topic used by Frozen Blooded. Change it if MissFrozen
   needs its own support group.
4. **Map media** — map photos are cached from the storage channel referenced in
   `tgcloud/lib/map/*`; keep @Konohalife_bot in that channel.

## Economy

Coins, inventory, purchases, games and RPG state live in this app's own
database only. Study rewards do not exist here and never touch this balance.

**Daily claim** happens in the Mini App only. `/claim` and `/daily` in the bot DM
open it via the `🎁 Claim` button; in a group the bot asks the member to run the
same command in the DM (`📩 Open bot DM` button); a member who already claimed
today gets the "come back tomorrow" notice instead.

**Leaderboards** — `/lb` shows the group board in a group (global board in the
DM). The `Global leaderboard` button edits the same message, and the global board
opened from a group keeps a `Group leaderboard` button to switch back — no new
message is ever sent.

**Patrol/mission return** — the card mentions the returning user, pays each line
in coins with the 🍥 icon (`→ +N 🍥`), shows XP on a `⭐` row, names active
boosters with what they added (Sakura/Axofly in coins, Capycorn only when it
actually shortened the activity), then the pending total and the Hokage Office
claim hint. `/balance` prints one stat per line with no blank spacer rows.

**`/kill` / `/rob` targeting** — the kill lands on the account: the target's
equipped shinobi is used, and a real shinobi always beats a legacy `Starter
Shinobi` row in slot 0. Nobody is protected — members who own no shinobi at all
are still valid targets and their starter becomes the killable companion.

## Layout

`tgcloud/` = deployed code (schema, lib, handlers, endpoints) · `web/` = Mini
App · `test/`, `scripts/validate.js` = local validation. See `AGENTS.md`.
