// assistant/sessionHost.js — Claude Code sessions Kepler drives itself, drawn in the VS Code extension's session tab
// (the Claude Code panel keeps them in its own window; this is to become the new Kepler). One Agent
// SDK query per session, its prompt a queue the composer feeds, so the next message can follow at any time. What the
// session says becomes items — a prompt, a text, a tool call with its result, a question for the owner, a turn's end —
// which the tab follows over SSE (/api/sessions/:key/stream): a snapshot first, then each change.
// In the server, not the extension: a VS Code reload leaves the sessions running. A Kepler restart ends their
// processes; the transcript stays in ~/.claude/projects, and what a session ran on stays in data/hosted-sessions.json
// (dormant(), wake()): the orbit shows it still and wakes it on a click. A session
// has one driver: two clients on one session interleave its transcript (the Claude Code docs), so a session open in
// the Claude Code panel is not resumed here (api/sessions.js asks the deck).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { randomUUID } from "node:crypto";
import { query as sdkQuery, listSessions, getSessionMessages as sdkSessionMessages, getSessionInfo as sdkSessionInfo, renameSession as sdkRenameSession, forkSession as sdkForkSession } from "@anthropic-ai/claude-agent-sdk";
import { agents, agent as agentDef, isAcp } from "./agents/index.js";
import { AcpAgent } from "./agents/acp.js";
import { startAcp, ACP_MODES, modelsOf } from "./sessionAcp.js";
import { refusalOf, noteRefusal } from "./claudeReserve.js";
import { claudeEnv, claudeAuthProblem } from "../core/llm.js";
import { chatProvider } from "../core/providers.js";
import { copilotLogin } from "./agents/quota.js";
import { assistantName, ownerFirstName } from "../core/identity.js";
import { ownerProfile } from "./introduction.js";
import { ide as ideHub, ideMcpServer, IDE_TOOLS, IDE_SERVER } from "./ide.js";
import { viewMcpServer, VIEW_TOOLS, VIEW_SERVER, SHOT_TOOL_NAME } from "./pageShot.js";
import { MEDIA_TOOL, mediaName, mediaType } from "./mediaTool.js";
import { SAY_TOOL, sayRule, sayServer } from "./sayTool.js";
import { othersOf } from "./keplers/index.js";
import { OTHERS_FREE } from "./keplers/sessionTools.js";
import { heardNote, heardNoteForAssistant, heardRule } from "./heardAnswer.js";
import { reviewOf } from "./roundReview.js";
import { EDIT_TOOLS, askDiff, changeDiff } from "./editDiff.js";
import { createBookmarks } from "./sessionBookmarks.js";
import { markHostedSession, insertAtlasHint } from "../core/db.js";
import { getConfig } from "../core/config.js";
import { primeSession, recordPrimer } from "./sessionPrimer.js";
import { createRounds, NO_ROUNDS, EDITS as ROUND_EDITS, COMMANDS as ROUND_COMMANDS, IN_SHELL, commandPaths } from "./sessionRounds.js";
import { samePath } from "./roundSnapshot.js";

// The prompt of a long-lived session: the SDK reads it as a stream that ends only when the session closes.
function inbox() {
  const queue = [];
  let wake = null, closed = false;
  return {
    push(m) { queue.push(m); wake?.(); },
    close() { closed = true; wake?.(); },
    async *[Symbol.asyncIterator]() {
      for (;;) {
        if (queue.length) { yield queue.shift(); continue; }
        if (closed) return;
        await new Promise((r) => { wake = () => { wake = null; r(); }; });
      }
    },
  };
}

const sse = (res, event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
const fail = (status, message) => Object.assign(new Error(message), { status });

// A tool result's text: a string, or the text blocks of a block list (an image says so).
const resultText = (content) => typeof content === "string" ? content
  : (content ?? []).map((b) => b.type === "text" ? b.text : `[${b.type}]`).join("\n");
// A message's texts: its content as a string, or its text blocks.
const textsOf = (content) => typeof content === "string" ? [content] : (content ?? []).filter((b) => b.type === "text").map((b) => b.text);

// What the list says under a session's title: how its last reply begins, as plain text on one line. null: nothing said.
export function saidLine(text) {
  const plain = String(text ?? "").replace(/```[\s\S]*?(?:```|$)/g, "\n\n").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/<[^>\n]{1,80}>/g, "");
  const first = plain.split(/\n\s*\n/).map((p) => p.replace(/^[ \t]*(?:(?:#{1,6}|[-*+>]|\d+\.)[ \t]+|-{3,}|\|)/gm, "").replace(/\*\*|__|`/g, "").replace(/\s+/g, " ").trim()).find((p) => /[\p{L}\p{N}]/u.test(p));
  return !first || /^No response requested\.?$/i.test(first) ? null : first.slice(0, 160);
}

// A sub-agent (the Agent tool) as its call's item shows it (a research ran 45 minutes and the chat
// said only "running"): what it does, never what it wrote — its tool calls by kind and a short label, the SDK's
// task_progress (tokens, tool uses, the forked one-line summary every ~30 s) and task_notification (its end).
const AGENT_TOOLS = new Set(["Agent", "Task"]);
const CALLS_KEPT = 40, STORY_KEPT = 24, TOUCHED_KEPT = 12;
const KINDS = { Read: "read", NotebookRead: "read", Grep: "search", Glob: "search", WebFetch: "web", WebSearch: "web", Bash: "bash", PowerShell: "bash", Edit: "edit", MultiEdit: "edit", Write: "edit", NotebookEdit: "edit" };
const callKind = (name) => KINDS[name] ?? "other";
const short = (t, n = 60) => { const s = String(t ?? "").split("\n")[0].trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };
function hostOf(url) { try { return new URL(url).host; } catch { return short(url, 40); } }
function callLabel(name, i = {}) {
  if (i.file_path || i.notebook_path) return path.basename(i.file_path ?? i.notebook_path);
  if (name === "WebFetch") return hostOf(i.url);
  if (name === "WebSearch") return short(i.query);
  if (i.pattern) return short(i.pattern);
  if (i.command) return short(i.description || i.command);
  return short(i.description || name.replace(/^mcp__[^_]+__/, ""));
}
// What it touched, one name each (a file, a site), newest first.
const touchedName = (call) => (call.kind === "read" || call.kind === "edit" ? call.label : call.kind === "web" && call.name === "WebFetch" ? call.label : null);
// A round's map (roundMap): the steps shown on its lanes (the latest), the files only read; a hand still at work but
// without a step for this long is quiet (the chat's sub-agent card says so after as long).
const STEPS_SHOWN = 400, READS_SHOWN = 150, QUIET_MS = 180_000;
// A shell command that reads files: one of these at the start of the command or of a part of it (after ; & | or ().
const SHELL_READS = /(?:^|[;&|(\n])\s*(?:cat|type|head|tail|less|more|grep|egrep|fgrep|rg|sed|awk|wc|jq|Get-Content|gc|Select-String|sls)\b/i;
// What usually changes with a round's files but was not touched (the atlas's partner rule, assistant/atlas/index.js
// partnersOfFiles), each with its place in the checkout: the round's own one for its repo, else where the atlas keeps
// that repo. None while the atlas is off. The atlas loads on the first ask (its edges are read once then).
async function atlasHints(files) {
  const atlas = await import("./atlas/index.js");
  if (!atlas.atlasOn()) return [];
  const roots = new Map(files.map((f) => [f.repo, f.root]));
  return atlas.partnersOfFiles(files).map((h) => {
    const dir = roots.get(h.repo) ?? h.dir;
    return dir ? { ...h, file: path.join(dir, h.path) } : null;
  }).filter(Boolean);
}
// The hints a round's map showed, kept as the chat's are (atlas_hints, context "round"): the atlas's run scores them
// against the commits that followed. `round`: "<session id>:<n>" — one per round, over restarts too (its taskId).
export async function recordRoundHint({ round, files, predicted }) {
  const atlas = await import("./atlas/index.js");
  const query = [...new Set(files.map((f) => atlas.unitOf(f.path, f.repo)).filter(Boolean))];
  if (query.length && predicted.length) insertAtlasHint({ context: "round", query, predicted, taskId: `round:${round}` });
}
// The file a call reads or changes, absolute: a Read's or an edit's, a search's path (a folder, or one file).
function callFile(cwd, name, i = {}) {
  const f = i.file_path ?? i.notebook_path ?? (KINDS[name] === "search" ? i.path : null);
  return typeof f === "string" && f ? path.resolve(cwd, f) : null;
}

export const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

// A tool call's input while Claude still writes it: the partial JSON so far, of which the fields a row names (the file,
// the command, the pattern) are read as far as they go — a string cut mid-way is shown as it stands.
const COMPOSING_EVERY_MS = 400;
const NAMED_FIELDS = /"(file_path|notebook_path|command|description|pattern|path|url|query|prompt)"\s*:\s*"((?:[^"\\]|\\.)*)/g;
export function partialInput(json) {
  const out = {};
  for (const [, key, raw] of String(json).matchAll(NAMED_FIELDS)) {
    if (key in out) continue;
    let v;
    try { v = JSON.parse(`"${raw.replace(/\\$/, "")}"`); } catch { v = raw; }
    out[key] = v;
  }
  return out;
}
const ORIGINALS_KEPT = 30;
// What the Messages API takes as an image, and how large; a thumbnail is a small data URL the tab drew itself.
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const THUMB = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/;
// Claude in Chrome (a session that goes through a web page, a colleague's questionnaire): a session
// started with chrome runs the CLI with --chrome, the owner's own Chrome its browser through the Claude extension — its
// tools the claude-in-chrome server's. A screenshot one of them returns shows in its step, as a page's picture of the
// session's own pageShot (assistant/pageShot.js) does: kept as a file (createShots) the chat asks for once it is in
// sight — each is a few hundred kB, which no snapshot has to carry.
const CHROME_TOOL = /^mcp__claude-in-chrome__/;
const SHOT_TOOL = new RegExp(`${CHROME_TOOL.source}|^${SHOT_TOOL_NAME}$`);
const SHOTS_DIR = path.resolve("data", "session-shots");
const SHOTS_KEEP_MS = 14 * 86_400_000;
const SHOT_EXT = { "image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp" };
// the owner's browser is logged in as them: what leaves it on their behalf waits for their word.
const chromeRule = () => {
  const owner = ownerFirstName();
  return `You work in ${owner}'s own Chrome, logged in as them. Never submit a form, send a message, post, `
    + `buy, or confirm anything irreversible in the browser until ${owner} has said so in this chat for that very step: `
    + "draft first, show what you would enter, then fill it in; submit only on their explicit go.";
};
// The owner reads the session in Kepler's pane, which shows pictures: a page's before and after side by side, a mermaid
// block as its diagram, and plays sound and video (vscode-extension/media/session.js).
const picturesRule = () => {
  const owner = ownerFirstName();
  return `## Pictures for ${owner}\n${owner} reads your work in a pane that shows pictures — use them where a picture says it faster than text:\n`
    + "- When you change how a web page looks, show it with pageShot: one picture of the page before the change and one after, same URL "
    + "and options, with the app running your change (start or restart it yourself). The pane puts the two side by side. Look at the "
    + "picture yourself before you call the change done.\n"
    + "- When a flow, an architecture or how parts connect is easier seen than read, draw it as a ```mermaid block (flowchart, "
    + "sequenceDiagram, stateDiagram, erDiagram): the pane renders it. Keep it small — the parts that matter, with their real names.\n"
    + `- What ${owner} is to hear or watch — a voice, a recording, a screen capture — goes into the chat with showMedia, never as a path or a page to open.`;
};
// What a session's system prompt gets on top of Claude Code's own: the owner's profile (getting to know them,
// assistant/introduction.js) when there is one, how to show them pictures, and the Chrome rule for a session in their
// browser.
function promptAppend(s) {
  const profile = ownerProfile()?.text;
  const parts = [
    profile ? `## Who you work for\n${ownerFirstName()}'s own profile, from getting to know them. Follow it in how you talk, plan, ask and report; what they ask for in the moment comes first.\n${profile}` : null,
    picturesRule(),
    sayRule(ownerFirstName()),
    heardRule(ownerFirstName()),
    s.chrome ? chromeRule() : null,
  ].filter(Boolean);
  return parts.join("\n\n");
}
// A review reads at most this many files' contents to tell the mechanical changes (roundReview).
const REVIEW_DIFFS = 40;
const MAX_SHOT_CHARS = 3_000_000;
const shotOf = (content) => {
  const b = Array.isArray(content) ? content.findLast((x) => x.type === "image" && x.source?.type === "base64") : null;
  if (!b || !IMAGE_TYPES.has(b.source.media_type) || !(b.source.data?.length <= MAX_SHOT_CHARS)) return null;
  return b.source;
};
// The screenshots of the sessions' steps: <dir>/<session>/<step>.png, and what a step gave to play: <step>-1.mp3, …
// A session read back writes the ones it misses again (its transcript has them; a sound or video while its file is still
// there); a session's folder no step came to for two weeks goes.
export function createShots(dir = SHOTS_DIR, now = Date.now) {
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    const d = path.join(dir, f);
    if (now() - fs.statSync(d).mtimeMs > SHOTS_KEEP_MS) fs.rmSync(d, { recursive: true, force: true });
  }
  return {
    keep(sessionId, id, { media_type, data }) {
      const file = path.join(dir, path.basename(sessionId), `${path.basename(id)}${SHOT_EXT[media_type]}`);
      if (!fs.existsSync(file)) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, Buffer.from(data, "base64"));
      }
      return file;
    },
    // Whole or not at all: a copy cut off (Kepler ended) never takes the file's place.
    async keepMedia(sessionId, id, n, from) {
      const file = path.join(dir, path.basename(sessionId), `${path.basename(id)}-${n}${path.extname(from).toLowerCase()}`);
      if (!fs.existsSync(file)) {
        await fs.promises.mkdir(path.dirname(file), { recursive: true });
        await fs.promises.copyFile(from, `${file}.part`);
        await fs.promises.rename(`${file}.part`, file);
      }
      return file;
    },
    // One of those by its session and name, for the player's request; null: none such.
    media(sessionId, name) {
      const file = path.join(dir, path.basename(sessionId), path.basename(name));
      return mediaType(file) && fs.existsSync(file) ? { file, type: mediaType(file) } : null;
    },
  };
}
// The model and effort a session runs on when the tab picks none: their user settings', as the CLI reads them.
function userSettings() {
  try { return JSON.parse(fs.readFileSync(path.join(os.homedir(), ".claude", "settings.json"), "utf8")); }
  catch { return {}; }
}

// A prompt the owner typed, not what the CLI or the panel put in their turn (a command's output, a reminder, their selection).
const typed = (text) => !!text?.trim() && !text.trimStart().startsWith("<");
// A slash command as the transcript keeps it, its tags in either order — a built-in's <command-name>/compact</command-name>
// first, a skill's or custom command's <command-message>focus</command-message> (then its name, its args; the owner's
// transcripts): read back, the line they typed (a resumed session would show none of their commands,
// then none of their skills). null: no command.
const COMMAND_NAME = /<command-name>(\/[^<]+)<\/command-name>/, COMMAND_ARGS = /<command-args>([\s\S]*?)<\/command-args>/;
function commandOf(text) {
  const t = text.trimStart();
  if (!t.startsWith("<command-")) return null;
  const name = COMMAND_NAME.exec(t), args = COMMAND_ARGS.exec(t);
  return name && args ? `${name[1]} ${args[1]}`.trim() : null;
}
const commandLine = (text) => commandOf(text) ?? text;
// A session's slash commands as the composer lists them. "__remote-workflow" and its kind are the CLI's own plumbing,
// in supportedCommands() but nothing to type.
const commandsOf = (list) => list.filter((c) => !c.name.startsWith("_")).map((c) => ({ name: c.name, description: c.description ?? "", argumentHint: c.argumentHint ?? "", aliases: c.aliases ?? [] }));

// What their editor shows as a message goes (the extension's IDE context — the owner: as the Claude Code panel's
// attachSelection / attachOpenFile): a selection — its file, its lines, its text — or the file open. In the panel's own
// words (its transcripts), so Claude reads it as it does there, and a block of its own before the rest: read
// back (loadHistory) it is no prompt of their, as the panel's are not. A slash command takes it too — the CLI expands
// "/name args" from the last text block (measured: /context ran with an <ide_opened_file> block before it). null: the
// file is gone since they looked (deleted, renamed) — the message goes without it (send();: a 400 lost the
// message the composer had already cleared).
function ideBlock(ide) {
  if (typeof ide?.path !== "string" || !path.isAbsolute(ide.path)) throw fail(400, `not a file's path: ${ide?.path}`);
  const sel = ide.selection;
  if (sel && (!Number.isInteger(sel.startLine) || !Number.isInteger(sel.endLine) || sel.startLine < 1 || sel.endLine < sel.startLine || typeof sel.text !== "string")) throw fail(400, "a selection needs its lines and its text");
  if (!fs.existsSync(ide.path)) return null;
  if (!sel) return `<ide_opened_file>The user opened the file ${ide.path} in the IDE. This may or may not be related to the current task.</ide_opened_file>`;
  return `<ide_selection>The user selected the lines ${sel.startLine} to ${sel.endLine} from ${ide.path}:\n${sel.text}\n\nThis may or may not be related to the current task.</ide_selection>`;
}
// The summary a compacted session goes on from, without the CLI's frame around it ("This session is being continued…",
// its system reminders): what follows "Summary:".
function summaryOf(text) {
  const t = String(text ?? "").replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "");
  const at = t.search(/^Summary:\s*$/m);
  return (at >= 0 ? t.slice(at).replace(/^Summary:\s*/, "") : t).trim().slice(0, 30000);
}

// Kepler's sessions over a restart of Kepler (the orbit lost the session they had started there): what
// each needs to be woken again, until End forgets it or it rests 30 days. Not under node --test (the live file): a test
// hands in its own store.
const KEPT_FILE = path.resolve("data", "hosted-sessions.json");
const KEEP_MS = 30 * 86_400_000; // as long as Claude Code keeps a transcript; the untouched wait in the archive (orbitArchive.js)
// The owner's assistant session (assistant/ownerSession.js) is a hosted session like the others, with what it adds at
// every start and wake: Kepler's own tools as an MCP server and its persona appended to the prompt. It is kept for good.
let ownerExtras = () => ({});
export function setOwnerExtras(fn) { ownerExtras = fn; }
function fileStore(file) {
  if (process.env.NODE_TEST_CONTEXT) return { load: () => [], save() {} };
  return {
    load() {
      try { return JSON.parse(fs.readFileSync(file, "utf8")); }
      catch (e) { if (e.code !== "ENOENT") console.warn(`[sessions] ${file} unreadable, keeping none: ${e.message}`); return []; }
    },
    save: (list) => fs.writeFileSync(file, JSON.stringify(list, null, 1)),
  };
}

// How long an ACP agent's look at its sessions may take (recentAcp): Copilot's took ~3 s.
const ACP_LOOK_MS = 6000;

// Whether a provider can take a session on this machine: Claude with its key or cloud provider; Copilot signed in
// (its config names the account). Another ACP agent from cfg.agents cannot be checked without starting it: offered.
function providerReady(key) {
  if (key === "claude") return !claudeAuthProblem();
  if (key === "copilot") { try { copilotLogin(); return true; } catch { return false; } }
  return true;
}

// Who a session runs on: Claude Code through the Agent SDK, or an ACP agent (assistant/agents/index.js: GitHub Copilot) —
// the ones ready here, so a Copilot-only install offers no Claude session.
export function providers() {
  return Object.values(agents()).filter((a) => (a.key === "claude" || isAcp(a)) && providerReady(a.key)).map((a) => ({ key: a.key, label: a.key === "claude" ? "Claude Code" : a.label }));
}

// A new session's provider when none is named: the chat's (llm.chatProvider), else the first one ready.
export function defaultProvider() {
  const chat = chatProvider();
  if (providerReady(chat)) return chat;
  const first = providers()[0]?.key;
  if (!first) throw new Error("no provider can take a session here: set up Claude or sign in to GitHub Copilot (Settings › Setup)");
  return first;
}
export const isProviderReady = (key) => !!key && providers().some((p) => p.key === key);
// query, getSessionMessages, getSessionInfo, Agent: the SDK's and the ACP client (a test hands in fakes); store: where
// the sessions are kept over a restart ({ load, save }); ide: the VS Code windows (assistant/ide.js — diffs, diagnostics);
// shots: their steps' screenshots (createShots); compaction(sessionId, uuid): a compaction's numbers in its transcript (compactionOf); commandOutputs(sessionId,
// uuids): the local commands' outputs in it (commandOutputsOf); bookmarks: what the owner pinned (assistant/sessionBookmarks.js);
// primer: Kepler's notes on a new session's first task and their record (assistant/sessionPrimer.js); rounds: what each
// round changed (assistant/sessionRounds.js — inert under node --test, unless a test gives its own: else a snapshot of this
// repo's working tree for every test's prompt); hints(files): what usually changes with a round's files (atlasHints — none
// under node --test); recordHint({ round, files, predicted }): the hints an ended round's map showed, kept for the atlas's
// scoring (recordRoundHint — none under node --test); parkAfterMs, now, parkEveryMs: when an idle session is parked (park).
export function createSessionHost({ query = sdkQuery, getSessionMessages = sdkSessionMessages, getSessionInfo = sdkSessionInfo, renameSession = sdkRenameSession, forkSession = sdkForkSession, Agent = AcpAgent, store = fileStore(KEPT_FILE), ide = ideHub, compaction = compactionOf, commandOutputs = commandOutputsOf, lastReply = process.env.NODE_TEST_CONTEXT ? async () => null : lastReplyOf, bookmarks = createBookmarks(), shots = createShots(process.env.NODE_TEST_CONTEXT ? path.join(os.tmpdir(), "kepler-test-shots") : SHOTS_DIR), primer = { prime: primeSession, record: recordPrimer }, rounds = process.env.NODE_TEST_CONTEXT ? NO_ROUNDS : createRounds({ fallback: attributedRepo }),
  hints = process.env.NODE_TEST_CONTEXT ? async () => [] : atlasHints, recordHint = process.env.NODE_TEST_CONTEXT ? async () => {} : recordRoundHint,
  parkAfterMs = () => Math.max(0, Number(getConfig().sessions?.parkAfterMinutes ?? 30)) * 60_000, now = Date.now, parkEveryMs = 60_000, liveEveryMs = 2000 } = {}) {
  const sessions = new Map(); // key → session
  // The rounds whose map's hints were recorded ("<session id>:<n>"): the viewer reads a round's map again and again.
  const hinted = new Set();
  // The models each provider offers, as the last session on it listed them (the picker of a session on the other one).
  const modelCache = new Map();
  // sessionId → what it ran on, kept with every change of its meta; End forgets it.
  const kept = new Map(store.load().filter((k) => k.owner || Date.now() - Date.parse(k.lastAt) < KEEP_MS).map((k) => [k.sessionId, k]));
  // Each Claude session hosted here is the owner's for the session miner, the ones kept from before too.
  for (const k of kept.values()) if (k.provider === "claude") markHostedSession(k.sessionId);
  // A Claude session's name and folder are the ones Claude Code keeps (a takeover once kept its first prompt as the
  // name, and the folder the session had cd'd to): looked up in every project (start).
  for (const k of kept.values()) {
    if (k.provider !== "claude") continue;
    getSessionInfo(k.sessionId).then((i) => {
      const title = k.owner ? assistantName() : i?.customTitle || k.title, cwd = i?.cwd && fs.existsSync(i.cwd) ? i.cwd : k.cwd;
      if (title !== k.title || cwd !== k.cwd) { Object.assign(k, { title, cwd }); store.save([...kept.values()]); }
    }, (e) => console.warn(`[sessions] the name of ${k.sessionId} was not read: ${e.message}`));
  }
  // What each said last, for those kept without it: one transcript after the other, from its end.
  (async () => {
    await null; // the host is made while this module still loads: the transcripts' index further down is not there yet
    let read = 0;
    for (const k of [...kept.values()]) {
      if (k.provider !== "claude" || k.said) continue;
      try { const said = await lastReply(k.sessionId); if (said) { k.said = said; read++; } }
      catch (e) { console.warn(`[sessions] the last reply of ${k.sessionId} was not read: ${e.message}`); }
    }
    if (read) store.save([...kept.values()]);
  })();
  const saidLast = (s) => { for (let i = s.items.length - 1; i >= 0; i--) { const t = s.items[i].kind === "text" && saidLine(s.items[i].text); if (t) return t; } return null; };
  function remember(s) {
    if (!s.sessionId || s.closed) return;
    if (s.provider === "claude") markHostedSession(s.sessionId);
    const k = {
      sessionId: s.sessionId, provider: s.provider, cwd: s.cwd, repo: sessionRepo(s.sessionId), title: s.title, model: s.modelChoice, effort: s.effort,
      permissionMode: s.permissionMode, ...(s.chrome && { chrome: true }), ...(s.voice && { voice: s.voice, voiceAt: s.voiceAt }), ...(s.speaker && { speaker: s.speaker }), ...(s.away && { away: true }), ...(s.owner && { owner: true }), startedAt: s.startedAt, lastAt: s.lastAt ?? s.startedAt,
    };
    const said = saidLast(s) ?? kept.get(s.sessionId)?.said;
    if (said) k.said = said;
    if (JSON.stringify(kept.get(s.sessionId)) === JSON.stringify(k)) return;
    kept.set(s.sessionId, k);
    store.save([...kept.values()]);
  }

  // rev: the session's rev as the meta goes out — after every item written before it, so a client whose
  // last item is older lost one on the way (a phone's down batch) and asks again from what it has.
  const meta = (s) => ({
    key: s.key, rev: s.rev, provider: s.provider, providers: providers(), sessionId: s.sessionId, cwd: s.cwd, repo: sessionRepo(s.sessionId), title: s.title, model: s.model,
    modelChoice: s.modelChoice, models: s.models, permissionMode: s.permissionMode, modeChoices: s.driver ? ACP_MODES : null,
    effort: s.effort, chrome: !!s.chrome, voice: s.voice, voiceAt: s.voiceAt, speaker: s.speaker, owner: !!s.owner, status: s.status, costUsd: s.costUsd, requests: s.requests ?? null, startedAt: s.startedAt, error: s.error,
    context: s.context ?? null, since: s.since ?? null, retry: s.retry ?? null,
  });
  // How full the context window is (the owner; the official extension's context indicator — they want the
  // tokens in sight): asked of the CLI at its init (a resumed session's transcript) and after every turn (a compaction
  // ends one), from the last response's usage and local estimates — "summary" makes no token-count calls. The window is
  // the one auto-compaction works to. An ACP session has no such ask.
  function readContext(s) {
    if (!s.q?.getContextUsage) return;
    s.q.getContextUsage({ detail: "summary" }).then((u) => {
      s.context = { percent: u.percentage, tokens: u.totalTokens, max: u.rawMaxTokens }; // the control answer is camelCase
      emit(s, "meta", meta(s));
    }, (e) => console.warn(`[sessions] the context usage of ${s.key} was not read: ${e.message}`));
  }
  // Whoever follows all sessions (the orbit) hears of every change; a tab only of its own session's.
  const watchers = new Set();
  const emit = (s, event, data) => {
    if (event === "meta") remember(s);
    // What a streaming text or thinking said so far (both drivers stream through here): a tab that attaches meanwhile
    // gets it in its snapshot, the deltas after it append. Gone once the item is upserted whole.
    if (event === "delta") s.live.set(data.id, (s.live.get(data.id) ?? "") + data.text);
    for (const res of s.clients) sse(res, event, data);
    for (const fn of watchers) fn(s.key, event, data);
  };
  const get = (key) => { const s = sessions.get(key); if (!s) throw fail(404, `no session ${key}`); return s; };

  // Working while a turn runs, waiting while a question is open; ended once the process is gone.
  function refresh(s) {
    const status = s.ended ? "ended" : s.asks.size ? "waiting" : s.busy ? "working" : "idle";
    if (status !== s.status) { s.status = status; s.since = new Date().toISOString(); emit(s, "meta", meta(s)); }
  }
  // Every item carries the wall-clock time it came (the panel's message timestamps) — as it arrives,
  // or the transcript entry's when a resumed session reads its history back (loadHistory); one updated keeps its first
  // (a tool's result its call's, an answered question its asking's).
  // And its rev (the phone's chat that comes back asks only for what it lacks — attach's since): the
  // session's count of changes as it last changed, so a new item and one changed later (a tool that finished, a
  // question answered, a sub-agent's progress) are both "after" what a client had. Items never go (a compaction adds a
  // divider), so a rev and the key it belongs to say exactly what a client has.
  function upsert(s, item) {
    const i = s.index.get(item.id);
    const live = i === undefined && item.at == null; // not one read back from its transcript
    item.rev = ++s.rev;
    item.at ??= i === undefined ? new Date().toISOString() : s.items[i].at;
    // A round without a prompt of the owner's (one the session started on its own) begins at its first item: its id is
    // the one the transcript gives it too, so the round finds its items after a resume.
    if (i === undefined && s.round && s.round.promptId == null && item.kind !== "note") s.round.promptId = item.id;
    // hush: what of it no page speaks — "text": its words, they go to another Kepler's session; "all": the owner hears it elsewhere.
    // Said here, on each item: a page that came back in between does not know who asked.
    const hush = i === undefined ? ["text", "ask", "result"].includes(item.kind) && s.hush : s.items[i].hush;
    if (hush) item.hush = hush;
    if (live && s.voice && item.kind === "text" && (item.said || item.heard) && hush !== "all" && (!hush || item.said)) s.unsaid.add(item.id);
    if (i === undefined) { s.index.set(item.id, s.items.length); s.items.push(item); }
    else s.items[i] = item;
    if (!item.streaming) s.live.delete(item.id);
    s.lastAt = new Date().toISOString();
    emit(s, "item", item);
  }
  const itemOf = (s, id) => { const i = s.index.get(id); return i === undefined ? null : s.items[i]; };
  const note = (s, text) => upsert(s, { id: randomUUID(), kind: "note", text });
  // A step's screenshot (SHOT_TOOL) as a file; one that cannot be written costs the step its picture, not the session.
  function shotFile(s, id, content) {
    const shot = shotOf(content);
    if (!shot) return null;
    try { return shots.keep(s.sessionId ?? s.key, id, shot); } catch (e) { console.warn(`[sessions] the screenshot of ${id} was not kept: ${e.message}`); return null; }
  }

  // What a step gave to play (showMedia): its files kept, then the step shows their players. One that is gone (a session
  // read back after its copy went, and the file with it) says so.
  async function keepMedia(s, id, files) {
    const media = await Promise.all(files.map(async (f, i) => {
      const what = { name: mediaName(f), kind: mediaType(f.path)?.split("/")[0] };
      try { return { ...what, file: await shots.keepMedia(s.sessionId ?? s.key, id, i + 1, f.path) }; }
      catch (e) { console.warn(`[sessions] ${f.path} was not kept: ${e.message}`); return { ...what, file: null }; }
    }));
    upsert(s, { ...itemOf(s, id), media });
  }

  // A question for the owner waits as an item until they answer it (answer()) or it is dropped: respond(their answer) and
  // cancel(why) say it in the session's own terms — the SDK's permission result, or an ACP option.
  // An edit asked for (Edit, MultiEdit, Write; the owner) shows in VS Code's diff editor as well, whose Accept
  // and Reject answer it as the chat's buttons do; answered either way, or dropped, the diff closes. Whether one is
  // open is the ask's (diff), not the asking's: one the chat's Open diff opened later (showDiff — no window was there
  // as it was asked) closes too, else its Accept and Reject stayed with "no longer open".
  function openAsk(s, item, { respond, cancel }) {
    const a = { diff: EDIT_TOOLS.has(item.tool) && showAskDiff(s, item) };
    const done = () => { if (a.diff) ide.closeDiff(item.id); };
    s.asks.set(item.id, Object.assign(a, { respond: (x) => { done(); respond(x); }, cancel: (why) => { done(); cancel(why); upsert(s, { ...item, state: "dropped" }); } }));
    upsert(s, item);
    refresh(s);
  }
  // Whether a VS Code window shows it. A file that cannot be read (locked, a folder) costs the diff, never the question.
  function showAskDiff(s, item) {
    try { return ide.showDiff(askDiff({ id: item.id, key: s.key, tool: item.tool, input: item.input, cwd: s.cwd })); }
    catch (e) { note(s, `The diff of ${path.basename(String(item.input?.file_path ?? ""))} did not open: ${e.message}`); return false; }
  }

  // A tool asks before it runs (only when the owner's rules and the mode would prompt), or Claude asks them (AskUserQuestion).
  function ask(s, toolName, input, opts) {
    return new Promise((resolve) => {
      const id = opts.requestId ?? randomUUID();
      openAsk(s, {
        id, kind: "ask", tool: toolName, input, toolUseId: opts.toolUseID, title: opts.title ?? null,
        description: opts.description ?? opts.decisionReason ?? null, canAlways: !!opts.suggestions?.length && !opts.suppressAlwaysAllowRule,
        defaultToNo: !!opts.defaultToNo, state: "open",
      }, {
        // Always: the rule the CLI suggested, so it asks no more this session; a deny carries their words; a plan they edited
        // goes on as the plan.
        respond: ({ allow, always, message, answers, plan }) => resolve(answers ? { behavior: "allow", updatedInput: { ...input, answers } }
          : allow ? { behavior: "allow", updatedInput: plan != null ? { ...input, plan } : input, updatedPermissions: always ? opts.suggestions : undefined }
          : { behavior: "deny", message: message?.trim() || "The user declined this." }),
        cancel: (why) => resolve({ behavior: "deny", message: why ?? "Interrupted." }),
      });
      opts.signal?.addEventListener("abort", () => {
        const a = s.asks.get(id);
        if (!a) return;
        s.asks.delete(id);
        a.cancel("Interrupted.");
        refresh(s);
      }, { once: true });
    });
  }

  // ── sub-agents: their progress on their Agent call's item (item.agent), redrawn whole with each change ──
  function agentOf(s, toolUseId) {
    const tool = toolUseId ? itemOf(s, toolUseId) : null;
    if (!tool || tool.kind !== "tool" || !AGENT_TOOLS.has(tool.name)) return null;
    tool.agent ??= {
      type: tool.input?.subagent_type ?? null, background: !!tool.input?.run_in_background, state: "running", taskId: null,
      startedAt: new Date().toISOString(), endedAt: null, calls: [], count: 0, kinds: {}, touched: [], beats: [],
      tokens: 0, toolUses: 0, durationMs: 0, lastTool: null, summary: null, story: [], result: null,
    };
    return tool;
  }
  const showAgent = (s, tool) => upsert(s, { ...tool });
  function endAgent(a, state, result) {
    if (a.state !== "running") return;
    a.state = state;
    a.endedAt = new Date().toISOString();
    if (result) a.result = String(result).slice(0, 2000);
    for (const c of a.calls) if (c.state === "running") c.state = "stopped";
  }
  // A sub-agent's own turn (its messages carry its Agent call's id): each tool call it makes, each result it gets.
  function onAgentMessage(s, m) {
    const tool = agentOf(s, m.parent_tool_use_id);
    if (!tool) return; // an agent's agent, or one from before this item: nothing to draw it on
    const a = tool.agent, now = Date.now();
    let changed = false;
    for (const b of Array.isArray(m.message?.content) ? m.message.content : []) {
      if (m.type === "assistant" && b.type === "tool_use") {
        // Its file whole (the round's map: what it read and changed, by path, not only by name).
        const file = callFile(s.cwd, b.name, b.input);
        const call = { id: b.id, name: b.name, kind: callKind(b.name), label: callLabel(b.name, b.input), state: "running", at: new Date(now).toISOString(), ...(file && { file }) };
        a.calls.push(call);
        if (a.calls.length > CALLS_KEPT) a.calls.shift();
        a.count++;
        a.kinds[call.kind] = (a.kinds[call.kind] ?? 0) + 1;
        const minute = Math.max(0, Math.floor((now - Date.parse(a.startedAt)) / 60_000));
        a.beats[minute] = (a.beats[minute] ?? 0) + 1;
        const name = touchedName(call);
        if (name) a.touched = [name, ...a.touched.filter((x) => x !== name)].slice(0, TOUCHED_KEPT);
        changed = true;
      } else if (m.type === "user" && b.type === "tool_result") {
        const call = a.calls.find((c) => c.id === b.tool_use_id);
        if (call) { call.state = b.is_error ? "error" : "done"; changed = true; }
      }
    }
    if (changed) showAgent(s, tool);
  }
  // The SDK's word on a task: started (its type), progress (its usage, its summary), its end. A task of another tool
  // (a Bash command) rides on its own call's item (onToolTask).
  function onTask(s, m) {
    if (m.subtype === "task_started" && m.tool_use_id) s.tasks.set(m.task_id, m.tool_use_id);
    // A task's end may wake the model (selfStart): what it said names that turn's round.
    if (m.subtype === "task_notification") s.notice = { text: m.summary ?? null, at: Date.now() };
    const toolUseId = m.tool_use_id ?? s.tasks.get(m.task_id);
    const tool = agentOf(s, toolUseId);
    if (!tool) { onToolTask(s, toolUseId, m); return; }
    const a = tool.agent;
    if (m.usage) Object.assign(a, { tokens: m.usage.total_tokens ?? a.tokens, toolUses: m.usage.tool_uses ?? a.toolUses, durationMs: m.usage.duration_ms ?? a.durationMs });
    if (m.subtype === "task_started") {
      a.type = m.subagent_type ?? a.type;
      a.taskId = m.task_id;
      if (m.is_backgrounded) a.background = true;
    } else if (m.subtype === "task_progress") {
      a.lastTool = m.last_tool_name ?? a.lastTool;
      const said = short(m.summary, 200);
      if (said && said !== a.summary) {
        a.summary = said;
        a.story.push({ at: new Date().toISOString(), text: said });
        if (a.story.length > STORY_KEPT) a.story.shift();
      }
    } else if (m.subtype === "task_updated") {
      if (m.patch?.is_backgrounded) a.background = true;
      const st = m.patch?.status;
      if (st === "completed" || st === "failed" || st === "killed") endAgent(a, st === "completed" ? "done" : st === "failed" ? "failed" : "stopped", m.patch.error);
    } else if (m.subtype === "task_notification") {
      endAgent(a, m.status === "completed" ? "done" : m.status === "failed" ? "failed" : "stopped", m.summary);
    } else return;
    showAgent(s, tool);
    if (m.subtype === "task_started") makeWay(s);
  }
  // A Bash command the CLI runs as a task (local_bash) on its call's item (item.task): in the foreground it becomes one
  // only after a while (14 s into a 40 s wait, measured), then it can go to the background (background()); in
  // the background its call answered at once and the task's own end comes later — the item shows it running till then.
  // A sub-agent's own commands carry its calls' ids, no items of the chat: left out.
  const TASK_END = { completed: "done", failed: "failed", killed: "stopped", stopped: "stopped" };
  function onToolTask(s, toolUseId, m) {
    const tool = toolUseId ? itemOf(s, toolUseId) : null;
    if (!tool || tool.kind !== "tool") return;
    const t = tool.task ??= { id: m.task_id, background: !!tool.input?.run_in_background, state: "running", startedAt: new Date().toISOString(), endedAt: null, summary: null, outputFile: null };
    const end = (state, summary, outputFile) => {
      if (t.state !== "running") return;
      Object.assign(t, { state, endedAt: new Date().toISOString(), summary: summary ? String(summary).slice(0, 2000) : t.summary, outputFile: outputFile || t.outputFile });
      delete t.live; // its end has its result or its output file
    };
    if (m.subtype === "task_started") { if (m.is_backgrounded) t.background = true; watchOutput(s); }
    else if (m.subtype === "task_updated") {
      if (m.patch?.is_backgrounded) t.background = true;
      if (TASK_END[m.patch?.status]) end(TASK_END[m.patch.status], m.patch.error);
    // Its end whatever it says: a status this host does not know (the SDK names completed, failed, stopped) ends it as
    // stopped, as a sub-agent's does (onTask) — not "background · undefined".
    } else if (m.subtype === "task_notification") end(TASK_END[m.status] ?? "stopped", m.summary, m.output_file);
    else return;
    upsert(s, { ...tool });
    if (m.subtype === "task_started") makeWay(s);
  }
  // A running command's output as it comes (the official extension's live output, VSCode 2.1.323): a long build
  // otherwise showed nothing until it ended. Asked of the CLI (getTaskOutput: { output, total_bytes, truncated }) every
  // liveEveryMs (2 s) while a command task runs and a tab follows the session, its last LIVE_TAIL characters on the item
  // (task.live), sent only when they changed; dropped at the task's end. One ask at a time per session.
  const LIVE_TAIL = 4000;
  function watchOutput(s) {
    if (s.outputTimer || !s.q?.getTaskOutput) return;
    s.outputTimer = setInterval(() => readOutputs(s), liveEveryMs);
    s.outputTimer.unref?.();
  }
  async function readOutputs(s) {
    const running = s.items.filter((i) => i.kind === "tool" && i.task?.state === "running" && i.task.id && !i.task.noLive);
    if (!running.length || s.ended) { clearInterval(s.outputTimer); s.outputTimer = null; return; }
    if (!s.clients.size || s.readingOutput) return;
    s.readingOutput = true;
    try {
      for (const tool of running) {
        const t = tool.task;
        let r;
        try { r = await s.q.getTaskOutput(t.id); } catch (e) {
          t.noLive = true; // gone, or a task the CLI keeps no output of: not asked again
          console.warn(`[sessions] no live output of ${t.id} in ${s.key}: ${String(e.message ?? e).slice(0, 200)}`);
          continue;
        }
        const tail = String(r?.output ?? "").slice(-LIVE_TAIL);
        if (t.state !== "running" || tail === (t.live?.tail ?? "")) continue;
        t.live = { tail, bytes: r?.total_bytes ?? tail.length, at: new Date().toISOString() };
        upsert(s, { ...tool });
      }
    } finally { s.readingOutput = false; }
  }

  // What runs in the foreground as a task — what background() can move: a sub-agent the CLI registered, a command once
  // it is a task.
  const foreground = (i) => (i.agent ? i.agent.state === "running" && !i.agent.background && !!i.agent.taskId : i.task?.state === "running" && !i.task.background);

  // A message sent while the session works is heard at once: Claude Code takes it in between two steps, so what the turn
  // waits on goes to the background and runs on there — now, or as soon as the CLI has made it a task (task_started, a
  // few seconds into a command). Measured on CLI 2.1.355: the next request, message included, 0.2 s later. Its own "send
  // now" (Query.sendQueuedNow) ended the running command instead. Text Claude is writing is not cut off: the message
  // follows it.
  function makeWay(s) {
    if (!s.queued.size || s.ended) return;
    for (const i of s.items) {
      if (!foreground(i)) continue;
      s.q.backgroundTasks(i.id).catch((e) => note(s, `Your message waits for the running step: ${String(e.message ?? e).slice(0, 200)}`));
    }
  }
  // The CLI names the messages each request (and each turn's result) answers: those wait no more. One a turn starts on —
  // sent into the last words of the turn before — begins a round of its own.
  function taken(s, m) {
    if (!s.queued.size || m.parent_tool_use_id || !m.user_message_uuids) return;
    const now = m.user_message_uuids.filter((id) => s.queued.delete(id)).map((id) => itemOf(s, id));
    for (const item of now) {
      // What stands there now belongs to what was asked before it (itemsAfter). One only the turn's result names was
      // taken in unseen: all since it was sent may be its answer.
      if (m.type !== "result") s.takenAt.set(item.id, s.items.at(-1).id);
      upsert(s, { ...item, queued: false });
    }
    if (!now.length || s.busy || m.type === "result") return;
    s.notice = null;
    beginRound(s, { promptId: now[0].id, prompt: now[0].text });
    s.busy = true;
    refresh(s);
    emit(s, "meta", meta(s));
  }

  // ── compaction (the owner; /compact, or the CLI's own as the context fills): a quiet divider in the chat. The
  // SDK says "compacting" (status), then the boundary with its numbers (compact_boundary: trigger, tokens before and
  // after, measured live), then the summary the CLI goes on from as a synthetic user message — kept on the
  // divider, folded. Idle compaction (CLI 2.1.299/2.1.314) never comes to these sessions, and nothing in the query
  // options turns it on: its setting (idleCompaction) defaults to true, but the CLI arms it only for an attended
  // entrypoint — interactive, claude-vscode, the desktop app, remote; sdk-ts is none of them (read in the 2.1.317
  // binary) — so the CLI's auto-compaction at the window's edge is what an SDK session gets.
  function onCompaction(s, m) {
    if (m.subtype === "status") {
      if (m.status === "compacting") {
        s.compaction = { id: `compact:${m.uuid ?? randomUUID()}`, boundary: false };
        upsert(s, { id: s.compaction.id, kind: "compaction", state: "running", at: new Date().toISOString() });
      } else if (m.compact_result === "failed" && s.compaction) {
        upsert(s, { ...itemOf(s, s.compaction.id), state: "failed", error: m.compact_error ?? null });
        s.compaction = null;
      }
      return;
    }
    const md = m.compact_metadata ?? {}, id = s.compaction?.id ?? m.uuid ?? randomUUID();
    upsert(s, {
      id, kind: "compaction", state: "done", trigger: md.trigger ?? null, preTokens: md.pre_tokens ?? null, postTokens: md.post_tokens ?? null,
      durationMs: md.duration_ms ?? null, summary: null, at: itemOf(s, id)?.at ?? new Date().toISOString(),
    });
    s.compaction = { id, boundary: true }; // its summary comes next
  }

  // What Claude says to the owner before a tool call often comes as a second thinking block of the reply, never with a
  // text block beside it (568 of 568 such replies, 2026-12): that one is text.
  function kindOf(s, message, b) {
    if (b.type !== "thinking") return b.type;
    if (s.thoughtIn === message) return "text";
    s.thoughtIn = message;
    return "thinking";
  }

  // Text of a turn whose message said it is heard (send): written to be spoken as it stands. Not a thinking block taken
  // for text (kindOf): that is a summary, in whatever language.
  const heardOf = (s, b) => (s.heard && b.type === "text" ? { heard: true } : {});

  // What Claude said through its say tool (assistant/sayTool.js): text like any other, but no place to fork or pin at.
  const saidItem = (id, text, streaming) => ({ id, kind: "text", text: String(text ?? ""), said: true, ...(streaming && { streaming }) });

  // The SDK's messages become items. Text and thinking stream in (content_block deltas, keyed by the API message and
  // the block's index); a tool call is keyed by its tool_use id, so its result (in the next user message) finds it.
  // A text read back is keyed the same way, so it has the id it had live (a pin finds it after a resume):
  // the CLI writes an API message as one entry per block, in order — every entry of 1,555 read held one block and its
  // message id —, so the n-th entry of a message is its block n.
  function onMessage(s, m) {
    if (m.parent_tool_use_id) { if (m.type === "assistant" || m.type === "user") onAgentMessage(s, m); return; } // a sub-agent's own turn: drawn on its Agent call
    if (m.type === "system" && /^task_/.test(m.subtype ?? "")) { onTask(s, m); return; }
    if (m.type === "system" && (m.subtype === "compact_boundary" || (m.subtype === "status" && (m.status === "compacting" || m.compact_result)))) { onCompaction(s, m); return; }
    if (m.type === "user" && m.isSynthetic && typeof m.message?.content === "string" && s.compaction?.boundary) {
      upsert(s, { ...itemOf(s, s.compaction.id), summary: summaryOf(m.message.content) });
      s.compaction = null;
      return;
    }
    // A local command's output (/usage and its kind): the chat shows it as Claude's text. CLI 2.1.317 hands it as an
    // assistant message of its own (local_command_source; measured) whose message id is new each time: keyed
    // by its uuid — its transcript line's —, so a resume reads it back under the same id (loadHistory) and a pin holds.
    if (m.type === "system" && m.subtype === "local_command_output") { upsert(s, { id: m.uuid ?? randomUUID(), kind: "text", text: String(m.content ?? "") }); return; }
    if (m.type === "assistant" && m.local_command_source) { upsert(s, { id: m.uuid, kind: "text", text: textsOf(m.message.content).join("\n"), at: m.timestamp }); return; }
    // The commands changed mid-session (skills found in a subfolder): the SDK's list replaces the one kept, and the
    // tabs hear it.
    if (m.type === "system" && m.subtype === "commands_changed") {
      const list = commandsOf(m.commands ?? []);
      s.commands = Promise.resolve(list);
      emit(s, "commands", { key: s.key, commands: list });
      return;
    }
    // The API refused a request and the CLI tries again (overloaded, a 5xx, a rate limit): the turn looked hung. The
    // attempt and the wait go to the tab's status until the next response starts (or the turn ends).
    if (m.type === "system" && m.subtype === "api_retry") {
      s.retry = { attempt: m.attempt, max: m.max_retries, delayMs: m.retry_delay_ms, status: m.error_status ?? null, error: m.error ?? null, at: new Date().toISOString() };
      emit(s, "meta", meta(s));
      return;
    }
    if (m.type === "system" && m.subtype === "init") {
      s.sessionId = m.session_id;
      // A name given before the first message: its transcript exists now.
      if (s.renamed) renameSession(s.sessionId, s.title, { dir: s.cwd }).catch((e) => note(s, `The name did not stick: ${e.message}`));
      recordPrimed(s);
      s.model = m.model ?? s.model;
      s.permissionMode = m.permissionMode ?? s.permissionMode;
      const down = (m.mcp_servers ?? []).filter((x) => x.status === "failed").map((x) => x.name);
      if (down.length) note(s, `MCP servers that did not start: ${down.join(", ")}`);
      emit(s, "meta", meta(s));
      readContext(s);
    } else if (m.type === "stream_event") {
      const e = m.event;
      if (e.type === "message_start") {
        s.message = e.message.id;
        if (s.retry) { s.retry = null; emit(s, "meta", meta(s)); }
      } else if (e.type === "content_block_start") {
        const b = e.content_block, id = `${s.message}:${e.index}`;
        if (b.type === "text" || b.type === "thinking") {
          const kind = kindOf(s, s.message, b), heard = heardOf(s, b);
          s.blocks.set(id, { kind, text: "", heard });
          s.streamed.add(s.message);
          upsert(s, { id, kind, text: "", streaming: true, ...heard });
        } else if (b.type === "tool_use") {
          // A tool call while Claude still writes it (a long Write or Edit took minutes with nothing to see): its row at
          // once, "composing", with what its input names so far; the whole call replaces it under the same id.
          s.composing.set(id, { toolId: b.id, json: "", shownAt: 0 });
          if (b.name === SAY_TOOL) upsert(s, saidItem(b.id, "", true));
          else upsert(s, { id: b.id, kind: "tool", name: b.name, input: {}, state: "composing", chars: 0 });
        }
      } else if (e.type === "content_block_delta") {
        const id = `${s.message}:${e.index}`, b = s.blocks.get(id);
        const piece = e.delta.type === "text_delta" ? e.delta.text : e.delta.type === "thinking_delta" ? e.delta.thinking : null;
        if (b && piece) { b.text += piece; emit(s, "delta", { id, text: piece }); }
        const c = e.delta.type === "input_json_delta" ? s.composing.get(id) : null;
        if (c) {
          c.json += e.delta.partial_json ?? "";
          const tool = itemOf(s, c.toolId);
          if (tool?.state === "composing" && Date.now() - c.shownAt >= COMPOSING_EVERY_MS) {
            c.shownAt = Date.now();
            upsert(s, { ...tool, input: partialInput(c.json), chars: c.json.length });
          } else if (tool?.said && Date.now() - c.shownAt >= COMPOSING_EVERY_MS) {
            c.shownAt = Date.now();
            upsert(s, saidItem(c.toolId, partialInput(c.json).text ?? "", true));
          }
        }
      } else if (e.type === "content_block_stop") {
        const id = `${s.message}:${e.index}`, b = s.blocks.get(id);
        if (b) { s.blocks.delete(id); upsert(s, { id, kind: b.kind, text: b.text, ...b.heard }); }
        s.composing.delete(id);
      }
    } else if (m.type === "assistant") {
      // timestamp: a transcript entry's (loadHistory); live, the item is stamped as it comes.
      const content = m.message.content ?? [], first = s.blocksSeen.get(m.message.id) ?? 0;
      s.blocksSeen.set(m.message.id, first + content.length);
      content.forEach((b, i) => {
        const id = `${m.message.id}:${first + i}`;
        if (b.type === "tool_use" && b.name === SAY_TOOL) upsert(s, { ...saidItem(b.id, b.input.text), at: m.timestamp });
        else if (b.type === "tool_use") upsert(s, { id: b.id, kind: "tool", name: b.name, input: b.input, state: "running", at: m.timestamp });
        // Not streamed (a transcript read back, a turn without partial messages): the whole text at once — the CLI
        // splits an API message into one SDK message per block, each block at index 0, so its index is the count.
        else if ((b.type === "text" || b.type === "thinking") && !s.streamed.has(m.message.id)) upsert(s, { id, kind: kindOf(s, m.message.id, b), text: b.text ?? b.thinking ?? "", at: m.timestamp, ...heardOf(s, b) });
        // A reply's transcript entry (its uuid; one entry per block, as above), live or read back: where a fork cuts.
        if (m.uuid && itemOf(s, id)?.kind === "text") s.entries.set(id, m.uuid);
      });
    } else if (m.type === "user") {
      for (const b of Array.isArray(m.message?.content) ? m.message.content : []) {
        if (b.type !== "tool_result") continue;
        const tool = itemOf(s, b.tool_use_id);
        if (tool?.said) continue;
        if (tool?.name === "Write") keepOriginal(s, tool, m.tool_use_result);
        // A sub-agent in the foreground ends with its call; one in the background answers at once and goes on.
        if (tool?.agent && !tool.agent.background) endAgent(tool.agent, b.is_error ? "failed" : "done");
        // So does a command that became a task in the foreground — no task_updated or task_notification need follow
        // (else its row would keep "Run in background", Ctrl+B met a 409) —, unless its result says it runs on in the
        // background (backgroundTaskId: Ctrl+B, its timeout), whose end its task's own word brings (onToolTask).
        if (tool?.task?.state === "running" && !tool.task.background) {
          if (m.tool_use_result?.backgroundTaskId) tool.task.background = true;
          else { Object.assign(tool.task, { state: b.is_error ? "failed" : "done", endedAt: new Date().toISOString() }); delete tool.task.live; }
        }
        const shot = tool && SHOT_TOOL.test(tool.name) ? shotFile(s, tool.id, b.content) : null;
        if (tool) upsert(s, { ...tool, state: b.is_error ? "error" : "done", result: resultText(b.content).slice(0, 20000), ...(shot && { shot }) });
        if (tool?.name === MEDIA_TOOL && !b.is_error) keepMedia(s, tool.id, tool.input.files);
      }
    } else if (m.type === "result") {
      s.busy = false;
      s.retry = null;
      // A call the turn ended while Claude still wrote it (interrupted): never made.
      for (const c of s.composing.values()) { const tool = itemOf(s, c.toolId); if (tool?.state === "composing") upsert(s, { ...tool, state: "stopped", unwritten: true }); else if (tool?.streaming) upsert(s, saidItem(tool.id, tool.text)); }
      s.composing.clear();
      endRound(s);
      s.costUsd = m.total_cost_usd ?? s.costUsd;
      // A compaction the turn ended without (an interrupted /compact) did not happen; a summary never comes after it.
      if (s.compaction && !s.compaction.boundary) upsert(s, { ...itemOf(s, s.compaction.id), state: "failed", error: "it ended with the turn" });
      s.compaction = null;
      upsert(s, {
        id: m.uuid ?? randomUUID(), kind: "result", ok: !m.is_error, subtype: m.subtype, durationMs: m.duration_ms,
        costUsd: m.total_cost_usd, error: m.is_error ? String(m.result ?? m.errors?.join("; ") ?? m.subtype) : null,
      });
      if (!s.queued.size) s.hush = s.away ? "all" : null; // what it takes on by itself next is the owner's
      emit(s, "meta", meta(s));
      refresh(s);
      readContext(s);
    }
  }

  // What a Write replaced, as the CLI reports it with the result (tool_use_result: "create", or "update" with the old
  // content — null when it was too large): the "before" of its Open diff, which no input holds. Not on the item (the
  // tab's snapshot would carry whole files): beside it, the last ORIGINALS_KEPT of the session.
  function keepOriginal(s, tool, r) {
    if (r?.filePath !== tool.input?.file_path) return;
    const before = r.type === "create" ? "" : r.originalFile;
    if (typeof before !== "string") return;
    s.originals.set(tool.id, before);
    if (s.originals.size > ORIGINALS_KEPT) s.originals.delete(s.originals.keys().next().value);
  }

  // A round's start and end go to whoever follows the session (the chat's diff viewer), its numbers once they are known.
  const tellRound = (s, r) => emit(s, "round", { key: s.key, n: r.n, running: !r.endedAt, stats: r.stats, ...(r.sketch && { sketch: r.sketch }) });
  function beginRound(s, prompt) {
    const r = rounds.begin(s, prompt);
    if (r) tellRound(s, r);
    return r;
  }
  function endRound(s) {
    const r = rounds.end(s);
    if (!r) return;
    tellRound(s, r);
    r.closing?.then(() => tellRound(s, r));
  }

  // A turn the session starts on its own — the CLI wakes the model when a background task it ran has ended, no prompt
  // of the owner's (send) — begins a round too, at its first message of the model's work while the session is idle (the
  // last turn's result came; a sub-agent's own messages and a task's word are no such message). Its prompt line says so,
  // with the task's notification where one came: the SDK's task_notification (onTask) or the notice the CLI hands the
  // model as a user message. It works till its result as a turn of the owner's does.
  const SELF_NOTICE_MS = 600_000;
  function selfStart(s, m) {
    if (s.busy || s.round || s.ended || m.parent_tool_use_id) return;
    const work = (m.type === "stream_event" && m.event?.type === "message_start") || (m.type === "assistant" && !m.local_command_source)
      || (m.type === "user" && !(m.isSynthetic && s.compaction?.boundary));
    if (!work) return;
    const told = m.type === "user" ? /<summary>([\s\S]*?)<\/summary>/.exec(textsOf(m.message?.content).join("\n"))?.[1] : null;
    const said = short(told ?? (s.notice && Date.now() - s.notice.at < SELF_NOTICE_MS ? s.notice.text : null), 300);
    s.notice = null;
    beginRound(s, { promptId: null, prompt: said ? `On its own: ${said}` : "On its own (no prompt from you)" });
    s.busy = true;
    refresh(s);
    emit(s, "meta", meta(s));
  }
  async function pump(s) {
    try {
      for await (const m of s.q) { const refused = refusalOf(m); if (refused) noteRefusal(refused, "a session"); taken(s, m); selfStart(s, m); onMessage(s, m); }
    } catch (e) {
      s.error = String(e.message ?? e).slice(0, 500);
      note(s, `The session stopped: ${s.error}`);
    } finally {
      s.ended = true;
      s.busy = false;
      endRound(s);
      for (const id of s.queued) upsert(s, { ...itemOf(s, id), queued: false });
      s.queued.clear();
      for (const item of s.items) if (item.agent?.state === "running") { endAgent(item.agent, "stopped"); upsert(s, { ...item }); }
      for (const item of s.items) if (item.task?.state === "running") { Object.assign(item.task, { state: "stopped", endedAt: new Date().toISOString() }); delete item.task.live; upsert(s, { ...item }); }
      clearInterval(s.outputTimer);
      s.outputTimer = null;
      if (s.compaction && !s.compaction.boundary) upsert(s, { ...itemOf(s, s.compaction.id), state: "failed", error: "the session ended" });
      for (const a of s.asks.values()) a.cancel("The session ended.");
      s.asks.clear();
      refresh(s);
      emit(s, "meta", meta(s));
    }
  }

  // A resumed session shows what was said before: its transcript read back through the same items, each at its entry's
  // time (getSessionMessages hands the JSONL entry's timestamp along, the SDK's type does not say so; every entry of
  // 899 read had one). A tool call the transcript has no result for was cut off. A compacted one is read
  // from its last compaction on (the SDK's chain starts at the boundary): the divider first — the SDK hands the boundary
  // over as a bare system entry, its numbers come from the transcript's line (compaction) —, then the summary, flagged
  // isCompactSummary, on it (it once showed as the owner's first prompt). A local command's output (/context, /model) is a
  // system line of its own in the transcript, which the SDK hands over bare — or not at all, the session's last line
  // (SDK 0.3.317, measured): read from the transcript by the commands it answers (commandOutputs), each after
  // its command under the id it had live (onMessage).
  async function loadHistory(s) {
    const history = await getSessionMessages(s.sessionId, { dir: s.cwd, includeSystemMessages: true, sessionStore: sinceCompactionStore(s.sessionId) });
    const commands = history.filter((m) => m.type === "user" && !m.parent_tool_use_id && textsOf(m.message?.content).some((t) => commandOf(t))).map((m) => m.uuid);
    const outputs = commands.length ? await commandOutputs(s.sessionId, commands) : new Map();
    let boundary = null; // the system entry just before: a compaction's boundary when a summary follows
    for (const m of history) {
      if (m.parent_tool_use_id) continue;
      if (m.type === "system") { boundary = m; continue; }
      const content = m.message?.content;
      if (m.type === "user" && m.isCompactSummary) {
        const md = boundary ? await compaction(s.sessionId, boundary.uuid) : null;
        upsert(s, {
          id: boundary?.uuid ?? m.uuid, kind: "compaction", state: "done", trigger: md?.trigger ?? null, preTokens: md?.preTokens ?? null, postTokens: md?.postTokens ?? null,
          durationMs: md?.durationMs ?? null, summary: summaryOf(typeof content === "string" ? content : (content ?? []).filter((b) => b.type === "text").map((b) => b.text).join("\n")),
          at: boundary?.timestamp ?? m.timestamp ?? null,
        });
        boundary = null;
        continue;
      }
      boundary = null;
      if (m.type === "user") {
        const text = textsOf(content).map(commandLine).filter(typed).join("\n\n");
        const pictures = Array.isArray(content) ? content.filter((b) => b.type === "image").length : 0; // shown as a count
        if (text || pictures) upsert(s, { id: m.uuid, kind: "user", text: text.trim(), pictures, at: m.timestamp });
        onMessage(s, { type: "user", message: m.message, parent_tool_use_id: null });
        const out = outputs.get(m.uuid);
        if (out) upsert(s, { id: out.id, kind: "text", text: out.text, at: out.at });
      } else if (m.type === "assistant") onMessage(s, { type: "assistant", uuid: m.uuid, message: m.message, parent_tool_use_id: null, timestamp: m.timestamp });
    }
    for (const item of s.items) if (item.kind === "tool" && item.state === "running") Object.assign(item, { state: "stopped" });
    s.title ??= s.items.find((i) => i.kind === "user")?.text.slice(0, 80) ?? null;
  }

  const hands = { upsert, itemOf, note, emit, refresh, openAsk, meta, beginRound, endRound };

  // A new session in cwd, or an old one picked up (resume: its session id; cwd must be the folder it ran in, its
  // transcript lives under that project). provider: claude, or an ACP agent (assistant/sessionAcp.js). model /
  // permissionMode / effort left out: the owner's settings decide (Claude's; an ACP agent its own defaults). chrome: Claude
  // with the owner's Chrome as its browser (CHROME_TOOL).
  // owner: the owner's assistant session (setOwnerExtras): its tools and prompt added, kept for good, Claude only.
  async function start({ cwd, provider = defaultProvider(), model, permissionMode, effort, resume, title, chrome = false, owner = false } = {}) {
    if (!cwd || !fs.existsSync(cwd)) throw fail(400, `no such folder: ${cwd}`);
    // The assistant's own session stays its own whoever picks it up (Open Session…), and always bears its name: woken without
    // one it was called after its first prompt and looked like any of the owner's.
    if (kept.get(resume)?.owner) owner = true;
    if (owner) title = assistantName();
    const def = provider === "claude" ? null : agentDef(provider);
    if (def && !isAcp(def)) throw fail(400, `${provider} is not an ACP agent`);
    if (def && chrome) throw fail(400, "only a Claude session drives Chrome");
    if (def && owner) throw fail(400, "the owner's assistant session runs on Claude");
    if (effort && !(def ? def.efforts : EFFORTS).includes(effort)) throw fail(400, `no such effort: ${effort}`);
    if (resume && [...sessions.values()].some((x) => !x.ended && x.sessionId === resume)) throw fail(409, "this session already runs here");
    const settings = def ? {} : userSettings();
    const s = {
      key: randomUUID(), provider, sessionId: resume ?? null, cwd, title: title ?? null, model: null, modelChoice: model || settings.model || null, models: [],
      permissionMode: permissionMode ?? null, effort: effort || settings.effortLevel || null, chrome: !!chrome, voice: kept.get(resume)?.voice ?? null, voiceAt: kept.get(resume)?.voiceAt ?? null, speaker: kept.get(resume)?.speaker ?? null, away: !!kept.get(resume)?.away, hush: kept.get(resume)?.away ? "all" : null, items: [], index: new Map(), rev: 0, asks: new Map(), clients: new Set(), inbox: inbox(), blocks: new Map(), streamed: new Set(), blocksSeen: new Map(), entries: new Map(), live: new Map(), tasks: new Map(), composing: new Map(), originals: new Map(), queued: new Set(), takenAt: new Map(),
      rounds: resume ? rounds.load(resume) : [], round: null,
      message: null, unsaid: new Set(), busy: false, ended: false, status: "idle", costUsd: 0, startedAt: new Date().toISOString(), error: null,
      commands: null, unprimed: !def && !resume && !owner, primed: null, waiting: null, owner: !!owner, renamed: !!owner,
    };
    if (def) {
      try { s.driver = await startAcp(s, hands, def, { model, effort, resume, Agent }); }
      catch (e) { throw fail(502, `${def.label} did not start: ${String(e.message ?? e).slice(0, 300)}`); }
      sessions.set(s.key, s);
      s.permissionMode = permissionMode || "default";
      if (permissionMode) await s.driver.setMode(permissionMode);
      modelCache.set(provider, s.models);
      return meta(s);
    }
    // A session picked up runs in its own folder, the one its transcript is kept under — looked up in every project: a
    // folder handed in may be where the session had cd'd to (the deck's cwd comes from the hooks; a takeover in
    // another folder would read no history and no name) — and keeps the name it
    // has in Claude Code (a takeover from the orbit showed its first prompt).
    if (resume) {
      const info = await getSessionInfo(resume);
      if (info?.cwd && fs.existsSync(info.cwd)) s.cwd = info.cwd;
      if (!title) s.title = info?.customTitle || null;
      await loadHistory(s);
    }
    const extra = owner ? ownerExtras() : {};
    const append = [promptAppend(s), extra.append].filter(Boolean).join("\n\n");
    s.q = query({
      prompt: s.inbox,
      options: {
        cwd: s.cwd, model: model || undefined, resume: resume || undefined, effort: effort || undefined,
        // Only allows Bypass when the owner picks it (the panel offers it too).
        allowDangerouslySkipPermissions: true,
        systemPrompt: { type: "preset", preset: "claude_code", ...(append && { append }) },
        // The owner's Claude Code configuration (~/.claude: the CLAUDE.md chain, settings, hooks, MCP servers and the
        // account's claude.ai connectors) unless config sessions.userConfig is false — a demo instance, a shared screen:
        // then the repository's own settings and Kepler's in-process servers only (measured: the login still holds).
        ...(getConfig().sessions?.userConfig === false
          ? { settingSources: ["project", "local"], strictMcpConfig: true }
          : { settingSources: ["user", "project", "local"] }),
        includePartialMessages: true,
        // A sub-agent's one-line "what I do now", forked every ~30 s on its own prompt cache (the agent card's line).
        agentProgressSummaries: true,
        // Kepler's API key, never a claude.ai login (core/llm.js).
        // CLAUDE_CODE_ARTIFACT: the CLI withholds its Artifact tools from SDK entrypoints unless asked ("sdk_default_off");
        // it still offers them only with a claude.ai login whose plan and org allow them. Not in demo mode (env below).
        env: claudeEnv({ CLAUDE_CODE_ARTIFACT: "1" }),
        // Thinking as a readable summary: newer models return it empty by default, and the session's flow and chat show
        // it. Display only — the thinking itself and its cost are the same.
        extraArgs: { "thinking-display": "summarized", ...(s.chrome && { chrome: null }) },
        // With the owner's configuration off, no auto memory either: the MEMORY.md Claude Code keeps for the cwd's project.
        // Artifacts off by name, not by omission: claudeEnv copies Kepler's own environment, which may carry the switch.
        ...(getConfig().sessions?.userConfig === false && { env: claudeEnv({ CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1", CLAUDE_CODE_ARTIFACT: "0" }) }),
        // VS Code's Problems on demand, as the official extension's getDiagnostics (the owner; assistant/ide.js):
        // an in-process server of its own per session. Read only, so it runs without a question: canUseTool allows it at
        // once (an SDK server's tools are granted by allowedTools or canUseTool, not by a policy of their own — as a bare
        // allowedTools entry the SDK warned on every session start that canUseTool was shadowed for it),
        // and its readOnlyHint tells the CLI it changes nothing.
        // The owner session's Kepler tools (extra.mcpServers) are the owner's own, asked for nothing either. So is a page's
        // picture (kepler-view, assistant/pageShot.js): read only, pages on this computer only.
        mcpServers: { [IDE_SERVER]: ideMcpServer(ide, s.cwd), [VIEW_SERVER]: viewMcpServer(), ...sayServer(), ...othersOf(() => ({ sessionId: s.sessionId, title: s.title })), ...(extra.mcpServers ?? {}) },
        canUseTool: (toolName, input, opts) => (IDE_TOOLS.includes(toolName) || VIEW_TOOLS.includes(toolName) || toolName === SAY_TOOL || OTHERS_FREE.includes(toolName) || (s.owner && toolName.startsWith("mcp__kepler__"))
          ? Promise.resolve({ behavior: "allow", updatedInput: input }) : ask(s, toolName, input, opts)),
        // Before a tool changes anything, the round keeps what it changes from (assistant/sessionRounds.js before): an
        // edit's repo or file, a command after the session's repo. No opinion on the call itself; a failure lets it run.
        hooks: {
          PreToolUse: [{ timeout: 60, hooks: [async (input) => {
            try { await rounds.before(s, input.tool_name, input.tool_input, input.cwd); }
            catch (e) { console.warn(`[rounds] before ${input.tool_name}: ${e.message}`); }
            return {};
          }] }],
        },
      },
    });
    // Its slash commands (the composer's "/" list, as the panel has it) — the built-ins, the
    // project's .claude/commands, their skills: asked once, before any prompt (~7 s on a cold start, measured), kept for
    // every tab that asks (commands()) from the moment the session is listed — asked after the mode was set, a pane that
    // docked it meanwhile got null; a commands_changed replaces them.
    s.commands = s.q.supportedCommands().then(commandsOf, (e) => {
      note(s, `The command list did not come: ${String(e.message ?? e).slice(0, 200)}`);
      return [];
    });
    sessions.set(s.key, s);
    pump(s);
    // The mode after the start, not as an option: given at the start, Bypass made the SDK warn on every session that
    // canUseTool is never consulted — true of permission prompts and nothing to act
    // on: AskUserQuestion still comes to canUseTool in Bypass (measured the same day).
    if (permissionMode) await s.q.setPermissionMode(permissionMode);
    // The models their account offers (the panel's list: default, opus[1m], fable, sonnet, haiku), each with
    // the efforts it supports, for the tab's picker.
    s.q.supportedModels().then((ms) => {
      s.models = ms.map((m) => ({ value: m.value, name: m.displayName, description: m.description, resolved: m.resolvedModel ?? null, efforts: m.supportsEffort ? m.supportedEffortLevels ?? EFFORTS : [] }));
      modelCache.set("claude", s.models);
      emit(s, "meta", meta(s));
    }, (e) => note(s, `The model list did not come: ${String(e.message ?? e).slice(0, 200)}`));
    return meta(s);
  }

  // A message: their text, the screenshots they pasted (image blocks; the tab shows their thumbnails) and the files they
  // attached (named by path; Claude reads them with Read, as an @-file — any type, and the transcript stays small).
  // from: who typed it — "kepler" when Kepler drives the session for the owner (assistant/operator.js), { kepler, session }
  // when a session of another Kepler of theirs wrote it (assistant/keplers/sessions.js), shown so in the chat;
  // client: the chat it came from (assistant/orbitHost.js), which speaks the answers from then on (setVoice);
  // voice: "elsewhere" — spoken where the owner is put through to it, "none" — by nobody (assistant/sessionTalk.js): no page speaks it;
  // context: words for Claude the chat does not show (the operator's rules); ide: what their editor shows (ideBlock) —
  // the chat keeps its file and lines, not its text. Returns the message's item id.
  function send(key, text, { images = [], files = [], ide = null, from = null, context = null, client = null, voice = null } = {}) {
    const s = get(key);
    if (s.ended) throw fail(409, "the session has ended");
    if (ide && s.driver) throw fail(400, "the editor's context goes to Claude Code sessions only");
    const t = String(text ?? "").trim();
    if (!t && !images.length && !files.length) throw fail(400, "nothing to send");
    for (const img of images) {
      if (!IMAGE_TYPES.has(img?.mediaType)) throw fail(400, `not an image Claude reads: ${img?.mediaType}`);
      if (Buffer.byteLength(String(img.data ?? ""), "base64") > MAX_IMAGE_BYTES) throw fail(400, "an image is larger than the API's 5 MB");
    }
    for (const f of files) if (!fs.existsSync(f)) throw fail(400, `no such file: ${f}`);
    if (!from) s.unsaid.clear(); // they are here, and further
    if (client && s.voice && s.voiceAt !== client) { s.voiceAt = client; emit(s, "meta", meta(s)); }
    // Words of the owner's while Claude asks them something are their answer: queued, they would wait for it.
    const open = from || images.length || files.length ? null : [...s.asks.keys()].map((k) => itemOf(s, k)).find((i) => i.tool === "AskUserQuestion" || i.tool === "ExitPlanMode");
    if (open) {
      answer(key, open.id, open.tool === "ExitPlanMode" ? { allow: false, message: t }
        : { answers: Object.fromEntries((open.input?.questions ?? []).map((q, i) => [q.question, i ? "(see the answer to the first question)" : t])) });
      return open.id;
    }
    const prompt = [files.length ? `${t}\n\nAttached files:\n${files.map((f) => `- ${f}`).join("\n")}`.trim() : t, context].filter(Boolean).join("\n\n");
    const seen = ide ? ideBlock(ide) : null;
    // Its voice on: the answer is written to be heard (assistant/heardAnswer.js). One sent into a
    // running turn without it takes nothing from the rest of that turn.
    // Another Kepler's session writes, and gets the answer: nothing the owner listens to. An answer to this one's is theirs.
    // away: the owner listens from elsewhere for good (setAway), so also to what comes of its own work — not to what is typed at a page.
    if (!voice && s.away && !client && (!from?.kepler || from.answer)) voice = "elsewhere";
    const heard = voice === "elsewhere" || (!!s.voice && voice !== "none" && (!from?.kepler || !!from.answer));
    // Sent into a turn they listen to here, a word nobody hears an answer to must not take the rest of that turn's from them.
    const elsewhere = voice === "elsewhere" || (voice === "none" && !(s.busy && s.heard));
    if (elsewhere) s.hush = "all"; else if (from?.kepler && !from.answer) s.hush = "text"; else if (voice !== "none") s.hush = null;
    if (!s.driver) s.heard = heard || (s.busy && !!s.heard); // an ACP agent's turn begins later (sessionAcp.js drain)
    // As the panel sends it: the editor's block, the screenshots, the text.
    const content = [
      ...(heard ? [{ type: "text", text: s.owner ? heardNoteForAssistant() : heardNote() }] : []),
      ...(seen ? [{ type: "text", text: seen }] : []),
      ...images.map((img) => ({ type: "image", source: { type: "base64", media_type: img.mediaType, data: img.data } })),
      ...(prompt ? [{ type: "text", text: prompt }] : []),
    ];
    s.title ??= (t || files.map((f) => path.basename(f)).join(", ") || "Screenshot").slice(0, 80);
    const id = randomUUID();
    upsert(s, {
      id, kind: "user", text: t, thumbs: images.map((img) => img.thumb).filter((x) => THUMB.test(x ?? "")), files,
      ...(s.busy && !s.driver ? { queued: true } : {}),
      ...(seen ? { ide: { path: ide.path, startLine: ide.selection?.startLine ?? null, endLine: ide.selection?.endLine ?? null } } : {}), ...(from ? { from } : {}), ...(elsewhere ? { elsewhere } : {}),
    });
    if (ide && !seen) note(s, `${path.basename(ide.path)} is not there any more: the message went without what the editor showed.`);
    if (s.driver) { s.driver.send(prompt, images, { promptId: id, prompt: t }, { heard }); return id; } // it says when it works: one prompt at a time
    // uuid: the CLI keeps it as the transcript entry's (measured), so the prompt read back after a resume is
    // this item again — a pin on it holds.
    // A prompt into an idle session starts a round (one sent while it works is part of the one running); a task's notice
    // from before it names no later turn.
    if (s.busy) s.queued.add(id);
    else { s.notice = null; beginRound(s, { promptId: id, prompt: t }); }
    deliver(s, { type: "user", uuid: id, message: { role: "user", content: images.length || seen || heard ? content : prompt }, parent_tool_use_id: null, origin: { kind: "human" } }, t);
    s.busy = true;
    makeWay(s);
    refresh(s);
    emit(s, "meta", meta(s));
    return id;
  }

  // A prompt into the session. A new session's first task (not a slash command; a resumed session has had its own) goes
  // with Kepler's notes on it (assistant/sessionPrimer.js; the owner: the knowledge net was written but hardly
  // read): a text block of their own before their — the session's system prompt is fixed at its start, before the task is
  // known, and a block that opens with a tag is no prompt of their in the tab, read back (typed) or in Claude Code's list.
  // The tab's item keeps their words alone. A prompt sent while the notes are looked up (at most their budget, ~2 s) waits
  // behind it, in order.
  function deliver(s, m, task) {
    const push = () => { if (!s.closed) s.inbox.push(m); };
    let ready = s.waiting;
    if (s.unprimed && task && !task.startsWith("/")) {
      s.unprimed = false;
      ready = primer.prime(task, { repo: repoOfPath(s.cwd) }).then((p) => {
        if (!p) return;
        if (p.block) m.message.content = [{ type: "text", text: p.block }, ...(typeof m.message.content === "string" ? [{ type: "text", text: m.message.content }] : m.message.content)];
        s.primed = { ...p, task };
        recordPrimed(s);
      }).catch((e) => note(s, `Kepler's notes on the task failed: ${String(e.message ?? e).slice(0, 200)}`));
    }
    if (!ready) { push(); return; }
    const link = ready.then(push);
    s.waiting = link;
    link.then(() => { if (s.waiting === link) s.waiting = null; });
  }
  // The notes' record once the session has its id (its init, which may come before or after them); a failed write costs
  // the measurement, never the session.
  function recordPrimed(s) {
    if (!s.primed || !s.sessionId) return;
    try { primer.record({ sessionId: s.sessionId, cwd: s.cwd, ...s.primed }); }
    catch (e) { console.warn(`[sessions] the notes of ${s.sessionId} were not recorded: ${e.message}`); }
    s.primed = null;
  }

  // the owner's answer to a question: allow (always: ask no more this session), deny with their reason, or — for
  // AskUserQuestion — their choices as the tool's answers. from: "kepler" when Kepler answered it for them (operator.js).
  // plan: the plan as they edited it before approving (the owner; the official extension's plan review) — Claude
  // goes on with it, and the plan's card shows it.
  function answer(key, id, { allow, always, message, answers, plan, from = null } = {}) {
    const s = get(key), a = s.asks.get(id), item = itemOf(s, id);
    if (!a) throw fail(404, "that question is no longer open");
    if (plan != null && (item?.tool !== "ExitPlanMode" || !allow || typeof plan !== "string" || !plan.trim())) throw fail(400, "only an approved plan can be edited, and not to nothing");
    s.asks.delete(id);
    a.respond({ allow, always, message, answers, plan });
    upsert(s, { ...item, state: answers || allow ? "allowed" : "denied", always: !!always, answers: answers ?? null, reason: message ?? null, ...(plan != null ? { edited: true } : {}), ...(from ? { from } : {}) });
    const tool = plan != null ? itemOf(s, item.toolUseId) : null;
    if (tool) upsert(s, { ...tool, input: { ...tool.input, plan } });
    refresh(s);
  }

  async function interrupt(key) {
    const s = get(key);
    if (!s.busy && !s.asks.size) return;
    if (s.driver) { await s.driver.interrupt(); refresh(s); }
    else await s.q.interrupt();
    note(s, "Interrupted");
  }

  // A Bash command or a sub-agent moved to the background mid-turn (the owner; CLI 2.1.287, Ctrl+B in the
  // terminal): its call answers at once ("manually backgrounded", "Async agent launched"), the turn goes on, and the
  // task runs on until its task_notification (onTask) — drawn as one started with run_in_background. toolUseId: that
  // call; none: every foreground task. The SDK's false (no foreground task by that id) and its throw (background tasks
  // off: CLAUDE_CODE_DISABLE_BACKGROUND_TASKS) come back as the refusal the tab says.
  async function background(key, toolUseId) {
    const s = get(key);
    if (s.driver) throw fail(400, `${agentDef(s.provider).label} runs no background tasks`);
    if (s.ended) throw fail(409, "the session has ended");
    // Without an id the SDK says true when nothing ran in the foreground too (measured).
    if (!toolUseId && !s.items.some(foreground)) throw fail(409, "Nothing runs in the foreground to move to the background");
    let moved;
    try { moved = await s.q.backgroundTasks(toolUseId || undefined); }
    catch (e) { throw fail(409, `Claude Code moved nothing to the background: ${String(e.message ?? e).slice(0, 300)}`); }
    if (!moved) throw fail(409, "That call does not run in the foreground as a task (any more): it ended, or Claude Code has not made it one yet");
  }

  // One running task stopped — a command or a sub-agent, in the foreground or the background — the turn going on (the
  // official extension's Stop on a task, Query.stopTask). Before, only the whole turn could be interrupted.
  async function stopTask(key, taskId) {
    const s = get(key);
    if (s.driver) throw fail(400, `${agentDef(s.provider).label} runs no tasks to stop`);
    if (s.ended) throw fail(409, "the session has ended");
    const runs = s.items.some((i) => (i.agent?.taskId === taskId && i.agent.state === "running") || (i.task?.id === taskId && i.task.state === "running"));
    if (!runs) throw fail(409, "That task does not run (any more)");
    try { await s.q.stopTask(taskId); }
    catch (e) { throw fail(409, `Claude Code did not stop it: ${String(e.message ?? e).slice(0, 300)}`); }
  }

  async function setMode(key, mode) {
    const s = get(key);
    if (s.driver) {
      if (!ACP_MODES.some((m) => m.value === mode)) throw fail(400, `no such mode: ${mode}`);
      await s.driver.setMode(mode);
    } else await s.q.setPermissionMode(mode);
    s.permissionMode = mode;
    emit(s, "meta", meta(s));
  }

  // The session's voice (the chat's headset, media/voice.js): "talk" — its answers are spoken —, "hands" —
  // that, and the microphone stays open (assistant/handsFree.js) —, or null. It goes with the session, kept over a
  // restart; only one chat speaks, the one it was switched on in or a message came from last (client).
  const VOICES = [null, "talk", "hands"];
  function setVoice(key, mode, client) {
    const s = get(key);
    if (!VOICES.includes(mode)) throw fail(400, `no such voice mode: ${mode}`);
    s.voice = mode;
    s.voiceAt = mode ? client ?? s.voiceAt : null;
    emit(s, "meta", meta(s));
  }

  // The owner is put through to it for good (assistant/sessionTalk.js): all it says for them is written to be heard there. Kept
  // over a restart, as its voice is.
  function setAway(key, on) {
    const s = get(key);
    if (!!s.away === !!on) return;
    s.away = !!on;
    if (!s.busy) s.hush = on ? "all" : null;
    remember(s);
  }
  // Who speaks its answers (a voice's id, assistant/tts.js speakers), null: the one of the settings. Kept as its voice is.
  function setSpeaker(key, speaker) {
    const s = get(key);
    s.speaker = speaker;
    emit(s, "meta", meta(s));
  }
  const speakerOf = (key) => get(key).speaker;

  // Another model from the next request on (a value from the model list: an alias such as fable, or default).
  async function setModel(key, model) {
    const s = get(key);
    if (s.models.length && !s.models.some((m) => m.value === model)) throw fail(400, `no such model: ${model}`);
    if (s.driver) await s.driver.setModel(model);
    else await s.q.setModel(model);
    s.modelChoice = model;
    emit(s, "meta", meta(s));
  }

  // The effort from the next request on, for this session only (Claude: the flag layer, their settings files stay as they
  // are; an ACP agent: its start flag, it starts again on the same session).
  async function setEffort(key, effort) {
    const s = get(key);
    if (!(s.driver ? agentDef(s.provider).efforts : EFFORTS).includes(effort)) throw fail(400, `no such effort: ${effort}`);
    if (s.driver) await s.driver.setEffort(effort);
    else await s.q.applyFlagSettings({ effortLevel: effort });
    s.effort = effort;
    emit(s, "meta", meta(s));
  }

  // the owner's name for the session. Claude Code keeps it in the transcript (a custom-title entry: the panel's session list
  // and Resume show it too); an ACP agent offers no rename, Kepler keeps it for the session it runs.
  async function rename(key, title) {
    const s = get(key), t = String(title ?? "").replace(/\s+/g, " ").trim();
    if (!t) throw fail(400, "a name needs a word");
    if (t.length > 120) throw fail(400, "a name has at most 120 characters");
    if (s.owner) throw fail(400, `${assistantName()}'s own session keeps its name`);
    s.title = t;
    s.renamed = true;
    if (!s.driver && s.sessionId) await renameSession(s.sessionId, t, { dir: s.cwd });
    emit(s, "meta", meta(s));
  }

  // keep: its process ends, Kepler keeps what it ran on (parked: to wake it later); else End: forgotten.
  function close(key, { keep = false } = {}) {
    const s = get(key);
    if (keep) remember(s);
    s.closed = true;
    if (!keep && s.sessionId && kept.delete(s.sessionId)) store.save([...kept.values()]);
    if (s.driver) s.driver.close();
    else { s.inbox.close(); s.q.close?.(); }
    clearInterval(s.outputTimer);
    sessions.delete(key);
    for (const res of s.clients) res.end();
  }

  // Parked (the PC pages, and a hosted session holds 0.5–1.1 GB with its MCP servers): one quiet for
  // sessions.parkAfterMinutes — idle (not working, asking nothing), no sub-agent or background task running, no tab
  // showing it — has its process ended and is kept (close keep), dormant: the orbit still shows it, a click wakes it
  // (~7 s, its history from the last compaction). 0: never. Looked at once a minute.
  const atWork = (s) => s.items.some((i) => i.agent?.state === "running" || i.task?.state === "running");
  function park() {
    const after = parkAfterMs();
    if (!after) return;
    for (const s of [...sessions.values()]) {
      if (s.status !== "idle" || !s.sessionId || s.clients.size) continue;
      if (atWork(s)) continue;
      const quiet = now() - Math.max(Date.parse(s.lastAt ?? s.startedAt), Date.parse(s.since ?? s.startedAt));
      if (quiet < after) continue;
      console.log(`[sessions] parked "${s.title ?? s.key}" after ${Math.round(quiet / 60_000)} min idle: its process ended, a click wakes it`);
      close(s.key, { keep: true });
    }
  }
  setInterval(park, parkEveryMs).unref();
  // A sub-agent or a background command of the session's still at work, its turn over or not: its end wakes the
  // session for a turn of its own (selfStart) — the work a job of the operator's waits for (assistant/operator.js).
  const inBackground = (key) => atWork(get(key));

  // The models of a provider for a session on the other one (its picker): what the last session there listed, else
  // a short-lived look — an ACP agent opens a session and closes it, Claude Code answers before any prompt.
  async function providerModels(provider, cwd) {
    if (modelCache.has(provider)) return modelCache.get(provider);
    if (provider === "claude") {
      const q = query({ prompt: inbox(), options: { cwd, settingSources: ["user", "project", "local"] } });
      try {
        const ms = await q.supportedModels();
        modelCache.set("claude", ms.map((m) => ({ value: m.value, name: m.displayName, description: m.description, resolved: m.resolvedModel ?? null, efforts: m.supportsEffort ? m.supportedEffortLevels ?? EFFORTS : [] })));
      } finally { q.close?.(); }
    } else {
      const def = agentDef(provider);
      const a = new Agent(def, { cwd, onPermission: () => false });
      try {
        await a.start();
        await a.newSession();
        modelCache.set(provider, modelsOf(a.models, def.efforts));
      } finally { a.close(); }
    }
    return modelCache.get(provider);
  }

  // A tab's stream: a snapshot, then each change. Its rev is the session's now (what the client has once it took it).
  // since / from (the phone's chat came back to megabytes of snapshot in 30 kB parts): a client that
  // has this session's items up to rev `since`, from the item `from` on (none: from the first) — a page's cache, or the
  // chat the orbit's host follows again after a rest — gets only what came or changed after since from there on, and
  // every text still streaming (its text so far); `since` in the snapshot says it is such a delta. A cursor this session
  // cannot answer — another key's rev (a resume, a wake: a new key), an item it has not — gets the whole snapshot.
  // whole: the ids of items the client holds cut (the phone's cache keeps long ones short) — they come again too.
  // What it said to be heard and no page has asked the sound of (speaking): only what is not old yet. A page that comes back
  // after a restart says it then.
  const UNSAID_MS = 3 * 60_000;
  const unsaidOf = (s) => [...s.unsaid].filter((id) => Date.now() - Date.parse(itemOf(s, id)?.at) < UNSAID_MS);
  const speaking = (key, id) => { get(key).unsaid.delete(id); };
  function attach(key, res, { since = null, from = null, whole = [] } = {}) {
    const s = get(key);
    s.clients.add(res);
    const start = from == null ? 0 : s.index.get(from);
    const delta = Number.isInteger(since) && since >= 0 && since <= s.rev && start !== undefined;
    const again = new Set(whole);
    const items = delta ? s.items.slice(start).filter((i) => i.rev > since || s.live.has(i.id) || again.has(i.id)) : s.items;
    // An item still streaming carries the text streamed so far (its own says ""): exactly up to now, the next delta goes on.
    sse(res, "snapshot", {
      meta: meta(s), items: items.map((i) => (s.live.has(i.id) ? { ...i, text: s.live.get(i.id) } : i)), bookmarks: s.sessionId ? bookmarks.of(s.sessionId) : [],
      rev: s.rev, ...(delta && { since }), ...(unsaidOf(s).length && { unsaid: unsaidOf(s) }),
    });
    const ping = setInterval(() => res.write(": ping\n\n"), 25000);
    return () => { clearInterval(ping); s.clients.delete(res); };
  }

  // A pin on one of their prompts or Claude's replies, or taken off: kept by the session's id, so it
  // holds over a restart and a resume (the ids a transcript reads back under: onMessage, send). Every tab on the session
  // hears the new list ("bookmarks"; the snapshot carries it).
  function pin(key, id, pinned) {
    const s = get(key);
    if (!s.sessionId) throw fail(409, "the session has no transcript yet");
    if (pinned) {
      const it = itemOf(s, id);
      if (!it || (it.kind !== "user" && it.kind !== "text")) throw fail(400, "only a prompt or a reply can be pinned");
      if (it.streaming) throw fail(409, "the reply is still being written");
      bookmarks.pin(s.sessionId, it);
    } else bookmarks.unpin(s.sessionId, id);
    emit(s, "bookmarks", bookmarks.of(s.sessionId));
    return bookmarks.of(s.sessionId);
  }
  const mediaOf = (sessionId, name) => shots.media(sessionId, name);
  const pinsOf = (key) => { const s = get(key); return s.sessionId ? bookmarks.of(s.sessionId) : []; };

  const list = () => [...sessions.values()].map(meta);
  const hosts = (sessionId) => [...sessions.values()].some((s) => !s.ended && s.sessionId === sessionId);

  // A session at a glance (the orbit's card): what it does or asks now, else what it said last.
  function digest(s) {
    const last = (pred) => { for (let i = s.items.length - 1; i >= 0; i--) if (pred(s.items[i])) return s.items[i]; return null; };
    const ask = last((i) => i.kind === "ask" && i.state === "open");
    const tool = last((i) => i.kind === "tool");
    const said = last((i) => (i.kind === "text" && i.text) || i.kind === "user");
    const what = (t) => {
      const i = t.input ?? {};
      return t.agent?.summary || i.description || i.command || (i.file_path ? path.basename(i.file_path) : null) || i.pattern || i.url || "";
    };
    const question = ask && (ask.tool === "AskUserQuestion" ? ask.input?.questions?.[0]?.question : ask.title || `Wants to use ${ask.tool}`);
    const now = s.status === "working" && tool?.state === "running" ? `${tool.name} · ${what(tool)}` : null;
    const line = (t) => String(t ?? "").replace(/\s+/g, " ").trim().slice(0, 160) || null;
    // Its sub-agents at work (the card's chip): how many, and since when the longest has run.
    const running = s.items.filter((i) => i.agent?.state === "running");
    const agents = running.length ? { running: running.length, since: running.map((i) => i.agent.startedAt).sort()[0] } : null;
    return {
      ...meta(s), rev: undefined, models: undefined, providers: undefined, modeChoices: undefined, since: s.since ?? s.startedAt, lastAt: s.lastAt ?? s.startedAt, agents,
      tail: line(question ?? now ?? (s.status === "idle" ? saidLast(s) : null) ?? said?.text),
      ask: ask ? { id: ask.id, tool: ask.tool, question: line(question), detail: line(ask.input?.command ?? ask.input?.file_path ?? ask.input?.url), options: ask.tool === "AskUserQuestion" ? null : ["Allow", "Deny"] } : null,
    };
  }
  const overview = () => [...sessions.values()].map(digest);
  // fn(key, event) on every change of any session ("delta": a streamed token, "item", "meta"); returns the unsubscribe.
  const onChange = (fn) => { watchers.add(fn); return () => watchers.delete(fn); };

  // The kept sessions no process runs (a Kepler restart ended it), and one of them started again as it ran: its model,
  // effort and mode, its browser, on its own transcript.
  const dormant = () => [...kept.values()].filter((k) => ![...sessions.values()].some((s) => s.sessionId === k.sessionId));
  // waking(): those on their way — a page that shows one waits for it instead of taking it for gone.
  const onTheWay = new Map(), waking = () => [...onTheWay.keys()]; // session id → its start
  async function wake(sessionId) {
    const k = kept.get(sessionId);
    if (!k) throw fail(404, `Kepler keeps no session ${sessionId}`);
    // Woken from two sides at once (a tap, another session's answer): one start for both, not two processes on one transcript.
    if (!onTheWay.has(sessionId)) onTheWay.set(sessionId, startAgain(sessionId, k).finally(() => onTheWay.delete(sessionId)));
    return onTheWay.get(sessionId);
  }
  function startAgain(sessionId, k) {
    // A Claude session takes its name from Claude Code again (start); an ACP agent keeps none, Kepler does.
    return start({ cwd: k.cwd, provider: k.provider, model: k.model ?? undefined, permissionMode: k.permissionMode ?? undefined, effort: k.effort ?? undefined, resume: sessionId, title: k.provider === "claude" ? undefined : k.title ?? undefined, chrome: !!k.chrome, owner: !!k.owner });
  }
  // An ACP agent's own sessions for Open Session… (Copilot's there too — CLAUDE.md had it under "not
  // built yet"): one short look, initialize and session/list — no session opened, no premium request; ~3 s for Copilot,
  // so kept a minute. Its newest page less what Kepler ran there itself (a run's worktree, a probe in the temp folder).
  // Copilot loads any of them (loadSession), so Open Session… resumes one as a Claude session is.
  // One look at a time, shared by whoever asks meanwhile (else each cache miss would start a process of its own); one
  // that hangs is stopped after ACP_LOOK_MS, its process killed — the route says why in its errors, Claude's list comes.
  const acpLooks = new Map(); // provider → { at, list }
  const acpReads = new Map(); // provider → the look under way
  async function recentAcp(provider, limit = 30) {
    const seen = acpLooks.get(provider);
    if (seen && Date.now() - seen.at < 60_000) return seen.list;
    if (!acpReads.has(provider)) acpReads.set(provider, lookAcp(provider, limit).finally(() => acpReads.delete(provider)));
    return acpReads.get(provider);
  }
  async function lookAcp(provider, limit) {
    const def = agentDef(provider);
    if (!isAcp(def)) throw fail(400, `${provider} is not an ACP agent`);
    const a = new Agent(def, { cwd: process.cwd(), onPermission: () => false });
    let found, late = false;
    // Stopping it fails what waits on it (AcpAgent.close).
    const timer = setTimeout(() => { late = true; a.close(); }, ACP_LOOK_MS);
    try {
      await a.start();
      found = await a.listSessions();
    } catch (e) {
      throw late ? fail(504, `${def.label} did not list its sessions within ${ACP_LOOK_MS / 1000} s`) : e;
    } finally { clearTimeout(timer); a.close(); }
    const list = found.filter((x) => x.cwd && !own(x.cwd) && !temp(x.cwd) && !keplerRun(x.cwd)).slice(0, limit).map((x) => ({
      sessionId: x.sessionId, provider, title: short(String(x.title ?? "").replace(/^#+\s*/, ""), 120) || x.sessionId, cwd: x.cwd,
      gitBranch: null, lastModified: Date.parse(x.updatedAt) || 0,
    }));
    acpLooks.set(provider, { at: Date.now(), list });
    return list;
  }

  // A dormant session let go (the orbit's ×); its transcript stays for Resume. One that runs is ended instead (close).
  function forget(sessionId) {
    if (!dormant().some((k) => k.sessionId === sessionId)) throw fail(404, `no dormant session ${sessionId}`);
    kept.delete(sessionId);
    store.save([...kept.values()]);
  }

  // An edit of the session's in VS Code's diff editor (the chat's Open diff): an open question's proposal — its Accept
  // and Reject answer it —, or a change made (a tool call done; its own id each time, the file read anew).
  function showDiff(key, id) {
    const s = get(key), it = itemOf(s, id);
    const open = it?.kind === "ask" && it.state === "open" && EDIT_TOOLS.has(it.tool);
    const made = it?.kind === "tool" && it.state === "done" && EDIT_TOOLS.has(it.name);
    if (!open && !made) throw fail(404, "no edit to show there");
    const diff = open ? askDiff({ id, key, tool: it.tool, input: it.input, cwd: s.cwd })
      : changeDiff({ id: `${id}@${Date.now().toString(36)}`, tool: it.name, input: it.input, cwd: s.cwd, original: s.originals.get(id) });
    if (!ide.showDiff(diff)) throw fail(409, "No VS Code window is connected to Kepler: the diff opens there.");
    if (open) s.asks.get(id).diff = true; // its answer closes it (openAsk)
  }

  // ── What a round changed (the chat's diff viewer) ──
  // The rounds kept, newest last; the one running flagged.
  const roundList = (key) => ({ key, rounds: rounds.list(get(key)) });

  // The chat's items of rounds from..to: from the first one's prompt to the next round's (a round's own messages
  // between). null when the prompt is not in the chat (read back from its last compaction on).
  function roundItems(s, from, to) {
    const i0 = s.index.get(s.rounds.find((r) => r.n === from)?.promptId);
    if (i0 === undefined) return null;
    const next = s.rounds.find((r) => r.n === to + 1), i1 = next ? s.index.get(next.promptId) ?? s.items.length : s.items.length;
    return s.items.slice(i0, i1);
  }
  // A round drawn (assistant/roundSketch.js). roundAt: the round a chat item belongs to — the last whose prompt comes at or
  // before it. roundStory: what the round was — its prompt, the session's words in it, the files it changed and its commits
  // (the files left out, with the reason, when the round store cannot tell them). setRoundSketch: its picture, kept and
  // told to whoever follows the session.
  function roundAt(key, id) {
    const s = get(key), at = s.index.get(id);
    if (at === undefined) throw fail(404, "no such item in this session");
    const r = (s.rounds ?? []).filter((x) => { const i = s.index.get(x.promptId); return i !== undefined && i <= at; }).at(-1);
    if (!r) throw fail(404, "this part of the chat belongs to no round Kepler kept");
    return { n: r.n, promptId: r.promptId };
  }
  async function roundStory(key, n) {
    const s = get(key), r = (s.rounds ?? []).find((x) => x.n === n);
    if (!r) throw fail(404, `no round ${n} kept for this session`);
    if (!r.endedAt) throw fail(409, `round ${n} still runs — draw it once it is done`);
    const texts = (roundItems(s, n, n) ?? []).filter((i) => i.kind === "text" && i.text?.trim()).map((i) => i.text.trim());
    let files = [], commits = [], filesError = null;
    try {
      const c = await roundFiles(key, n);
      files = c.files.map(({ path: p, status, adds, dels }) => ({ path: p, status, adds, dels }));
      commits = (c.commits ?? []).map(({ subject }) => subject);
    } catch (e) { filesError = e.message; }
    return { n, prompt: r.prompt, texts, files, commits, filesError, title: s.title ?? null };
  }
  // A round's review (assistant/roundReview.js): its changes by intent, with the files' contents read to tell the
  // mechanical ones (the first REVIEW_DIFFS files; one that cannot be read is simply not judged mechanical), and what its
  // reader marked understood (kept with the last round of the range).
  async function roundReview(key, from, to = from) {
    const s = get(key);
    const c = await roundFiles(key, from, to);
    const items = roundItems(s, from, to) ?? [];
    const agents = new Map(items.filter((i) => i.kind === "tool" && i.agent).map((i) => [i.id, i.input?.description ?? i.input?.subagent_type ?? ""]));
    const diffs = new Map();
    for (const f of c.files.slice(0, REVIEW_DIFFS)) {
      const d = await rounds.file(s, from, to, f.file).catch(() => null);
      if (typeof d?.before === "string" && typeof d?.after === "string") diffs.set(f.file, d);
    }
    const last = (s.rounds ?? []).find((x) => x.n === to);
    return { key, from, to, live: c.live, ...reviewOf({ files: c.files, items, diffs, agents, approved: last?.review?.ok ?? [] }), hints: c.hints ?? [], reads: c.reads ?? [], commits: c.commits ?? [] };
  }
  function setReviewed(key, n, id, on) {
    if (typeof id !== "string" || !id) throw fail(400, "review: { id } of an intent");
    return { key, n, ok: rounds.setReviewed(get(key), n, id, !!on) };
  }
  // A round's items (its map, assistant/sessionMap.js): from its prompt to the next round's; none for one read back
  // without its prompt.
  const roundItemsOf = (key, from, to = from) => roundItems(get(key), from, to) ?? [];
  function setRoundSketch(key, n, sketch) {
    const s = get(key);
    tellRound(s, rounds.setSketch(s, n, sketch));
  }
  // Claude's last words before a step: the last paragraph of the text before it.
  const lastWords = (text) => { const p = String(text ?? "").trim().split(/\n\s*\n/).pop().replace(/\s+/g, " ").trim(); return p.length > 240 ? `${p.slice(0, 239)}…` : p; };
  // Who changed what in the rounds: each file's edits as steps (numbered in order, Claude's words before each, the new
  // texts — the viewer finds a step's hunks by them), the commands run, the files a sub-agent edited (by name).
  function attribution(s, from, to) {
    const items = roundItems(s, from, to);
    const steps = new Map(), agentEdits = new Map(); // a file (its path, or its name) → the Agent call whose sub-agent edited it
    let n = 0, commands = 0, why = null;
    for (const it of items ?? []) {
      if (it.kind === "user") { why = null; continue; }
      if (it.kind === "text") { why = lastWords(it.text) || why; continue; }
      if (it.kind !== "tool") continue;
      if (ROUND_COMMANDS.has(it.name)) commands++;
      // By its path where the call kept one, else by its name (a call from before calls kept their file).
      for (const c of it.agent?.calls ?? []) if (ROUND_EDITS.has(c.name)) { agentEdits.set(String(c.label).toLowerCase(), it.id); if (c.file) agentEdits.set(samePath(c.file), it.id); }
      const f = it.input?.file_path ?? it.input?.notebook_path;
      if (!ROUND_EDITS.has(it.name) || typeof f !== "string" || it.state === "error") continue;
      const k = samePath(path.resolve(s.cwd, f));
      const texts = it.name === "Write" ? null : (it.name === "MultiEdit" ? it.input.edits ?? [] : [it.input]).map((e) => String(e.new_string ?? "").slice(0, 4000));
      if (!steps.has(k)) steps.set(k, []);
      steps.get(k).push({ id: it.id, tool: it.name, step: ++n, why, at: it.at ?? null, texts });
    }
    return { steps, agentEdits, commands, attributed: !!items };
  }
  // The files rounds from..to changed, in the order Claude edited them (a sub-agent's next, then what no edit tool of
  // the session did — a command's, or another's in the same checkout), each with its steps.
  async function roundFiles(key, from, to = from) {
    const s = get(key);
    const c = await rounds.changes(s, from, to);
    const { steps, agentEdits, commands, attributed } = attribution(s, from, to);
    const rank = { edit: 0, agent: 1, other: 2 };
    const files = c.files.map((f) => {
      const own = steps.get(samePath(f.file)) ?? [];
      const agent = own.length ? null : agentEdits.get(samePath(f.file)) ?? agentEdits.get(path.basename(f.file).toLowerCase()) ?? null;
      return {
        file: f.file, path: f.path, repo: f.repo, status: f.status, from: f.from, adds: f.adds, dels: f.dels, a: f.a, b: f.b,
        steps: own.map(({ texts, ...x }) => x), by: own.length ? "edit" : agent ? "agent" : "other", ...(agent && { agent }),
      };
    });
    const first = (f) => f.steps[0]?.step ?? Infinity;
    files.sort((a, b) => rank[a.by] - rank[b.by] || first(a) - first(b) || a.file.localeCompare(b.file));
    const rs = s.rounds.filter((r) => r.n >= from && r.n <= to).map((r) => ({ n: r.n, prompt: r.prompt, promptId: r.promptId, startedAt: r.startedAt, endedAt: r.endedAt }));
    const { lanes, reads, hints: usually } = await roundMap(s, from, to, c.files, steps);
    return { key, from, to, live: c.live, rounds: rs, files, commits: c.commits, errors: c.errors, commands, attributed, lanes, reads, hints: usually };
  }

  // The round as a map (the diff viewer's Map view, media/diff.js): its steps in order on a lane per hand — the session's
  // own and each sub-agent's it started —, the files it only read, and what usually changes with the changed ones but
  // was not touched (hints). Steps: { i (the order over all lanes), id, jump (the chat's item: a sub-agent's call goes
  // to its Agent call), kind (read search edit new bash agent web other), file, label, step (an edit's number) }. A
  // sub-agent's lane holds the calls its item keeps (the last CALLS_KEPT; earlier: how many came before them, and the
  // steps past STEPS_SHOWN); a round read back from its transcript has no sub-agent calls, nor one whose prompt is no
  // longer in the chat (read back from its last compaction) any steps.
  async function roundMap(s, from, to, changed, steps) {
    const items = roundItems(s, from, to);
    if (!items) return { lanes: [], reads: [], hints: [] };
    const sames = new Map(), same = (p) => { let k = sames.get(p); if (k === undefined) sames.set(p, k = samePath(p)); return k; };
    const status = new Map(changed.map((f) => [same(f.file), f.status]));
    const numbered = new Map();
    for (const list of steps.values()) for (const x of list) numbered.set(x.id, x.step);
    const live = !s.rounds.find((r) => r.n === to)?.endedAt;
    const quiet = (at) => now() - Date.parse(at ?? 0) > QUIET_MS;
    const main = { id: "main", name: "Main session", type: null, state: !live ? "done" : s.asks.size ? "waits" : quiet(s.lastAt) ? "quiet" : "working", earlier: 0, steps: [] };
    const lanes = [main], all = [];
    for (const it of items) {
      if (it.kind !== "tool") continue;
      all.push({
        lane: main, id: it.id, jump: it.id, kind: AGENT_TOOLS.has(it.name) ? "agent" : callKind(it.name), file: callFile(s.cwd, it.name, it.input), label: callLabel(it.name, it.input),
        error: it.state === "error", at: it.at, step: numbered.get(it.id), command: ROUND_COMMANDS.has(it.name) && SHELL_READS.test(it.input?.command ?? "") ? it.input.command : null,
      });
      const a = it.agent;
      if (!a) continue;
      const lane = {
        id: it.id, name: short(it.input?.description || a.type || "Sub-agent", 40), type: a.type,
        state: a.state === "running" ? (quiet(a.calls.at(-1)?.at ?? a.startedAt) ? "quiet" : "working") : a.state, earlier: Math.max(0, a.count - a.calls.length), steps: [],
      };
      lanes.push(lane);
      for (const c of a.calls) all.push({ lane, id: c.id, jump: it.id, kind: c.kind, file: c.file ?? null, label: c.label, error: c.state === "error", at: c.at });
    }
    // In the order they began: a sub-agent's calls between the session's own (a time lacking: the step before it's).
    let t = 0;
    const order = all.map((x, seq) => ({ x, seq, t: (t = Date.parse(x.at) || t) })).sort((p, q) => p.t - q.t || p.seq - q.seq).map((o) => o.x);
    // A file's first edit made it, when the round added it.
    const edited = new Set();
    for (const x of order) {
      if (x.kind !== "edit" || !x.file || x.error) continue;
      const k = same(x.file);
      if (!edited.has(k) && status.get(k) === "A") x.kind = "new";
      edited.add(k);
    }
    // What was only read: a Read's file, a search's when it searched one file (not a folder) — of every step, shown or not.
    // A shell command of the session's that reads (cat, Get-Content, grep, Select-String…): the files it names — by a
    // whole path, or one from the session's folder (commandPaths) — that are files.
    const shellNamed = new Map(order.filter((x) => x.command).map((x) => [x, commandPaths(x.command, s.cwd)]));
    const searched = [...new Set([...order.filter((x) => x.kind === "search" && x.file).map((x) => x.file), ...[...shellNamed.values()].flat()])].slice(0, 60);
    const oneFile = new Set((await Promise.all(searched.map((f) => fs.promises.stat(f).then((st) => (st.isFile() ? f : null), () => null)))).filter(Boolean));
    const read = new Map();
    const readBy = (x, file) => {
      if (status.has(same(file))) return;
      const k = same(file);
      if (!read.has(k)) { if (read.size >= READS_SHOWN) return; read.set(k, { file, lanes: [] }); }
      const r = read.get(k);
      if (!r.lanes.includes(x.lane.id)) r.lanes.push(x.lane.id);
    };
    for (const x of order) {
      if (x.file && (x.kind === "read" || (x.kind === "search" && oneFile.has(x.file)))) readBy(x, x.file);
      for (const f of shellNamed.get(x) ?? []) if (oneFile.has(f)) readBy(x, f);
    }
    // Each as the diff names its files: its repo's name and its path there, or its whole path outside the round's repos
    // (the session's own repo known once the round's start found it).
    const rs = s.rounds.filter((r) => r.n >= from && r.n <= to);
    await Promise.all(rs.map((r) => r.ready));
    const roots = [...new Set(rs.flatMap((r) => r.repos.map((x) => x.root)))]
      .map((root) => ({ root, k: same(root) + path.sep })).sort((a, b) => b.k.length - a.k.length);
    const real = (p) => { try { return fs.realpathSync.native(p); } catch { return p; } };
    // A repo the round took no state of (only read, in a folder of repos): found by its .git (gitRoot, cached).
    const place = (file) => {
      const k = same(file);
      let r = roots.find((x) => k.startsWith(x.k));
      if (!r) { const root = gitRoot(path.resolve(file)); if (root && k.startsWith(same(root) + path.sep)) r = { root, k: same(root) + path.sep }; }
      if (!r) return { repo: null, path: file };
      const rel = path.relative(real(r.root), real(file));
      return { repo: path.basename(r.root), path: (rel.startsWith("..") ? k.slice(r.k.length) : rel).split(path.sep).join("/") };
    };
    const reads = [...read.values()].map((r) => ({ file: r.file, ...place(r.file), lanes: r.lanes }));
    // A step's file in the spelling of the file it is on the map (git's for a changed one, its first read's): the
    // viewer matches them as they are.
    const spelled = new Map([...[...read].map(([k, r]) => [k, r.file]), ...changed.map((f) => [same(f.file), f.file])]);
    for (const x of order.slice(0, Math.max(0, order.length - STEPS_SHOWN))) x.lane.earlier++;
    order.slice(-STEPS_SHOWN).forEach((x, i) => x.lane.steps.push({
      i, id: x.id, jump: x.jump, kind: x.kind, file: x.file && (spelled.get(same(x.file)) ?? x.file), label: x.label, ...(x.step && { step: x.step }), ...(x.error && { error: true }),
    }));

    // What usually changes with the changed files and was neither changed nor read; none where the atlas knows nothing.
    let usually = [];
    const inRepos = changed.filter((f) => f.repo);
    if (inRepos.length) {
      try { usually = await hints(inRepos.map((f) => ({ repo: f.repo, path: f.path, file: f.file, root: f.root }))); }
      catch (e) { console.warn(`[rounds] what usually changes along was not read: ${e.message}`); }
    }
    const shown = usually.filter((h) => !status.has(same(h.file)) && !read.has(same(h.file)));
    const hintsOut = shown.map((h) => ({
      file: h.file, path: h.path, repo: h.repo, kind: h.kind, name: h.name, share: Math.round(Math.min(1, h.share) * 100) / 100, support: h.support, with: h.of?.path ?? null,
    }));
    // An ended round's hints, once: what it showed is the hint, the commits after it say whether it was right. A range
    // of rounds is no round of its own; a running one may still change what it shows.
    const round = `${s.sessionId ?? s.key}:${to}`;
    if (from === to && !live && shown.length && !hinted.has(round)) {
      hinted.add(round);
      Promise.resolve(recordHint({ round, files: inRepos.map((f) => ({ repo: f.repo, path: f.path })), predicted: shown.map((h) => h.key).filter(Boolean) }))
        .catch((e) => console.warn(`[rounds] the round's hints were not kept for the atlas: ${e.message}`));
    }
    return { lanes, reads, hints: hintsOut };
  }
  // One of them whole: both sides and its steps with their new texts.
  async function roundFile(key, from, to, file) {
    const s = get(key);
    const f = await rounds.file(s, from, to, file);
    return { key, from, to, ...f, steps: attribution(s, from, to).steps.get(samePath(f.file)) ?? [] };
  }

  // A session's slash commands, as start() asked them (waiting for that answer if it has not come yet). An ACP agent's
  // are none here: Copilot's ACP offers no command list the composer could show.
  async function commands(key) {
    const s = get(key);
    return s.driver ? [] : s.commands;
  }

  // A session's open questions as asked (the operator answers them), and its latest words after an item.
  const asksOf = (key) => [...get(key).asks.keys()].map((id) => itemOf(get(key), id)).filter(Boolean);
  // After a message sent while it worked: since a request took it in. Until then nothing is — the words that end the turn
  // before it went out as its answer, to another Kepler too (2026-12-24).
  function itemsAfter(key, id) {
    const s = get(key), from = s.takenAt.get(id) ?? id;
    if (s.queued.has(id)) return [];
    return s.items.slice(from ? s.items.findIndex((x) => x.id === from) + 1 : 0);
  }

  // What a turn wrote (the chat's read-aloud on its Done line, assistant/sessionReadout.js): its replies since the turn
  // before it ended, in order — the result's id names the turn.
  function turnText(key, id) {
    const s = get(key), at = s.index.get(id);
    if (at === undefined || s.items[at].kind !== "result") throw fail(404, "no such turn in this session");
    let from = at;
    while (from > 0 && s.items[from - 1].kind !== "result") from--;
    const text = s.items.slice(from, at).filter((i) => i.kind === "text" && i.text?.trim()).map((i) => i.text.trim()).join("\n\n");
    if (!text) throw fail(409, "the turn wrote nothing to read");
    return text;
  }

  // Whether an item is spoken as written: what Claude said through its say tool, an answer written to be heard.
  const saidAsWritten = (key, id) => { const item = itemOf(get(key), id); return !!(item?.said || item?.heard); };

  // A text while Claude writes it: { text, ended } — all of it so far — whenever there is more, the last one ended. A turn
  // cut off in the middle of it ends it too.
  async function* writtenOf(key, id) {
    const s = get(key);
    if (itemOf(s, id)?.kind !== "text") throw fail(404, "no such text in this session");
    let wake = null, over = false, told = null;
    const stop = onChange((of, event, data) => {
      if (of !== key) return;
      if (event === "item" && data.kind === "result") over = true;
      wake?.();
    });
    try {
      for (;;) {
        const item = itemOf(s, id), ended = !item.streaming || over || !!s.ended;
        const text = item.streaming ? s.live.get(id) ?? item.text : item.text;
        if (ended || text !== told) {
          told = text;
          yield { text, ended };
          if (ended) return;
        } else await new Promise((r) => { wake = r; });
      }
    } finally { stop(); }
  }

  // What to say aloud of an item (setVoice): a text, a question and its choices, or — for a turn's result — what the
  // turn wrote after the item `after`, said already. "" when that is nothing.
  function spokenOf(key, id, after = null) {
    const s = get(key), at = s.index.get(id), item = s.items[at];
    if (!item) throw fail(404, "no such item in this session");
    if (item.kind === "text") return item.text?.trim() ?? "";
    if (item.kind === "ask") {
      // With the words that led to it, unless they were said.
      const before = s.items.slice(0, at).findLast((i) => i.kind === "text" || i.kind === "user" || i.kind === "result" || i.id === after);
      const lead = before?.kind === "text" && before.id !== after ? `${before.text.trim()}\n\n` : "";
      if (item.tool === "AskUserQuestion") return `${lead}Questions to the owner, waiting for the answer:\n${(item.input?.questions ?? []).map((q) => `${q.question}\n${(q.options ?? []).map((o) => `- ${o.label}`).join("\n")}`).join("\n\n")}`;
      if (item.tool === "ExitPlanMode") return `${lead}A plan, waiting for the owner's OK:\n${item.input?.plan ?? ""}`;
      return `${lead}Waiting for the owner's OK in the chat: ${item.title ?? `use ${item.tool}`}. ${item.description ?? ""}`;
    }
    if (item.kind !== "result") throw fail(400, "nothing to say aloud");
    let from = at;
    while (from > 0 && s.items[from - 1].kind !== "result" && s.items[from - 1].id !== after) from--;
    return s.items.slice(from, at).filter((i) => i.kind === "text" && i.text?.trim()).map((i) => i.text.trim()).join("\n\n");
  }

  // A transcript's last words (a job cut off by a restart, assistant/operator.js recover): the last text the session
  // wrote at its top level, read from disk — the session is gone by then. null when it wrote none.
  async function transcriptLastWords(sessionId, cwd) {
    const history = await getSessionMessages(sessionId, { dir: cwd });
    for (let i = history.length - 1; i >= 0; i--) {
      const m = history[i];
      if (m.type !== "assistant" || m.parent_tool_use_id) continue;
      const text = textsOf(m.message?.content).join("\n").trim();
      if (text) return text;
    }
    return null;
  }

  // Fork from here (the owner; the CLI's /fork, at any reply): the transcript up to the reply's entry copied into
  // a new session (the SDK's forkSession: new uuids, the chain kept, no undo history), started here resumed on it with
  // this one's settings — the original goes on untouched. Claude sessions only.
  async function fork(key, id) {
    const s = get(key);
    if (s.provider !== "claude") throw fail(400, "only a Claude session forks");
    if (!s.sessionId) throw fail(409, "the session has no transcript yet");
    const uuid = s.entries.get(id);
    if (!uuid) throw fail(404, "no such reply to fork from");
    const { sessionId } = await forkSession(s.sessionId, { dir: s.cwd, upToMessageId: uuid, title: `${s.title || "Session"} (fork)` });
    return start({ cwd: s.cwd, model: s.modelChoice ?? undefined, permissionMode: s.permissionMode ?? undefined, effort: s.effort ?? undefined, chrome: s.chrome, resume: sessionId, title: `${s.title || "Session"} (fork)` });
  }

  // Chrome on or off (the owner, in the session's settings panel): a start option of the CLI (--chrome), so the session
  // is started again on its own transcript with it — its model, effort and mode kept, under a new key (the chat follows,
  // as on Resume). Idle only: a turn under way would be cut off. Claude sessions only.
  async function setChrome(key, on) {
    const s = get(key);
    if (s.provider !== "claude") throw fail(400, "only a Claude session drives Chrome");
    if (!!s.chrome === !!on) throw fail(409, `Chrome is already ${on ? "on" : "off"} here`);
    if (s.status !== "idle") throw fail(409, "the session is at work: finish or stop its turn first");
    const opts = { cwd: s.cwd, model: s.modelChoice ?? undefined, permissionMode: s.permissionMode ?? undefined, effort: s.effort ?? undefined, chrome: !!on };
    if (!s.sessionId) { close(key); return start(opts); } // no transcript yet: a fresh one with it
    const sessionId = s.sessionId;
    close(key, { keep: true });
    return start({ ...opts, resume: sessionId });
  }

  return { mediaOf, start, send, answer, interrupt, background, stopTask, transcriptLastWords, setMode, setModel, setEffort, setVoice, setAway, setSpeaker, speakerOf, rename, close, attach, list, hosts, providerModels, commands, overview, onChange, dormant, wake, waking, speaking, forget, setChrome, asksOf, itemsAfter, inBackground, turnText, spokenOf, saidAsWritten, writtenOf, fork, showDiff, recentAcp, pin, pinsOf, roundList, roundFiles, roundFile, roundAt, roundStory, setRoundSketch, roundReview, setReviewed, roundItemsOf };
}

const host = createSessionHost();
export const { mediaOf, start, send, answer, interrupt, background, stopTask, transcriptLastWords, setMode, setModel, setEffort, setVoice, setAway, setSpeaker, speakerOf, rename, close, attach, list, hosts, providerModels, commands, overview, onChange, dormant, wake, waking, speaking, forget, setChrome, asksOf, itemsAfter, inBackground, turnText, spokenOf, saidAsWritten, writtenOf, fork, showDiff, recentAcp, pin, pinsOf, roundList, roundFiles, roundFile, roundAt, roundStory, setRoundSketch, roundReview, setReviewed, roundItemsOf } = host;

// The sessions on this machine, newest first, for Resume: not Kepler's own SDK calls (their cwd is data/sdk-home, as
// assistant/deck.js tells them apart), which run many a day.
const SDK_HOME = path.resolve("data", "sdk-home").replace(/\\/g, "/").toLowerCase();
const own = (cwd) => { const c = String(cwd ?? "").replace(/\\/g, "/").toLowerCase(); return c === SDK_HOME || c.startsWith(`${SDK_HOME}/`); };
const brief = (x) => ({
  sessionId: x.sessionId, title: x.customTitle || x.summary || x.firstPrompt || x.sessionId, cwd: x.cwd ?? null,
  gitBranch: x.gitBranch ?? null, lastModified: x.lastModified,
});
export async function recentSessions(limit = 30) {
  return (await listSessions({ limit: limit * 3 })).filter((x) => !own(x.cwd)).slice(0, limit).map(brief);
}

// The sessions the owner runs in Claude Code itself — the panel, a terminal — since a time: the orbit shows them from its
// start, before their hooks tell the deck of them. A transcript says who wrote it (its entrypoint:
// claude-vscode, cli; sdk-ts is Kepler — the session tab and its background runs, many a day). A VS Code window that
// opens touches the transcripts of its open tabs, so the last day holds their open ones. Not a session in the temp
// folder (a probe of the SDK) nor one without a folder.
const PROJECTS = path.join(os.homedir(), ".claude", "projects");
const TEMPS = [os.tmpdir(), fs.realpathSync.native(os.tmpdir())].map((d) => d.replace(/\\/g, "/").toLowerCase());
const temp = (cwd) => { const c = cwd.replace(/\\/g, "/").toLowerCase(); return TEMPS.some((t) => c === t || c.startsWith(`${t}/`)); };
// A run Kepler started (assistant/runs.js: a review, a verify) works in a worktree of its own under data/worktrees.
const RUNS = path.resolve("data", "worktrees").replace(/\\/g, "/").toLowerCase();
const keplerRun = (cwd) => cwd.replace(/\\/g, "/").toLowerCase().startsWith(`${RUNS}/`);
const files = new Map(); // sessionId → its transcript
function transcriptOf(sessionId, dirs) {
  if (files.has(sessionId)) return files.get(sessionId);
  const file = dirs().map((dir) => path.join(PROJECTS, dir, `${sessionId}.jsonl`)).find((f) => fs.existsSync(f)) ?? null;
  if (file) files.set(sessionId, file);
  return file;
}
const entrypoints = new Map(); // sessionId → its transcript's entrypoint (it never changes)
function entrypointOf(sessionId, dirs) {
  if (entrypoints.has(sessionId)) return entrypoints.get(sessionId);
  const file = transcriptOf(sessionId, dirs);
  if (!file) return null;
  const fd = fs.openSync(file, "r"), buf = Buffer.alloc(65536);
  let head;
  try { head = buf.toString("utf8", 0, fs.readSync(fd, buf, 0, buf.length, 0)); } finally { fs.closeSync(fd); }
  const e = /"entrypoint":"([^"]+)"/.exec(head)?.[1] ?? null;
  if (e) entrypoints.set(sessionId, e); // none yet (no prompt so far): looked at again next time
  return e;
}
// Who began a Claude Code session: cli, claude-vscode …, sdk-cli for `claude -p`, sdk-ts for a program with the Agent SDK; null while its
// transcript does not say so yet, or there is none (a fresh computer has no such folder).
export function madeBy(sessionId) {
  let all = null;
  return entrypointOf(sessionId, () => (all ??= fs.existsSync(PROJECTS) ? fs.readdirSync(PROJECTS) : []));
}
// A compaction's numbers for a resumed session (loadHistory): getSessionMessages hands the boundary over as a bare
// system entry, its subtype and compactMetadata dropped (SDK 0.3.317). Its line in the transcript, by uuid; null when
// it is not there.
async function compactionOf(sessionId, uuid) {
  let all = null;
  const file = transcriptOf(sessionId, () => (all ??= fs.readdirSync(PROJECTS)));
  return file ? compactionIn(file, uuid) : null;
}
// The lines of a transcript that hold one of needles, newest first: { line (parsed), at (its byte offset) }. Read from
// the end, in 4 MB pieces — what a resume looks for stands no further from the end than the conversation since its last
// compaction (a transcript runs to hundreds of MB). Whole lines only — a piece's first bytes belong to a line the piece
// before it begins; only the lines found are parsed.
async function* linesFromEnd(file, needles, piece) {
  const finds = needles.map((n) => Buffer.from(n)), fh = await fs.promises.open(file, "r");
  try {
    let end = (await fh.stat()).size, head = Buffer.alloc(0); // head: the bytes of a line the later piece began with
    while (end > 0) {
      const start = Math.max(0, end - piece), buf = Buffer.alloc(end - start);
      await fh.read(buf, 0, buf.length, start);
      const data = Buffer.concat([buf, head]), nl = data.indexOf(10);
      if (start > 0 && nl < 0) { head = data; end = start; continue; } // one line longer than a piece
      const from = start > 0 ? nl + 1 : 0, begins = new Set(); // where the lines found begin
      for (const f of finds) for (let at = data.indexOf(f, from); at >= 0; at = data.indexOf(f, at + f.length)) begins.add(data.lastIndexOf(10, at) + 1);
      for (const b of [...begins].sort((x, y) => y - x)) {
        const stop = data.indexOf(10, b);
        yield { line: JSON.parse(data.toString("utf8", b, stop < 0 ? data.length : stop)), at: start + b };
      }
      head = data.subarray(0, from);
      end = start;
    }
  } finally { await fh.close(); }
}
// The boundary heads what a resume reads: found by its uuid.
export async function compactionIn(file, uuid, piece = 4 << 20) {
  for await (const { line } of linesFromEnd(file, [`"uuid":"${uuid}"`], piece)) return line.subtype === "compact_boundary" ? line.compactMetadata ?? null : null;
  return null;
}
// What a resume reads of a transcript, parsed: its lines from the last compaction on, or all of them without one. The
// SDK's own read skips to a boundary only when the compaction kept no messages, and they all keep some now, so it took
// the whole file: a transcript of gigabytes would end the server at its heap limit on every wake, though only a
// little of it follows the last boundary. The messages a compaction keeps stand before its boundary: the read starts at the first of them.
export async function sinceCompaction(file, piece = 4 << 20) {
  let from = 0;
  for await (const { line, at } of linesFromEnd(file, ['"subtype":"compact_boundary"'], piece)) {
    if (line.type !== "system") continue; // the words in something else's line
    from = at;
    const kept = line.compactMetadata?.preservedMessages?.uuids?.[0] ?? line.compactMetadata?.preservedSegment?.headUuid;
    if (kept) for await (const head of linesFromEnd(file, [`"uuid":"${kept}"`], piece)) if (head.line.uuid === kept) { from = head.at; break; }
    break;
  }
  const lines = [];
  for await (const text of readline.createInterface({ input: fs.createReadStream(file, { start: from }), crlfDelay: Infinity })) {
    try { lines.push(JSON.parse(text)); } catch { /* a line a killed session left half written: the SDK skips it too */ }
  }
  return lines;
}
// The store getSessionMessages reads a resumed session from instead of its file (loadHistory). Only load is asked of it.
const sinceCompactionStore = (sessionId) => ({
  async load() {
    let all = null;
    const file = transcriptOf(sessionId, () => (all ??= fs.readdirSync(PROJECTS)));
    return file ? sinceCompaction(file) : null;
  },
});
// A resumed session's local commands' outputs (loadHistory): command uuid → { id, text, at }. Each output is a system
// line (local_command) whose parent is its command — /context's, /model's; /compact answers with a user line, a skill
// with its expansion, neither shown. uuids in transcript order: looked for down to the first command's own line,
// nothing that answers one stands before it.
async function commandOutputsOf(sessionId, uuids) {
  let all = null;
  const file = transcriptOf(sessionId, () => (all ??= fs.readdirSync(PROJECTS)));
  return file ? commandOutputsIn(file, uuids) : new Map();
}
export async function commandOutputsIn(file, uuids, piece = 4 << 20) {
  const wanted = new Set(uuids), out = new Map();
  for await (const { line } of linesFromEnd(file, [`"uuid":"${uuids[0]}"`, ...uuids.map((u) => `"parentUuid":"${u}"`)], piece)) {
    if (line.uuid === uuids[0]) break;
    // As the CLI hands it live (its assistant twin): the text in its tags; none when empty (/clear's), as live.
    const text = line.type === "system" && line.subtype === "local_command" && wanted.has(line.parentUuid)
      ? String(line.content ?? "").replace(/<(local-command-std(?:out|err))>([\s\S]*?)<\/\1>/g, "$2").trim() : "";
    if (text) out.set(line.parentUuid, { id: line.uuid, text, at: line.timestamp });
  }
  return out;
}

// The last reply of a session no process runs, as the list shows it: found from the transcript's end.
async function lastReplyOf(sessionId) {
  let all = null;
  const file = transcriptOf(sessionId, () => (all ??= fs.readdirSync(PROJECTS)));
  return file ? lastReplyIn(file) : null;
}
export async function lastReplyIn(file, piece = 4 << 20) {
  for await (const { line } of linesFromEnd(file, ['"type":"assistant"'], piece)) {
    if (line.type !== "assistant" || line.isSidechain) continue;
    const said = saidLine(textsOf(line.message?.content).join("\n\n"));
    if (said) return said;
  }
  return null;
}

export async function claudeCodeSessions(since) {
  let all = null;
  const dirs = () => (all ??= fs.readdirSync(PROJECTS));
  // Newest first; 80 reach back two days or more.
  return (await listSessions({ limit: 80 }))
    .filter((x) => x.lastModified >= since && x.cwd && !own(x.cwd) && !temp(x.cwd))
    .filter((x) => { const e = entrypointOf(x.sessionId, dirs); return !!e && !e.startsWith("sdk-"); })
    .map(brief);
}

// The repository a session works in, not the folder it runs in (a multi-root VS Code window starts
// every panel session in its first folder, while the session works in another). From its whole transcript:
// each file it edited counts 3, each it read or searched 1, each repository path its shell commands name 1 (a long
// session's latest part may touch no repository file at all). A worktree counts as its repository;
// Claude Code's own files (~/.claude, a repository here) and the temp folder (scratchpads) are no one's work.
// The file system is asked once per folder: a path under a repository already found is that repository's (a worktree
// inside one, .wt/, is the same repository), and a file (a name with an extension) holds no .git — a transcript names
// tens of thousands of paths, and a look at each held the server for seconds.
const roots = new Map(); // a folder, lower case → its git root (null: none)
const found = []; // [git root lower case + separator, git root]
function gitRoot(p) {
  const k = p.toLowerCase();
  if (roots.has(k)) return roots.get(k);
  let best = null;
  for (const [low, root] of found) if (k.startsWith(low) && (!best || low.length > best[0].length)) best = [low, root];
  if (best) return best[1];
  const up = path.dirname(p), dotGit = path.join(p, ".git");
  let root = null;
  if (!/\.[a-z0-9]{1,8}$/i.test(path.basename(p)) && fs.existsSync(dotGit)) {
    const linked = fs.statSync(dotGit).isFile() ? /^gitdir:\s*(.+?)[\\/]\.git[\\/]worktrees[\\/]/m.exec(fs.readFileSync(dotGit, "utf8"))?.[1] : null;
    root = linked ? path.resolve(linked) : p;
    found.push([p.toLowerCase() + path.sep, root]);
  } else if (up !== p) root = gitRoot(up);
  roots.set(k, root);
  return root;
}
const NOT_WORK = [path.join(os.homedir(), ".claude"), os.tmpdir(), fs.realpathSync.native(os.tmpdir())].map((d) => d.toLowerCase());
// Only the local disk the repositories live on (their home's and Kepler's): a look on a network drive took up to 360 ms
// (13 s for one transcript, when a URL's "s://" read as drive S:).
const DRIVES = new Set([os.homedir(), process.cwd()].map((d) => /^([a-z]):/i.exec(d)?.[1]?.toLowerCase()).filter(Boolean));
function repoOfPath(p) {
  if (!path.isAbsolute(p)) return null;
  const full = path.resolve(p), low = full.toLowerCase(), drive = /^([a-z]):/.exec(low)?.[1];
  if (drive && !DRIVES.has(drive)) return null;
  if (NOT_WORK.some((d) => low === d || low.startsWith(d + path.sep))) return null;
  const root = gitRoot(full);
  return root ? path.basename(root) : null;
}
const STR = '("(?:[^"\\\\]|\\\\.)*")';
const EDITED = new RegExp(`"name":"(?:Edit|Write|MultiEdit|NotebookEdit)","input":\\{"(?:file_path|notebook_path)":${STR}`, "g");
const LOOKED = new RegExp(`"name":"(?:Read|Glob|Grep)","input":\\{[^}]*?"(?:file_path|path)":${STR}`, "g");
const SHELL = new RegExp(`"name":"Bash","input":\\{"command":${STR}`, "g");
// A command's paths: /c/… (Git Bash) or C:\… — not the "s://" of a URL (IN_SHELL, assistant/sessionRounds.js).
// Adds the repositories a piece of transcript (whole lines) works in to n (repo → score).
export function countRepos(text, n) {
  const add = (p, w) => { const r = repoOfPath(p); if (r) n[r] = (n[r] ?? 0) + w; };
  for (const m of text.matchAll(EDITED)) add(JSON.parse(m[1]), 3);
  for (const m of text.matchAll(LOOKED)) add(JSON.parse(m[1]), 1);
  for (const m of text.matchAll(SHELL)) for (const p of JSON.parse(m[1]).matchAll(IN_SHELL)) add(p[0].replace(/^\/([a-z])\//, "$1:/"), 1);
  return n;
}
// Counted once, then only what was appended — in 4 MB pieces in the background (370 MB read at once held the server
// 1.9 s) — and kept over restarts in data/session-repos.json (not under node --test), a session's for 14 days.
const REPOS_FILE = path.resolve("data", "session-repos.json");
const TALLY_KEEP_MS = 14 * 86_400_000;
const tallies = new Map(); // sessionId → { offset, n, at }
if (!process.env.NODE_TEST_CONTEXT && fs.existsSync(REPOS_FILE)) {
  try { for (const [id, t] of Object.entries(JSON.parse(fs.readFileSync(REPOS_FILE, "utf8")))) if (Date.now() - t.at < TALLY_KEEP_MS) tallies.set(id, t); }
  catch (e) { console.warn(`[sessions] ${REPOS_FILE} unreadable, counting afresh: ${e.message}`); }
}
export function sessionRepo(sessionId) {
  return Object.entries(tallies.get(sessionId)?.n ?? {}).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}
// That repo's folder, for a session whose own folder is no repo (a folder of repos): under its folder, beside it, or
// one the tallies met by that name. What a round measures a command in that names no repo (sessionRounds before).
function attributedRepo(s) {
  const name = s.sessionId && sessionRepo(s.sessionId);
  if (!name) return null;
  const places = [path.join(s.cwd, name), path.join(path.dirname(s.cwd), name), ...found.map(([, root]) => root).filter((root) => path.basename(root) === name)];
  return places.find((dir) => fs.existsSync(path.join(dir, ".git"))) ?? null;
}
async function tally(file, t) {
  const fh = await fs.promises.open(file, "r");
  try {
    const size = (await fh.stat()).size;
    if (size < t.offset) Object.assign(t, { offset: 0, n: {} }); // written anew
    const buf = Buffer.alloc(4 << 20);
    let carry = Buffer.alloc(0);
    for (let at = t.offset; at < size;) {
      const { bytesRead } = await fh.read(buf, 0, Math.min(buf.length, size - at), at);
      if (!bytesRead) break;
      at += bytesRead;
      const data = carry.length ? Buffer.concat([carry, buf.subarray(0, bytesRead)]) : buf.subarray(0, bytesRead);
      const cut = data.lastIndexOf(10); // whole lines only: a newline byte is never inside a UTF-8 character
      if (cut < 0) { carry = Buffer.from(data); continue; }
      countRepos(data.toString("utf8", 0, cut + 1), t.n);
      carry = Buffer.from(data.subarray(cut + 1));
      t.offset = at - carry.length;
    }
  } finally { await fh.close(); }
}
let tallying = null;
export function tallyRepos(sessionIds) {
  if (tallying) return tallying;
  tallying = (async () => {
    let all = null;
    const dirs = () => (all ??= fs.readdirSync(PROJECTS));
    for (const id of new Set(sessionIds)) {
      const file = id && transcriptOf(id, dirs);
      if (!file) continue;
      const t = tallies.get(id) ?? { offset: 0, n: {} };
      await tally(file, t);
      tallies.set(id, { ...t, at: Date.now() });
    }
    if (!process.env.NODE_TEST_CONTEXT) fs.writeFileSync(REPOS_FILE, JSON.stringify(Object.fromEntries(tallies)));
  })().finally(() => { tallying = null; });
  return tallying;
}
