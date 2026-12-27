import fs from "fs";
import path from "path";
import { formatLocalStamp } from "../core/localTime.js";
import { recentProactiveMessages, getMeta } from "../core/db.js";
import { assistantName, ownerFirstName } from "../core/identity.js";
import { renameOver } from "../core/renameOver.js";

const MEMORY_FILE = path.resolve("data/memory.json");
// Kept per chat: a talk (assistant/talkMode.js) sees all of it; any other turn the latest PROMPT_TURNS.
export const KEPT_TURNS = 40;
const PROMPT_TURNS = 10;
const MAX_ACTIONS_PER_ENTRY = 8;
const FLUSH_DELAY = 5000;
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
// What the assistant sent into the dashboard chat on its own that the prompt carries: the latest few of the last day.
const PROACTIVE_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_PROACTIVE = 5;
const MAX_PROACTIVE_CHARS = 1500;

// The dashboard chat shows, besides its turns, the proactive messages since it was last cleared (reports,
// handovers, on-call alerts; api/chat.js). Voice asks run in the same chat.
export const DASHBOARD_CHAT = "dashboard:owner";
export const chatClearedKey = (chatId) => `chat:lastClearedAt:${chatId}`;
export function shownProactive(limit = 50) {
  const cleared = getMeta(chatClearedKey(DASHBOARD_CHAT));
  return recentProactiveMessages(limit).filter((m) => !cleared || m.createdAt > cleared);
}

let _store = null;
let _dirty = false;
let _flushTimer = null;

function evictStaleEntries(store) {
  const cutoff = Date.now() - MAX_AGE_MS;
  let removed = false;
  for (const chatId of Object.keys(store)) {
    const filtered = store[chatId].filter(entry => new Date(entry.ts).getTime() >= cutoff);
    if (filtered.length !== store[chatId].length) {
      removed = true;
      if (filtered.length === 0) {
        delete store[chatId];
      } else {
        store[chatId] = filtered;
      }
    }
  }
  return removed;
}

function getStore() {
  if (_store === null) {
    // A test's turns stay the test's: run in the checkout Kepler runs in, they stood in the owner's chat.
    if (fs.existsSync(MEMORY_FILE) && !process.env.NODE_TEST_CONTEXT) {
      // Never reset a corrupt file to {} — the next flush would wipe it.
      try { _store = JSON.parse(fs.readFileSync(MEMORY_FILE, "utf-8")); }
      catch (e) { throw new Error(`[memory] ${MEMORY_FILE} is not valid JSON (${e.message}) — fix or restore it by hand`); }
    } else {
      _store = {};
    }
    if (evictStaleEntries(_store)) {
      scheduleSave();
    }
  }
  return _store;
}

function flushSync() {
  if (!_dirty) return;
  if (_flushTimer) { clearTimeout(_flushTimer); _flushTimer = null; }
  // tmp + rename: a crash mid-write leaves the old file intact.
  const tmp = `${MEMORY_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(_store, null, 2));
  renameOver(tmp, MEMORY_FILE);
  _dirty = false;
}

function scheduleSave() {
  if (process.env.NODE_TEST_CONTEXT) return;
  _dirty = true;
  if (_flushTimer) clearTimeout(_flushTimer);
  _flushTimer = setTimeout(flushSync, FLUSH_DELAY);
}

process.on("exit", flushSync);

export function getChatMemory(chatId) {
  if (!chatId) return [];
  const store = getStore();
  return store[chatId] ?? [];
}

function clip(text, max) {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

// One line per tool call, so later turns know what the assistant actually did. Without it the model can't tell
// whether an earlier "done" was real, confesses to failures that never happened and repeats work.
function summarizeActions(toolDetails) {
  return (toolDetails ?? []).slice(0, MAX_ACTIONS_PER_ENTRY).map(d => {
    const args = typeof d.input === "string" ? d.input : JSON.stringify(d.input ?? {});
    const result = String(d.output ?? "").replace(/\s+/g, " ").trim();
    return `${d.name} ${clip(args, 160)} → ${clip(result, 200)}`;
  });
}

// entry.toolDetails (askKepler result) is stored condensed as entry.actions.
export function appendChatMemory(chatId, entry) {
  if (!chatId) return;
  const store = getStore();
  if (!store[chatId]) store[chatId] = [];
  const { toolDetails, ...rest } = entry;
  const actions = summarizeActions(toolDetails);
  store[chatId].push({ ts: new Date().toISOString(), ...rest, ...(actions.length ? { actions } : {}) });
  if (store[chatId].length > KEPT_TURNS) {
    store[chatId] = store[chatId].slice(-KEPT_TURNS);
  }
  scheduleSave();
}

export function clearChatMemory(chatId) {
  if (!chatId) return;
  const store = getStore();
  delete store[chatId];
  scheduleSave();
}

export function formatMemoryForPrompt(chatId, senderName, { turns = PROMPT_TURNS } = {}) {
  return formatHistory(getChatMemory(chatId).slice(-turns), chatId === DASHBOARD_CHAT ? shownProactive() : [], senderName);
}

// The chat's turns and, in the dashboard chat, what the assistant sent there on its own, in their order: the model
// sees what the owner sees, so a reply to an unprompted report finds the report.
export function formatHistory(entries, proactive, senderName, now = Date.now()) {
  // Local timestamps with a weekday: from raw UTC ISO strings the model misreads "today" vs. "yesterday".
  const self = assistantName();
  // A done-notice (via "notice", assistant/operator.js) is in the thread and among the proactive rows: said once.
  const notices = new Set(entries.filter((e) => e.via === "notice").map((e) => e.reply));
  const turns = entries.map(e => {
    if (e.via === "notice") return { ts: e.ts, text: `[${formatLocalStamp(e.ts)}] you (as ${self}, on your own — the end of work you set going): ${clip(String(e.reply ?? ""), MAX_PROACTIVE_CHARS)}` };
    const did = e.actions?.length ? e.actions.map(a => `\nyou did: ${a}`).join("") : "";
    return { ts: e.ts, text: `[${formatLocalStamp(e.ts)}] ${senderName ?? "them"}: ${e.question}${did}\nyou (as ${self}): ${e.reply}` };
  });
  const own = proactive
    .filter((m) => !notices.has(m.message))
    .filter((m) => Date.parse(m.createdAt) >= now - PROACTIVE_WINDOW_MS)
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
    .slice(-MAX_PROACTIVE)
    .map((m) => ({ ts: m.createdAt, text: `[${formatLocalStamp(m.createdAt)}] you (as ${self}, on your own — ${m.triggerSource ?? "proactive"}): ${clip(String(m.message ?? ""), MAX_PROACTIVE_CHARS)}` }));
  const lines = [...turns, ...own].sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts)).map((l) => l.text);
  if (!lines.length) return "";
  const onYourOwn = own.length || notices.size ? `\nThe "on your own" lines are messages you sent into this chat unprompted (reports, handovers, alerts). ${ownerFirstName()} reads them as your latest words, so what comes next may be about one of them.` : "";

  return `\n\n=== RECENT HISTORY IN THIS CHAT ===\n${lines.join("\n---\n")}\n=== END HISTORY ===\nDo not repeat greetings or self-introduction if you already did in this chat.${onYourOwn}\nThe "you did:" lines are the tool calls you really made in that turn and what they returned — the record of your own actions, more reliable than how you phrased it back then. A turn without them had no tool calls. When someone says a result didn't arrive, check it with your tools instead of assuming you failed, and never confess to something this record contradicts. Don't promise to behave differently next time: nothing carries such a promise forward.`;
}

export { flushSync as flushMemory };
