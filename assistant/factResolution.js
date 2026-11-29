// assistant/factResolution.js — a fact resolved against the net as it is written, modeled on Graphiti's edge resolution
// (graphiti_core/prompts/dedupe_edges.py). Without it the net only ever adds: restatements of one fact sit below the
// hygiene's dedup threshold (raising it would fold different statements), and a fact the code has moved past stands
// beside the one saying so. Numbers cannot tell a rephrasing from a correction; one cheap model call a fact can.
//
// After a fact is added (addMemory → queueResolution, never awaited by the writer) its candidates are the live facts
// nearest it (cosine ≥ CANDIDATE_SIM, or a tag in common other than a repo's — every fact of a repo shares that one),
// at most MAX_CANDIDATES. The model says which say the same (and what each says the other does not) and which cannot hold
// today beside it. The same: folded into the one that says all (merged_into: archived, its tags joined to the survivor);
// two that each say more stay. Cannot both hold: the older becomes history (superseded_by, invalid_at). Nothing is
// deleted; unarchiveMemory takes a fact back. The owner's notes and confirmed facts are never folded away or superseded:
// a newer fact against one of them is a doubt for the fact checks (flagContradicted), unless the owner's answer on it
// holds. Pinned facts are left alone.
//
// Once per fact (resolved_at): the backfill (resolutionTick) takes the facts written before, and those a reserve or the
// day's budget left. A call it cannot afford is not made.

import fs from "node:fs";
import { getConfig } from "../core/config.js";
import { fastModel } from "../core/llm.js";
import { assistantName, ownerName } from "../core/identity.js";
import {
  readMemory, mergeFacts, supersedeFact, flagContradicted, markResolved, resolvedAt, setMemoryEntities, ownerAnsweredSince, ANSWER_HOLDS_MS,
  getMeta, setMeta,
} from "../core/db.js";
import { cosine } from "../core/embeddings.js";
import { callBrainLlm } from "../brain/llm.js";
import { claudeReserve, isReserved } from "./claudeReserve.js";
import { cachedFacts, invalidateMemoryCache } from "./memoryStore.js";

// Restatements of one fact meet at roughly 0.65–0.85, an unrelated fact on the same topic lower. A tag in common brings
// a fact from ENTITY_SIM on.
export const CANDIDATE_SIM = 0.65;
const ENTITY_SIM = 0.5;
export const MAX_CANDIDATES = 8;
// What the model reads of a fact: a synced note runs up to 40k chars, its name and description say what it holds.
const TEXT_CHARS = 700;

const conf = () => {
  const r = getConfig().memory?.resolution ?? {};
  return { enabled: r.enabled !== false, callsPerDay: r.callsPerDay ?? 200, backfillCallsPerDay: r.backfillCallsPerDay ?? 80 };
};

const tagsOf = (m) => { try { return Array.isArray(m.entities) ? m.entities : JSON.parse(m.entities ?? "[]") ?? []; } catch { return []; } };
const isNote = (m) => m.source === "claude-code";

// The live facts nearest `fact`, best first: [{ m, sim }].
export function candidatesFor(fact, facts, now = new Date().toISOString()) {
  const tags = new Set(tagsOf(fact).filter((k) => !k.startsWith("repo:")));
  const near = [];
  for (const m of facts) {
    if (m.id === fact.id || (m.validUntil && m.validUntil <= now)) continue;
    const sim = cosine(fact.embedding, m.embedding);
    const shared = tags.size > 0 && tagsOf(m).some((k) => tags.has(k));
    if (sim >= CANDIDATE_SIM || (shared && sim >= ENTITY_SIM)) near.push({ m, sim, rank: sim + (shared ? 0.05 : 0) });
  }
  return near.sort((a, b) => b.rank - a.rank).slice(0, MAX_CANDIDATES).map(({ m, sim }) => ({ m, sim }));
}

const sourceOf = (s) => ({ session: "a Claude Code session", chat: `a chat with ${ownerName()}`, "claude-code": `${ownerName()}'s own note`, delegation: "a worker's merge", factcheck: "a fact check", oncall: "a watchdog round", watchdog: "a watchdog round", mail: "a mail", reflection: `${assistantName()}'s reflection` })[s] ?? s;
const clip = (s, n) => { const t = String(s ?? "").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

export const system = () => `You keep ${assistantName()}'s knowledge net in order: what ${assistantName()} has noted about ${ownerName()}'s work — facts from their Claude Code sessions, their chats, their own notes, the fact checks. You are given one fact and, beside it, facts already in the net that are near it in meaning or name the same thing. For each of them, say whether it is the same fact as the given one, or whether the two cannot both hold as things stand today. Most are neither.

The same fact: both make one and the same claim about the same thing, only worded differently. For such a pair, quote the words of the given fact that the other does not say ("only_fact") and the words of the other that the given fact does not say ("only_other") — a detail, a number, a date, a name, a reason or purpose ("to …", "because …"); "" where it says nothing the other does not. Read both whole: what one says in passing counts as much as its headline. Other words for the same thing are no difference. Two facts about different things — a change and another change made with it, a change and its consequence, one part and another — are not the same fact, however near their words.

Cannot both hold: one makes the other false now — a value replaced, a thing moved, renamed or removed, a decision reversed, an owner changed. The older one is then history; say in a few words what changed. Facts about one thing that add to each other, describe another moment or another event, or say what was done on it do not contradict each other: work on a system does not change who owns it, a later date alone proves nothing, and a fact about one part says nothing against a fact about another part.

When unsure, it is neither: a wrong merge or invalidation loses knowledge; a repetition only costs a line.

Reply with one JSON object and nothing else:
{"same": [{"n": <number>, "only_fact": "<quoted words or empty>", "only_other": "<quoted words or empty>"}], "contradicts": [{"n": <number>, "why": "<a few words>"}]}
Empty lists when nothing applies.`;

// A fact as the model reads it: when it was noted, where from, its text (a note: its name and description, then its
// beginning).
const describe = (m, date) => `(noted ${date.slice(0, 10)}, ${sourceOf(m.source)}${isNote(m) && m.name ? ` "${m.name}"` : ""}) ${isNote(m) && m.description ? `${clip(m.description, 300)} — ` : ""}${clip(m.content, TEXT_CHARS)}`;

export function questionFor(fact, factDate, candidates) {
  return `The fact ${describe(fact, factDate)}

Beside it in the net:
${candidates.map((c, i) => `${i + 1}. ${describe(c.m, c.date)}`).join("\n")}`;
}

// The model's answer, checked: numbers of the candidates only, each once; a candidate in both lists is a contradiction
// (a restatement with a change, as Graphiti has it). Of the same fact, the net keeps the one that says all of the other:
// "fact" when only the other says nothing more, "other" the other way round, "either" when neither does — and none when
// each says something the other does not (merged, one detail would be lost). The model names the differences; the code
// picks: asked to pick itself ("keep"), a small model folds facts whose extra detail it overlooks.
const said = (s) => String(s ?? "").trim().replace(/^(none|nothing|n\/a|-)\.?$/i, "");
export function parseResolution(json, count) {
  const ok = (n) => Number.isInteger(n) && n >= 1 && n <= count;
  const contradicts = new Map();
  for (const c of Array.isArray(json?.contradicts) ? json.contradicts : []) if (ok(c?.n) && !contradicts.has(c.n)) contradicts.set(c.n, String(c.why ?? "").trim() || "a newer fact says otherwise");
  const same = new Map();
  for (const s of Array.isArray(json?.same) ? json.same : []) {
    if (!ok(s?.n) || contradicts.has(s.n) || same.has(s.n)) continue;
    const onlyFact = said(s.only_fact), onlyOther = said(s.only_other);
    if (onlyFact && onlyOther) continue;
    same.set(s.n, onlyFact ? "fact" : onlyOther ? "other" : "either");
  }
  return { same, contradicts };
}

// The answer's object when brain/llm.js could not read it: a Windows path quoted from a fact (C:\Git\tools\mcp) is no
// valid JSON. Only \" \\ \/ and \uXXXX stay escapes, every other backslash is one — \t in \tools too.
export function looseJson(text) {
  const m = String(text ?? "").match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0].replace(/\\(["\\/]|u[0-9a-fA-F]{4})|\\/g, (all, esc) => esc ? all : "\\\\")); } catch { return null; }
}

// When a fact was noted: a note's file was last written (its row's date is its first sync), else its row's.
async function dateOf(m) {
  if (isNote(m)) {
    const p = readMemory(m.id)?.sourcePath;
    if (p) try { return (await fs.promises.stat(p)).mtime.toISOString(); } catch { /* gone from disk: its row's date */ }
  }
  return m.createdAt;
}

// A number, a version or a date the folded fact says, the kept one says too — the hygiene's rule (factSignature), one
// way: a small model under-reads the given fact's own details (a commit time, a version).
const numbersIn = (t) => new Set(String(t ?? "").match(/\d+(?:[.:]\d+)*/g) ?? []);
const numbersCovered = (loser, winner) => { const w = numbersIn(`${winner.description ?? ""} ${winner.content}`); return [...numbersIn(loser.content)].every((n) => w.has(n)); };

// Never folded away or superseded: the owner's notes, what a source or the owner confirmed, what the owner pinned.
const kept = (m) => isNote(m) || !!m.confirmedAt || !!m.protected;
// Of two facts saying the same, the one the net keeps when either would do: the one never folded away, else the newer
// (a rephrasing carries the current state — the hygiene's rule).
const keeperOf = (a, b) => (kept(a) !== kept(b) ? (kept(a) ? a : b) : (a.date >= b.date ? a : b));

// The day's calls (meta): { day, calls, backfill }.
const BUDGET_KEY = "factResolution:budget";
const today = () => new Date().toLocaleDateString("sv-SE");
export function budgetLeft(kind, c = conf()) {
  const b = JSON.parse(getMeta(BUDGET_KEY) ?? "null");
  const used = b?.day === today() ? b : { calls: 0, backfill: 0 };
  return kind === "backfill" ? Math.min(c.callsPerDay - used.calls, c.backfillCallsPerDay - used.backfill) : c.callsPerDay - used.calls;
}
function spend(kind) {
  const b = JSON.parse(getMeta(BUDGET_KEY) ?? "null");
  const used = b?.day === today() ? b : { day: today(), calls: 0, backfill: 0 };
  used.calls++;
  if (kind === "backfill") used.backfill++;
  setMeta(BUDGET_KEY, JSON.stringify(used));
}

// One fact resolved: { called, merged: [ids], superseded: [ids], flagged: [ids], into } — into: the survivor when the
// fact itself was folded away. `facts`: the live facts with their vectors (memoryStore's cache), `call`: the model.
export async function resolveFact(id, { facts = cachedFacts(), call = callBrainLlm, kind = "write" } = {}) {
  const out = { id, called: false, merged: [], superseded: [], flagged: [], into: null };
  if (resolvedAt(id)) return out;
  const fact = facts.find((m) => m.id === id);
  if (!fact) { markResolved(id); return out; } // archived or expired meanwhile: nothing to resolve
  const near = candidatesFor(fact, facts);
  if (!near.length) { markResolved(id); return out; }
  fact.date = await dateOf(fact);
  for (const c of near) c.date = c.m.date = await dateOf(c.m);
  const res = await call({
    caller: kind === "backfill" ? "fact-resolution-backfill" : "fact-resolution", model: fastModel(),
    systemInstruction: system(), question: questionFor(fact, fact.date, near), disableThinking: true,
  });
  spend(kind);
  out.called = true;
  out.usage = { tokensIn: res.tokensIn ?? 0, tokensOut: res.tokensOut ?? 0, cacheReadTokens: res.cacheReadTokens ?? 0, costUsd: res.costUsd ?? 0 };
  const json = res.json ?? looseJson(res.text);
  // No answer to carry out: once is enough — taken again, it would cost a call each day.
  if (!json) { markResolved(id); throw new Error(`fact resolution of #${id}: no JSON in the answer (${clip(res.text, 120)})`); }
  const { same, contradicts } = parseResolution(json, near.length);

  // The same: what the fact says all of goes into it; the fact into the first that says all of it.
  let survivor = fact;
  const into = new Map(); // survivor id → [ids folded into it]
  const fold = (loser, winner) => { into.set(winner.id, [...(into.get(winner.id) ?? []), loser.id]); out.merged.push(loser.id); };
  const outer = [];
  for (const [n, keep] of same) {
    const other = near[n - 1].m;
    const winner = keep === "fact" ? fact : keep === "other" ? other : keeperOf(fact, other);
    const loser = winner === fact ? other : fact;
    if (kept(loser)) continue; // a note, a confirmed or a pinned fact says less: both stay
    if (!numbersCovered(loser, winner)) continue;
    if (loser === fact) outer.push(other); else fold(other, fact);
  }
  if (outer.length) { survivor = outer[0]; fold(fact, survivor); out.into = survivor.id; }
  for (const [winner, losers] of into) {
    const w = winner === fact.id ? fact : survivor;
    const tags = [...new Set([tagsOf(w), ...losers.map((l) => tagsOf(facts.find((m) => m.id === l)))].flat())];
    if (tags.length > tagsOf(w).length) { setMemoryEntities(w.id, tags); w.entities = tags; }
    mergeFacts(w.id, losers, `Says the same as #${w.id} (fact resolution)`);
  }

  // Cannot both hold: the older is history — or, one that is kept, a doubt for the fact checks.
  const heldSince = new Date(Date.now() - ANSWER_HOLDS_MS).toISOString();
  for (const [n, why] of contradicts) {
    const other = near[n - 1].m;
    const [older, newer] = other.date <= fact.date ? [other, survivor] : [fact, other];
    if (out.merged.includes(older.id) || older.protected) continue;
    const newerDate = newer === survivor ? fact.date : newer.date;
    if (kept(older)) {
      if (!ownerAnsweredSince(older.id, heldSince) && flagContradicted(older.id, `A newer fact (#${newer.id}, ${newerDate.slice(0, 10)}) says otherwise: ${clip(newer.content, 300)} — ${why}`)) out.flagged.push(older.id);
      continue;
    }
    if (supersedeFact(older.id, newer.id, newerDate, `Superseded by #${newer.id} (fact resolution): ${why}`)) out.superseded.push(older.id);
    if (older === fact) break; // the fact itself is history: nothing more to judge from it
  }
  markResolved(id);
  if (out.merged.length || out.superseded.length || out.flagged.length) {
    invalidateMemoryCache();
    console.log(`[resolution] #${id}: ${[
      out.merged.length && `${out.merged.map((m) => `#${m}`).join(", ")} folded${out.into ? ` (into #${out.into})` : ` into #${id}`}`,
      out.superseded.length && `${out.superseded.map((m) => `#${m}`).join(", ")} superseded`,
      out.flagged.length && `${out.flagged.map((m) => `#${m}`).join(", ")} doubted for the fact checks`,
    ].filter(Boolean).join("; ")}`);
  }
  return out;
}

// ---- the writer's queue -------------------------------------------------------------------------------------------

// The model resolution asks: the fast model through the Agent SDK. Under node --test nothing reaches it unless a test
// gives its own (setResolutionCallForTests): every addMemory of the tests would call Claude.
let resolveCall = callBrainLlm;
export const setResolutionCallForTests = (fn) => { resolveCall = fn ?? callBrainLlm; };

let queue = Promise.resolve();
// A fact just added, resolved after the writes before it, one at a time; the writer never waits. Not while Claude is in
// reserve or the day's calls are spent: the backfill takes it later. The job's promise (tests), null when none was made.
export function queueResolution(id) {
  if (process.env.NODE_TEST_CONTEXT && resolveCall === callBrainLlm) return null;
  if (!conf().enabled) return null;
  const job = queue.then(async () => {
    if (claudeReserve() || budgetLeft("write") <= 0) return null;
    return resolveFact(id, { call: resolveCall });
  }).catch((e) => {
    if (!isReserved(e)) console.warn(`[resolution] #${id} not resolved: ${e.message}`);
    return null;
  });
  queue = job;
  return job;
}

// ---- the backfill -----------------------------------------------------------------------------------------------------

// What a reserve or the day's budget left unresolved: a few calls a run, the entity with the most unresolved facts first
// (its facts, newest first — the older ones they make history go with them), the facts without a tag of their own last;
// then one round of entity aliases (assistant/entityAliases.js). Only while the owner is away from the PC (15 min): its
// first read of the facts with their vectors holds the event loop. Progress in meta (factResolution:backfill), a line
// per run; resolved_at is what it resumes from. Nothing is deleted: see resolveFact and aliasEntity.
const BACKFILL_KEY = "factResolution:backfill";
export const BACKFILL_CALLS_PER_RUN = 8;
const AWAY_S = 15 * 60;

// The unresolved facts in the order the backfill takes them: [{ id, group }].
export function backfillOrder(unresolved) {
  const groups = new Map();
  for (const f of unresolved) for (const k of f.entities) if (!k.startsWith("repo:")) groups.set(k, (groups.get(k) ?? 0) + 1);
  const groupOf = (f) => f.entities.filter((k) => !k.startsWith("repo:")).sort((a, b) => groups.get(b) - groups.get(a) || (a < b ? -1 : 1))[0] ?? null;
  return unresolved.map((f) => ({ id: f.id, group: groupOf(f) }))
    .sort((a, b) => (a.group === null) - (b.group === null) || (groups.get(b.group) ?? 0) - (groups.get(a.group) ?? 0)
      || (a.group ?? "").localeCompare(b.group ?? "") || b.id - a.id);
}

const away = async () => ((await (await import("../core/atPc.js")).getIdleSeconds()) ?? 0) >= AWAY_S;

// One run, in the writer's queue (never beside a write-time resolution). `call`: the model; `isAway`: a test's own.
export function resolutionTick({ call = resolveCall, isAway = away } = {}) {
  if (process.env.NODE_TEST_CONTEXT && call === callBrainLlm) return Promise.resolve(null);
  const job = queue.then(() => backfillRun({ call, isAway }));
  queue = job.catch(() => null);
  return job;
}

async function backfillRun({ call, isAway }) {
  const c = conf();
  if (!c.enabled || claudeReserve() || budgetLeft("backfill", c) <= 0 || !(await isAway())) return null;
  const { readUnresolvedFacts } = await import("../core/db.js");
  const { aliasRound } = await import("./entityAliases.js");
  const started = Date.now();
  const run = { resolved: 0, calls: 0, merged: 0, superseded: 0, flagged: 0, groups: [], aliased: 0, fixed: 0, tokensIn: 0, tokensOut: 0, errors: 0 };
  const order = backfillOrder(readUnresolvedFacts());
  if (order.length) {
    const facts = [...cachedFacts()]; // read once a run; what the run archives leaves this copy as it goes
    const gone = new Set();
    for (const { id, group } of order) {
      if (run.calls >= BACKFILL_CALLS_PER_RUN || budgetLeft("backfill", c) <= 0 || claudeReserve()) break;
      if (gone.has(id)) continue;
      let r;
      try { r = await resolveFact(id, { facts: facts.filter((m) => !gone.has(m.id)), call, kind: "backfill" }); } catch (e) {
        if (isReserved(e)) break;
        run.errors++;
        console.warn(`[resolution] backfill #${id}: ${e.message}`);
        continue;
      }
      run.resolved++;
      if (r.called) { run.calls++; run.tokensIn += r.usage?.tokensIn ?? 0; run.tokensOut += r.usage?.tokensOut ?? 0; }
      for (const x of [...r.merged, ...r.superseded]) gone.add(x);
      run.merged += r.merged.length; run.superseded += r.superseded.length; run.flagged += r.flagged.length;
      if (group && !run.groups.includes(group)) run.groups.push(group);
    }
  }
  // The registry's names, one call a run while pairs are left and the day's calls allow.
  if (budgetLeft("backfill", c) > 0 && !claudeReserve()) {
    try {
      const a = await aliasRound({ call });
      if (a.called) { spend("backfill"); run.calls++; run.tokensIn += a.usage?.tokensIn ?? 0; run.tokensOut += a.usage?.tokensOut ?? 0; }
      run.aliased = a.aliased.length; run.fixed = a.fixed.length;
      if (a.aliased.length || a.fixed.length) console.log(`[resolution] entities: ${[...a.fixed, ...a.aliased].map(([x, y]) => `${x} → ${y}`).join("; ")}`);
    } catch (e) {
      if (!isReserved(e)) { run.errors++; console.warn(`[resolution] entity aliases: ${e.message}`); }
    }
  }
  const left = readUnresolvedFacts().length;
  const before = JSON.parse(getMeta(BACKFILL_KEY) ?? "null") ?? { runs: 0, resolved: 0, calls: 0, merged: 0, superseded: 0, flagged: 0, aliased: 0, fixed: 0, since: new Date().toISOString() };
  const progress = { ...before, runs: before.runs + 1, lastRunAt: new Date().toISOString(), left,
    ...Object.fromEntries(["resolved", "calls", "merged", "superseded", "flagged", "aliased", "fixed"].map((k) => [k, before[k] + run[k]])) };
  setMeta(BACKFILL_KEY, JSON.stringify(progress));
  console.log(`[resolution] backfill: ${run.resolved} facts resolved in ${run.calls} calls (${run.tokensIn} tokens in, ${run.tokensOut} out), ${run.merged} folded, ${run.superseded} superseded, ${run.flagged} doubted, ${run.aliased} aliases, ${run.fixed} kinds fixed${run.errors ? `, ${run.errors} errors` : ""}; ${left} facts left${run.groups.length ? ` (${run.groups.slice(0, 4).join(", ")}${run.groups.length > 4 ? ", …" : ""})` : ""} (${((Date.now() - started) / 1000).toFixed(1)} s)`);
  return { ...run, left };
}
