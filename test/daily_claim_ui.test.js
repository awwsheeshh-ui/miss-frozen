import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');

function loadStreak() {
  const sandbox = {};
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(read('shinobi mini app', 'web', 'js', 'streak.js'), sandbox, { filename: 'web/js/streak.js' });
  return sandbox.FBStreak;
}

// IST midnight 2026-12-28 is 2026-12-27T18:30:00Z.
const IST_MIDNIGHT_MS = Date.parse('2026-12-27T18:30:00Z');

test('countdown runs to the next 12:00 AM IST, never zero, never negative', () => {
  const S = loadStreak();
  assert.equal(S.msUntilNextDay(IST_MIDNIGHT_MS - 1000), 1000, 'one second before IST midnight');
  assert.equal(S.msUntilNextDay(IST_MIDNIGHT_MS), 86400000, 'exactly at IST midnight waits a full day');
  assert.equal(S.msUntilNextDay(IST_MIDNIGHT_MS - 3600000 * 5 - 1000), 3600000 * 5 + 1000, 'mid-day is measured to IST midnight');
  assert.equal(S.msUntilNextDay(NaN), 0, 'invalid time yields zero, not a crash');
  assert.equal(S.formatCountdown(3723000), '01:02:03');
  assert.equal(S.formatCountdown(59000), '00:00:59');
  assert.equal(S.formatCountdown(-5), '00:00:00');
  assert.equal(S.formatCountdown(NaN), '00:00:00');
});

test('reward amounts and the streak cycle are unchanged by the redesign', () => {
  const S = loadStreak();
  assert.equal(S.DAY_COINS, 500);
  assert.equal(S.DAY_CHAKRA, 100);
  assert.equal(S.BONUS_COINS, 1000);
  assert.equal(S.BONUS_CHAKRA, 200);
  assert.equal(S.CYCLE, 7);
});

test('the four visual states map to the day cells the UI draws', () => {
  const S = loadStreak();
  const states = (v) => v.days.map((d) => d.state).join(',');

  // Available: streak 3 yesterday, so day 4 is ready and the rest are locked.
  const available = S.view({ streak: 3, lastClaim: '2026-12-26', today: '2026-12-27' });
  assert.equal(available.claimedToday, false);
  assert.equal(states(available), 'done,done,done,ready,upcoming,upcoming,upcoming');

  // Claimed: today's cell is the current flame, future days stay locked.
  const claimed = S.view({ streak: 4, lastClaim: '2026-12-27', today: '2026-12-27' });
  assert.equal(claimed.claimedToday, true);
  assert.equal(states(claimed), 'done,done,done,claimed,upcoming,upcoming,upcoming');

  // Locked: a fresh account sees only day 1 ready and six locked days.
  const locked = S.view({ streak: 0, lastClaim: '', today: '2026-12-27' });
  assert.equal(states(locked), 'ready,upcoming,upcoming,upcoming,upcoming,upcoming,upcoming');

  // Seven-day completed: every cell is lit and the cycle is marked complete.
  const complete = S.view({ streak: 7, lastClaim: '2026-12-27', today: '2026-12-27' });
  assert.equal(complete.cycleComplete, true);
  assert.equal(states(complete), 'done,done,done,done,done,done,claimed');
  assert.equal(complete.days[6].reward.bonus, true);
  assert.equal(complete.headline, 'Seven-day streak complete');
});

test('claimed copy no longer reads like a payment screen', () => {
  const app = read('shinobi mini app', 'web', 'js', 'app.js');
  const banned = [
    /Claim complete/, /Paid by the bot/i, /paid by the bot/, /Nothing was paid twice/,
    /Rewards are paid/, /Coins paid/, /Chakra paid/,
  ];
  for (const pattern of banned) assert.doesNotMatch(app, pattern, 'banned: ' + pattern);
  const streak = read('shinobi mini app', 'web', 'js', 'streak.js');
  assert.doesNotMatch(streak, /unlocks after|paid/i, 'streak model has no payment or unlock wording');

  assert.match(app, /Daily Rewards Collected/);
  assert.match(app, /data-countdown/, 'claimed state shows a live countdown');
});

test('the claim button is the only claim control and is blocked while in flight or claimed', () => {
  const app = read('shinobi mini app', 'web', 'js', 'app.js');
  // Available state is the only one with data-action="claim".
  const claimBlock = app.slice(app.indexOf('  function claimBlock() {'), app.indexOf('  function claimResultCard() {'));
  assert.equal((claimBlock.match(/data-action="claim"/g) || []).length, 1);
  const claimedBranch = claimBlock.slice(claimBlock.indexOf('if (claimedToday())'), claimBlock.indexOf('const view = streakView();\n    return'));
  assert.doesNotMatch(claimedBranch, /data-action/, 'the claimed state is inactive');
  assert.match(claimedBranch, /role="status"/);

  // The claim handler refuses a second call while one is in flight or already claimed.
  assert.match(app, /if \(state\.claiming \|\| claimedToday\(\)\) return;/);
  assert.match(app, /state\.claiming = true;/);
});

test('streak cells use flames and locks, never checkmarks', () => {
  const app = read('shinobi mini app', 'web', 'js', 'app.js');
  const map = /const dayIcon = \{([^}]*)\}/.exec(app);
  assert.ok(map, 'day icon map exists');
  assert.doesNotMatch(map[1], /check/, 'no checkmark in the streak');
  assert.match(map[1], /done: 'streak'/);
  assert.match(map[1], /claimed: 'streak'/);
  assert.match(map[1], /ready: 'streak'/);
  assert.match(map[1], /upcoming: 'lock'/);
});

test('countdown stops when the screen leaves and re-reads the dashboard on a new IST day', () => {
  const app = read('shinobi mini app', 'web', 'js', 'app.js');
  const start = app.slice(app.indexOf('  function startCountdown() {'), app.indexOf('  // The just-claimed animations'));
  assert.match(start, /if \(!el\.isConnected\) \{ stopCountdown\(\); return; \}/);
  assert.match(start, /today\(\) !== countdownDay\) \{ stopCountdown\(\); refresh\(\); return; \}/);
  assert.match(app, /root\.innerHTML = shell\(view\(\)\);\s*syncBackButton\(\);\s*startCountdown\(\);/);
});

test('reward animations are one-shot and cleared from the DOM afterwards', () => {
  const app = read('shinobi mini app', 'web', 'js', 'app.js');
  assert.match(app, /state\.freshClaim = !!payload\.claim\.claimed;/);
  assert.match(app, /classList\.remove\('is-fresh'\)/);
  assert.match(app, /state\.flash = null; \/\/ the reward card/);
});

test('animations are light and fully disabled under reduced motion', () => {
  const css = read('shinobi mini app', 'web', 'css', 'app.css');
  const media = /@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/.exec(css);
  assert.ok(media, 'reduced-motion block exists');
  for (const selector of ['.btn-primary.claim', '.btn-primary.claim::after', '.claim-fx i', '.day .day-ico',
    '.day.is-fresh', '.reward-result.is-fresh .reward-tile', '.streak-panel.cycle-complete::before']) {
    assert.ok(media[1].includes(selector), 'reduced motion covers ' + selector);
  }
  assert.match(media[1], /animation: none !important/);

  // Only transform and opacity are animated, not box-shadow sweeps on every frame.
  assert.doesNotMatch(css, /@keyframes [^{]*\{[^}]*\}\s*\}\s*\n?\.[^{]*filter:/, 'no filter keyframes');
  assert.match(css, /@keyframes claim-sweep \{[\s\S]*?translateX/);
});

test('the Konoha reward icons exist in the central icon set', () => {
  const icons = read('shinobi mini app', 'web', 'js', 'icons.js');
  for (const glyph of ['🪙', '🔮', '📜', '🔥', '🔒', '🎉', '🕒']) {
    assert.ok(icons.includes(glyph), 'icons define ' + glyph);
  }
});
