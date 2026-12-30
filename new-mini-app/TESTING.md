# Test checklist
Manual verification still required on Android Telegram and browser.
- Open fresh: PIN required; wrong PIN rejected; 7878 unlocks; Lock resets.
- Navigate all four sections, back and letter pages; check sleep and hurt branches.
- Check countdown in Asia/Kolkata and date rollover.
- Verify missing content is clearly marked; no broken media or autoplay.
- Check keyboard focus, reduced motion, narrow viewport, and Telegram back button.
- Verify audio with a configured local file. No device or Telegram runtime test performed yet.

## Smoke test performed
JavaScript syntax parsed for app.js, content.js and media.js. A minimal mock DOM exercised incorrect PIN, correct PIN, all four home destinations, letter pagination, sleep branch, back navigation and lock. Passed. This is not a real browser, Telegram, media playback or visual test.
