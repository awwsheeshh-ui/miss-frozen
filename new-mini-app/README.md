# Standalone mini app
All changes stay in new-mini-app/. Existing web/ and bot code are untouched; no bot link or deployment is configured.

The opening screen requires code 7878 on each page load and after tapping Lock. Wrong codes do not open the interface. This is a client-side privacy screen, NOT secure authentication: the code and static content can be inspected in source, and the repository is public. Do not put private content here. Real protection requires server-side authentication and protected content delivery.

Serve the directory over HTTPS for Telegram. Home, letter envelopes, archive/surprise menus and capsule countdown are initial implementations. Most letter bodies, branching, artwork and surprise content remain placeholders pending verified transcription. No deployment or bot integration performed.