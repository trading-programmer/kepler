<img src="vscode-extension/media/app-icon.png" alt="Kepler's mascot: a small glowing planet with a visor and a ring" width="128" align="right">

# Kepler

[![CI](https://github.com/trading-programmer/kepler/actions/workflows/ci.yml/badge.svg)](https://github.com/trading-programmer/kepler/actions/workflows/ci.yml)
[![License: Apache 2.0](https://img.shields.io/badge/license-Apache%202.0-blue.svg)](LICENSE)
[![kepler-knowledge MCP server](https://glama.ai/mcp/servers/trading-programmer/kepler/badges/score.svg)](https://glama.ai/mcp/servers/trading-programmer/kepler)
[![Listed on mcpservers.org](https://mcpservers.org/badge.svg)](https://mcpservers.org/servers/trading-programmer/kepler)

### Everyone wants a Jarvis. Build your own.

Kepler is an open-source AI assistant that you put together yourself: give it a name, plug in the tools you use, and
talk to it, at your PC or [from your phone](#on-your-phone). It runs on your own machine, on **Claude or GitHub Copilot**.

[![A film: Kepler runs Claude and Copilot sessions, a tap on the phone allows the next step, it explains a line of its own code, answers a spoken question, sorts the mail, and makes a plugin somebody asks for](docs/screenshots/film.webp)](https://github.com/user-attachments/assets/5b2cd92d-c604-4f34-a8f8-ab17784f869f)
<br><sub>[Watch it with sound](https://github.com/user-attachments/assets/5b2cd92d-c604-4f34-a8f8-ab17784f869f), 22 seconds. And [what it can do](https://github.com/user-attachments/assets/69684818-5345-4e72-b2eb-35583931fb48), in one minute.</sub>

```bash
irm https://trading-programmer.github.io/kepler/install.ps1 | iex       # Windows, in PowerShell
curl -fsSL https://trading-programmer.github.io/kepler/install.sh | sh  # macOS and Linux
```

The setup wizard opens in your browser. You need either Claude (an API key or a cloud provider) or GitHub Copilot. More under
[Quick start](#quick-start), and a look at it without installing anything on [its page](https://trading-programmer.github.io/kepler/).

> Status: **0.13, early.** Kepler grew out of one developer's daily assistant and is now being opened up. Expect rough
> edges. Windows is the most tested platform. Contributions are welcome.

## Build yours

**Give it a name and a voice.** The setup wizard asks what your assistant is called. It can speak with a voice from
OpenAI or ElevenLabs, or with an offline one. With an Nvidia card you can make a voice from a recording, if the person
in it agrees.

**Plug in what you use.** GitHub, mail and calendar, music, meeting notes, flight prices, lights: each one is a plugin
you switch on in the Marketplace. Leave out what you don't need.

**Talk to it.** Type in the bar at the bottom of the screen, press a key and speak (Windows), or use the Android app.
Ask "what's on my calendar tomorrow?" or "which build is red, and why?", and it looks in the tools you connected.

**It remembers.** Kepler keeps facts from your chats, your coding sessions and your notes, and uses them when they
matter. It merges duplicates and drops what a newer fact replaces. If you want one conversation that goes on for days,
set `assistant.session.enabled` to `true` in `data/config.json`
([how it works](docs/configuration.md#the-assistant-as-one-session)).

**It runs your coding sessions.** Every Claude Code session is a light around your assistant, including the ones open in
VS Code or a terminal, and Kepler runs sessions on GitHub Copilot beside them. When one waits for you, its question comes
up in the middle. For the sessions Kepler runs, you can:

- answer a question or allow a command right there, or [from your phone](#on-your-phone)
- see what it changed and why, step by step, each with its diff and whether the tests ran
- have it walk you through the change before it goes out, with a button under its answer: from place to place in the code,
  its voice saying why
- ask your assistant how a session is doing, or have it pass on new work
- talk with the session itself, hands-free, in a voice of its own if you like
  ([what that needs](docs/configuration.md#talking-with-a-session))

![Four coding sessions as lights around the assistant; one asks to run a migration, it is allowed in the middle of the screen, then its chat, and beside it what it changed: each step with its reason, its diff and the tests](docs/screenshots/orbit-hero.gif)

**It fills the big screen, if you like.** Kepler One shows your assistant and your sessions on a television or a monitor, and
you lead it from the sofa by voice alone ([what you can say](docs/kepler-one.md)).

**It can live on several computers.** Pair the Kepler at home with the one on your work laptop. They ask each other what
only one of them can know, and pass on messages.

![The Marketplace, where you switch plugins on; each has a page with its setup as a checklist](docs/screenshots/marketplace.jpg)

<sub>The screenshots show made-up data.</sub>

## On your phone

**Remote control for your Claude Code and GitHub Copilot sessions.** They work on your PC while you are out. The Android
app shows what each one is doing, and tells you when one needs you.

![The Android app: a command is allowed with a tap, the session's answer read, a page seen before and after its change, a film and a recording played in the chat, and the assistant asked what else needs you](docs/screenshots/phone.gif)

- **Allow or answer:** read the command a session wants to run and allow it with a tap, or answer its question straight
  from the notification. Urgent ones can ring like a call.
- **See, watch and hear what it made:** a page before and after the change, a film, a recording. They open and play right in
  the chat.
- **Start and steer:** open a new session, read along, dictate the next step, send a photo or a file.
- **Talk:** with your assistant or with a session itself, hands-free, with the screen off if you like.
- **All your computers:** pair the Kepler at home and the one at work, and their sessions stand in one list.

The app talks straight to your own Kepler: no account, no cloud in between. Away from home it reaches your PC
over [Tailscale](https://tailscale.com) or your own HTTPS address.

**[Download the app](https://github.com/trading-programmer/kepler/releases/latest/download/kepler-android.apk)** and scan the QR code from
Settings › Phone & remote ([step by step](mobile/android/README.md#install)).

## Build with us

A plugin can be very small. This one lets your assistant check whether a website is up. Make a folder
`data/plugins/site-check` with two files:

`plugin.json`

```json
{ "id": "site-check", "name": "Site check", "version": "0.1.0",
  "description": "Tells you whether a website is up.", "server": "server.js" }
```

`server.js`

```js
import { z } from "zod";

export default async function activate(ctx) {
  ctx.tool({
    name: "checkSite",
    description: "Checks whether a website is up. Use it when the owner asks if a site is down.",
    schema: { url: z.url() },
    handler: async ({ url }) => `${url} answered with HTTP ${(await fetch(url)).status}`,
  });
}
```

Restart Kepler, switch the plugin on in the Marketplace, restart once more, and ask: "Is https://example.com up?"

Plugins can also run in the background, notify you, and add widgets or whole pages to the screen.
[`hello-widget`](examples/plugins/hello-widget) is a small example with a widget, and
[Writing a plugin](docs/plugins.md) explains the rest.

**Share it.** Fork this repository, put your folder into `plugins/` and open a pull request. Once it is merged, it comes
with the next update into everyone's Marketplace, with your name on it. You need nobody's permission to start, and no idea is
too small or too odd. [CONTRIBUTING.md](CONTRIBUTING.md) has the steps, for plugins and for Kepler itself.

## Built-in plugins

| Plugin | What it does for you | Needs |
|---|---|---|
| **Your day** | | |
| Mail & Calendar | shows your meetings, sorts your mail, reminds you | a Google account, or Microsoft via an ICS feed and a mail drop |
| Meeting notes | records a meeting when you say so, transcribes it on your PC, writes the notes and keeps the lasting facts | Windows; a one-time download of ~510 MB (whisper.cpp) |
| Microsoft Teams | shows the chats waiting for you with what Kepler knows about them, drafts replies; auto-replies only if you switch them on | a work or school account, an Entra ID app registration |
| Timers | lets the assistant set itself a timer and do a task when it rings | — |
| Flights | watches prices for your trips on Google Flights and tells you when one is clearly below its usual | Python 3.10+ with fli (`pip install flights`) |
| Morning edition | writes a newspaper about your work every morning | — |
| Whereabouts | lets the assistant know whether you are at home or out, as far as you allow it | the phone app |
| **Your code and tools** | | |
| GitHub | finds the cause of red Actions runs and offers to re-run them | a token (github.com or Enterprise) |
| Jenkins | reads failed builds for their cause | URL, user, API token |
| Jenkins Groovy | runs scripts in Jenkins' script console, for a session only after your yes | the Jenkins plugin, admin rights on Jenkins |
| Jira & Confluence | knows your sprint and your teams' stories, searches Confluence | Jira Cloud or Server/Data Center, an API token |
| Watchdog | learns what to watch in your tools and alerts you when something is really off | the tools you connect |
| Session browser | gives your Claude sessions a browser of their own that hands them pages as text, about three times as fast as steering your Chrome | Chrome, Chromium or Edge |
| Wire | shows live what changes in your tools, bundled into stories | the plugins of the tools you want in it |
| FortiClient VPN | logs the free FortiClient back in after its timeout | Windows |
| **What it knows** | | |
| Knowledge Net | shows what Kepler knows, and a map of your code, as a net you can search and fly through | — |
| **Home and music** | | |
| Spotify | plays music and podcasts, and runs a radio from your taste | a Spotify developer app; Premium for playback |
| Samsung TV | controls your TV by voice, chat or tap, over your home network only | a Samsung TV from 2016 or later |
| WiZ lights | switches your lamps by voice, chat or tap, over your home network only | WiZ lamps with local communication allowed |
| **Look and character** | | |
| Holodeck | builds 3D holograms of systems and things while you watch | — |
| Live Earth | puts the Earth on the screensaver, as weather satellites see it right now | — |
| Voice studio | makes a voice for Kepler from a recording, on your computer | Windows or Linux; an Nvidia card with 6 GB |
| Mascot evolution | lets the mascot's look grow with what you work on | an OpenAI API key |
| Own time | gives the assistant an evening for itself, with a notebook of its own | Claude; Chrome or Edge |
| Screensaver | shows a quiet Earth, and greets you with what came in while you were away | Windows |
| System monitor | shows your PC's load | Windows |

## Quick start

You need one of these (or both):

- **Claude**, with an [Anthropic API key](https://console.anthropic.com/) or through Amazon Bedrock, Google Vertex AI or
  Microsoft Foundry
- **GitHub Copilot**, with its CLI installed and signed in

And [git](https://git-scm.com), once Kepler is to work on your code.

**Windows**, in PowerShell:

```powershell
irm https://trading-programmer.github.io/kepler/install.ps1 | iex
```

**macOS and Linux**, in a terminal:

```bash
curl -fsSL https://trading-programmer.github.io/kepler/install.sh | sh
```

The line puts Kepler and a Node.js of its own into one folder (`%LOCALAPPDATA%\Kepler`, `~/.kepler`) and an entry into the Start
or applications menu. You can read what it does first: [install.ps1](site/install.ps1), [install.sh](site/install.sh). The setup
asks before it adds anything to Claude Code or Copilot.

**With git**, if you want to change Kepler itself, and Node.js 22 or newer:

```bash
git clone https://github.com/trading-programmer/kepler
cd kepler
npm install
npm start
```

The setup wizard opens at `http://localhost:8081/setup`. It asks who you are, which models to use, and what you want to
connect, and it says what each option costs. When it is done, your Kepler is at `http://localhost:8081/orbit`.

![The setup wizard](docs/images/setup.png)

Something wrong before it even starts? `npm run doctor` (installed with one line: `%LOCALAPPDATA%\Kepler\kepler doctor` or
`~/.kepler/kepler doctor`) checks the install and says how to fix what it finds. It never prints your keys. For a bug report,
add `--json` (`npm run doctor -- --json`).

**A new version?** Once a day Kepler looks on GitHub and puts a small light on the settings' sign when there is one. Run
the line you installed it with again; what is yours stays. With git: end Kepler, run `git pull` and `npm install` in its folder
and start it again.

**Away with it?** `kepler remove` in the folder above ends it and takes back what it put elsewhere. Then delete the folder; your
settings and all that Kepler remembers are in it, under `app/data`.

**Other ways to use it**

- **Phone:** [download the Android app](https://github.com/trading-programmer/kepler/releases/latest/download/kepler-android.apk) and scan the QR code from Settings ([step by step](mobile/android/README.md#install)).
- **VS Code:** install the extension from `vscode-extension/` and open *Kepler: Orbit*.
- **In its own window:** start `Kepler.bat` (Windows) or `./kepler.sh` (macOS, Linux).
- **In the background (Windows):** `npm run autostart` starts Kepler at logon, with an icon in the tray.

## What it costs

Kepler is free. You pay the providers you choose, with your own accounts:

| | | |
|---|---|---|
| **Claude** | Anthropic API, pay per use | chat on `claude-sonnet-5-5` ($2 / $10 per million tokens in/out), background work on `claude-haiku-5-5` ($0.10 / $0.50). Light use: a few dollars a month. Background work stops at a daily budget ($3 by default). |
| **or GitHub Copilot** | your Copilot plan | paid in premium requests. Background work stops at a daily limit (50 by default). |
| Memory (embeddings) | Voyage, OpenAI, Ollama (local) or none | Voyage and OpenAI cost cents a month for a personal knowledge net |
| Voice, optional | OpenAI, ElevenLabs or offline | OpenAI speech ~$15 per million characters; ElevenLabs plans from ~$5 a month; offline is free (~65 MB for a voice, ~670 MB for listening) |

Some plugins make model calls of their own. Their setup page says what they cost.

## Privacy and security

- Kepler listens on your machine only. Other devices need a token that you create.
- Your keys stay in `data/` and are never returned by the API.
- Text goes only to the providers and services you set up.
- Once a day Kepler fetches a small file from this repository to see whether there is a new version. GitHub sees your address, as with
  any download; nothing else about you goes along. GitHub counts the downloads, so we know roughly how many Keplers are in use, and nothing more. Settings › System switches it off.
- Two days after the setup Kepler asks, once, whether you give it a star on GitHub. If GitHub's program `gh` is signed in on your computer, Kepler first looks with that login whether you have
  given one, and gives it under that name when you click. It never does by itself.
- Only you can have it act outside Kepler, such as sending a message. People who write to you cannot.
- A plugin runs with Kepler's rights, so install only plugins from people you trust.

Details: [SECURITY.md](SECURITY.md).

## Documentation

- [Configuration](docs/configuration.md): every setting, cloud providers, voices, several Keplers
- [Architecture](docs/architecture.md): how the pieces fit together
- [Kepler One](docs/kepler-one.md): your sessions on a big screen, and what you can say to it
- [Writing a plugin](docs/plugins.md): the manifest, what a plugin can do, the Marketplace
- [Contributing](CONTRIBUTING.md)

## License

[Apache License 2.0](LICENSE). Third-party material is listed in [NOTICE](NOTICE).

Kepler is an independent project, not affiliated with or endorsed by Anthropic. "Claude" is a trademark of Anthropic, PBC.
