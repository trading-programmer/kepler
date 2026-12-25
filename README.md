<img src="vscode-extension/media/app-icon.png" alt="Kepler's mascot: a small glowing planet with a visor and a ring" width="128" align="right">

# Kepler

[![CI](https://github.com/trading-programmer/kepler/actions/workflows/ci.yml/badge.svg)](https://github.com/trading-programmer/kepler/actions/workflows/ci.yml)
[![License: Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-blue.svg)](LICENSE)
![Node.js 22+](https://img.shields.io/badge/node-22%2B-339933)
[![kepler-knowledge MCP server](https://glama.ai/mcp/servers/trading-programmer/kepler/badges/score.svg)](https://glama.ai/mcp/servers/trading-programmer/kepler)
[![Listed on mcpservers.org](https://mcpservers.org/badge.svg)](https://mcpservers.org/servers/trading-programmer/kepler)

### Mission control for your Claude Code sessions

Every session you run — hosted by Kepler, or open in VS Code or a terminal — is a card on one screen, and the ones
waiting for you come to the front. The sessions Kepler runs ask on their card: answer a permission prompt or a question
there or from your phone, zoom in for the full chat and a diff of everything a turn changed. Self-hosted, open source.

![The orbit: four sessions at work; one asks to run a migration, it is allowed on its card, then its chat and the diff of its turn](docs/screenshots/orbit-hero.gif)

```bash
git clone https://github.com/trading-programmer/kepler && cd kepler
npm install && npm start   # the setup wizard opens in your browser
```

Needs Node.js 22+ and Claude (an API key) or GitHub Copilot. The details are under [Quick start](#quick-start).

> Status: **0.7 — early.** Kepler grew out of one developer's daily assistant and is now being opened up. Expect rough
> edges; Windows is the most tested platform. Contributions welcome.

## What it does

- **Every session on one screen: the orbit.** Kepler's own sessions and the ones open in other Claude clients, each a
  card with its state: working, waiting for you, done. Nothing to hunt for across windows and terminals.
- **Answer where you are.** A session Kepler runs puts its permission prompts, questions and plans on its card — a plan
  approved as it is or edited first. The Android app shows the same screen and answers from a notification.
- **See what a turn changed.** Every turn's changes come from git, so files touched by shell commands and deletions are
  in it too, with a map of what the turn read and changed and each step's reasoning next to its edits.
- **Steer long work.** A running command's output live, one task or sub-agent stopped while the turn goes on, a command
  moved to the background, a fork from any reply. A message sent mid-turn is taken at the next step, not at the turn's end. Quiet sessions are parked to free memory and wake with their history.

## Around it

Kepler grew into a personal engineering aide around that screen. All of it is optional:

- **A knowledge net.** Facts from your conversations, your Claude sessions and your notes, with embeddings and entities.
  It deduplicates, merges rephrasings, retires what a newer fact supersedes and checks doubtful facts against their
  sources. Claude sessions query it through an MCP server (`kepler-knowledge`).
- **The swarm.** Keplers share what they learn. A fact from your net on a topic you release becomes a general lesson —
  rewritten by the model, filtered for names, hosts and secrets, signed — and travels over Nostr relays; other
  Keplers' lessons on the topics you follow come into your sessions' knowledge search, marked unverified. Nobody is
  asked anything live, and a team can keep a circle of its own on its own relay. A station to browse topics, set what
  goes out and judge what comes in.
- **The atlas.** A map of your code learned from git history and build files: units, what changes together, who changes
  what, which facts are about which code.
- **Research.** Ask a question; Kepler searches the knowledge net, the atlas, your repositories and your plugins'
  sources (Jira, Confluence, …) and writes an answer with references.
- **Voice.** Push-to-talk on the PC, spoken answers (OpenAI, ElevenLabs or an offline voice, your own if you like), dictation into any chat.
  Talk with a session: its answers spoken in short, hands-free if you like, on the phone with the screen off too.
- **Several Keplers.** The one at home and the one on the work laptop, paired once: they ask each other what only one of
  them can know, pass on messages, and the one with the graphics card speaks for the other.
- **The Android app.** The same orbit on your phone or tablet, push-to-talk, notifications for what needs you.
- **Plugins.** Everything optional is a plugin you switch on: a morning newspaper about your work, a live wire of
  what changes in your tools, a watchdog that learns what to watch from your tools, the Holodeck (3D holograms of
  systems), the live Earth, and the integrations below. Anyone can write one — see [docs/plugins.md](docs/plugins.md).

| | |
|---|---|
| ![The Marketplace](docs/screenshots/marketplace.jpg) | ![The morning edition](docs/screenshots/news.jpg) |
| **The Marketplace:** put your Kepler together; each plugin has a page with its setup as a checklist. | **The morning edition:** a newspaper about your work, every morning. |

<sub>The screenshots show made-up data.</sub>

## Quick start

You need **Node.js 22+**, **git**, and Claude (an **[Anthropic API key](https://console.anthropic.com/)**, or a cloud
provider) or **GitHub Copilot** (its CLI, signed in) — or both.

```bash
git clone https://github.com/trading-programmer/kepler
cd kepler
npm install
npm start
```

Something off before it even starts? `npm run doctor` checks the install without starting Kepler — Node,
dependencies, git, the Claude/Copilot tools, data and setup, the database, providers and keys (by presence only,
never their values), repository folders, plugin manifests and the port — and says how to fix what it finds.
`npm run doctor -- --json` prints the same report as JSON for a bug report; `--port` and `--root` check another
port or checkout. It exits non-zero only on errors, not on warnings about unfinished setup or optional tools.

Your browser opens the setup wizard at `http://localhost:8081/setup`. It walks you through who you are, the models
(Claude or Copilot, for the chat and for the background work), memory, voice, your code, plugins, the phone and VS Code
— and says what each option costs. When it is done, the orbit is at `http://localhost:8081/orbit`.

![The setup wizard](docs/images/setup.png)

**VS Code:** install the extension from `vscode-extension/` (or the VSIX from a release) and open *Kepler: Orbit*.
**Phone:** build the app in [`mobile/android`](mobile/android/README.md) and scan the pairing QR code from Settings.
**As an app:** `Kepler.bat` (Windows) or `./kepler.sh` (macOS, Linux) opens Kepler in a window of its own — Chrome's
app mode, else Edge, Chromium or Brave, else your browser — and starts it first when it is not running.
**In the background (Windows):** the wizard's last step, or `npm run autostart`, installs a logon task: Kepler runs in
the tray, whose menu opens the orbit (so does a double-click), shows the live logs, restarts and quits it.

## What it costs

Kepler itself is free (Apache 2.0). You pay the providers you choose, with your own accounts:

| | | |
|---|---|---|
| **Claude** (required) | Anthropic API, pay per use | chat on `claude-sonnet-5-5` ($2 / $10 per million tokens in/out), background on `claude-haiku-5-5` ($0.10 / $0.50). Light use: a few dollars a month. A daily budget (default $3) caps background work. |
| Embeddings | Voyage, OpenAI, Ollama (local) or none | Voyage and OpenAI cost cents a month for a personal knowledge net |
| Voice | OpenAI or ElevenLabs, optional; speaking and listening also offline on your computer | OpenAI speech ~$15 per million characters; ElevenLabs plans from ~$5 / month; offline free (a ~65 MB voice, ~670 MB for listening) |

Kepler uses the Claude Agent SDK with your API key. It does not use or offer a claude.ai subscription login.

## Built-in plugins

| Plugin | What | Needs |
|---|---|---|
| Jira & Confluence | your sprint, your teams' stories, research in Confluence | Jira Cloud or Server/Data Center, an API token |
| GitHub | red Actions runs with their cause, re-run offers | a token (github.com or Enterprise) |
| Jenkins | failed builds analysed | URL, user, API token |
| Microsoft Teams | your chats with what the knowledge net knows beside them, replies in your voice, the chats waiting for you as stories along the top, a Claude session started from a chat; optional auto-replies | an Entra ID app registration (no admin consent) |
| Mail & Calendar | meetings on the orbit's horizon, mail triage, reminders | Google account, or Microsoft via an ICS feed |
| Spotify | music and podcasts, the assistant's radio | a Spotify developer app; Premium for playback |
| Morning edition | a newspaper about your work every morning | — |
| Wire | a live feed of what changes in Jira, Confluence, git, pull requests, pipelines, Teams, your calendar and the watchdog, bundled into stories | the plugins of the tools you want in it |
| Meeting notes | records a meeting on your click (or when Teams uses the microphone and you say yes), transcribes it on your PC, writes the notes and keeps the lasting facts | Windows; a one-time download of ~510 MB (whisper.cpp) |
| Flights | watches the prices of the trips you set up on Google Flights, keeps their history, tells you when one is clearly below its usual | Python 3.10+ with fli (`pip install flights`) |
| Whereabouts | knows whether you are at home or out, or where you are, as far as you allow it on the phone, for each Kepler by itself | the phone app |
| Samsung TV | controls your Samsung TV by voice, in the chat or with a tap: on and off, volume, apps, pause and play, over your home network only | a Samsung TV from 2016 or later |
| WiZ lights | switches the WiZ lamps in your home by voice, in the chat or with a tap, room by room, over your home network only | WiZ lamps with local communication allowed |
| Own time | an evening the assistant has for itself: no task, a notebook of its own, free to read back through your days and look at Kepler; in the morning it brings something up, or nothing | Claude; Chrome or Edge for its eyes |
| Watchdog | learns what to watch from your tools, alerts when something is off | the tools you connect |
| Swarm | Keplers share what they learn over Nostr; a team circle on its own relay | — (a relay of your own: [setup](plugins/swarm/relay/README.md)) |
| Holodeck | 3D holograms of systems and things | — |
| Knowledge Net | the knowledge net and the code atlas as a particle net: search it, see it light up as sessions use it | — |
| Live Earth | the Earth as weather satellites see it right now | — |
| FortiClient VPN | logs the free FortiClient back in after its timeout | Windows |
| Screensaver, System monitor | a quiet screensaver; the PC's load | Windows |

## Privacy and security

Kepler listens on your machine only; other devices need a token you create. Secrets stay in `data/` and are never
returned by the API. Actions that reach outside Kepler are only available on your own channels. Text goes only to the
providers you configure. The Swarm plugin is off until you switch it on, and then publishes only lessons on topics you
release, after its filters. Details: [SECURITY.md](SECURITY.md).

## Documentation

- [Configuration](docs/configuration.md) — every setting, Bedrock/Vertex/Foundry, running it
- [Architecture](docs/architecture.md) — how the pieces fit together
- [Writing a plugin](docs/plugins.md) — the manifest, the context API, widgets and stations, the marketplace
- [Contributing](CONTRIBUTING.md)

## License

[Apache License 2.0](LICENSE). Third-party material is listed in [NOTICE](NOTICE).

Kepler is an independent project, not affiliated with or endorsed by Anthropic. "Claude" is a trademark of Anthropic, PBC.
