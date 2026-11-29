// assistant/sessionPrimer.js — the knowledge net's notes on a hosted session's first task. A net that is written but
// hardly read is worth little: a new session in a Kepler tab (assistant/sessionHost.js) gets at most
// memory.sessionStartFacts (5) facts that bear on its first task, dated and to be verified, so it need not ask the net
// itself. Only trusted facts: session-mined facts are often wrong or need a correction once checked. Each start is
// recorded in knowledge_calls (tool "session-start") and its facts count as recalled, so whether the notes earn their
// place can be measured.

import fs from "node:fs";
import path from "node:path";
import { getConfig } from "../core/config.js";
import { assistantName, ownerFirstName } from "../core/identity.js";
import { readPrimerFacts, insertKnowledgeCall, bumpMemoryRecalls } from "../core/db.js";
import { similarityToQuery, ticketKeysIn } from "./memoryStore.js";
import { originOf } from "./factChecks.js";

export const PRIMER_TOOL = "session-start";
// A block of its own in the owner's first turn, as the editor's is: a text block that opens with a tag is no prompt of
// theirs — not in the tab read back (sessionHost typed()), not the session's name in Claude Code's list, not mined as
// their words.
export const NOTES_OPEN = "<kepler_notes>";
const NOTES_CLOSE = "</kepler_notes>";

// Sources whose facts are trusted as they are: the owner's own Claude Code notes, what they told the assistant, the fact
// checks' corrections, their profile, their verdicts on the watchdog's alerts (source "oncall", written by the watchdog
// plugin's brain module). A session's, a mail's, a worker's or a reflection's fact only once a fact check confirmed it.
const TRUSTED = new Set(["claude-code", "chat", "factcheck", "profile", "oncall", "watchdog"]);
// Cosine of the task to a fact from which the fact counts as bearing on it — better no notes than noise. Measured with
// voyage-3-lite: what bore on a task scored ~0.53-0.73, what only shared a word with it ~0.40-0.50.
export const MIN_SIMILARITY = 0.5;
// A fact tagged with a ticket the task names or with the session's repo ranks a little higher. Not deriveEntities: its
// repo names come from the registry's walk of the repo roots, which holds the event loop when its cache is cold.
const ENTITY_BOOST = 0.05;
// The block's size, and a fact's text within it: five facts of ~200 chars each (the net's mean) fit.
export const MAX_CHARS = 1500;
const TEXT_MAX = 260;
// The latency budget of a session's start (an embedding call answers in well under a second, but a slow one must not
// hold the owner's first message): the notes not there by then, the session starts without them.
export const BUDGET_MS = 2000;

// A fact check's last word: the owner's answer over the worker's verdict — "unknown" (they could not judge) leaves the
// verdict.
const confirmed = (f) => f.answer === "true" || (f.verdict === "confirmed" && (f.answer == null || f.answer === "unknown"));
const refuted = (f) => !confirmed(f) && (["false", "other", "backlog"].includes(f.answer) || f.verdict === "refuted");

// Whether a live fact may be shown. A note's check was carried out on its file (curation.js: false wrote the
// evaluator's text or deleted it, the owner's words were appended) — the row is the note as it reads now.
export function trusted(f) {
  if (refuted(f) && f.source !== "claude-code") return false;
  return TRUSTED.has(originOf(f)) || confirmed(f);
}

const oneLine = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
// A watchdog fact as the alert's head and the owner's verdict (brain/modules/onCall/alert.js experienceOf: "Watchdog
// <date> (<scope>): <title> — <the round's message> <first name>…"): the verdict is what the owner vouched for, and cut
// to its first chars the fact ended inside the round's message. A scope may hold parentheses and a dash of its own
// ("EU latest — Release 1.25.0", "us latest (1.25.0, a1b2c)").
const escapeRx = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const watchdogFact = () => new RegExp(`^(Watchdog \\d{4}-\\d{2}-\\d{2}(?: \\((?:[^()]|\\([^()]*\\))*\\))?: .*?) — .*? (${escapeRx(ownerFirstName())}\\b.*)$`, "s");
const textOf = (f) => {
  const m = f.source === "oncall" || f.source === "watchdog" ? watchdogFact().exec(f.content) : null;
  return oneLine(m ? `${m[1]} — ${m[2]}` : f.content);
};

// One fact's line. A note by its description and file, dated by the file (its row keeps the day it was first synced);
// null when the file is gone — the next sync archives it.
function lineOf(f) {
  const origin = originOf(f);
  if (f.source === "claude-code") {
    if (!f.sourcePath || !fs.existsSync(f.sourcePath)) return null;
    const day = fs.statSync(f.sourcePath).mtime.toISOString().slice(0, 10);
    return `- ${clip(oneLine(f.description || f.name || f.content), TEXT_MAX)} (claude-code note ${path.basename(f.sourcePath)}, ${day})`;
  }
  return `- ${clip(textOf(f), TEXT_MAX)} (${TRUSTED.has(origin) ? origin : `${origin}, confirmed`}, ${String(f.createdAt).slice(0, 10)})`;
}

async function pick(task, repo, max, now) {
  const facts = readPrimerFacts(now.toISOString()).filter(trusted);
  if (!facts.length) return { block: null, facts: [] };
  const sims = await similarityToQuery(task, facts.map((f) => f.id));
  if (!sims) return { error: "the embedding API failed" };
  const named = new Set([...ticketKeysIn(task).map((k) => `ticket:${k}`), ...(repo ? [`repo:${repo}`] : [])]);
  const ranked = facts.map((f) => ({ ...f, sim: sims.get(f.id) ?? 0 }))
    .filter((f) => f.sim >= MIN_SIMILARITY)
    .map((f) => ({ ...f, rank: f.sim + (f.entities.some((e) => named.has(e)) ? ENTITY_BOOST : 0) }))
    .sort((a, b) => b.rank - a.rank);
  const head = `${assistantName()}'s notes that may bear on this (as of ${now.toISOString().slice(0, 10)}, verify before relying on them):`;
  const lines = [], shown = [];
  let size = NOTES_OPEN.length + head.length + NOTES_CLOSE.length + 2;
  for (const f of ranked) {
    if (shown.length >= max) break;
    const line = lineOf(f);
    if (!line) continue;
    if (size + line.length + 1 > MAX_CHARS) break;
    lines.push(line);
    shown.push({ id: f.id, sim: Math.round(f.sim * 1000) / 1000 });
    size += line.length + 1;
  }
  if (!shown.length) return { block: null, facts: [] };
  return { block: [NOTES_OPEN, head, ...lines, NOTES_CLOSE].join("\n"), facts: shown };
}

// The notes for a new session's first task — repo: the one the session runs in (its folder's git root, a worktree's
// main repo) —: { block (null: nothing bears on it closely enough), facts ({ id, sim } of the ones shown), ms, error }.
// null when memory.sessionStart is off. Rejects only on a fault of its own.
export async function primeSession(task, { repo = null, budgetMs = BUDGET_MS, now = new Date() } = {}) {
  const cfg = getConfig().memory ?? {};
  if (cfg.sessionStart === false) return null;
  const t0 = Date.now();
  let timer;
  const late = new Promise((r) => { timer = setTimeout(() => r({ error: `no notes within ${budgetMs} ms` }), budgetMs); });
  const found = await Promise.race([pick(task, repo, cfg.sessionStartFacts ?? 5, now), late]).finally(() => clearTimeout(timer));
  if (found.error) console.warn(`[primer] ${found.error}: the session starts without the knowledge net's notes`);
  return { block: found.block ?? null, facts: found.facts ?? [], ms: Date.now() - t0, error: found.error ?? null };
}

// A session's start as knowledge_calls keeps it — its task first (the Knowledge station shows an input's first text),
// the facts shown with their similarity — and those facts recalled (recall_count, last_recalled_at), as a search's are.
export function recordPrimer({ sessionId, cwd, task, block, facts, ms, error }) {
  insertKnowledgeCall({ tool: PRIMER_TOOL, cwd, input: JSON.stringify({ task: String(task).slice(0, 300), sessionId, facts }), chars: block?.length ?? 0, empty: !block, ms, error });
  if (facts.length) bumpMemoryRecalls(facts.map((f) => f.id));
}
