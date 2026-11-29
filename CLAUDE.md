# Kepler — notes for Claude Code

Kepler is a Node.js (≥ 22, ES modules, no build step) personal assistant: `server.js` → `app.js`, SQLite in `data/`,
the orbit UI in `vscode-extension/media/`, plugins in `plugins/`. Start with [docs/architecture.md](docs/architecture.md).

## Working here

- `npm test` runs everything (Node's test runner, in-memory DB, no network). Run the tests that cover what you change:
  `node --import ./test/setup.mjs --test <files>`.
- A second Kepler for manual checks: `PORT=8099 KEPLER_NO_BROWSER=1 node server.js` (uses `data/` in the checkout).
- New integrations are plugins ([docs/plugins.md](docs/plugins.md)); `node scripts/check-plugins.mjs` checks manifests.
- Everything the user reads or a model is told is English; the owner's language is applied at run time
  (`core/identity.js`, `core/i18n.js`). The assistant's name comes from `assistantName()`, never a literal.
- Anything that changes per chat turn goes into the turn's context block, not the system prompt (warm processes).
- No silent fallbacks: throw with a clear message. Never log or return secrets; never commit `data/`.
- Comments explain why, in a line or two.
