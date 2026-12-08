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

const STATE_FILE = path.resolve("data", "owner-session.json");
const TURN_MS = 30 * 60_000; // a turn that runs longer is let go (the session goes on; the orbit shows the rest)

export const sessionEnabled = (cfg = getConfig()) => cfg.assistant?.session?.enabled === true;

// What it works on now: the question the knowledge tools judge relevance against.
let working = null;
// The ownerTurn under way: a message sent meanwhile ends it with what it has, and goes on in its place.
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
- Answer like the persona says: short unless ${owner} asks for more; a spoken message (marked so in its context) gets a spoken answer — a few sentences, no markup.`;
}

sessions.setOwnerExtras(() => ({ mcpServers: { kepler: ownerSessionMcpServer(() => working) }, append: appendPrompt() }));

// Its transcript's id and when it last answered, kept in data/owner-session.json (a test's own file elsewhere).
const readState = (file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {});
function writeState(file, patch) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ ...readState(file), ...patch }, null, 2));
}
export const lastSessionTurnAt = (file = STATE_FILE) => readState(file).lastTurnAt ?? null;

// The running owner session's key: the one hosted now, else its transcript woken, else a new one. One start at a time:
// a start is listed only once it has read its history, so a second message meanwhile waits for it instead of resuming
// the same transcript in a second process.
let starting = null;
export async function ensureOwnerSession({ host = sessions, stateFile = STATE_FILE } = {}) {
  const running = host.list().find((m) => m.owner && m.status !== "ended");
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
// it writes after the message until the turn's result — while onDelta hears the reply as it streams, onTool each tool it
// calls and onPicture each picture it shows (showPicture). A message sent while an earlier turn still runs goes into that turn (sessionHost send), so it takes the turn
// over: from its message on, what the session writes is this message's, and the turn that was running ends with what it
// had (live 2026-12-05: the message waited for a second result that never came, its stream showed nothing).
// → { text, tools: [{ name, input }], pictures: [{ url, caption? }], sessionId }
export async function ownerTurn({ text, images = [], context = null, onDelta = () => {}, onTool = () => {}, onPicture = () => {} }, { host = sessions, stateFile = STATE_FILE } = {}) {
  const key = await ensureOwnerSession({ host, stateFile });
  takeOver?.();
  working = text;
  return new Promise((resolve, reject) => {
    let mine = null;                          // our message's item id
    const replies = new Map();                // text item id → its text, in order
    const streaming = new Set();              // text item ids of this turn, for their deltas
    let lastText = null;                      // the text item the last delta belonged to: a new one starts a paragraph
    const tools = [];
    const pictures = [];
    let settled = false;
    const finish = (fn) => { if (settled) return; settled = true; clearTimeout(timer); off(); unlisten(); if (takeOver === handOff) { takeOver = null; working = null; } fn(); };
    const handOff = () => finish(() => { const r = result(); resolve(r.text ? r : { ...r, text: phrase(CONTINUED, "on") }); });
    takeOver = handOff;
    const timer = setTimeout(() => finish(() => resolve(result("(the turn runs on in the session — the orbit shows it)"))), TURN_MS);
    const result = (tail) => {
      const said = [...replies.values()].map((t) => t.trim()).filter(Boolean).join("\n\n");
      const meta = host.list().find((m) => m.key === key);
      if (meta?.sessionId) writeState(stateFile, { sessionId: meta.sessionId, lastTurnAt: new Date().toISOString() });
      return { text: [said, tail].filter(Boolean).join("\n\n"), tools, pictures, sessionId: meta?.sessionId ?? null };
    };
    // A picture shown now is this turn's: a message that takes the turn over listens in its place.
    const unlisten = listenForPictures((p) => {
      pictures.push(p);
      try { onPicture(p); } catch { /* display only */ }
    });
    const off = host.onChange((k, event, data) => {
      if (k !== key || mine === null || settled) return;
      if (event === "meta" && data?.status === "ended") { finish(() => reject(new Error(data.error || "the assistant session ended"))); return; }
      if (event === "delta") {
        if (!streaming.has(data?.id)) return;
        if (lastText !== null && lastText !== data.id) onDelta("\n\n");
        lastText = data.id;
        onDelta(data.text);
        return;
      }
      if (event !== "item" || !data) return;
      if (data.kind === "result") {
        finish(() => (data.ok === false && !replies.size ? reject(new Error(data.error || "the assistant session's turn failed")) : resolve(result())));
        return;
      }
      if (data.kind === "text") {
        if (data.streaming) streaming.add(data.id);
        replies.set(data.id, data.text ?? "");
      } else if (data.kind === "tool" && data.state === "running" && !tools.some((t) => t.id === data.id)) {
        tools.push({ id: data.id, name: data.name, input: data.input });
        try { onTool(data.name, data.input); } catch { /* display only */ }
      }
    });
    try {
      mine = host.send(key, text, {
        images: images.map((img) => ({ mediaType: img.contentType ?? img.mediaType, data: img.base64 ?? img.data })),
        context: context ? `<context>\n${context}\n</context>` : null,
      });
    } catch (e) {
      finish(() => reject(e));
    }
  });
}
