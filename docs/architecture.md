# How Kepler is built

Kepler is one Node.js process (no build step, ES modules) that keeps a SQLite database, runs background tasks, talks to
Claude through the Claude Agent SDK, and serves one UI — the orbit — to VS Code, a browser and the Android app.

```
                 ┌────────────── the orbit (one page) ──────────────┐
  VS Code ──┐    │ Kepler, the sessions as lights around it, chats, │
  browser ──┼──► │ stations (Knowledge, Research, Git, Settings, …) │ ◄── SSE + POST per page (api/orbit.js)
  phone  ───┘    │ and widgets from plugins                          │
                 └──────────────────────────────────────────────────┘
                                     │
                         assistant/orbitHost.js  (one host per page: polls, actions, plugin messages)
                                     │
  ┌──────────────────────────────────┴───────────────────────────────────────────┐
  │ server.js → secrets, data/, plugins activated → app.js (access, routes, tasks)│
  │                                                                              │
  │  core/        config · identity · secrets · plugins · db · llm · embeddings  │
  │  assistant/   chat brain · knowledge net · atlas · sessions · voice           │
  │  brain/       reflection · memory sync · session miner · proactive check     │
  │  plugins/     teams · atlassian · github · jenkins · mail-calendar · spotify │
  │               watchdog · morning-edition · holodeck · live-earth …           │
  └──────────────────────────────────────────────────────────────────────────────┘
        │                         │                              │
   Claude Agent SDK        data/kepler.db (SQLite)         mcp/knowledge-server.mjs
   (your API key)          data/config.json                (Claude sessions query the
                           data/secrets.env                 knowledge net and the atlas)
```

## Start-up

`server.js` loads the secrets (`data/secrets.env`, `.env`, the environment), makes sure `data/` and a config exist,
discovers and activates the plugins, and only then imports `app.js`. Activation first means every registry — chat
tools, routes, background tasks — includes the plugins' contributions from the beginning. Until the setup wizard is
finished, only the wizard and the orbit's static pages run; no background task starts.

## The pieces

**The chat brain** (`assistant/chatAgent.js`) answers every channel: the orbit's chat, voice, and (with the Teams
plugin) colleagues. The owner's channels get every tool; anyone else gets a read-only core set. Warm pre-spawned Claude
processes keep the first token fast; anything that changes per turn goes into a context block, never the system prompt.

**The knowledge net** (`assistant/memoryStore.js` and friends) is one table of facts with embeddings and entity tags.
Facts come from conversations, from Claude session transcripts (the session miner), from your Claude Code memory notes,
from plugins. Hygiene deduplicates, write-time resolution merges rephrasings and retires what a newer fact supersedes,
fact checks research doubtful facts against their sources.

**The atlas** (`assistant/atlas/`) learns a map of your code from git history and the build system: units (projects,
packages, modules), which units change together, who changes what, and which facts are about which code. Claude
sessions reach it through the knowledge MCP server (`atlas_lookup`, `atlas_changes_with`).

Whether both answer your questions: write your own questions to `data/eval/knowledge-questions.json` (the shape:
`examples/eval/knowledge-questions.example.json`) and run `node scripts/eval-knowledge.mjs` — the database read-only,
no LLM, a score per question.

**Sessions** (`assistant/sessionHost.js`) are Claude sessions Kepler hosts through the Agent SDK: each a light in the
orbit, a chat with tool calls, permissions, sub-agents, what it changed, bookmarks, fork and resume. A session can run
on GitHub Copilot instead (`assistant/sessionAcp.js`, without the Claude-only fork, primer, IDE context and background
tasks); only the providers ready on this machine are offered, and a new session starts on the chat's. A message sent into
a running turn is taken at its next step; a command or sub-agent in front goes on in the background for it. With its
voice on (the headset in the chat, `media/voice.js`) a session's answers are written to be heard (`assistant/heardAnswer.js`)
and spoken sentence by sentence while it writes (`assistant/sessionReadout.js`) — by an online voice, a small offline one (`assistant/ttsLocal.js`) or a live one, a large
model in a Python process of its own on the owner's graphics card (`assistant/liveVoice.js`, `assistant/voiceEngine/`), each
session's its own if wanted; hands-free keeps the microphone open too, and `assistant/handsFree.js` tells speech,
pauses, "Ruhe" / "Stop" and Kepler's own echo apart — and, once it has learned the owner's voice
(`assistant/ownerVoice.js`), the owner from everyone else. The page records in the browser on this computer; on the phone the
app does, plays the voice as a call (so the phone cancels its echo) and keeps the page running with the screen off.

What a session changed is one page behind one button (`media/changes.js`): the working tree is kept as a git tree after every
edit and command (`assistant/sessionRounds.js`, `assistant/roundSnapshot.js`, a store of its own, never the repository's), so a
script's files and a commit are known to the step that made them, and `assistant/sessionChanges.js` groups the steps by the
session's own words before them, with the check that ran after. No model takes part. To be told as well, the session walks
you through it (`assistant/walkTool.js`, `media/walk.js`): it writes a few sentences to the places that matter, Kepler takes
their code out of git and speaks them, and its last word is what it did not test.

**Runs** (`assistant/runs.js`) are one-shot agent runs Kepler starts on its own — a deep research, a fact check, a
watchdog round — strictly reading, behind the guard (`scripts/delegate-guard.mjs`).

**Providers** (`core/providers.js`): Kepler's own model calls go to Claude (`core/llm.js`, `brain/llm.js`) or, where
the owner picked it, to GitHub Copilot (`core/acpLlm.js`: Copilot CLI processes in ACP mode, isolated, a session per
call) — `llm.chatProvider` for the chat and what the owner starts, `llm.backgroundProvider` for the rest, runs included.
A chat turn on Copilot reaches Kepler's tools over HTTP MCP on Kepler's own server (`assistant/toolsMcp.js`), served
only while a turn of that kind is in flight. Background work stops for the day at its budget
(`assistant/claudeReserve.js`): dollars on Claude, premium requests on Copilot. Neither provider is required: with
both choices on Copilot, Kepler runs without Claude, and what reads Claude Code's own files (the session deck's hooks,
the session miner, the memory notes) finds nothing and stays quiet.

**Other Keplers** (`assistant/keplers/`): the owner's Keplers on several computers. `net.js` finds, pairs and connects them
(one WebSocket per pair, `/api/keplers/line`, encrypted by `crypt.js`), and checks on every request what the other one may
have done here; `services.js` is what one does for another (speak, answer, pass on a message, do a task); `voice.js` is
another one's voice inside `assistant/tts.js`. `sessions.js` lets a Claude session write to one on the other computer, files
included (`parcel.js`), with the tools of `sessionTools.js`: under the right to do tasks; the answer comes back into the
session that asked. `assistant/floor.js` keeps the voices apart, here and between the Keplers. The model reaches them with `keplerAsk`, `keplerTell` and `keplerDo`, from the
front desk too; a question that came from another Kepler is a read-only turn and is never passed on. A room that listens for
several names says which one was called (`to` of `/api/voice/ask-stream`): another Kepler's name has that one answer, in its
own conversation and voice (`spoken`), wherever the room hangs.

**Kepler One** (`assistant/one/`): a full-screen page led by voice on a screen the owner picks. `index.js` holds the one that
is open and its way up and down; screens come from providers, this computer's monitors (`monitors.js`: a browser with a
profile of its own, `data/one-browser`) or a plugin's (`ctx.screens`). `pages.js` serves the page (`media/one/`) before the
access guard, under a key that ends with it. A strong screen draws the start film live (`media/boot.js`), a television gets it
as a video without words, and the page writes this Kepler's own over it. `talk.js` is
the talk on it: what a microphone's ear understood and is at, and the answer's sound, which the page plays while the device
that asked stays silent; `help.js` is what one can say there, over whatever stands there ([all of it](kepler-one.md)), and each
of its examples is tried in `test/sessions/helpOnScreen.test.js`; `ear.js` is this computer's own microphone, always open, through hands-free (`handsFree.js`).

**A talk and the sessions** (`assistant/sessionTalk.js`): every turn of the owner's names their sessions, here and on their other
Kepler, and what each is at. A question about one's work goes to it (`sessionAsk`: its transcript is read by the fast model,
and only where that does not say the session itself is asked), a word for its work is passed on (`sessionTell`), and "put me
through" (`sessionConnect`) routes what the owner says aloud in that room (`place` of `/api/voice/ask-stream`) to the session,
whose spoken words come back in its own voice, until they say "back", call the assistant by its name (`fresh`), or say nothing
for five minutes. Only in a room: on the phone, at the PC and in VS Code what they say is always the assistant's. Put
through for good, only "back" ends it, or the session out of reach for ten minutes; it is kept over a restart, and what the
session says later, on its own, goes to that place too, where something speaks for it (`carry`, a plugin's room), else out
as a notice.

**Plugins** (`core/plugins.js`, `core/pluginContext.js`) add everything optional. See [plugins.md](plugins.md).

## Data

Everything Kepler writes lives in `data/` (ignored by git): `config.json` (settings, reloaded live), `secrets.env`,
`kepler.db` (SQLite, WAL; checkpoints in a worker thread, a daily backup in `data/backups/`), caches, logs. Delete
`data/` to start over.

## Safety

See [SECURITY.md](../SECURITY.md): loopback by default, token for remote devices, no cross-site requests, secrets never
returned, outward actions only on the owner's channels, unattended runs fenced.
