// The assistant beside a session (the chat's ✦ pane, media/aside.js). The owner asked for it ("Kepler mitlaufen
// lassen, der die Schritte einfach und verständlich zusammenfasst"), on a click only and closed by default, for every
// session:
//   - the state of things: the session's goal, what is done, what runs or waits, what is open, what was decided —
//     written from its own items — and what the assistant knows that bears on it and the session does not show: the
//     knowledge net's facts, and what the atlas says usually changes with the files it changed but was not touched;
//   - a conversation about the session beside it, which the session never sees (a question there costs it no context);
//   - a note into the session: the assistant may put one in itself (asked to by the owner, or because a fact changes
//     what the session does), or the owner sends a hint's note with a click. It arrives as the assistant's, "for you",
//     with a context that says it is a note and no new task, and the line a task from Kepler gets (nothing
//     irreversible): the session would read the bare text as the owner's own prompt.
// Kept in memory per session; a restart of Kepler forgets it.

import { getConfig } from "../core/config.js";
import { assistantName, ownerFirstName, languageName } from "../core/identity.js";
import { fastModel } from "../core/llm.js";
import { forOwner } from "./claudeReserve.js";
import * as sessions from "./sessionHost.js";
import { NOTHING_IRREVERSIBLE } from "./operator.js";

// What goes with a note into the session: whose it is, that it is no task, and what the session may not do on its own.
const noteContext = () => `(${assistantName()}'s note for ${ownerFirstName()}, not a new task: weigh it in what you are doing. ${NOTHING_IRREVERSIBLE})`;

// The transcript the model reads: the newest part of a long session, its first prompt (what it is for) always.
const TRANSCRIPT_CHARS = 60_000, ITEM_CHARS = 1_500;
const CHAT_KEPT = 40, HISTORY_SENT = 6, FACTS = 8, ATLAS_HINTS = 5;
const EDITS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

const fail = (status, message) => Object.assign(new Error(message), { status });
const cut = (s, n = ITEM_CHARS) => { const t = String(s ?? "").trim(); return t.length > n ? `${t.slice(0, n)} …` : t; };

// A tool call in one line: what it ran or touched, as the chat's row says it.
function toolLine(it) {
  const i = it.input ?? {};
  const what = i.description || i.command || i.file_path || i.notebook_path || i.pattern || i.url || i.query || i.prompt || "";
  const state = it.state === "error" ? " (failed)" : it.state === "running" ? " (running)" : "";
  return `  · ${it.name}${what ? `: ${cut(what, 200)}` : ""}${state}`;
}

// The session's items as the model reads them. owner/name: who typed a prompt — the owner, or the assistant for them.
export function transcriptOf(items, { owner = ownerFirstName(), name = assistantName(), max = TRANSCRIPT_CHARS } = {}) {
  const lines = [];
  let first = null;
  for (const it of items) {
    let line = null;
    if (it.kind === "user") {
      line = `${it.from === "kepler" ? `${name} (for ${owner})` : owner}: ${cut(it.text)}`;
      first ??= line;
    } else if (it.kind === "text" && it.text?.trim()) line = `Session: ${cut(it.text)}`;
    else if (it.kind === "tool") line = toolLine(it);
    else if (it.kind === "ask") {
      const q = it.input?.questions?.map((x) => x.question).join(" / ") || it.title || it.description || `use ${it.tool}`;
      const how = it.state === "open" ? "waiting for an answer" : it.state === "denied" ? `denied${it.reason ? `: ${cut(it.reason, 200)}` : ""}` : "allowed";
      line = `Session asks ${owner}: ${cut(q, 400)} — ${how}`;
    } else if (it.kind === "result") line = `— turn ${it.ok ? "done" : `failed${it.error ? `: ${cut(it.error, 200)}` : ""}`} —`;
    else if (it.kind === "note" && it.text) line = `Note: ${cut(it.text, 400)}`;
    else if (it.kind === "compaction" && it.state === "done") line = "— the conversation was compacted here; what came before is summed up in the session —";
    if (line) lines.push(line);
  }
  let text = lines.join("\n");
  if (text.length > max) {
    const head = first ? `${first}\n…\n` : "…\n";
    text = head + text.slice(-(max - head.length));
  }
  return text;
}

// What the knowledge net and the atlas add, as material.
function knownOf(facts, hints) {
  const parts = [];
  if (facts.length) parts.push(`What ${assistantName()} knows (the knowledge net; each with its date):\n${facts.map((f) => `- ${cut(f.content, 500)} (${String(f.createdAt ?? "").slice(0, 10)})`).join("\n")}`);
  if (hints.length) parts.push(`What usually changes with the files the session changed, by the git history (the atlas), and was not touched:\n${hints.map((h) => `- ${h.path} (${h.repo}): with ${h.with ?? "its files"} in ${Math.round((h.share ?? 0) * 100)} % of their changes`).join("\n")}`);
  return parts.join("\n\n");
}

const STATE_SYSTEM = () => {
  const owner = ownerFirstName(), name = assistantName();
  return `You are ${name}, ${owner}'s assistant, beside one of ${owner}'s coding sessions (Claude Code or Copilot). ${owner} asks you for the state of things in it. You are not the session: you report on it, from its transcript. Every value you write is in ${languageName()}, whatever language the transcript is in. Answer with one JSON object, nothing else:
{"goal": "what the session is for, one sentence",
 "done": ["what it has done, in order, the parts that matter"],
 "now": "what it does right now, or that it waits — and for what, or for whom",
 "open": ["what is still to do or unresolved: its open questions to ${owner} first"],
 "decisions": ["what was decided in it, and by whom"],
 "hints": [{"text": "something you know that bears on its work and its transcript does not show it knows", "message": "a note to the session about it, written to the session — or empty"}]}
Plain words a busy colleague takes in at a glance: each entry one short sentence, at most 18 words; at most 6 entries a list; no markdown; file, command or ticket names only where ${owner} cannot follow without them. An empty list where there is nothing — never an entry saying there is none. Hints only from what you are given beside the transcript (the knowledge net, the atlas), only where they matter for what the session does — none to fill the list. Write in ${languageName()}; only a hint's message in the language the session's conversation uses.`;
};

const ASK_SYSTEM = () => {
  const owner = ownerFirstName(), name = assistantName();
  return `You are ${name}, ${owner}'s assistant, beside one of ${owner}'s coding sessions (Claude Code or Copilot). ${owner} asks you about it; the session does not see this conversation. You answer ${owner} in ${languageName()}, whatever language the transcript is in. Answer from its transcript and what you are given beside it: concrete and short — a few sentences, plain words, no headings. Where the transcript does not show something, say so rather than guess. You may put a note into the session: when ${owner} asks you to tell it something, or when something you know changes what it does. The note is written to the session as a colleague would write it — what, and why — in the language its conversation uses; it arrives as yours, for ${owner}. Never a new task ${owner} did not ask for, never anything destructive. Answer with one JSON object, nothing else: {"answer": "to ${owner}, in ${languageName()}", "tell": "the note for the session, or empty"}.`;
};

// llm: brain/llm.js callBrainLlm's arguments → { json, text }; search(text) → facts; hints(key) → the atlas's untouched
// partners of the session's rounds; host: the session host's itemsAfter, list, send.
export function createAside({ llm, search, hints, host, model }) {
  const kept = new Map(); // key → { situation, at, steps, chat: [{ q, a, told, at }] }
  const of = (key) => { if (!kept.has(key)) kept.set(key, { situation: null, at: null, steps: 0, chat: [] }); return kept.get(key); };
  function sessionOf(key) {
    const meta = host.list().find((m) => m.key === key);
    if (!meta) throw fail(404, "no such session here");
    return { meta, items: host.itemsAfter(key, null) };
  }
  const material = ({ meta, items }, known) =>
    `The session: "${meta.title ?? "untitled"}" in ${meta.cwd ?? "?"}, ${meta.status ?? "?"}.\n\n<transcript>\n${transcriptOf(items)}\n</transcript>${known ? `\n\n${known}` : ""}`;
  const queryOf = ({ meta, items }) => [meta.title, items.find((i) => i.kind === "user")?.text, items.filter((i) => i.kind === "text").at(-1)?.text]
    .filter(Boolean).map((t) => String(t).slice(0, 600)).join("\n");

  return {
    state(key) { sessionOf(key); return { key, ...of(key) }; },
    async situation(key) {
      const s = sessionOf(key);
      const [facts, atlas] = await Promise.all([search(queryOf(s)).catch(() => []), hints(key).catch(() => [])]);
      const known = knownOf(facts, atlas);
      const r = await llm({
        caller: "session-aside", model: model(), systemInstruction: STATE_SYSTEM(), disableThinking: true,
        question: `${material(s, known)}\n\nThe state of things, as the JSON object — in ${languageName()}.`,
      });
      const j = r.json;
      if (!j || typeof j !== "object" || typeof j.goal !== "string") throw new Error("The state of things came back unreadable — try again");
      const list = (x) => (Array.isArray(x) ? x.map((v) => String(v ?? "").trim()).filter(Boolean).slice(0, 8) : []);
      const situation = {
        goal: j.goal.trim(), done: list(j.done), now: String(j.now ?? "").trim(), open: list(j.open), decisions: list(j.decisions),
        // Hints come from what was given beside the transcript; with nothing given, a hint is the transcript retold.
        hints: (known && Array.isArray(j.hints) ? j.hints : []).map((h) => ({ text: String(h?.text ?? "").trim(), message: String(h?.message ?? "").trim() })).filter((h) => h.text).slice(0, 5),
      };
      Object.assign(of(key), { situation, at: new Date().toISOString(), steps: s.items.length });
      return this.state(key);
    },
    async ask(key, question) {
      const q = String(question ?? "").trim();
      if (!q) throw fail(400, "a question about the session");
      const s = sessionOf(key), k = of(key);
      const facts = await search(`${q}\n${s.meta.title ?? ""}`).catch(() => []);
      // The conversation so far; a note the owner sent with a click is in it as sent.
      const before = k.chat.slice(-HISTORY_SENT).map((c) => [c.q && `${ownerFirstName()}: ${c.q}`, c.a && `${assistantName()}: ${c.a}`,
        c.told && `(${assistantName()} told the session: ${c.told})`].filter(Boolean).join("\n")).join("\n\n");
      const r = await llm({
        caller: "session-aside", model: model(), systemInstruction: ASK_SYSTEM(), disableThinking: true,
        question: `${material(s, knownOf(facts, []))}${before ? `\n\nYour conversation with ${ownerFirstName()} about it so far:\n${before}` : ""}\n\n${ownerFirstName()} asks: ${q}\n\n(The JSON object; the answer in ${languageName()}.)`,
      });
      const answer = String(r.json?.answer ?? "").trim() || String(r.text ?? "").trim();
      if (!answer) throw new Error("No answer came back — try again");
      const tell = String(r.json?.tell ?? "").trim();
      let told = null;
      if (tell) { host.send(key, tell, { from: "kepler", context: noteContext() }); told = tell; }
      k.chat.push({ q, a: answer, told, at: new Date().toISOString() });
      k.chat.splice(0, Math.max(0, k.chat.length - CHAT_KEPT));
      return this.state(key);
    },
    // A note the owner sends with a click (a hint's): into the session as the assistant's.
    tell(key, text) {
      const t = String(text ?? "").trim();
      if (!t) throw fail(400, "the note to send");
      sessionOf(key);
      host.send(key, t, { from: "kepler", context: noteContext() });
      of(key).chat.push({ q: null, a: null, told: t, at: new Date().toISOString() });
      return this.state(key);
    },
  };
}

// The session's rounds, all of them: what the atlas says usually changes with their files and none touched (the round
// map's dashed tiles).
async function atlasHintsOf(host, key) {
  const { rounds } = host.roundList(key);
  if (!rounds.length) return [];
  const { hints } = await host.roundFiles(key, rounds[0].n, rounds.at(-1).n);
  return (hints ?? []).sort((a, b) => b.share - a.share).slice(0, ATLAS_HINTS);
}

export const aside = createAside({
  // The owner clicked: never held by the background budget, not counted in it.
  llm: async (args) => { const { callBrainLlm } = await import("../brain/llm.js"); return forOwner(() => callBrainLlm({ ...args, interactive: true })); },
  search: async (text) => (await import("./memoryStore.js")).searchMemories(text, FACTS),
  hints: (key) => atlasHintsOf(sessions, key),
  host: sessions,
  model: () => getConfig().sessions?.asideModel || fastModel(),
});
