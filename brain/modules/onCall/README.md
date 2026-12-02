# Watchdog module

Watches the environment its owner cares about and calls a worker when something stands out or changed. It alerts the
owner only when the worker is confident about the cause.

Nothing in the code knows an environment. The code fixes only **when** to look. **Where** to look is the watch plan,
which a survey round learns from the tools this machine reaches and the owner's brief. **What it means** is decided by
a worker, and **what counts** is decided by the owner's answers.

## Plug in, plug out

- **In:** enable the **Watchdog** plugin (`plugins/watchdog`, in the Marketplace; takes a restart). The plugin's task
  drives this module (`brain/scheduler.js` `runPluginModule`: the module exports `plugin = "watchdog"`, so the brain
  cycle leaves it out and it runs only while the plugin is active), on the plugin's settings (`plugins.watchdog.*`).
  The orbit's Watchdog station shows it (`index.js` `overview`, asked through `api/brain.js`).
- **Reading tools:** list the MCP tools that only read in Settings › Agents & Sessions › Runs › Reading tools
  (`runs.readingTools`, patterns, `*` for any run of characters). The watcher and the rounds call nothing else;
  Kepler's own knowledge tools are always allowed. The active plugins' tools that do not act outside Kepler
  (`outward` unset), of plugins in the categories work, code and system, are reading tools too.
- **Out:** disable the plugin and the module does nothing. Its tables stay behind unused; drop them with
  `DROP TABLE oncall_signals; DROP TABLE oncall_measurements; DROP TABLE oncall_events; DROP TABLE oncall_rounds; DROP TABLE oncall_meta; DROP TABLE oncall_ignores;`.

It uses only Kepler's public pieces:
- `assistant/runs.js`: `startRun` and the strict read-only fence
- `assistant/deck.js`: cards
- `assistant/proactiveDispatcher.js`: the owner's notification and the mute window
- `assistant/memoryStore.js`: `addMemory`
- `core/plugins.js`: the active plugins' tools
- the SQLite handle and the GitHub plugin's `github_runs` feed

## How it works

| Piece | File | What it does |
|---|---|---|
| Survey | `rounds.js`, `mcp.js` | a fresh worker, strictly read-only: gets the owner's brief, the reading MCP tools (and the names of those not listed as reading, for its gaps), the plugins' reading tools with a sample answer each, and proposes health and change signals |
| Watch plan | `store.js` | `oncall_signals`: each signal is a read-only call plus a measure (`signals.js`), proven by one reading before it counts; a fix that changes its call or measure starts its history over (`rounds.js` `applyPlan`); the owner can retire or restore one, or ask for a new survey, from the station (`index.js` `act`) |
| Watcher | `watcher.js`, `mcp.js` | every `watchEveryMinutes`, no LLM: calls the signals (MCP servers of the owner's Claude setup, plugin tools, the `github_runs` feed, plain HTTP), keeps each health value in the signal's own history, records new change events |
| Rule | `watcher.js` `outlier` | one rule for every signal: a value breaks with its own past (counts its learned factor × usual, any at all when usually none; failures whenever usually 0); a count at its query's limit is saturated, a fault of the signal |
| Round | `rounds.js`, `tick.js` | on an outlier (cooldown per signal), after a change has settled (changes wait `changeGapMinutes` after the last change round and go together; an outlier round takes them along), every morning at `morningAt`: explains change → symptom → mechanism, and may add, fix or retire signals |
| Budget | `tick.js` | rounds and surveys wait once today's cost `dailyBudgetUsd`; a round gets at most `runBudgetUsd`, never more than the day has left. The watcher never waits |
| Alert | `alert.js` | only at medium or high confidence: a deck card ("Worth alerting you?") and a notification on the owner's channels, held through the mute window and silent mode. Fixed words in the owner's language (`PHRASES`); the round writes title, message and check in it |
| Offline | `watcher.js`, `tick.js` | a source that cannot be reached (network or VPN down, machine offline) breaks no signal; a pass where more sources could not be reached than answered marks the environment offline, and no survey or round starts until a pass reaches it again (the first survey excepted). The pass keeps what it missed per source (`lastPass.missedBy`); a round's and a survey's prompt tell it to spend no calls there, and say so outright when Kepler's work network check (kv_meta `workNetwork`) says off |
| Unreached | `tick.js`, `rounds.js` | a round whose session lacked an MCP server (the run's `mcp_down` event) or that names `unreached` sources and found nothing judges nothing: state `unreached`, no alert, no plan change; its trigger stands and the next round comes after `RETRY_ROUND_MS` once the sources answer |
| Failed | `tick.js` | a round without a verdict leaves its trigger standing as an unreached one |
| Overview | `overview.js`, `index.js` | for the station (`GET /api/brain/modules/onCall/overview`, `?brief=1` for the status alone): reachable or blind since, the last pass, the budget, the rounds with verdicts and answers, each signal's readings against its usual level, the retired signals, the changes of 48 h, the ignores |
| Ignore | `alert.js`, `store.js`, `rounds.js` | the card's fourth answer: `Ignore` for good, or typed with a time (`Ignore 3w`, `Ignore 10 days`); every round's prompt lists the active ones, an expired one drops out; the station lists them, × takes one back |
| Chat | `assistant/tools/oncall.js` | the chat reads the alerted rounds (`readOnCallFindings`) and answers one as the card does (`answerOnCallFinding`); on a round already answered it adds an ignore only; the owner's channels only |
| Notice | `rounds.js`, `alert.js` | a verdict's `kind`: an `incident` gets Real problem / OK / False alarm / Ignore (worth the owner's attention or not); a `notice` — a fact to know, e.g. a resource opened to the network by hand — gets one answer, OK |
| Selection | `alert.js`, `tick.js` | False alarm raises the signal's factor ×1.5, Real problem lowers it ×0.9 (at least 2), a round that found nothing raises it ×1.2; every answer but a bare Ignore or OK is stored as an `oncall` fact the next rounds find, for half a year; the newest answer archives the earlier lesson of the same scope; a store that fails leaves the answer owed, and every tick stores it again until it holds |

## Settings (`plugins.watchdog`, see `plugins/watchdog/plugin.json`)

`brief` (What should I watch? — the owner's words; they go into every prompt and win over what a worker infers;
changing them starts a new survey), `watchEveryMinutes` (10), `morningAt` ("07:00", empty: none), `dailyBudgetUsd` (2),
`runBudgetUsd` (1), `dailyRequests` (10), `model` (empty: the fast model; `copilot:<id>` one of Copilot's models — the
rounds run on Copilot then, whatever background work runs on, and read Copilot's plan; their budget is `dailyRequests`
premium requests a day, beside Copilot's daily cap for all background work, and the dollar budgets count nothing for
them — Settings shows the budget of the provider picked, `shownFor`), `afterChangeMinutes` (60), `changeGapMinutes`
(60), `cooldownMinutes` (120), `resurveyDays` (7).

## Eval (`eval/`)

Replays the decision of past rounds — not their investigation, whose tools answer with today's data — on the evidence
each run gathered (its tool calls and results from its Claude Code transcript, never its reasoning), under variants of
the rules, and scores them against the owner's answers: `node brain/modules/onCall/eval/run.mjs --variants
baseline,release --parallel 2` (`--draft`: the round's own alert goes along as a second opinion). One LLM call per case
and variant; runs of the same variant differ by a few cases, so compare with two runs per variant.

## Tests

`brain/modules/onCall/test/`, run with `npm test`.
