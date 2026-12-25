// The owner's assistant as one Claude Code session that never ends (assistant.session.enabled): every tool Claude Code has
// (files, shell, the web, sub-agents) plus Kepler's own (assistant/tools/index.js ownerSessionMcpServer), the persona
// appended to Claude Code's prompt, the strongest model, and one conversation across days — compacted by Claude Code
// when it fills, never started anew. A hosted session like the orbit's (assistant/sessionHost.js, owner: true): parked
// when idle, woken by the next message, shown in the orbit's sessions. The front desk hands it what needs it
// (assistant/assistantConversation.js); each message carries the turn's context (the time, the weather, what plugins add).

import fs from "node:fs";
import path from "node:path";
import { getConfig } from "../core/config.js";
import { REPO_ROOT, readPrompt } from "../core/workspace.js";
import { assistantName, ownerFirstName } from "../core/identity.js";
import { phrase } from "../core/i18n.js";
import * as sessions from "./sessionHost.js";
import { ownerSessionMcpServer } from "./tools/index.js";
import { listenForPictures } from "./chatPictures.js";
import * as operator from "./operator.js";

const STATE_FILE = path.resolve("data", "owner-session.json");
const TURN_MS = 30 * 60_000; // a turn that runs longer is let go (the session goes on; the orbit shows the rest)

export const sessionEnabled = (cfg = getConfig()) => cfg.assistant?.session?.enabled === true;

// What it works on now: the question the knowledge tools judge relevance against.
let working = null;
// The latest message ownerTurn sent in: { id (its item), origin }. What the session sets going — in that turn or in one it
// takes on its own later — was ordered there, until a message typed into its tab follows: that is the PC's.
let asked = null;
function originOf(items) {
  const at = items.findIndex((i) => i.id === asked?.id);
  return at >= 0 && !items.slice(at + 1).some((i) => i.kind === "user" && i.text) ? asked.origin : "pc";
}
// The same for a tool the session calls now: it runs, or there were no call.
const originNow = () => originOf(sessions.itemsAfter(sessions.list().find((m) => m.owner && m.status !== "ended").key, null));
// The ownerTurn under way: a message the session takes in meanwhile ends it with what it has, and goes on in its place.
let takeOver = null;
const CONTINUED = { en: { on: "(continued with the next message)" }, de: { on: "(weiter mit der nächsten Nachricht)" } };

function appendPrompt() {
  const owner = ownerFirstName();
  return `${readPrompt("persona.md")}

=== YOUR SESSION ===
You are ${assistantName()}, ${owner}'s daily assistant, in one long session across days: it is compacted when it fills, never begun anew, so what was said before is still yours.
- Messages come from ${owner}'s phone (spoken and transcribed, or typed), the orbit on the PC, your own timers (timerSet), or your quick front desk, which answers simple things itself and hands you the rest with a brief and a bridge sentence ${owner} already heard — do not repeat that sentence.
- A <context> block after a message carries the time, the weather, what is open on ${owner}'s screens and what your plugins add for this turn; it is not ${owner}'s words.
- Kepler's tools (mcp__kepler__*) are yours: the knowledge net (recallMemory, lookupEntity), the code atlas, the calendar and mail, timers, the backlog, the hosted sessions, and every plugin's. Your memory is that knowledge net and Claude Code's own memory files; look things up instead of guessing.
- What you set going — a task or an answer you give a hosted session, an errand, a helper or a background command that runs past your reply — is reported to ${owner} when it really ends, on the phone, and at the PC too unless it was ordered from the phone; those reports come with your next message, and jobsOverview lists them. Set no timer to check on such work.
- Answer like the persona says: short unless ${owner} asks for more; a spoken message (marked so in its context) gets a spoken answer — a few sentences, no markup.
- Talk with ${owner} as someone who has worked with them for years and simply gets things done; this goes before what is said elsewhere about telling ${owner} things while you work. Asked to do something, you briefly confirm the request (through say beside your first tool call, unless your front desk has confirmed it already) and speak again when it is done. In between you are quiet, however long it takes: ${owner} trusts you to be at it and does not want to hear what you look up, try or do next; they ask if they want to know, and you ask if you need a decision. Asked a question, you answer it. At the end the result counts, not how you got there or what else you came across, except what ${owner} has to know or decide. What you say comes from what was asked, not from a stock of phrases.`;
}

sessions.setOwnerExtras(() => ({ mcpServers: { kepler: ownerSessionMcpServer(() => working, originNow) }, append: appendPrompt() }));

// A turn the owner session takes on its own while no message is under way — a helper or a background command it ran
// ended, or something it set for later came due — is followed as a helper job (assistant/operator.js): its end is
// reported. Told by its start: idle to working with no message of the owner's (typed into its tab) at the end.
export function followOwnTurns({ host = sessions, jobs = operator, log = console } = {}) {
  const last = new Map(); // owner session key → its status as last seen
  return host.onChange((key, event, data) => {
    if (event !== "meta" || !data?.owner) return;
    const was = last.get(key);
    last.set(key, data.status);
    if (was !== "idle" || data.status !== "working" || takeOver) return;
    try {
      const items = host.itemsAfter(key, null);
      const end = items.at(-1);
      if (!end || end.kind === "user") return;
      const request = items.findLast((i) => i.kind === "user" && i.text)?.text;
      if (!request) { log.warn(`[owner-session] a turn of its own with no request before it: not followed`); return; }
      jobs.helper({ key, request, sentId: end.id, origin: originOf(items) });
    } catch (e) {
      log.warn(`[owner-session] its own turn is not followed: ${e.message}`);
    }
  });
}
followOwnTurns();

// Its transcript's id and when it last answered, kept in data/owner-session.json (a test's own file elsewhere).
const readState = (file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {});
function writeState(file, patch) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ ...readState(file), ...patch }, null, 2));
}
export const lastSessionTurnAt = (file = STATE_FILE) => readState(file).lastTurnAt ?? null;

// The running owner session's key: the one hosted now, else its transcript woken, else a new one. An earlier one of its own
// that runs again (clicked awake) does not stand in for the one it talked in last. One start at a time:
// a start is listed only once it has read its history, so a second message meanwhile waits for it instead of resuming
// the same transcript in a second process.
let starting = null;
export async function ensureOwnerSession({ host = sessions, stateFile = STATE_FILE } = {}) {
  const { sessionId } = readState(stateFile), own = host.list().filter((m) => m.owner && m.status !== "ended");
  const running = own.find((m) => m.sessionId === sessionId) ?? (host.dormant().some((k) => k.sessionId === sessionId) ? null : own[0]);
  if (running) return running.key;
  starting ??= startOwnerSession(host, stateFile).finally(() => { starting = null; });
  return starting;
}
async function startOwnerSession(host, stateFile) {
  const { sessionId } = readState(stateFile);
  const cfg = getConfig().assistant?.session ?? {};
  const options = { cwd: REPO_ROOT, model: cfg.model || undefined, effort: cfg.effort ?? "medium", permissionMode: "bypassPermissions", title: assistantName(), owner: true };
  // Its transcript is kept while parked (dormant), and named by its ended entry when its process died (a crash): either
  // way resumed, never begun anew.
  const known = sessionId && (host.dormant().some((k) => k.sessionId === sessionId)
    || host.list().some((m) => m.owner && m.status === "ended" && m.sessionId === sessionId));
  const meta = await host.start(known ? { ...options, resume: sessionId } : options);
  return meta.key;
}

// One turn of the owner session: the text (with pictures and the turn's context) sent in, its reply collected — every text
// it writes after the message until the turn's result — while onDelta hears the reply as it streams, onSaid that a sentence
// said while it works (assistant/sayTool.js) stands whole in it, onTool each tool it calls and onPicture each picture it
// shows (showPicture). A message sent while an earlier turn still runs goes into that turn (sessionHost send), so it takes the turn
// over once the session has taken it in: the turn that was running ends with what it had (live 2026-12-05: the message waited
// for a second result that never came, its stream showed nothing), and what is written from then on is this message's. Until
// then it is the end of the one before, and that one's to the last word: sent into an answer's last words, it got those as
// its own, and later (2026-12-24) nobody got them.
// Work that runs on past the reply — helpers, background commands, a turn let go after TURN_MS — becomes a helper job
// (assistant/operator.js): its end is reported, not lost.
// origin: where the owner gave it, "pc" or "phone": that end is reported there.
// → { text, tools: [{ name, input }], pictures: [{ url, caption? }], sessionId }
export async function ownerTurn({ text, images = [], context = null, origin = "pc", onDelta = () => {}, onSaid = () => {}, onTool = () => {}, onPicture = () => {} }, { host = sessions, stateFile = STATE_FILE, jobs = operator } = {}) {
  const key = await ensureOwnerSession({ host, stateFile });
  const before = takeOver;
  return new Promise((resolve, reject) => {
    let mine = null;                          // our message's item id
    const replies = new Map();                // text item id → its text, in order
    const streaming = new Set();              // text item ids of this turn, for their deltas
    const queued = new Set();                 // the messages that wait, ours among them: until it is taken in
    let lastText = null;                      // the text item the last delta belonged to: a new one starts a paragraph
    const tools = [];
    const pictures = [];
    let settled = false;
    const finish = (fn) => { if (settled) return; settled = true; clearTimeout(timer); off(); unlisten(); if (takeOver === handOff) { takeOver = null; working = null; } fn(); };
    const handOff = () => finish(() => { const r = result(); resolve(r.text ? r : { ...r, text: phrase(CONTINUED, "on") }); });
    takeOver = handOff;
    const timer = setTimeout(() => finish(() => {
      jobs.helper({ key, request: text, sentId: mine, origin });
      resolve(result("(the turn runs on in the session — the orbit shows it)"));
    }), TURN_MS);
    const result = (tail) => {
      const said = [...replies.values()].map((t) => t.trim()).filter(Boolean).join("\n\n");
      const meta = host.list().find((m) => m.key === key);
      if (meta?.sessionId) writeState(stateFile, { sessionId: meta.sessionId, lastTurnAt: new Date().toISOString() });
      return { text: [said, tail].filter(Boolean).join("\n\n"), tools, pictures, sessionId: meta?.sessionId ?? null };
    };
    // The session has the message: the turn before is over, and a picture shown now is this one's.
    let unlisten = () => {};
    const begin = () => {
      before?.();
      working = text;
      unlisten = listenForPictures((p) => {
        pictures.push(p);
        try { onPicture(p); } catch { /* display only */ }
      });
    };
    const write = (id, piece) => {
      if (lastText !== null && lastText !== id) onDelta("\n\n");
      lastText = id;
      onDelta(piece);
    };
    const off = host.onChange((k, event, data) => {
      if (k !== key || settled) return;
      if (event === "item" && data?.queued) queued.add(data.id);
      if (mine === null) return;
      if (event === "meta" && data?.status === "ended") { finish(() => reject(new Error(data.error || "the assistant session ended"))); return; }
      if (queued.has(mine)) {
        if (event !== "item" || data?.id !== mine || data.queued) return;
        queued.delete(mine);
        begin();
        // Taken in unseen, what was written since is its answer; else there is nothing yet (sessionHost itemsAfter).
        for (const item of host.itemsAfter(key, mine)) take(item);
        return;
      }
      if (event === "delta") {
        if (!streaming.has(data?.id)) return;
        replies.set(data.id, (replies.get(data.id) ?? "") + data.text);
        write(data.id, data.text);
        return;
      }
      if (event === "item" && data) take(data);
    });
    function take(data) {
      if (settled) return;
      if (data.kind === "result") {
        // Helpers or background commands it set going run on past this reply: their end wakes the session for a turn of
        // its own, which nobody here waits for.
        if (host.inBackground(key)) jobs.helper({ key, request: text, sentId: data.id, origin });
        finish(() => (data.ok === false && !replies.size ? reject(new Error(data.error || "the assistant session's turn failed")) : resolve(result())));
        return;
      }
      if (data.kind === "text") {
        if (data.streaming) streaming.add(data.id);
        replies.set(data.id, data.text ?? "");
        // Its deltas are a tool's input, which nobody hears: it goes out once it is whole.
        if (data.said && !data.streaming && data.text) { write(data.id, data.text); onSaid(); }
      } else if (data.kind === "tool" && data.state === "running" && !tools.some((t) => t.id === data.id)) {
        tools.push({ id: data.id, name: data.name, input: data.input });
        try { onTool(data.name, data.input); } catch { /* display only */ }
      }
    }
    try {
      mine = host.send(key, text, {
        images: images.map((img) => ({ mediaType: img.contentType ?? img.mediaType, data: img.base64 ?? img.data })),
        context: context ? `<context>\n${context}\n</context>` : null,
      });
      asked = { id: mine, origin };
      if (!queued.has(mine)) begin();
    } catch (e) {
      finish(() => reject(e));
    }
  });
}
