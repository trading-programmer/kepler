# Contributing to Kepler

Thanks for wanting to help. Kepler is a personal assistant that people run on their own machines, so every change
should keep it safe to run, cheap to run, and easy to understand.

## Ground rules

- Be kind; see the [Code of Conduct](CODE_OF_CONDUCT.md).
- Security problems go through GitHub's private vulnerability reporting, not issues ([SECURITY.md](SECURITY.md)).
- Contributions are licensed under the Apache License 2.0, like the project (section 5 of the license). No CLA.

## How changes come in

Through pull requests from forks; nobody pushes to this repository directly.

1. Fork the repository on GitHub and clone your fork.
2. Make the change on a branch of its own (`git switch -c fix-calendar-sync`).
3. Push the branch to your fork and open a pull request against `main`.
4. Keep your fork current: `git remote add upstream <this repository>` once, then `git pull upstream main`.

A plugin of your own needs no pull request here to run: it works from `data/plugins/` or a folder in `pluginDirs`. To
list it in the Marketplace, open a pull request that adds its entry to `registry/index.json`
([Publishing to the marketplace](docs/plugins.md#publishing-to-the-marketplace)).

## Getting started

```bash
git clone <your fork>
cd kepler
npm install
npm install --prefix plugins/swarm   # the Swarm plugin's own packages, for its tests
npm run doctor                       # checks the install; warnings about unfinished setup are fine here
npm test
npm start          # then open http://localhost:8081/setup
```

Requirements: Node.js 22 or newer, git. The voice features on the PC need SoX on your PATH; the Android app needs JDK 17
and the Android SDK (see [mobile/android/README.md](mobile/android/README.md)).

Run a second, throwaway Kepler for development on another port: `PORT=8099 node server.js` (it uses `data/` in the
checkout; delete the folder to start over).

## Where things are

| | |
|---|---|
| `server.js`, `app.js` | start-up order, access control, routes |
| `core/` | config, identity, secrets, plugins, the database, the LLM layer, embeddings |
| `assistant/` | the chat brain, the knowledge net, the atlas, sessions, voice |
| `brain/` | periodic modules (reflection, memory sync, session miner, proactive check) |
| `plugins/` | built-in plugins (integrations and optional stations) |
| `api/` | HTTP routes |
| `vscode-extension/` | the VS Code extension and the orbit's page code (`media/`) |
| `mcp/` | the knowledge MCP server for Claude sessions and the shared MCP hub |
| `mobile/android/` | the Android app |
| `docs/` | architecture, configuration, plugins |

New integrations belong in a plugin (see [docs/plugins.md](docs/plugins.md)), not in the core.

## Code style

- ES modules, no build step, 2-space indentation. Match the file you are in.
- Comments explain why, briefly. No commented-out code.
- No silent fallbacks: a situation that should not happen throws with a clear message.
- Text the assistant says or a prompt the model reads is English; the owner's language is applied at run time
  (`core/identity.js`, `core/i18n.js`).
- Never log or return secrets; never commit anything from `data/`.

## Tests

`npm test` runs every test with Node's built-in runner. Tests never touch a real `data/` folder or a real account:
the database is in memory under `node --test`, and network calls are faked. Add a test with every fix (one that fails
before it) and with every feature.

## Pull requests

- One topic per pull request; describe what changes and why in a few sentences.
- Keep the diff to what the change needs.
- CI must be green: tests, lint of the manifests, the secret scan, the Android build.
