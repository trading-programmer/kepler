# Configuration

The setup wizard (`http://localhost:8081/setup`) writes everything below for you; Settings in the orbit changes it later. The
phone app has the same Settings behind its gear, for each Kepler it is paired with; only the setup wizard, the Marketplace and
signing in to an account stay on the computer.
This page is for the curious and for setups the wizard does not cover.

## Where things live

| File | What |
|---|---|
| `data/config.json` | every setting; reloaded live when the file changes; never committed |
| `data/secrets.env` | API keys and tokens written by the wizard and Settings |
| `.env` (repo root, optional) | your own environment variables; they win over `data/secrets.env` |
| `data/prompts/<name>.md` | your own copy of a prompt template from `prompts/` (e.g. `persona.md`) |
| `data/plugins/<id>/` | plugins installed from the marketplace |
| `data/kepler.db` | the database; daily copies in `data/backups/` |

Delete `data/` to start over.

## Claude

Kepler talks to Claude through the Claude Agent SDK: with an **Anthropic API key** (`ANTHROPIC_API_KEY`, paid per
use), or through a cloud provider (below). The daily budget caps what background work on Claude may spend. The wizard's models
step picks this and, for the chat and the background work each, Claude or GitHub Copilot: one of the two is enough.

| Key | Default | |
|---|---|---|
| `model` | `claude-sonnet-5-5` | chat |
| `fastModel` | `claude-haiku-5-5` | background tasks, quick answers |
| `deep.model` | `claude-opus-5-6` | deep mode in the orbit's chat |
| `budget.dailyUsd` | `3` | background spend per local day; your own requests are never held |

### Amazon Bedrock, Google Vertex AI, Microsoft Foundry

The Agent SDK runs the Claude Code CLI, which reads its own provider variables. Leave the Anthropic key empty in the
wizard and set them in `.env` (or your environment) instead:

```bash
# Amazon Bedrock
CLAUDE_CODE_USE_BEDROCK=1
AWS_REGION=us-east-1            # plus your usual AWS credentials (profile, SSO or keys)

# Google Vertex AI
CLAUDE_CODE_USE_VERTEX=1
CLOUD_ML_REGION=global
ANTHROPIC_VERTEX_PROJECT_ID=your-project-id   # plus gcloud application-default credentials

# Microsoft Foundry
CLAUDE_CODE_USE_FOUNDRY=1                     # plus the Foundry resource variables from Claude Code's documentation
```

See Claude Code's documentation on third-party integrations for the full list and the model names each platform uses.

### The assistant as one session

With `assistant.session.enabled` your own chat with the assistant — the orbit's chat bar, the phone's typed messages
and push-to-talk — is one Claude Code session that never ends: every tool Claude Code has (files, shell, the web,
sub-agents) plus Kepler's own, the persona added to Claude Code's prompt, one conversation across days that Claude Code
compacts when it fills. It is a hosted session like the orbit's (parked when idle, woken by the next message), but not one
of yours: it stands in no list and cannot be ended, archived or forgotten. The round button with the assistant's initial opens it:
in the orbit's chat bar, on the phone in the head of the list, with several Keplers in front of each one's name.

In front of it a **front desk** on the fast model answers first: a quick fact, the calendar, a timer, the music — the
tools marked `fastLane` (a plugin marks its own). Anything more it hands over with the `handOver` tool and one bridge
sentence you see at once ("Sure, will do"); the session answers with the turn's context (the time, the
weather, what plugins add), the front desk's brief, and what the front desk answered since its last turn. Pictures,
files and `/deep …` go straight to the session, and so does a follow-up within ten minutes of the session's answer. The
phone's header has a switch that sends every message straight to the session (on by default there).

Spoken, the same way: the bridge is said as soon as the front desk hands over, then the session is quiet until it is
done and answers in a few sentences (a list or steps stay on the screen). How it goes meanwhile it says when you ask.

What one of your Claude sessions works on, the assistant asks that session instead of guessing, on this computer or on your
other one, and passes on what you say about its work. "Put me through to web-app" lets you speak with the session itself,
wherever you are talking; "back", or the assistant's name, ends it. "Put me through to it permanently" holds for hours of work
with it: then only "back" ends it, and the session tells you there when it is done with something.

From the phone a message can carry a photo, pictures and files. Pictures go to the session as they are; files are kept
under `data/uploads/<day>/` and the session reads them with its own tools (a PDF too). Without the session, files are
refused — askKepler has nothing to read them with.

| Key | Default | |
|---|---|---|
| `assistant.session.enabled` | `false` | the owner's chat runs as the session |
| `assistant.session.model` | `claude-opus-5-6` | the session's model (Claude Code's names like `opus[1m]` work too) |
| `assistant.session.effort` | `medium` | low, medium, high, xhigh, max |

## GitHub Copilot

Kepler's own model calls can run on GitHub Copilot instead, through the Copilot CLI in ACP mode (`copilot --acp`,
signed in with `/login`). Two choices, each `claude` (default) or `copilot`:

| Key | Default | |
|---|---|---|
| `llm.chatProvider` | `claude` | every chat (yours, colleagues' in Teams, deep mode) and what you start yourself: buttons, the holodeck |
| `llm.backgroundProvider` | `claude` | the work nobody waits for: digests, the brain, fact checks, watchdog rounds |
| `copilot.model` | Copilot's default | chats, what you start yourself, and runs |
| `copilot.fastModel` | Copilot's default | background work |
| `copilot.dailyRequests` | `50` | premium requests background work may use per local day; your own requests are never held |

The model ids are Copilot's own (like `claude-haiku-4.5`); on Copilot the Claude model settings do not apply. Copilot
bills each call as one premium request times the model's multiplier, so a cheap model (0.33x) stretches the budget.

One feature on Copilot while the rest stays on Claude: the knowledge net's models (the memory check, the session miner,
fact checks, research), the plugins' (mail triage, the Spotify curator, the morning edition, the Holodeck) and the
watchdog's offer Copilot's own models beside Claude's in Settings, saved as `copilot:<id>`. That feature's calls go to Copilot on that model whatever the two providers are, and wait with background
work on Copilot once `copilot.dailyRequests` are used; the watchdog keeps its own day's budget in requests as well.
Kepler runs its own Copilot processes with their own home (`data/copilot/`): no custom instructions, none of your
Copilot plugins or MCP servers. Background work gets no tools. A chat gets none of Copilot's built-ins, only Kepler's
tools over MCP on Kepler's own port (`/mcp/tools`, loopback, a token per kind of turn made at each start) and the
shared hub servers; a colleague's turn reaches the same read-only set as on Claude. Deep mode works in the workspace
root with Copilot's built-ins and the repos' instruction files. Reading runs on Copilot (fact checks, watchdog rounds,
deep research) see its reading tools (view, grep, glob, web fetch), its shell and their MCP servers: Kepler's knowledge
server always, plus your own from Claude Code (`~/.claude.json`); those do not reach chats. Copilot asks before every
shell command, and Kepler answers with the same read-only fence as on Claude (`scripts/delegate-guard.mjs`): only the
reads on its list go through (git log, git show, git grep, rg, Get-Content, Select-String and the like); anything else —
a write, a command held in a variable, bash's `$(…)` — is refused (PowerShell's `$(…)` in a string is judged like any command).
A reading run never reads a secret, on either agent: no token or key from the environment by its name, no file that holds
one (secrets.env, credential and key files, the agents' own logins, `~/.ssh`, `~/.azure`, Kepler's `data/` — also by a
relative path in Kepler's checkout), neither from the shell nor with a
file tool — what it read it could send on. A recursive read must be filtered (git grep, rg, or a name pattern no
secret matches): an unfiltered walk (`grep -r`, `find … | xargs cat`, `Get-ChildItem -Recurse | Get-Content`) reads
files nobody named and is refused, as is a search rooted outside the run's folder. The tickets and pages it checks against come through the reading tools listed
in `runs.readingTools` (e.g. `mcp__<server>__jira_get_issue`). The setup's VS Code step registers the knowledge server with the Copilot
CLI too (`copilot mcp add kepler-knowledge`), so the orbit's Copilot sessions have it. A new session starts on the
chat's provider; with both choices on Copilot, Kepler needs no Claude at all.

## You

`identity`: `ownerName`, `assistantName` (default "Kepler"), `language` (`en` or `de`), `timezone` (IANA, default
this machine's), `location` (`{ name, lat, lon }`, for the weather), `about` (a few lines the prompts use), `aliases`
(other spellings of your name, your git and chat logins).

`away`: `{ "from": "2026-12-19", "back": "2027-01-04" }`, a time away from work; say it in the chat ("I'm on holiday
until the 4th") or fill in Settings › You. Until `back`, the first working day, work reaches you only when something is
really down or somebody needs you personally: the proactive check judges with that in mind, the watchdog sends only
incidents it is sure of and keeps the rest. The edition of that day covers the whole time (at most 30 days). Your own
sessions, timers and projects go on as ever; the orbit looks as on any day.

## Memory (embeddings)

`embeddings.provider`: `voyage` (`VOYAGE_API_KEY`), `openai` (`OPENAI_API_KEY`), `ollama` (`embeddings.ollamaUrl`,
default `http://127.0.0.1:11434`) or `local` (no account; matches shared words rather than meaning). `embeddings.model`
names the model. Changing the provider later means re-embedding what is stored: Settings › Knowledge › Re-embed.

## Voice

`voice.tts.provider`: `openai`, `elevenlabs` (`ELEVENLABS_API_KEY`, `voice.tts.voice` = a voice id), `local`
(offline, below; `voice.tts.localVoice` = the voice's folder) or `none`.
`voice.stt.provider`: `openai`, `local` (offline, below) or `none`. `voice.stt.vocabulary`: names and terms speech
recognition should spell right, beside your name, the assistant's and your repositories (`workspace.whisperVocabulary`,
a sentence of your own, replaces that list): OpenAI gets them as a hint, offline recognition corrects near misses to
them. An entry can name what is heard instead of its word, and that is put right whoever recognized it: `Wakeword =
Wakeboard, weight word`. `voice.stt.phone`: who writes down what you dictate with the phone app's microphone button —
`device` (default), the phone's own recognition, or `kepler`, this computer's offline one. Dictation into a chat needs [SoX](https://sourceforge.net/projects/sox/) on your PATH; push-to-talk on the PC
(F8) needs it too and runs on Windows only.

### Talking with a session

The headset beside a session's text field: **Talk** speaks the session's answers while it writes them; you
type or dictate as before. The answer is written for it: what you hear first, word for word, and below a line what is only
read (tables, code, sources) — ask for it to have that read out too. **Hands-free** keeps the microphone open: pause for two seconds and what you said is sent,
go on and that is the next message. Stopped in the middle of a thought, it waits until you go on, half a minute at most: with Claude,
Haiku reads at each pause whether something is missing (about $0.0002 a time). Speak over the voice and it stops; "Ruhe", "Stumm" or "Quiet" only cuts it off, "Stop" or "Abbrechen"
stops the turn. It needs a voice (`voice.tts.provider`) and, for hands-free, offline recognition (below), in the browser
on the computer Kepler runs on or in the Android app — not in VS Code, whose panels get no microphone. It takes every
voice near the microphone for yours, a television's too — until it knows yours: the person beside Hands-free asks you to
talk for half a minute, once on the computer and once on the phone, and hears only you from then on. That downloads a
speaker model (WeSpeaker CAM++, 29 MB); your voiceprint stays in `data/owner-voice.json` until you have it forgotten. A
single short word tells nothing about who said it: there the loudest voice counts, so say it as loud as you talk.

### Offline voices

`voice.tts.provider: "local"` speaks on the computer Kepler runs on, with no account and no graphics card. Each voice is
a folder in `data/voices/`; `voice.tts.localVoice` names it. A sentence of four seconds is ready in well under a second
once the voice is loaded, which happens when it is picked or at start.

**A voice to start with.** Settings › Voice › Offline voices (or the setup's voice step) downloads Lena or Paul (German,
[apptor-tiny-tts](https://huggingface.co/apptor/apptor-tiny-tts), 53 MB) or Grace or Jack (English,
[tiny-voca](https://huggingface.co/n4ze3m/tiny-voca), 36 MB). All four are synthetic, nobody's recording, licensed under
Apache-2.0, and come from a pinned revision together with the ONNX Runtime they run on. The German ones say the usual
English words of the trade (Build, Pull Request, Review) as people do.

**The phonemizer.** These voices speak phonemes, not letters. What turns text into them is espeak-ng, as the npm
package `piper-phonemize` 1.6.1 compiles it to WebAssembly. It is licensed under GPL-3.0-or-later, so it is neither in
this repository nor in `package.json`: the first starter voice, or its own button, downloads it (9 MB) into
`data/models/`. As with every model, a file is kept only when its size and SHA-256 are the pinned ones.

**A voice of your own.** Any single [Piper](https://github.com/OHF-Voice/piper1-gpl) voice trained on espeak phonemes
works, unchanged, through sherpa-onnx's Node binding (the optional dependency offline recognition uses too): make a folder such as
`data/voices/my-voice/`, put the exported `.onnx` and `.onnx.json` in it, and pick it in Settings. To train one, follow
[Piper's training guide](https://github.com/OHF-Voice/piper1-gpl/blob/main/docs/TRAINING.md): recordings of one speaker
with their text, on a GPU, best started from an existing checkpoint in your language. Use only a voice you have the
right to use. Kepler leaves your files as they are and keeps a copy with the metadata sherpa-onnx needs in
`data/models/voices/`; a voice with several speakers speaks with its default one, and a folder that holds no voice that
works says why in Settings.

**Words it says wrong.** espeak-ng reads every word by the rules of the voice's language, so a German voice of your own
says "Pipeline" the German way. `voice.tts.pronunciations` (Settings › Voice › Pronunciation) lists what it reads
instead: `["Pipeline = Paiplein", "Daily = Dehli"]`. Whole words only, upper or lower case; the chat keeps its spelling.

### Live voices

The small offline voices read every sentence in much the same tone. A live voice is spoken by a large model (VoxCPM2 by
openbmb, Apache-2.0) that reads the tone out of the text, on this computer. It needs Windows or Linux and an Nvidia card
with 6 GB. Settings › Voice › Live voices installs it into `data/models/live-voice/`: about 9 GB to download, 13 GB on
the disk — a Python of its own and pinned packages (through [uv](https://github.com/astral-sh/uv)) and the model. A few
invented voices come along that belong to nobody: Clara and Ben in English and German, Mia in English.

It takes 2.5 GB on the card while it runs, needs half a second for a second of speech on a laptop's RTX 4050, and is heard
after about a second. It starts when a session's voice is switched on, which takes half a minute; it leaves the card after
20 quiet minutes. *Keep the live voice ready* (`voice.tts.keepReady`) loads it when Kepler starts and leaves it there, on
mains. While it loads, or the laptop is on battery, an offline voice of the same language speaks: Lena or Grace
is installed with it, for an owner whose language is German or English and who has none. Without one the live voice is
waited for. One process speaks with all live voices, so each session can have its own: the panel at the model's name, Voice.

**More voices.** There is no training: a few seconds of speech are the example a voice goes on from. The Voice studio (a
[plugin](../plugins/voice-studio/README.md), under Everything in the orbit, in the setup's voice step and in the phone's app) makes one out of a recording. By hand, a folder in
`data/voices/` with the sound and a `live.json` is one: `label`, `language`, `sound` (the file), `words` (what is said in
it, word for word), and if you like `pace` (0.9 is a little slower), `backup` (the offline voice that stands in, no longer
offered on its own), `says` (names it reads wrong, each `"Jarvis = Djarvis"`) and `whose` (another recording, for whose voice it is, while `sound` stays the way of speaking).
If it trembles, a lower `guide` (2 is how strictly it keeps to its example) can help, and `clean` takes out the hiss under it: a
denoiser's file in the same folder, `dpdfnet8.onnx` from [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx/releases/tag/speech-enhancement-models). All of
the example is copied: hiss, a hall, a sentence cut short, and how it ends is how the voice ends its sentences. Only a
voice whose owner agreed.

### Offline speech recognition

`voice.stt.provider: "local"` transcribes on the computer Kepler runs on, with no account:
NVIDIA's Parakeet TDT 0.6B v3 (25 European languages, English and German among them; CC BY 4.0), int8, through
sherpa-onnx's Node binding — `sherpa-onnx-node`, an optional dependency with builds for Windows (x64, arm64, ia32),
macOS (x64, arm64) and Linux (x64, arm64). Where it does not load, Settings and the setup say why (on macOS and Linux
it may ask for its folder on `DYLD_LIBRARY_PATH` / `LD_LIBRARY_PATH`).

The model is not in the repository. Settings › Voice › Offline speech recognition (or the setup's listening step, as
soon as you pick it) downloads it, about 670 MB, file by file from a pinned Hugging Face revision into
`data/models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8/` — with Silero VAD v5 (MIT, 2 MB, from its own pinned
revision) for live dictation — and keeps a file only when its size and SHA-256 are the pinned ones (a model downloaded
before the VAD came along fetches it at the next start); Remove deletes it again (not while it is the choice). Listening can be set to it once the model is there,
and a switch holds from the next utterance on: the recognizer (about 800 MB of memory) loads when it is picked or at
start, and is let go when something else is picked.

In our test with German phone recordings it was about as accurate as OpenAI's whisper-1 (word error rate 15 % against
18 %) and twice as fast (0.9 s against 1.7 s an utterance); with the corrections below, 7 %. A word that sounds like a
vocabulary word (Kölner Phonetik in German, Soundex in English, spelling alone in other languages; at most one edit per
four letters), is capitalised and is no common word becomes that word; of a pair, one word must be right already. A
transcript in Cyrillic or Greek (the model can take a lone "Stop" for Russian) is transliterated and read as a command
word (stop, yes, next, back, … in the owner's language) or a vocabulary word; when that does not work, the
transliteration goes on. Nothing of what is said leaves the computer.

WAV (push-to-talk on the PC, the phone app's hands-free turns) is read directly; anything else — the phone app's
tap-to-talk sends AAC — goes through [ffmpeg](https://ffmpeg.org/download.html), which must be on your PATH.

Live dictation (a session tab, the bar, the intro, the full-duplex prototype; the phone app with `voice.stt.phone:
"kepler"`) follows the choice too. With `openai` it
streams to OpenAI's realtime transcription, the words about half a second behind. With `local` the server's recording
goes through Silero VAD: at each pause of `voice.stt.segmentPauseMs` (default 500, at least 300; shorter pauses cut
sentences into pieces the model guesses worse) and after 20 s of speech without one, in the longest breath of its last ten, that segment is decoded and its
text appended — in our test 0.2–0.6 s after the pause for a short segment, about 1 s for a long one. The model writes
each segment as a sentence; where a segment ends with a period and the next opens with a function word of your
language ("und", "weil", "the", "because", …), the period goes and the word is lower-cased, nothing else is.

`voice.fullDuplex` (default off, prototype): push-to-talk becomes a conversation. Your speech is transcribed while
you speak (the server's live dictation route, either provider; partials in the companion log), and pressing F8 while Kepler thinks or
speaks cuts in — playback stops, the answer stream is aborted, and the next turn's context carries only the part
you actually heard, never the queued rest. Stage latencies are logged against a budget (first audio under 800 ms
after speech ends, playback stopped under 200 ms after cutting in). Barge-in is by key, not by voice: the
microphone stays closed while Kepler speaks, so its own voice cannot trigger it; wake-word listening with echo
cancellation is the next step, not this one.

**Kepler One** ([what you can say](kepler-one.md)) is a page of its own on one big screen, led by voice alone: a monitor of this computer, or a television (only Samsung
ones for now, with the Samsung TV plugin). `one.screen` (default none; Settings › Voice, or asked for at the first opening): which one, as
`monitor:<number>` or `<plugin's key>:<its id>`. The orbit's button, the tray's line and the assistant ("open Kepler One", "close
Kepler One") open and close it; without a voice and listening set up it stays closed and says what is missing. A television
Kepler switched on for it is switched off again; switching it off by hand, or putting something else on it, ends it, too. The page is served under a key that
is made anew at every opening, and nothing else of Kepler is reached through it. To a television it goes through your
home network unencrypted, with what your sessions say on it: open it only in a network you trust.

You talk to it with `one.mic` (default none: one a plugin has in the room, else this computer's with F8) and hear it from `one.speaker` (`screen`, the default, or
`mic`, the device you talk to); the card its sign in the orbit's bar opens has all three. As a microphone serve the
phone with Kepler's app, this computer's with F8, and, with Kepler One on a monitor of this computer and offline listening set
up, this computer's microphone always open: no key and no name, speaking into an answer ends it. A headset is best for that; a
laptop's own microphone hears little from a sofa.

## Your code

`workspace.repoRoots`: the folders that hold your git repositories. `workspace.repoRoot`: the working folder, where
the assistant's own code work starts (deep chat, research, fact checks and watchdog runs open there and read the
CLAUDE.md they find there) and where the atlas looks up repositories listed by name alone (default: the first
root). `atlas.repos`: the repositories the atlas maps (empty = off). `atlas.botAuthors`: commit authors (e-mail or
name) that are bots besides those with `[bot]` in them; their commits, and commits touching only a changelog or version
file, are left out of what the atlas learns. `workspace.atlasNoteScopes`: which Claude Code
memory notes kept across repositories the atlas links to the code they name — a scope by name (`global`, or the name
of a `~/.claude/memory/<name>/` folder), `*` for every one (the default), `[]` for none. A project's notes are linked
when the project is one of the mapped repositories, or the folder a group of them lies under.

Optional `workNetwork.checkRepo`: a git remote that only answers on your work network (VPN). Tasks that need that
network wait while it is down.

## Phone and other devices

Remote access is off until a token exists. Settings › Phone & remote (or the wizard's phone step) creates
`KEPLER_LAN_TOKEN` and shows a QR code for the Android app. `remote.publicUrl` is the address the phone should use when
it is not the PC's LAN address — for example your Tailscale name. Don't expose the port to the internet.

## Other Keplers

One at home, one on the work laptop: Settings › Phone & remote › Other Keplers connects them. Switch it on on both
(`keplers.enabled`, after a restart), give each a name (`keplers.name`) and say in a sentence what it is for
(`keplers.about`: the others decide by it whom to ask). Then open these settings on both — a Kepler takes a
pairing only while they are open —, search the network from one of them, or type the other's address (a Tailscale name works
too), and confirm on both that they show the same number.

- **Ask.** "Ask my work Kepler which builds are red": it looks there, reading only, and answers through the one you talk to.
  You need not say which one when only one can know it. What takes longer than about a minute is kept beside
  your chat: ask for it when you want to know, or look into these settings (*What they told this one*).
- **Tell.** "Tell the work laptop that …" leaves you a message in the chat there; it is not read out.
- **Have something done.** "Have the work Kepler start the build" works as if you had asked there — off until you allow it
  under Tasks, on the Kepler that is to do the work.
- **Sessions work together.** A Claude Code session can write to a session on the other computer as to a colleague: hand over
  work, ask what it found, send files or a whole folder along (a plugin built here, to install and try there). The other one
  is woken if it sleeps, and its last words come back by themselves. Just say so in the chat: "ask the session on my work
  laptop …", "send the plugin to the other Kepler and have it tested". You can read along in both chats; nothing of it is
  spoken or lands in your chat with the assistant. It belongs to Tasks, as does starting the other Kepler again. Files land
  in `data/from-keplers/` for a month, up to 1 GB at a time. A session that already ran when the two were paired has this after it
  was opened anew.
- **Lend the voice.** *Voice comes from* (`voice.tts.kepler`) lets a computer with a graphics card for a live voice speak for
  one without. No Claude is involved. A single session can have any of its voices too, whatever the settings say: the panel
  at the model's name, Voice. While the other one is not there, this one speaks itself, and changes back with the
  next answer.

**One voice at a time.** You have one pair of ears: while something is spoken on one of them — a session, the assistant, a
notice — whatever else wants to be said waits its turn, on the other computers too. An answer to what you just asked aloud
does not wait.

What each other Kepler may use this one for is set here, per Kepler, and *Unpair* ends it at once on both. Either may be off
for a night or a month: the other knocks once a minute and is connected again when it is back.

Start the pairing on the computer that is harder to reach: whoever started it opens the line from then on, so the other
one's firewall has to let port 8081 in (and UDP 48081 for the search), not its own. The line is encrypted with a key only the
two have; it needs no remote-access token.

## Plugins

`plugins.<id>.enabled` switches a plugin; its other settings sit next to it (`plugins.<id>.<key>`), its secrets in
`data/secrets.env`. Each plugin's `plugin.json` lists them with their help texts. `plugins.registryUrl` points the
marketplace at another registry. Changes to plugins take effect after a restart.

## Running it

| | |
|---|---|
| `npm start` | Kepler in this terminal; the setup's Start and a restart from the Marketplace bring it back there |
| `npm run kepler` | server plus the voice companion (on Windows, where SoX exists), with a coloured log |
| `npm run supervise` | server and voice restarted when they exit (what the Windows tray and `kepler.sh` run) |
| `npm run stop` | ends the supervised Kepler: the tray's or `kepler.sh`'s |
| `npm run autostart` | Windows: a logon task with a tray icon |
| `PORT=8099 npm start` | another port |

**A new version.** Once a day (`updates.check`, on by default; the setup says so, a Kepler set up before says it once in the orbit and only then begins), ten minutes after a start at the earliest, Kepler fetches a file of a
few bytes from its GitHub releases and compares the version in it with its own. A newer one is a light on the settings' sign in the
orbit; Settings › System says what is new and how to get it: the line that installed it once more (it swaps the program and leaves
`data/`, `logs/` and `.env`), or with git: end Kepler, `git pull`, `npm install`, start it again. GitHub counts
how often that file is fetched, so the count of a day is about the number of Keplers in use.

**Coming up.** Once Kepler has started, the orbit opens in a window of its own (`start.openOrbit`), unless one is open
already, nobody is at the computer, or Kepler only started again by itself. The first orbit after a start begins with the
start sequence (`start.sequence`): what Kepler remembers gathers as lights and becomes the figure in the middle, its systems come on.
Any key or click ends it. Its sound (`start.sound`) rests in silent mode, and plays only where the browser lets a page play
one by itself.
