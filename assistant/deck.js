// assistant/deck.js — Session Deck: the live state of the Claude Code sessions on
// this machine. Async http hooks in ~/.claude/settings.json post every
// UserPromptSubmit, PreToolUse (shell), PostToolUse, Stop and SessionEnd event as-is to
// /api/deck/events; this module keeps only what the deck shows. The VS Code
// extension follows over SSE (/api/deck/stream). In memory only: a restart
// starts empty, the transcripts (sessions/store.js) stay the record.

import path from "path";
import { isOrchestratedSession } from "../core/db.js";
import { REPO_ROOT, repoRoots } from "../core/workspace.js";

const MAX_ITEMS = 12;
const DROP_AFTER_MS = 12 * 3600_000; // sessions quiet this long leave the deck

// Kepler's own Claude runs load the user settings too, so their hooks post here:
// the internal SDK calls work in data/sdk-home (core/llm.js SDK_HOME_DIR), the
// runs Kepler starts (assistant/runs.js) are in session_runs. They are not the owner's sessions and stay off the deck.
const SDK_HOME = path.resolve("data", "sdk-home").replace(/\\/g, "/").toLowerCase();
const internal = new Map(); // session id -> last event (pruned like the sessions)
function isInternal(e) {
  const cwd = String(e.cwd ?? "").replace(/\\/g, "/").toLowerCase();
  if (internal.has(e.session) || cwd === SDK_HOME || cwd.startsWith(`${SDK_HOME}/`) || isOrchestratedSession(e.session)) {
    internal.set(e.session, e.at);
    return true;
  }
  return false;
}

// What a tool says about where the turn is: understand → plan → build → check → handoff.
const READ_TOOLS = new Set(["Read", "Grep", "Glob", "LS", "WebFetch", "WebSearch", "Task", "Agent"]);
const PLAN_TOOLS = new Set(["TodoWrite", "EnterPlanMode", "ExitPlanMode", "AskUserQuestion"]);
const EDIT_TOOLS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);
const SHELL_TOOLS = new Set(["Bash", "PowerShell"]);
const CHECK_RE =/\b(dotnet (build|test)|npm (test|run (build|test|typecheck|lint|check))|npx (tsc|vitest|jest|playwright)|node --check|pytest|gradlew(\.bat)?\s+\S*(assemble|test|build)|vitest|jest|tsc\b|cargo (build|test)|go (build|test))/i;

const sessions = new Map(); // session id -> state
const clients = new Set();
const cards = new Map();    // card id -> handoff card (created by the handoff_card MCP tool)
const waiters = new Map();  // card id -> resolvers of pending /wait long-polls

function send(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

// Whoever follows the deck in the process (the orbit, api/sessions.js) hears of every change it sends.
const listeners = new Set();
export function onDeckChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }

function broadcast(event, data) {
  for (const res of clients) send(res, event, data);
  for (const fn of listeners) fn(event);
}

// The folder under a repo root a session works in ("C:/code/billing-service/src" → "billing-service" under the root
// C:/code); outside every root the folder's own name.
function repoOf(cwd) {
  const norm = String(cwd ?? "").replace(/\\/g, "/");
  for (const r of [REPO_ROOT, ...repoRoots()]) {
    const root = String(r).replace(/\\/g, "/").replace(/\/+$/, "");
    if (norm.toLowerCase().startsWith(root.toLowerCase() + "/")) return norm.slice(root.length + 1).split("/")[0];
  }
  return path.basename(norm) || "?";
}

// A session run in the repo root itself, above all repos, would name the root as its repo: such a session takes its
// repo from the file it last worked on — null for a file outside a repo.
const normRoot = () => String(REPO_ROOT).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
const isRoot = (cwd) => String(cwd ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase() === normRoot();
function repoOfFile(file) {
  const norm = String(file ?? "").replace(/\\/g, "/");
  if (!norm.toLowerCase().startsWith(normRoot() + "/")) return null;
  const parts = norm.slice(normRoot().length + 1).split("/");
  return parts.length > 1 ? parts[0] : null; // a file in the root itself (CLAUDE.md) is in no repo
}

// A file as the deck shows it: relative to the session's folder when inside it.
function label(file, cwd) {
  if (!file) return null;
  const f = String(file).replace(/\\/g, "/"), c = String(cwd ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
  if (c && f.toLowerCase().startsWith(c.toLowerCase() + "/")) return f.slice(c.length + 1);
  return f.split("/").slice(-2).join("/");
}

function remember(list, item, key) {
  const i = list.findIndex((x) => x[key] === item[key]);
  if (i >= 0) list.splice(i, 1);
  list.unshift(item);
  list.length = Math.min(list.length, MAX_ITEMS);
}

function session(e) {
  let s = sessions.get(e.session);
  if (!s) {
    s = { id: e.session, cwd: e.cwd, repo: repoOf(e.cwd), status: "idle", phase: "handoff", reached: [], prompt: null, turnAt: null, lastAt: e.at, reads: [], edits: [], checks: [], command: null, tools: 0, card: null };
    sessions.set(e.session, s);
  }
  return s;
}

// A session leaves the deck. Kepler drops the entry of one of their own cards once it is answered (a fact check:
// nothing works on there afterwards).
export function dropSession(id) {
  if (!sessions.delete(id)) return;
  broadcast("drop", { id });
}

function reach(s, phase) {
  s.phase = phase;
  if (!s.reached.includes(phase)) s.reached.push(phase);
}

const EVENTS = { UserPromptSubmit: "prompt", PreToolUse: "pre", PostToolUse: "post", Stop: "stop", SessionEnd: "end" };
const lineCount = (text) => (typeof text === "string" && text.length ? text.split("\n").length : 0);
// A hosted session's first task carries Kepler's notes before the owner's text (assistant/sessionPrimer.js): the card shows their
// task, and cut to 240 characters it would have shown the notes alone. Only a leading block is the notes.
const withoutNotes = (prompt) => prompt.replace(/^\s*<kepler_notes>[\s\S]*?<\/kepler_notes>\s*/, "");

// A raw Claude Code hook payload → the few fields the deck keeps. Tool
// responses (whole files for Read) are dropped here.
function fromHook(h) {
  const event = EVENTS[h?.hook_event_name];
  if (!h?.session_id || !event) throw Object.assign(new Error("Claude Code hook payload expected"), { status: 400 });
  const input = h.tool_input ?? {};
  const e = { session: h.session_id, cwd: h.cwd, event, tool: h.tool_name, at: new Date().toISOString() };
  if (event === "prompt") e.prompt = withoutNotes(String(h.prompt ?? "")).slice(0, 240);
  e.file = input.file_path ?? input.notebook_path ?? null;
  e.pattern = input.pattern ?? input.query ?? input.url ?? input.description ?? null;
  if (SHELL_TOOLS.has(h.tool_name)) {
    // The deck shows the first line; build/test detection reads the whole script.
    e.script = String(input.command ?? "");
    e.command = (e.script.split("\n").map((l) => l.trim()).find(Boolean) ?? "").slice(0, 300);
  }
  if (h.tool_name === "Edit") { e.added = lineCount(input.new_string); e.removed = lineCount(input.old_string); }
  if (h.tool_name === "MultiEdit") {
    e.added = (input.edits ?? []).reduce((n, x) => n + lineCount(x.new_string), 0);
    e.removed = (input.edits ?? []).reduce((n, x) => n + lineCount(x.old_string), 0);
  }
  if (h.tool_name === "Write") e.added = lineCount(input.content);
  if (SHELL_TOOLS.has(h.tool_name) && event === "post") {
    const r = h.tool_response ?? {};
    e.ok = !r.interrupted && (r.exit_code === undefined || r.exit_code === 0);
  }
  return e;
}

// One Claude Code hook payload → session state.
export function ingest(hook) {
  const e = fromHook(hook);
  if (isInternal(e)) {
    // A run's first events come before Kepler knows its session id.
    dropSession(e.session);
    return null;
  }
  // The window closed (or /clear started a new session): the session leaves the deck now, its open card with it.
  if (e.event === "end") {
    const gone = sessions.get(e.session);
    if (gone?.card?.status === "open") settle(cards.get(gone.card.id), "dropped", null);
    dropSession(e.session);
    return null;
  }
  const s = session(e);
  s.lastAt = e.at;
  if (e.cwd) { s.cwd = e.cwd; s.repo = isRoot(e.cwd) ? repoOfFile(e.file) ?? s.repo : repoOf(e.cwd); }

  if (e.event === "prompt") {
    // the owner answered in the chat instead: an open card for this session is void.
    if (s.card?.status === "open") settle(cards.get(s.card.id), "dropped", null);
    Object.assign(s, { status: "working", prompt: e.prompt ?? null, turnAt: e.at, reached: [], reads: [], edits: [], checks: [], command: null, tools: 0, card: null });
    reach(s, "understand");
  } else if (e.event === "pre") {
    s.status = "working";
    if (e.command) s.command = { text: e.command, running: true, at: e.at };
  } else if (e.event === "post") {
    s.status = "working";
    s.tools++;
    if (READ_TOOLS.has(e.tool)) {
      const what = label(e.file, s.cwd) ?? e.pattern ?? e.tool;
      remember(s.reads, { what, path: e.file, tool: e.tool, at: e.at }, "what");
      reach(s, "understand");
    } else if (PLAN_TOOLS.has(e.tool)) {
      reach(s, "plan");
    } else if (EDIT_TOOLS.has(e.tool) && e.file) {
      const file = label(e.file, s.cwd);
      const prev = s.edits.find((x) => x.file === file);
      remember(s.edits, { file, path: e.file, added: (prev?.added ?? 0) + (e.added ?? 0), removed: (prev?.removed ?? 0) + (e.removed ?? 0), at: e.at }, "file");
      reach(s, "build");
    } else if (SHELL_TOOLS.has(e.tool) && e.command) {
      s.command = { text: e.command, running: false, ok: e.ok !== false, at: e.at };
      if (CHECK_RE.test(e.script)) {
        remember(s.checks, { command: e.command, ok: e.ok !== false, at: e.at }, "command");
        reach(s, "check");
      }
    }
  } else if (e.event === "stop") {
    s.status = "idle";
    if (s.command) s.command.running = false;
    reach(s, "handoff");
  }

  prune();
  broadcast("session", s);
  return s;
}

function prune() {
  const cutoff = Date.now() - DROP_AFTER_MS;
  for (const [id, s] of sessions) if (Date.parse(s.lastAt) < cutoff) dropSession(id);
  for (const [id, at] of internal) if (Date.parse(at) < cutoff) internal.delete(id);
  for (const [id, c] of cards) if (Date.parse(c.createdAt) < cutoff) { settle(c, "dropped", null); cards.delete(id); }
}

// ---- handoff cards ---------------------------------------------------------------
// The handoff_card MCP tool creates a card at the end of a turn; the async Stop
// hook (scripts/deck-handoff-hook.mjs) binds it to its session and long-polls
// /wait; the owner's answer in the deck releases the hook, which wakes the session.

const bad = (message, status = 400) => Object.assign(new Error(message), { status });
// kind: whose card it is when Kepler asks himself ("report", "fact": the VS Code deck shows a fact check above everything).
const cardView = (c) => ({ id: c.id, result: c.result, done: c.done, question: c.question, options: c.options, urgent: c.urgent, status: c.status, answer: c.answer, kind: c.owner?.kind ?? null, title: c.owner?.title ?? null, help: c.help });

// urgent: the question blocks the session and cannot wait (the deck shows it first).
// owner: a card Kepler itself asks with (a fact check, an on-call alert): its answer goes to the
// handler registered for owner.kind (setCardHandler), never to the session.
export function createCard({ cwd, result, done, question, options, urgent, owner = null }) {
  if (!question) throw bad("question required");
  const id = Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
  cards.set(id, { id, cwd, result: result ?? "", done: done ?? [], question, options: options ?? [], urgent: urgent === true, owner, status: "open", answer: null, session: null, help: null, createdAt: new Date().toISOString() });
  return id;
}

const cardHandlers = new Map(); // owner kind -> (owner, answer) => void
export function setCardHandler(kind, fn) { cardHandlers.set(kind, fn); }

// Help me: on a card Kepler asks with, its owner can have Claude look into the question for the owner (a fact
// check). help is the owner's to keep: null = none on this card, else { state: idle | running | done | failed, … }.
const cardHelpers = new Map(); // owner kind -> (owner) => Promise
export function setCardHelper(kind, fn) { cardHelpers.set(kind, fn); }

export function setCardHelp(id, help) {
  const c = cards.get(id);
  if (!c) throw bad("unknown card", 404);
  c.help = help ?? null;
  const s = c.session && sessions.get(c.session);
  if (s && c.status === "open") { s.card = cardView(c); broadcast("session", s); }
}

export async function helpCard(id) {
  const c = cards.get(id);
  if (!c) throw bad("unknown card", 404);
  if (c.status !== "open") throw bad(`card is ${c.status}`, 409);
  const helper = c.help && cardHelpers.get(c.owner?.kind);
  if (!helper) throw bad("no help on this card", 409);
  await helper(c.owner);
}

export function bindCard(id, sessionId) {
  const c = cards.get(id);
  if (!c) throw bad("unknown card", 404);
  if (c.session) throw bad("card already bound", 409);
  c.session = sessionId;
  const s = sessions.get(sessionId) ?? session({ session: sessionId, cwd: c.cwd, at: new Date().toISOString() });
  if (c.owner?.label) s.repo = c.owner.label; // Kepler's own card on an entry of its own ("Report · web-app-analyst")
  s.card = cardView(c);
  broadcast("session", s);
}

function settle(c, status, answer) {
  if (!c || c.status !== "open") return;
  Object.assign(c, { status, answer });
  const s = c.session && sessions.get(c.session);
  if (s) {
    s.card = cardView(c);
    if (status === "answered") s.status = "working";
    broadcast("session", s);
  }
  for (const resolve of waiters.get(c.id) ?? []) resolve(cardView(c));
  waiters.delete(c.id);
  // Kepler's own card: its handler acts on the answer; the session never sees it.
  const handler = c.owner && cardHandlers.get(c.owner.kind);
  if (status === "answered" && handler) handler(c.owner, answer);
}

// Open cards a session has bound, for answering them without the deck (phone, voice).
export function openCards() {
  return [...cards.values()].filter((c) => c.status === "open" && c.session)
    .map((c) => ({ id: c.id, session: c.session, question: c.question, options: c.options, urgent: c.urgent, result: c.result, createdAt: c.createdAt }));
}

// "2", "Antwort 2", "option 2" pick that option; anything else is a free answer.
export function pickAnswer(answer, options = []) {
  const m = /^\s*(?:antwort|answer|option)?\s*(\d+)\s*[.)]?\s*$/i.exec(String(answer ?? ""));
  const n = m ? Number(m[1]) : NaN;
  return n >= 1 && n <= options.length ? options[n - 1] : String(answer ?? "").trim();
}

export function answerCard(id, text) {
  const c = cards.get(id);
  if (!c) throw bad("unknown card", 404);
  if (c.status !== "open") throw bad(`card is ${c.status}`, 409);
  if (!String(text ?? "").trim()) throw bad("answer required");
  settle(c, "answered", String(text).trim());
}

// Resolves when the card is answered or dropped, or with the open card after ms.
export function waitCard(id, ms) {
  const c = cards.get(id);
  if (!c) throw bad("unknown card", 404);
  if (c.status !== "open") return Promise.resolve(cardView(c));
  return new Promise((resolve) => {
    const list = waiters.get(id) ?? [];
    const timer = setTimeout(() => {
      waiters.set(id, (waiters.get(id) ?? []).filter((r) => r !== done));
      resolve(cardView(c));
    }, ms);
    const done = (view) => { clearTimeout(timer); resolve(view); };
    list.push(done);
    waiters.set(id, list);
  });
}

export function deckState() {
  prune();
  return [...sessions.values()].sort((a, b) => Date.parse(b.lastAt) - Date.parse(a.lastAt));
}

export function attachClient(res) {
  clients.add(res);
  send(res, "snapshot", { sessions: deckState() });
  const ping = setInterval(() => res.write(": ping\n\n"), 25000);
  return () => { clearInterval(ping); clients.delete(res); };
}
