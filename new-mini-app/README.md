# From ur Sheesh — standalone mini app

Open index.html through a local HTTP server or HTTPS static host. Enter 7878. Existing web/ and bot code are untouched. No deployment or bot linking has been performed.

## Included
Pastel pink and white interface, PIN gate, four destinations, swipeable letter rail, envelope reveal, branching sleep/hurt/cry scenes, scrapbook entries, countdown, optional media controller and configurable artwork slots.

## Editing
- content.js: original text and recovered passages; preserve stable IDs when editing routes.
- app.js: navigation and scene rendering.
- assets.json: optional image, audio and link slots. See ASSETS.md.
- style.css: responsive styling and reduced-motion support.
- COVERAGE.md: missing or uncertain source content.
- DEPLOYMENT.md: hosting instructions.
- TESTING.md: test scope and device checklist.

## Important limitations
The PIN and date lock are cosmetic only. The code and content are visible in this public repository. Do not store private content here. Real authentication and date protection require a server.

This is not a fully verified reproduction: several letters, original images, wishes, kisses and surprise pages remain incomplete. Missing content is marked rather than invented. Review against the source recording before publishing.

## Local preview
From this directory run `python -m http.server 8000` and open http://localhost:8000. Telegram integration requires an HTTPS URL configured separately in the bot.