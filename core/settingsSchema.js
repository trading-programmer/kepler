// core/settingsSchema.js — what Settings shows of data/config.json: every key Kepler reads, with the value the code
// takes when the key is missing. api/settings.js reads and saves by it; the page draws itself from it. Not in it:
// secrets (data/secrets.env; Settings › Connections and each plugin's panel say only whether one is set), the maps
// other pages manage (the ACP agents; the radio's genres), and a plugin's own manifest settings (api/settings.js adds those from core/plugins.js).
//
// An entry: { path, group, section, label, help, type, unit?, min?, max?, step?, options?, pattern?, default, advanced,
// restart, secret: false, via?, task?, defaultFrom?, check?, plugin?, copilot?, shownFor? }.
// - type: bool | number | text | textarea | select | list (strings) | repos (names, or { root, repos: [names] }
//   for those of another folder) | model (a model id, KNOWN_MODELS to pick from) | days.
// - default: what the code uses when the key is missing. null where the code has no value of its own: a model then
//   is the CLI's default, a text, a number or a select with changing options means none (the help says what that does).
// - defaultFrom: missing, the key follows this other setting (the session miner's model follows the fast model).
// - advanced: tuning (intervals, batch sizes, thresholds, models); the switches and choices stay in front.
// - restart: Kepler reads the key only when it starts.
// - task: a switch whose background task is registered only at start — turned on while the task is not running,
//   it takes a restart; turned off, it stops at once.
// - via: the route whose function the save goes through, when saving does more than set the key ("/feature" starts
//   or stops the feature's background task, "/silent" also stops the voice mid-sentence, "/stt" and "/tts" load or let go
//   of the offline speech recognizer and voice).
// - options: a select's choices, [{ value, label }], or a function answering them where they change while Kepler runs.
// - check(value, next): why the value does not go with the others it must fit — next(path) is what a setting would
//   be after the save (the Holodeck's model and thinking are a pair).
// - plugin: the plugin the key belongs to; Settings shows it in that plugin's panel (group "plugins").
// - copilot: a model (or a select of models) that may also be one of Copilot's ("copilot:<id>", core/providers.js
//   modelChoice), its code calling it through dispatchChat, callBrainLlm or startRun, which run it there.
// - shownFor: { path, provider } — Settings shows the key only while the model setting at path is that provider's;
//   { path, is: [values] } — only while the setting at path has one of these values (OpenAI's voices while it speaks).

import { getConfig } from "./config.js";
import { COPILOT_MODEL } from "./providers.js";
import { dayError } from "./away.js";
import { offlineStt } from "../assistant/sttLocal.js";
import { localTts, pronunciation } from "../assistant/ttsLocal.js";
import { borrowable } from "../assistant/keplers/voice.js";
import { SPEAKERS as ONE_SPEAKERS, keplerOne } from "../assistant/one/index.js";
import {
  MODELS as HOLODECK_MODELS, THINKING as HOLODECK_THINKING, THINKING_LABELS as HOLODECK_THINKING_LABELS,
  DEFAULT_MODEL as HOLODECK_DEFAULT_MODEL, DEFAULT_THINKING as HOLODECK_DEFAULT_THINKING, settingsError as holodeckPairError,
} from "../assistant/holodeck/models.js";

export const KNOWN_MODELS = ["claude-opus-5-6", "claude-sonnet-5-6", "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-sonnet-5", "claude-haiku-4-5-20251001", "claude-fable-5-1"];

// The weekdays a "days" setting names, Monday first.
export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

// The models the code falls back to where a module has a default of its own.
const HAIKU = "claude-haiku-4-5-20251001";
const SONNET = "claude-sonnet-5";

export const GROUPS = [
  { id: "general", label: "General", help: "Who you are, what the assistant is called, which models answer and what a day may cost." },
  { id: "voice", label: "Voice", help: "How the assistant speaks and with which voice, and how it understands you when you talk." },
  { id: "brain", label: "Brain", help: "What the assistant does on its own: proactive checks and reflection." },
  { id: "workspace", label: "Workspace", help: "Where your code lives, its activity and the Git station's sync." },
  { id: "agents", label: "Agents & Sessions", help: "The sessions the assistant hosts, the runs it starts, its backlog and the operator." },
  { id: "knowledge", label: "Knowledge", help: "How facts are remembered, recalled, checked and mined from sessions; the atlas of your code; research." },
  { id: "plugins", label: "Plugins", help: "The keys and settings of the plugins that are on." },
  { id: "connections", label: "Connections", help: "What each connection needs to work: keys, providers, remote access. Never their values." },
  { id: "remote", label: "Phone & remote", help: "Pair the phone app, connect your other Keplers and reach the assistant from your other devices." },
  { id: "system", label: "System", help: "New versions, background tasks, the work network check and housekeeping." },
];

// One section of a group: its entries share group and section; advanced and restart are off unless an entry says so.
const section = (group, name, entries) => entries.map((e) => ({ path: e.path, group, section: name, ...e, advanced: e.advanced ?? false, restart: e.restart ?? false, secret: false }));
// A section of a plugin's own keys: shown in that plugin's panel.
const pluginSection = (plugin, name, entries) => section("plugins", name, entries.map((e) => ({ ...e, plugin })));

const SEVERITIES = [{ value: "low", label: "Low" }, { value: "med", label: "Medium" }, { value: "high", label: "High" }];
const hour = { type: "number", min: 0, max: 23, step: 1 };

// An IANA time zone this runtime knows; empty is none (the computer's own).
const timeZoneError = (v) => {
  if (!v) return null;
  try { new Intl.DateTimeFormat("en-US", { timeZone: v }); return null; } catch { return "is not a time zone (like America/New_York)"; }
};
const urlError = (v) => (!v || /^https?:\/\/[^\s/]+\S*$/.test(v) ? null : "must be an http:// or https:// address");

export const SETTINGS = [
  // ── General ──
  ...section("general", "You", [
    { path: "identity.ownerName", label: "Your name", help: "Your full name, as your tools write it (commits, chats). The assistant calls you by it.", type: "text", default: null },
    { path: "identity.aliases", label: "Other names", help: "Other spellings of your name, logins and e-mail addresses that count as you in commits and chats.", type: "list", default: [] },
    { path: "identity.about", label: "About you", help: "Your role, your work, your projects: what the assistant should know about you in every conversation.", type: "textarea", default: "" },
    { path: "identity.timezone", label: "Time zone", help: "An IANA time zone such as America/New_York; empty, this computer's.", type: "text", default: null, check: timeZoneError },
    { path: "away.from", label: "Away from", help: "The first day you are away from work (YYYY-MM-DD). Saying so in the chat fills in both days.", type: "text", default: null, check: dayError },
    { path: "away.back", label: "Back on", help: "The first day you work again (YYYY-MM-DD). Until then work reaches you only when something is really down or somebody needs you personally; the edition of that day covers the whole time. Empty: you are not away.", type: "text", default: null,
      check: (value, next) => dayError(value) ?? (value && !next("away.from") ? "needs the first day away too (Away from)" : value && value <= next("away.from") ? "must be after Away from" : null) },
    { path: "identity.location.name", label: "Home", help: "Where you are, by name: the weather and the morning edition use it.", type: "text", default: null },
    { path: "identity.location.lat", label: "Latitude", help: "Your home's latitude, for the weather.", type: "number", min: -90, max: 90, step: 0.0001, default: null, advanced: true },
    { path: "identity.location.lon", label: "Longitude", help: "Your home's longitude, for the weather.", type: "number", min: -180, max: 180, step: 0.0001, default: null, advanced: true },
  ]),
  ...section("general", "Assistant", [
    { path: "identity.assistantName", label: "Assistant's name", help: "What the assistant is called: how it introduces itself and what the orbit shows.", type: "text", default: "Kepler" },
    {
      path: "identity.language", label: "Language", help: "The language the assistant answers and speaks in.", type: "select", default: "en",
      options: [{ value: "en", label: "English" }, { value: "de", label: "German" }],
    },
  ]),
  ...section("general", "Start", [
    { path: "start.openOrbit", label: "Open the orbit", help: "Once Kepler has started, the orbit opens in a window of its own, unless one is open already or nobody is at the computer.", type: "bool", default: true },
    { path: "start.sequence", label: "Start sequence", help: "The first orbit opened after a start begins with Kepler coming up: what it remembers becomes points of light that draw its figure, its systems come on. Any key or click ends it.", type: "bool", default: true },
    { path: "start.sound", label: "With sound", help: "The start sequence is heard, too; not in silent mode, and only where the browser lets a page play sound by itself.", type: "bool", default: true, shownFor: { path: "start.sequence", is: [true] } },
  ]),
  ...section("general", "Models", [
    {
      path: "llm.chatProvider", label: "Chat runs on", help: "Who answers what you start yourself and every chat (yours in the orbit and by voice, colleagues' in Teams), buttons, the holodeck. On Copilot the chat reaches Kepler's tools over MCP. A new session starts on it too, unless you pick the other.", type: "select", default: "claude",
      options: [{ value: "claude", label: "Claude" }, { value: "copilot", label: "GitHub Copilot" }],
    },
    {
      path: "llm.backgroundProvider", label: "Background runs on", help: "Who does the work nobody waits for: digests, summaries, the brain, fact checks, watchdog rounds.", type: "select", default: "claude",
      options: [{ value: "claude", label: "Claude" }, { value: "copilot", label: "GitHub Copilot" }],
    },
    { path: "model", label: "Main model", help: "The Claude model for chats and sessions.", type: "model", default: "claude-sonnet-5-5" },
    { path: "fastModel", label: "Fast model", help: "The cheaper Claude model for small and background jobs: digests, summaries, the session miner.", type: "model", default: "claude-haiku-5-5" },
    { path: "copilot.model", label: "Copilot main model", help: "The Copilot model for chats, what you start yourself and runs: an id from Copilot's own list (like claude-sonnet-5.5); empty, Copilot's default. On Copilot the other model settings do not apply.", type: "text", default: null },
    { path: "copilot.fastModel", label: "Copilot fast model", help: "The Copilot model for background work; empty, Copilot's default. Each call costs a premium request times the model's multiplier: a cheap one (0.33x) stretches the budget.", type: "text", default: null },
  ]),
  ...section("general", "Budget", [
    { path: "budget.dailyUsd", label: "Daily background budget", help: "What background work on Claude may spend in a day; past it, background tasks wait for the next day. What you ask yourself is never held back.", type: "number", unit: "USD", min: 0, max: 10000, step: 0.5, default: 3 },
    { path: "copilot.dailyRequests", label: "Daily Copilot requests", help: "How many premium requests background work on Copilot may use in a day; past it, background tasks wait for the next day. What you ask yourself is never held back.", type: "number", unit: "requests", min: 0, max: 10000, step: 1, default: 50 },
  ]),
  ...section("general", "Chat", [
    {
      path: "deep.mode", label: "Deep work", help: "When a question gets the long, thorough treatment: the assistant decides, always, or only with /deep.", type: "select", default: "auto",
      options: [{ value: "auto", label: "The assistant decides" }, { value: "always", label: "Always" }, { value: "manual", label: "Only with /deep" }],
    },
    { path: "maxTurns", label: "Steps per answer", help: "How many tool steps the assistant may take for an ordinary answer.", type: "number", min: 1, max: 100, step: 1, default: 10, advanced: true },
    { path: "deep.maxTurns", label: "Steps per deep answer", help: "How many tool steps a deep-work answer may take.", type: "number", min: 1, max: 300, step: 1, default: 60, advanced: true },
    { path: "deep.model", label: "Deep-work model", help: "The model for deep-work answers; empty, the main model.", type: "model", default: null, defaultFrom: "model", advanced: true },
    { path: "llm.warmPool.atBoot", label: "Warm up at start", help: "Chat and voice processes start with the server, so the first answer comes fast; each holds memory while it waits.", type: "bool", default: true, advanced: true, restart: true },
    { path: "llm.warmPool.idleMinutes", label: "Close idle warm processes after", help: "A warm process nobody used for this long is closed; 0 keeps them.", type: "number", unit: "min", min: 0, max: 1440, step: 1, default: 30, advanced: true },
    { path: "mcpHub.register", label: "Register the shared MCP servers in Claude Code", help: "At each start Kepler writes the MCP servers it shares into Claude Code's user config and removes those it does not run. Off for a second Kepler on the same machine, a demo instance: it leaves those entries to the first.", type: "bool", default: true, advanced: true, restart: true },
    { path: "llm.userConfig", label: "Your Claude Code configuration in the chat", help: "Your own chat and voice turns get your MCP servers, your account's claude.ai connectors and the CLAUDE.md chain. Off for a demo or a shared screen: the assistant's own prompt and tools only.", type: "bool", default: true, advanced: true },
  ]),

  // ── Voice ──
  ...section("voice", "Speaking", [
    { path: "silentMode", label: "Silent mode", help: "The assistant speaks no answers or alerts, and stops mid-sentence when you switch it on.", type: "bool", default: false, via: "/silent" },
    {
      path: "voice.tts.provider", label: "Speech", help: "Who speaks the assistant's answers: OpenAI, ElevenLabs, this computer (offline, with one of its voices below), or no voice at all.", type: "select", default: "openai",
      options: [{ value: "openai", label: "OpenAI" }, { value: "elevenlabs", label: "ElevenLabs" }, { value: "local", label: "This computer (offline)" }, { value: "none", label: "No voice" }],
      via: "/tts",
      check: (value, next) => (value === "local" ? localTts().problem(next("voice.tts.localVoice")) : null),
    },
    {
      path: "voice.tts.kepler", label: "Voice comes from", help: "Another Kepler speaks for this one: a computer with a graphics card for a live voice lends it to one without. While it is not there, this one speaks as Speech says.", type: "select", default: "own",
      options: borrowable,
      shownFor: { path: "keplers.enabled", is: [true] },
    },
    {
      path: "voice.tts.localVoice", shownFor: { path: "voice.tts.provider", is: ["local"] }, label: "Offline voice", help: "The voice this computer speaks with: one of those under Offline voices below.", type: "select", default: null,
      options: () => localTts().choices(getConfig().voice?.tts?.localVoice).map((v) => ({ value: v.id, label: `${v.label} (${v.language})` })),
      check: (value, next) => (value === null && next("voice.tts.provider") !== "local" ? null : localTts().problem(value)),
    },
    { path: "voice.tts.keepReady", shownFor: { path: "voice.tts.provider", is: ["local"] }, label: "Keep the live voice ready", help: "A live voice is loaded when Kepler starts and stays on the graphics card, so the first answer after a long quiet comes in it too. It takes 2.5 GB of the card all the time; on battery it leaves after 20 quiet minutes and comes back on mains. Off: it is loaded when it is needed.", type: "bool", default: false },
    {
      path: "voice.tts.pronunciations", shownFor: { path: "voice.tts.provider", is: ["local"] }, label: "Pronunciation", help: "Names and foreign words the offline voice says wrong, each as written = as it should read it, in the spelling of the voice's language: Pipeline = Paiplein. OpenAI and ElevenLabs do without.", type: "list", default: [],
      check: (value) => { const bad = value?.find((e) => !pronunciation(e)); return bad === undefined ? null : `"${bad}" needs the form written = spoken`; },
    },
    { path: "voice.tts.voice", shownFor: { path: "voice.tts.provider", is: ["openai", "elevenlabs"] }, label: "Voice", help: "The voice's name (OpenAI: alloy, ash, ballad, coral, echo, fable, nova, onyx, sage, shimmer, verse) or an ElevenLabs voice id.", type: "text", default: "fable" },
    { path: "voice.tts.model", shownFor: { path: "voice.tts.provider", is: ["openai", "elevenlabs"] }, label: "Speech model", help: "The provider's speech model (OpenAI: gpt-4o-mini-tts, tts-1, tts-1-hd).", type: "text", default: "gpt-4o-mini-tts", advanced: true },
    { path: "voice.tts.instructions", shownFor: { path: "voice.tts.provider", is: ["openai"] }, label: "Speaking style", help: "How the voice should sound, in your words (OpenAI gpt-4o-mini-tts only), e.g. calm, dry and quietly confident. Empty: its natural voice.", type: "textarea", default: "" },
  ]),
  ...section("voice", "Listening", [
    {
      path: "voice.stt.provider", label: "Listening", help: "Who turns your voice into text (push-to-talk, the phone app, live dictation): OpenAI, this computer (offline, with a model it downloads once), or nobody.", type: "select", default: "openai",
      options: [{ value: "openai", label: "OpenAI" }, { value: "local", label: "This computer (offline)" }, { value: "none", label: "Off" }],
      via: "/stt",
      // Offline only where the binding loads and the model is whole: picked before, every utterance would fail.
      check: (value) => (value === "local" ? offlineStt().problem() : null),
    },
    {
      path: "voice.stt.phone", label: "The phone's microphone button", help: "Who writes down what you dictate in the phone app: the phone's own recognition (most phones: Google's), every word at once; or Kepler, offline on this computer with your words below, at each pause.", type: "select", default: "device",
      options: [{ value: "device", label: "The phone" }, { value: "kepler", label: "Kepler, on this computer" }],
      check: (value) => (value === "kepler" ? offlineStt().problem() : null),
    },
    { path: "voice.stt.segmentPauseMs", label: "Dictation pause (ms)", help: "Offline live dictation writes what you said at each pause this long. Shorter comes sooner but cuts sentences into pieces the recognizer guesses worse.", type: "number", min: 300, max: 3000, step: 50, default: 500, advanced: true },
    { path: "voice.stt.vocabulary", label: "Words to recognize", help: "Names and terms speech recognition should spell right, beside your name, the assistant's and your repositories. OpenAI gets them as a hint; offline recognition corrects near misses to them. What it keeps getting wrong goes after the word: Wakeword = Wakeboard, weight word.", type: "list", default: [] },
    { path: "voice.fullDuplex", label: "Full-duplex voice (prototype)", help: "Push-to-talk becomes a conversation: your speech is transcribed while you speak, and pressing the key while Kepler thinks or speaks cuts in — the next answer knows only the part you actually heard.", type: "bool", default: false },
  ]),

  ...section("voice", "Kepler One", [
    {
      path: "one.screen", label: "Screen", help: "Where Kepler One opens: one voice, one thing, one screen. A monitor of this computer or a television (only Samsung for now, with its plugin on); it is led by voice alone, so it needs speaking and listening set up. Its sign in the orbit's bar opens and closes it, and so does the assistant when you say so.", type: "select", default: null,
      options: () => keplerOne().options().map((s) => ({ value: s.id, label: s.name })),
    },
    {
      path: "one.mic", label: "Microphone", help: "What you talk to while Kepler One is open. None picked: one a plugin has in the room, else this computer's with F8.", type: "select", default: null,
      options: () => keplerOne().micOptions().map((m) => ({ value: m.id, label: m.name })),
    },
    { path: "one.speaker", label: "Speaker", help: "Where the assistant's voice comes from while Kepler One is open: out of the screen it is on, a television's sound fills the room, or out of the device you talk to.", type: "select", default: "screen", options: ONE_SPEAKERS },
  ]),

  // ── Brain ──
  ...section("brain", "Proactive", [
    { path: "brainProactive.enabled", label: "Proactive checks", help: "The assistant looks over what happened and tells you what needs you, unasked.", type: "bool", default: true, task: "proactive-kickoff" },
    { path: "brainProactive.minSeverityForVoice", label: "Speak from", help: "The least severe news the assistant says out loud.", type: "select", options: SEVERITIES, default: "med" },
    { path: "brainProactive.minSeverityForPhone", label: "Send to the phone from", help: "The least severe news that goes to your phone.", type: "select", options: SEVERITIES, default: "high" },
    // Without a muteWindow block there is none; the first hour saved here sets one up.
    { path: "brainProactive.muteWindow.startHour", label: "Quiet from", help: "From this hour voice and phone news wait.", ...hour, default: 22 },
    { path: "brainProactive.muteWindow.endHour", label: "Quiet until", help: "At this hour the quiet ends.", ...hour, default: 7 },
    { path: "brainProactive.morningKickoffHour", label: "Morning kickoff hour", help: "The hour of the day's first proactive check.", ...hour, default: 6 },
    { path: "brainProactive.morningKickoffMinute", label: "Morning kickoff minute", help: "The minute of the day's first proactive check.", type: "number", min: 0, max: 59, step: 1, default: 30 },
    { path: "brainProactive.intervalSeconds", label: "Check every", help: "How often the proactive check runs without a trigger.", type: "number", unit: "s", min: 60, max: 86400, step: 1, default: 3600, advanced: true },
    { path: "brainProactive.triggerDebounceMs", label: "Trigger debounce (ms)", help: "Triggers this close together start one check.", type: "number", min: 0, max: 3600000, step: 1000, default: 180000, advanced: true },
    { path: "brainProactive.lookbackHours", label: "Look back", help: "How far back each check reads.", type: "number", unit: "h", min: 1, max: 168, step: 1, default: 24, advanced: true },
    { path: "brainProactive.model", label: "Proactive model", help: "The model that decides what is worth telling you; empty, the main model.", type: "model", default: null, defaultFrom: "model", advanced: true },
  ]),
  ...section("brain", "Reflection", [
    { path: "brainReflection.enabled", label: "Reflection", help: "The assistant looks back over recent commits, chats and builds and writes down insights.", type: "bool", default: true, via: "/feature", task: "brain-cycle" },
    // Off unless switched on: of 110 reflection facts the fact checks decided, 55 were false and 17 needed a correction
    // (2026-10-25).
    { path: "brainReflection.memoryExtraction.enabled", label: "Facts from reflection", help: "Each reflection also stores up to three durable facts.", type: "bool", default: false },
    { path: "brainReflection.intervalSeconds", label: "Reflect every", help: "How often the reflection runs.", type: "number", unit: "s", min: 600, max: 604800, step: 1, default: 14400, advanced: true },
    { path: "brainReflection.lookbackHours", label: "Look back", help: "How far back each reflection reads.", type: "number", unit: "h", min: 1, max: 336, step: 1, default: 48, advanced: true },
    { path: "brainReflection.model", label: "Reflection model", help: "The model that writes the insights; empty, the fast model.", type: "model", default: null, defaultFrom: "fastModel", advanced: true },
    // brainReflection.memoryExtractModel is no key: the fact extraction reads it inside memoryExtraction.
    { path: "brainReflection.memoryExtraction.memoryExtractModel", label: "Fact model", help: "The model that distills the facts; empty, the fast model.", type: "model", default: null, defaultFrom: "fastModel", advanced: true },
  ]),

  // ── System: plugins of the owner's own ──
  ...section("system", "Plugins", [
    { path: "pluginDirs", label: "Extra plugin folders", help: "Folders outside Kepler whose plugins it loads too: each subfolder with a plugin.json, named after its id, is a plugin. For plugins of your own that stay out of Kepler's repository.", type: "list", default: [], advanced: true, restart: true },
  ]),
  // ── Workspace ──
  ...section("workspace", "Repositories", [
    { path: "workspace.repoRoots", label: "Repository folders", help: "The folders your git repositories live under: the Git station, repo lookups and the session miner read them.", type: "list", default: [] },
    { path: "workspace.repoRoot", label: "Working folder", help: "Where the assistant's own code work starts: deep chat, research, fact checks and watchdog runs open here and read the CLAUDE.md they find here. Atlas repositories listed without a folder are looked up here too. Empty: the first repository folder.", type: "text", default: null, advanced: true, restart: true },
  ]),
  ...section("workspace", "Git activity", [
    { path: "gitActivity.enabled", label: "Git activity", help: "The assistant follows the commits in your repositories.", type: "bool", default: false, via: "/feature", task: "git-activity" },
    { path: "gitActivity.excludeRepos", label: "Skip repositories", help: "Repositories by name that are left out.", type: "list", default: [] },
    { path: "gitActivity.roots", label: "Folders to scan", help: "The folders whose repositories are scanned.", type: "list", default: [], advanced: true },
    { path: "gitActivity.myExtraRepos", label: "Also mine", help: "Repositories that count as yours although you rarely commit there.", type: "list", default: [], advanced: true },
    { path: "gitActivity.minLookbackDays", label: "Always scan back (days)", help: "Every scan covers at least this many days.", type: "number", min: 1, max: 90, step: 1, default: 14, advanced: true },
    { path: "gitActivity.lookbackHoursOnFirstRun", label: "First scan back", help: "How far back the very first scan reads.", type: "number", unit: "h", min: 1, max: 2160, step: 1, default: 72, advanced: true },
    { path: "gitActivity.overlapMinutes", label: "Overlap", help: "Each scan starts this much before where the last one ended.", type: "number", unit: "min", min: 0, max: 1440, step: 1, default: 30, advanced: true },
    { path: "gitActivity.intervalSeconds", label: "Scan every", help: "How often the repositories are scanned.", type: "number", unit: "s", min: 60, max: 86400, step: 1, default: 3600, advanced: true, restart: true },
    { path: "gitActivity.initialDelaySeconds", label: "First scan after start", help: "How long after a start the first scan waits.", type: "number", unit: "s", min: 0, max: 3600, step: 1, default: 0, advanced: true, restart: true },
    { path: "gitActivity.requiresWorkNetwork", label: "Only on the work network", help: "The scan waits while the work network is out of reach.", type: "bool", default: false, advanced: true, restart: true },
  ]),
  ...section("workspace", "Git sync", [
    { path: "gitSync.enabled", label: "Sync the repositories", help: "The Git station's sync: every repository under the repository folders fetched, its local branches fast-forwarded or merged, the remote branches that are gone pruned. A repository can be switched off on its own in the station.", type: "bool", default: true, via: "/feature", task: "git-sync" },
    { path: "gitSync.intervalMinutes", label: "Sync every", help: "How often a repository is synced, unless it has its own interval in the station. A pass over many repositories takes minutes.", type: "number", unit: "min", min: 1, max: 1440, step: 1, default: 30 },
    { path: "gitSync.prune", label: "Prune gone remote branches", help: "origin/x goes once x is deleted on the remote.", type: "bool", default: true },
    { path: "gitSync.fastForward", label: "Fast-forward local branches", help: "Also the ones not checked out; their working tree is not touched.", type: "bool", default: true },
    { path: "gitSync.mergeDiverged", label: "Merge diverged branches", help: "As git pull does. A conflict leaves the branch as it is and marks it; the checked-out one waits while your uncommitted files are in the way.", type: "bool", default: true },
    { path: "gitSync.deleteGone", label: "Delete branches whose remote is gone", help: "Only when every commit is in the default branch; the SHA stays in the log for Restore. Otherwise the branch is kept and marked.", type: "bool", default: true },
    { path: "gitSync.initialDelaySeconds", label: "First sync after start", help: "How long after a start the sync waits — not in the start's own rush.", type: "number", unit: "s", min: 0, max: 3600, step: 1, default: 120, advanced: true, restart: true },
  ]),

  // ── Agents & Sessions ──
  ...section("agents", "Sessions", [
    { path: "sessions.parkAfterMinutes", label: "Park idle sessions after", help: "A hosted session quiet this long — not working, asking nothing, no sub-agent or background task, no tab showing it — has its process ended to free memory; the orbit keeps it, a click wakes it. 0 keeps them running.", type: "number", unit: "min", min: 0, max: 1440, step: 5, default: 30 },
    { path: "sessions.walkThrough", label: "Walk through a change", help: "A Claude session can walk you through what it changed: from place to place in the code, its voice saying why. The button for it stands under each answer that changed something, and nothing of it happens unasked. Off: no button, and sessions do not know of it, which saves each about 600 tokens. For sessions started from then on.", type: "bool", default: true },
    { path: "sessions.userConfig", label: "Your Claude Code configuration in sessions", help: "The sessions Kepler runs load your ~/.claude: the CLAUDE.md chain, settings, hooks, MCP servers and your account's claude.ai connectors. Off for a demo or a shared screen: only the repository's own settings and Kepler's tools, and your own Claude Code sessions (the panel's, a terminal's) stay off the orbit. A new session follows it.", type: "bool", default: true, advanced: true },
  ]),
  ...section("agents", "Runs", [
    { path: "runs.maxParallelRuns", label: "Runs at once", help: "How many runs the assistant starts (research, fact checks, watchdog rounds) may work at the same time.", type: "number", min: 1, max: 10, step: 1, default: 2, advanced: true },
    { path: "runs.reviewModel", label: "Run model", help: "The model fact checks and the watchdog run on; empty, the main model.", type: "model", default: null, advanced: true },
    { path: "runs.readingTools", label: "Reading tools", help: "MCP tools a read-only run may use (* matches anything).", type: "list", default: [], advanced: true },
  ]),
  ...section("agents", "Backlog", [
    // Read live, but the chat's backlog tools are registered only at start.
    { path: "backlog.enabled", label: "Own backlog", help: "The assistant keeps a backlog of its own that the Backlog station shows.", type: "bool", default: false, restart: true },
  ]),
  ...section("agents", "Operator", [
    { path: "operator.model", label: "Operator model", help: "The model that answers a driven session's questions and reports on it.", type: "model", default: SONNET, advanced: true, restart: true },
  ]),

  // ── Knowledge ──
  ...section("knowledge", "Recall", [
    { path: "memory.activation", label: "Associative recall", help: "Recall also brings facts linked to the ones found, not only similar ones.", type: "bool", default: true },
    { path: "atlas.recallEdges", label: "Code links in recall", help: "Recall follows the atlas's links between code, tickets and people.", type: "bool", default: true },
    { path: "memory.sessionStart", label: "Notes for a new session", help: "A session the assistant hosts gets the trusted facts that bear on its first task, dated, to verify.", type: "bool", default: true },
    { path: "memory.sessionStartFacts", label: "Notes per new session", help: "The most facts a new session's first task gets.", type: "number", min: 1, max: 10, step: 1, default: 5, advanced: true },
    { path: "memory.ticketProjects", label: "Ticket projects", help: "Project keys (like PROJ) whose ticket numbers count as tickets in facts.", type: "list", default: [], advanced: true },
    { path: "memory.similarityThreshold", label: "Similarity threshold", help: "How alike a fact must be to the question to be recalled.", type: "number", min: 0, max: 1, step: 0.05, default: 0.35, advanced: true },
    { path: "memory.dedupThreshold", label: "Duplicate threshold", help: "A new fact this alike to a stored one counts as the same.", type: "number", min: 0, max: 1, step: 0.01, default: 0.86, advanced: true },
    { path: "memory.recencyHalfLifeDays", label: "Recency half-life (days)", help: "After this many days a fact weighs half as much for being recent.", type: "number", min: 1, max: 365, step: 1, default: 14, advanced: true },
    { path: "memory.recencyWeight", label: "Recency weight", help: "How much being recent counts against being similar.", type: "number", min: 0, max: 1, step: 0.05, default: 0.2, advanced: true },
    { path: "memory.maxMemories", label: "Most facts kept", help: "Beyond this many facts the weakest are dropped.", type: "number", min: 100, max: 100000, step: 1, default: 500, advanced: true },
    { path: "memory.resolution.enabled", label: "Resolve new facts", help: "A new fact is compared with the facts near it: what says the same is folded, what it makes false becomes history.", type: "bool", default: true },
    { path: "memory.resolution.callsPerDay", label: "Resolution calls a day", help: "The most model calls resolving facts may make a day, the backfill's included.", type: "number", min: 0, max: 5000, step: 1, default: 200, advanced: true },
    { path: "memory.resolution.backfillCallsPerDay", label: "Backfill calls a day", help: "Of those, the most the backfill over the older facts and entity names may make.", type: "number", min: 0, max: 5000, step: 1, default: 80, advanced: true },
  ]),
  ...section("knowledge", "Embeddings", [
    {
      path: "embeddings.provider", label: "Embeddings", help: "Who turns facts into vectors for recall: Voyage, OpenAI, a local Ollama server, or a small model on this computer. Facts embedded by one provider are not comparable with another's.", type: "select", default: "voyage", restart: true,
      options: [{ value: "voyage", label: "Voyage" }, { value: "openai", label: "OpenAI" }, { value: "ollama", label: "Ollama" }, { value: "local", label: "On this computer" }],
    },
    { path: "embeddings.model", label: "Embedding model", help: "The provider's model; empty, the provider's default.", type: "text", default: null, advanced: true, restart: true },
    { path: "embeddings.ollamaUrl", label: "Ollama address", help: "Where the Ollama server answers, for the Ollama provider.", type: "text", default: "http://127.0.0.1:11434", advanced: true, restart: true, check: urlError },
  ]),
  ...section("knowledge", "Atlas", [
    { path: "atlas.enabled", label: "Atlas", help: "Once a day the assistant maps the code of your repositories: what belongs together, what changes together.", type: "bool", default: true, restart: true },
    { path: "atlas.repos", label: "Mapped repositories", help: "The repositories the atlas maps, by folder name under the working folder or by their whole path; empty, the atlas waits until you pick some.", type: "repos", default: [], restart: true },
    { path: "workspace.atlasNoteScopes", label: "Notes linked across repositories", help: "Which of Claude Code's memory notes kept across repositories the atlas links to the code they name: a scope by name (global, or a ~/.claude/memory/<name>/ folder), * every one; empty, none. A project's notes are linked when the project is a mapped repository or the folder a group of them lies under.", type: "list", default: ["*"] },
    { path: "atlas.botAuthors", label: "Bot authors", help: "Commit authors that are bots, by e-mail or name, besides those with [bot] in them: their commits, and those touching only a changelog or version file, teach the atlas nothing.", type: "list", default: [], advanced: true },
    { path: "atlas.dailyBudgetUsd", label: "Daily describing budget", help: "What describing the atlas's units may spend a day; 0, none.", type: "number", unit: "USD", min: 0, max: 50, step: 0.5, default: 2, advanced: true },
    { path: "atlas.nameBudgetUsd", label: "Daily naming budget", help: "What naming the atlas's clusters may spend a day, only while one has no name or its members moved; 0, none.", type: "number", unit: "USD", min: 0, max: 5, step: 0.05, default: 0.25, advanced: true },
  ]),
  ...section("knowledge", "Memory check", [
    { path: "brainMemorySync.enabled", label: "Memory sync and check", help: "Claude's memory notes are synced into the knowledge net and checked for what is outdated.", type: "bool", default: true, task: "brain-cycle" },
    { path: "brainMemorySync.intervalSeconds", label: "Sync every", help: "How often the notes are synced and checked.", type: "number", unit: "s", min: 600, max: 604800, step: 1, default: 43200, advanced: true },
    { path: "brainMemorySync.evalRecheckDays", label: "Check again after (days)", help: "A checked note is checked again after this many days.", type: "number", min: 1, max: 365, step: 1, default: 14, advanced: true },
    { path: "brainMemorySync.evalRecheckOnCommitsDays", label: "Earlier when its repo moved (days)", help: "A note whose repository has commits since its last check is checked again after this many days already.", type: "number", min: 1, max: 365, step: 1, default: 3, advanced: true },
    { path: "brainMemorySync.evalBatchSize", label: "Notes per pass", help: "How many notes one pass checks.", type: "number", min: 1, max: 2000, step: 1, default: 200, advanced: true },
    // Clamped to 1..12 in brain/modules/memorySync/evaluator.js.
    { path: "brainMemorySync.evalBatchPerCall", label: "Notes per call", help: "How many notes one model call checks.", type: "number", min: 1, max: 12, step: 1, default: 10, advanced: true },
    { path: "brainMemorySync.evalConfidenceAutoArchive", label: "Archive from confidence", help: "A note judged outdated with at least this confidence is archived.", type: "number", min: 0, max: 1, step: 0.05, default: 0.85, advanced: true },
    { path: "brainMemorySync.evalModel", label: "Check model", help: "The model that judges the notes; empty, the main model.", type: "model", copilot: true, default: null, defaultFrom: "model", advanced: true },
  ]),
  ...section("knowledge", "Session miner", [
    { path: "brainSessionMiner.enabled", label: "Session miner", help: "Idle Claude sessions are read for facts worth keeping.", type: "bool", default: true, task: "brain-cycle" },
    { path: "brainSessionMiner.idleMinutes", label: "Idle for", help: "A session is read once it has been quiet this long.", type: "number", unit: "min", min: 5, max: 1440, step: 1, default: 30, advanced: true },
    { path: "brainSessionMiner.backfillDays", label: "Read back (days)", help: "Sessions older than this are left alone.", type: "number", min: 1, max: 90, step: 1, default: 14, advanced: true },
    { path: "brainSessionMiner.maxFilesPerCycle", label: "Sessions per pass", help: "How many sessions one pass reads.", type: "number", min: 1, max: 50, step: 1, default: 4, advanced: true },
    { path: "brainSessionMiner.minGrowthBytes", label: "Read again from growth (bytes)", help: "A session read before is read again once it grew by this much.", type: "number", min: 0, max: 1000000, step: 1, default: 4000, advanced: true },
    { path: "brainSessionMiner.maxCharsPerFile", label: "Characters per session", help: "How much of a session's end is read.", type: "number", min: 1000, max: 1000000, step: 1, default: 60000, advanced: true },
    { path: "brainSessionMiner.maxTokensPerDay", label: "Tokens per day", help: "The day's token cap of the miner; 0, none.", type: "number", min: 0, max: 1e9, step: 1, default: 0, advanced: true },
    { path: "brainSessionMiner.intervalSeconds", label: "Mine every", help: "How often the miner runs; 0, every minute.", type: "number", unit: "s", min: 0, max: 86400, step: 1, default: 0, advanced: true },
    { path: "brainSessionMiner.model", label: "Miner model", help: "The model that picks the facts; empty, the fast model.", type: "model", copilot: true, default: HAIKU, defaultFrom: "fastModel", advanced: true },
  ]),
  ...section("knowledge", "Fact checks", [
    { path: "factChecks.enabled", label: "Fact checks", help: "Facts in use are checked against their sources; what no source decides is put to you.", type: "bool", default: true },
    { path: "factChecks.askEveryMinutes", label: "Ask at most every", help: "How often a fact question comes to you.", type: "number", unit: "min", min: 1, max: 1440, step: 1, default: 30, advanced: true },
    { path: "factChecks.model", label: "Check model", help: "The model fact checks run on; empty, the review model.", type: "model", copilot: true, default: null, defaultFrom: "runs.reviewModel", advanced: true },
    { path: "factChecks.runBudgetUsd", label: "Budget per check", help: "The most one fact check may spend.", type: "number", unit: "USD", min: 0.5, max: 20, step: 0.5, default: 3, advanced: true },
    { path: "factChecks.helpBudgetUsd", label: "Budget per Help me", help: "The most one Help me run may spend.", type: "number", unit: "USD", min: 0.5, max: 20, step: 0.5, default: 1, advanced: true },
  ]),
  ...section("knowledge", "Research", [
    { path: "research.model", label: "Research model", help: "The model for quick research.", type: "model", copilot: true, default: SONNET, advanced: true },
    { path: "research.deepModel", label: "Deep research model", help: "The model for deep research; empty, the main model.", type: "model", copilot: true, default: null, defaultFrom: "model", advanced: true },
    { path: "research.deepBudgetUsd", label: "Budget per deep research", help: "The most one deep research may spend.", type: "number", unit: "USD", min: 0.5, max: 50, step: 0.5, default: 2, advanced: true },
  ]),

  // ── Plugins: the keys of the built-in plugins that live outside their manifests ──
  ...pluginSection("teams", "Replies", [
    { path: "scanTeamsMessages.enabled", label: "Read Teams chats", help: "The assistant reads your Teams chats and answers where it should (needs the Teams plugin).", type: "bool", default: true, via: "/feature" },
    { path: "scanTeamsMessages.dryRun", label: "Dry run", help: "Replies are written but none is sent — they land in the audit log.", type: "bool", default: false },
    { path: "scanTeamsMessages.absenceMode", label: "Absence mode", help: "The assistant answers the people whose reply mode is auto, as while you are away.", type: "bool", default: false },
    { path: "scanTeamsMessages.replyOnMention", label: "Answer when mentioned", help: "The assistant answers anyone who addresses it with one of the mention names.", type: "bool", default: false },
    { path: "scanTeamsMessages.mentions", label: "Mention names", help: "The @-names that count as addressing the assistant.", type: "list", default: ["@kepler"] },
    { path: "scanTeamsMessages.cooldownMinutes", label: "Pause between replies", help: "After a reply, the assistant waits this long before answering in the same chat again.", type: "number", unit: "min", min: 0, max: 1440, step: 1, default: 30, advanced: true },
    { path: "scanTeamsMessages.maxReplyAgeMinutes", label: "Too old to answer after", help: "A message older than this gets no automatic reply.", type: "number", unit: "min", min: 1, max: 1440, step: 1, default: 10, advanced: true },
    { path: "messageClassification.enabled", label: "Classify messages", help: "Each incoming message gets a category and a mood.", type: "bool", default: false },
  ]),
  ...pluginSection("teams", "Group chats", [
    { path: "scanGroupChats.enabled", label: "Read group chats", help: "The assistant also reads the group chats you watch.", type: "bool", default: false, via: "/feature" },
    { path: "scanGroupChats.watchedTopics", label: "Watched group chats", help: "Group chats whose name contains one of these are read.", type: "list", default: [] },
  ]),
  ...pluginSection("teams", "Contact digests", [
    { path: "contactDigests.enabled", label: "Daily contact digests", help: "Each morning, a digest of the day before per person you chatted with.", type: "bool", default: false, via: "/feature" },
    { path: "contactDigests.runAfterHour", label: "Not before", help: "The hour from which the day's digests are written.", ...hour, default: 9 },
  ]),
  ...pluginSection("teams", "Polling", [
    { path: "scanTeamsMessages.intervalSeconds", label: "Poll every", help: "How often the assistant looks for new Teams messages.", type: "number", unit: "s", min: 5, max: 600, step: 1, default: 30, advanced: true },
    { path: "scanTeamsMessages.initialDelaySeconds", label: "First poll after start", help: "How long after a start the first Teams poll waits.", type: "number", unit: "s", min: 0, max: 3600, step: 1, default: 0, advanced: true, restart: true },
    { path: "scanTeamsMessages.requiresWorkNetwork", label: "Only on the work network", help: "The Teams poll waits while the work network is out of reach.", type: "bool", default: false, advanced: true, restart: true },
    { path: "maintenance.embeddingsIntervalSeconds", label: "Index messages every", help: "How often new Teams messages are embedded for search.", type: "number", unit: "s", min: 10, max: 86400, step: 1, default: 60, advanced: true },
  ]),

  ...pluginSection("mail-calendar", "Provider", [
    {
      path: "mailCalendar.provider", label: "Mail and calendar from", type: "select", default: "off",
      help: "Microsoft: your Outlook calendar through its published ICS link and mail through a Power Automate drop folder. Google: Gmail and Google Calendar through your own Google OAuth client.",
      options: [{ value: "off", label: "Off" }, { value: "microsoft", label: "Microsoft (Outlook ICS link and mail drop)" }, { value: "google", label: "Google (Gmail and Google Calendar)" }],
    },
  ]),
  ...pluginSection("mail-calendar", "Mail", [
    // integrations/google/gmail.js DEFAULT_QUERY (the schema test holds them equal); an empty filter takes it too.
    { path: "mail.gmailQuery", label: "Gmail filter", help: "The Gmail search that picks the mail the assistant reads.", type: "text", default: "in:inbox -category:promotions -category:social" },
    { path: "mail.triageModel", label: "Triage model", help: "The model that reads new mail and flags what needs you; empty, the fast model.", type: "model", copilot: true, default: null, defaultFrom: "fastModel", advanced: true },
    { path: "mail.dropDirs", label: "Outlook drop folders", help: "Microsoft only: the folders your Power Automate flow saves mail into, as absolute paths. Empty: every OneDrive - <organization>/Kepler/mail folder found.", type: "list", default: [], advanced: true },
  ]),
  ...pluginSection("mail-calendar", "Calendar", [
    { path: "calendar.googleCalendars", label: "Google calendars", help: "The Google calendars the assistant reads; empty, your primary one.", type: "list", default: ["primary"] },
    { path: "calendar.syncIntervalSec", label: "Sync the ICS feed every", help: "How often the Outlook calendar feed is read again (Google syncs every 5 minutes).", type: "number", unit: "s", min: 60, max: 86400, step: 1, default: 1800, advanced: true },
  ]),

  ...pluginSection("spotify", "Spotify", [
    { path: "spotify.radio", label: "Radio", help: "While the assistant's radio plays, it picks the next songs ahead.", type: "bool", default: true },
    { path: "spotify.syncIntervalMinutes", label: "Sync every", help: "How often your recent plays are fetched from Spotify.", type: "number", unit: "min", min: 5, max: 1440, step: 1, default: 60, advanced: true },
    { path: "spotify.model", label: "Curator model", help: "The model that picks songs, playlists and podcasts and says why; empty, the fast model.", type: "model", copilot: true, default: null, defaultFrom: "fastModel", advanced: true },
  ]),


  ...pluginSection("github", "Offers", [
    { path: "colleague.enabled", label: "Offers", help: "A proactive message may offer one action, like re-running a failed job.", type: "bool", default: true, task: "github:colleague" },
    { path: "colleague.respectCodingFlow", label: "Don't interrupt coding", help: "The assistant keeps quiet while you are deep in a coding session, unless it is urgent.", type: "bool", default: false },
    { path: "colleague.maxOffersPerDay", label: "Offers per day", help: "The most offers the assistant makes in a day.", type: "number", min: 0, max: 50, step: 1, default: 3, advanced: true },
    { path: "colleague.offerTtlMinutes", label: "Offer open for", help: "An unanswered offer expires after this long.", type: "number", unit: "min", min: 1, max: 1440, step: 1, default: 15, advanced: true },
  ]),

  ...pluginSection("atlassian", "Sprint sync", [
    { path: "jiraSync.intervalSeconds", label: "Sync every", help: "How often the sprint is fetched.", type: "number", unit: "s", min: 300, max: 604800, step: 1, default: 43200, advanced: true },
    { path: "jiraSync.initialDelaySeconds", label: "First sync after start", help: "How long after a start the first sync waits.", type: "number", unit: "s", min: 0, max: 3600, step: 1, default: 60, advanced: true, restart: true },
  ]),

  ...pluginSection("morning-edition", "Edition", [
    { path: "morningBriefing.hour", label: "Hour", help: "The hour the edition is prepared.", ...hour, default: 8 },
    { path: "morningBriefing.minute", label: "Minute", help: "The minute the edition is prepared.", type: "number", min: 0, max: 59, step: 1, default: 30 },
    { path: "morningBriefing.days", label: "Days", help: "The weekdays an edition comes out; what happens on a day without one is in the next (Monday's covers the weekend).", type: "days", default: ["mon", "tue", "wed", "thu", "fri"] },
    { path: "morningBriefing.model", label: "Model", help: "The model that writes the edition: its front page, the desk pages and the translation.", type: "model", copilot: true, default: "claude-sonnet-5-5", advanced: true },
    { path: "morningBriefing.requiresWorkNetwork", label: "Wait for the work network", help: "The edition waits for the work network instead of going out without work data; the paper says it waits meanwhile.", type: "bool", default: true, advanced: true },
  ]),

  ...pluginSection("holodeck", "Holodeck", [
    {
      path: "holodeck.model", label: "Holodeck model", help: "The model that designs holograms; the Holodeck's own picker sets it too.", type: "select", default: HOLODECK_DEFAULT_MODEL,
      options: HOLODECK_MODELS.map((m) => ({ value: m.id, label: m.label })), copilot: true,
      check: (model, next) => holodeckPairError(model, next("holodeck.thinking")),
    },
    {
      path: "holodeck.thinking", label: "Holodeck thinking", help: "How long it thinks before the first part: Off about 2 s, Medium about 9 s, High about 30 s. Opus 5.5 and Fable 5.1 think Low at the least, Haiku 4.5 not at all.", type: "select", default: HOLODECK_DEFAULT_THINKING,
      options: HOLODECK_THINKING.map((t) => ({ value: t, label: HOLODECK_THINKING_LABELS[t] })),
      check: (thinking, next) => holodeckPairError(next("holodeck.model"), thinking),
    },
  ]),

  // ── Phone & remote ──
  ...section("remote", "Address", [
    { path: "remote.publicUrl", label: "Public address", help: "How your phone and other devices reach the server: a Tailscale name or a reverse proxy, like https://assistant.example.com. Empty, this computer's address on the local network.", type: "text", default: null, check: urlError },
  ]),
  ...section("remote", "Other Keplers", [
    { path: "keplers.enabled", label: "Other Keplers", help: "Connects this Kepler with others of yours in the same network or over Tailscale, your work laptop's for example: they ask each other, pass on messages and lend each other their voice. Each one is paired by hand below. While it is on, other computers in your network can see this Kepler's name.", type: "bool", default: false, restart: true },
    { path: "keplers.name", label: "This Kepler's name", help: "What the others, and you when you talk, call this one: Home, Work. Empty: the computer's name.", type: "text", default: null },
    { path: "keplers.about", label: "What this Kepler is for", help: "One or two sentences the others go by when they decide whom to ask: my work laptop, with the team's repositories, Teams and Jira.", type: "textarea", default: "" },
  ]),

  // ── System ──
  ...section("system", "Updates", [
    { path: "updates.check", label: "Look for new versions", help: "Once a day Kepler fetches a small file from its GitHub page and tells you when a new version is out. GitHub sees your address, as with any download; Kepler sends nothing else about you or this computer. GitHub counts the downloads, which tells the people behind Kepler roughly how many are in use.", type: "bool", default: true },
  ]),
  ...section("system", "Work network", [
    { path: "workNetwork.check", label: "Check address", help: "An address that only answers on your work network (VPN): a web address, a host name or a git remote. Tasks that need that network wait while it is out of reach. Empty, no check.", type: "text", default: "", advanced: true, restart: true },
    { path: "workNetwork.intervalSeconds", label: "Check every", help: "How often the network is checked.", type: "number", unit: "s", min: 10, max: 3600, step: 1, default: 60, advanced: true, restart: true },
  ]),
  ...section("system", "Maintenance", [
    { path: "brainReflection.runRetentionDays", label: "Keep brain runs (days)", help: "Brain runs older than this are pruned each night.", type: "number", min: 1, max: 365, step: 1, default: 7, advanced: true, restart: true },
  ]),
];

// A select's options: a list, or read when asked for (the offline voices in their folder).
export const optionsOf = (entry) => (typeof entry.options === "function" ? entry.options() : entry.options);

// Why a value does not do for its setting, or null when it does. null itself is no value here — it resets.
export function settingError(entry, value) {
  switch (entry.type) {
    case "bool":
      return typeof value === "boolean" ? null : "must be true or false";
    case "number":
      if (typeof value !== "number" || !Number.isFinite(value)) return "must be a number";
      if (Number.isInteger(entry.step) && !Number.isInteger(value)) return "must be a whole number";
      if (entry.min !== undefined && value < entry.min) return `must be at least ${entry.min}`;
      if (entry.max !== undefined && value > entry.max) return `must be at most ${entry.max}`;
      return null;
    case "text":
    case "textarea":
      if (typeof value !== "string") return "must be text";
      if (entry.pattern && !new RegExp(entry.pattern).test(value)) return `must look like ${entry.default}`;
      return null;
    case "select":
      if (entry.copilot && typeof value === "string" && value.startsWith(COPILOT_MODEL) && value.length > COPILOT_MODEL.length) return null;
      return optionsOf(entry).some((o) => o.value === value) ? null : `must be one of ${optionsOf(entry).map((o) => o.value).join(", ")}`;
    case "list":
      return Array.isArray(value) && value.every((s) => typeof s === "string" && s.trim()) ? null : "must be a list of non-empty texts";
    case "repos": {
      const names = (xs) => Array.isArray(xs) && xs.every((s) => typeof s === "string" && s.trim());
      if (!Array.isArray(value) || !value.every((x) => (typeof x === "string" ? x.trim() : x && typeof x.root === "string" && x.root.trim() && names(x.repos) && x.repos.length))) return "must be a list of names, or of { root, repos: [names] }";
      // (assistant/atlas/git.js repoDirs throws on it at the next build)
      const all = value.flatMap((x) => (typeof x === "string" ? [x] : x.repos)), twice = all.find((n, i) => all.indexOf(n) !== i);
      return twice === undefined ? null : `${twice} is listed twice: the atlas tells its repositories apart by their names`;
    }
    case "model":
      if (!(typeof value === "string" && value.trim())) return "must name a model";
      if (!value.startsWith(COPILOT_MODEL)) return null;
      if (!entry.copilot) return "runs on Claude only: a Copilot model is not offered here";
      return value.length > COPILOT_MODEL.length ? null : "must name one of Copilot's models after copilot:";
    case "days":
      return Array.isArray(value) && value.length && value.every((d) => WEEKDAYS.includes(d)) && new Set(value).size === value.length
        ? null : `must be one or more of ${WEEKDAYS.join(", ")}`;
    default:
      throw new Error(`setting ${entry.path} has the unknown type ${entry.type}`);
  }
}

// Where the config holds a path: { found, value }. A key that is there holding null counts as there.
export function lookup(cfg, path) {
  let node = cfg;
  for (const key of path.split(".")) {
    if (node === null || typeof node !== "object" || Array.isArray(node) || !Object.hasOwn(node, key)) return { found: false };
    node = node[key];
  }
  return { found: true, value: node };
}

const BY_PATH = new Map(SETTINGS.map((e) => [e.path, e]));

// The value Kepler runs on: the saved one, else what the code takes when the key is missing — for a model that
// follows another setting (the session miner's follows the fast model), that setting's value.
export function effective(cfg, entry, byPath = BY_PATH) {
  const { found, value } = lookup(cfg, entry.path);
  if (found) return value;
  return entry.defaultFrom ? effective(cfg, byPath.get(entry.defaultFrom), byPath) : entry.default;
}

// A brain module's config as it runs: its block (brainReflection, brainProactive, brainMemorySync, brainSessionMiner)
// over what this schema says of each of the block's own keys when it is missing — `enabled` true among them. Read where
// a module runs (brain/scheduler.js), where its tasks are registered (background.js) and wherever else its block is
// read. A missing block was a module switched off while Settings showed it on: a fresh install has none, and on one PC
// the session miner, the memory sync and the reflection never ran from 2026-11-29 to 12-01. Only the block's direct
// keys: a sub-block stays as the config has it — no muteWindow is no quiet hours, no memoryExtraction no facts.
export function brainConfig(block, cfg = getConfig()) {
  const defaults = {};
  for (const entry of SETTINGS) {
    const key = entry.path.slice(block.length + 1);
    if (!entry.path.startsWith(`${block}.`) || key.includes(".")) continue;
    const value = effective(cfg, entry);
    if (value !== null) defaults[key] = value;
  }
  return { ...defaults, ...cfg[block] };
}
