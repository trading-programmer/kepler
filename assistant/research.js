// assistant/research.js — Research: a term or a question looked up in every source there is: the knowledge net (its
// facts, the entity the term names), the atlas (the code units it names, with their part of the system, people and
// tickets), the owner's repos (git grep, the commits that name it), and the sources active plugins add
// (ctx.researchSource: a ticket tracker, a wiki). Each source's hits show as they come; then Claude writes what is
// worth knowing from them alone, each point with the hits it rests on ([N1], [A2], …). "Dig deeper": a reading run
// that looks further itself and writes the same. The owner starts it: never held for the budget reserve. The last 20
// are kept (core/db/research.js); one under way lives here until it ends.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { searchEntities, readMemoriesByEntity, saveResearch, readResearch, listResearch, getSessionRun, readLatestRunEvent } from "../core/db.js";
import { getConfig } from "../core/config.js";
import { dispatchChat, chatModel } from "../core/llm.js";
import { contributions } from "../core/plugins.js";
import { ownerFirstName, languageName, language } from "../core/identity.js";
import { listRepos } from "../git/repoRegistry.js";
import { searchMemories } from "./memoryStore.js";
import { searchAtlas, nodeRecord, atlasStatus, atlasCheckouts, ATLAS_REPO_DIRS, REPO_ROOT } from "./atlas/index.js";
import { forOwner } from "./claudeReserve.js";

const BUILTIN = ["net", "atlas", "git"];
const LABELS = { net: "Knowledge net", atlas: "Atlas", git: "Git" };
const SOURCE_MS = 20_000;
const conf = () => getConfig().research ?? {};

// The words a keyword source searches for: the question's own words without its frame ("what does", "how does … work"),
// per language the owner may ask in; a question that is all frame keeps its words.
const STOP_WORDS = {
  en: "what how where who when why which is are does do the a an and or with of for in on at to about explain tell me show work works mean means",
  de: "was wie wo wer wann warum welche welcher welches ist sind wird werden macht machen tut funktioniert funktionieren " +
    "gibt geht bedeutet heißt heisst steht liegt kann soll muss der die das den dem des ein eine einen einem einer und oder mit von für fuer " +
    "im in auf an zu zum zur über ueber bei aus nach vor alles infos info zeig zeige erklär erkläre erklaer mir mich uns",
};
const STOP = new Set(Object.values(STOP_WORDS).join(" ").split(" "));
export function termsOf(q) {
  const words = String(q).split(/[^\p{L}\p{N}_.-]+/u).map((w) => w.replace(/^[.-]+|[.-]+$/g, "")).filter((w) => w.length >= 2);
  const kept = [...new Set(words.filter((w) => !STOP.has(w.toLowerCase())))];
  return kept.length ? kept.slice(0, 4) : words.slice(0, 4);
}

const unavailable = (why) => Object.assign(new Error(why), { unavailable: true });
const short = (t, n) => (String(t ?? "").length > n ? `${String(t).slice(0, n - 1)}…` : String(t ?? ""));
const run = (cmd, args, opts) => new Promise((resolve, reject) => execFile(cmd, args, { windowsHide: true, maxBuffer: 4 << 20, ...opts }, (e, out) => (e && e.code !== 1 ? reject(e) : resolve(out ?? ""))));

// ── the built-in sources: each returns its hits (ref, title, what the UI and the write-up need); throws unavailable()
// when there is no such source here ──
export const SOURCE_FNS = {
  async net(q, terms) {
    const facts = (await searchMemories(q, 10, 0.35)).map((m) => ({ id: m.id, text: short(m.content, 500), score: Math.round(m.score * 100) / 100 }));
    const seen = new Set(facts.map((f) => f.id));
    const entities = [...new Map(terms.flatMap((t) => searchEntities(t)).map((e) => [e.key, e])).values()].sort((a, b) => b.factCount - a.factCount).slice(0, 2);
    for (const e of entities) for (const m of readMemoriesByEntity(e.key).slice(0, 6)) if (!seen.has(m.id)) { seen.add(m.id); facts.push({ id: m.id, text: short(m.content, 500), entity: e.key }); }
    return facts.slice(0, 14).map((f) => ({ title: f.text, meta: f.entity ?? null, fact: f.id }));
  },
  async atlas(q, terms) {
    const keys = searchAtlas(terms.join(" "), { limit: 6 });
    if (!keys.length && !atlasStatus().nodes) throw unavailable("no atlas yet: pick its repos in Settings");
    return keys.map((k) => {
      const r = nodeRecord(k), n = r.node;
      return {
        title: r.name, meta: n ? `${n.repo}/${n.path}` : r.kind ?? null, text: short(r.summary ?? r.description?.facts?.[0] ?? "", 400),
        cluster: r.cluster?.name ?? null, people: r.people.map((p) => p.key.slice(7)), tickets: r.tickets.map((t) => t.key.slice(7)),
        file: n && ATLAS_REPO_DIRS.has(n.repo) ? path.join(ATLAS_REPO_DIRS.get(n.repo), n.path) : null,
      };
    });
  },
  async git(q, terms) {
    // The atlas's repos when it has some, else every repo of the workspace.
    const all = ATLAS_REPO_DIRS.size ? [...ATLAS_REPO_DIRS] : listRepos().map((r) => [r.name, r.path]);
    const repos = all.filter(([, dir]) => fs.existsSync(path.join(dir, ".git")));
    if (!repos.length) throw unavailable("no repos in the workspace");
    const grepTerms = terms.filter((t) => t.length >= 3);
    if (!grepTerms.length) return [];
    const hits = [];
    await Promise.all(repos.map(async ([repo, cwd]) => {
      const ex = grepTerms.flatMap((t) => ["-e", t]);
      // One repo that cannot be read (a checkout mid-rebase) leaves the others' hits.
      const [grep, log] = await Promise.all([
        run("git", ["grep", "-n", "-i", "-I", "--max-count=2", "--full-name", ...ex, "--", ".", ":!*.lock", ":!*package-lock.json", ":!*.min.*"], { cwd, timeout: SOURCE_MS }),
        run("git", ["log", "-i", "-n", "4", "--format=%h%x09%ad%x09%an%x09%s", "--date=short", ...grepTerms.flatMap((t) => ["--grep", t])], { cwd, timeout: SOURCE_MS }),
      ]).catch((e) => { console.warn(`[research] git in ${repo}: ${e.message}`); return ["", ""]; });
      for (const line of grep.split("\n").filter(Boolean).slice(0, 6)) {
        const m = /^(.+?):(\d+):(.*)$/.exec(line);
        if (m) hits.push({ title: `${repo}/${m[1]}:${m[2]}`, text: short(m[3].trim(), 200), file: path.join(cwd, m[1]), line: Number(m[2]), repo });
      }
      for (const line of log.split("\n").filter(Boolean)) {
        const [hash, date, author, subject] = line.split("\t");
        hits.push({ title: subject, meta: `${repo} · ${hash} · ${date} · ${author}`, commit: hash, repo });
      }
    }));
    return hits.slice(0, 40);
  },
};
const REF = { net: "N", atlas: "A", git: "G" };

// Every source in order — the built-in ones, then the active plugins' ({ key, label, search }) — with its ref letter:
// the built-in ones' fixed, a plugin's its key's first letter, more of the key while that is taken.
function withRefs(list) {
  const taken = new Set();
  return list.map((src) => {
    let ref = REF[src.key];
    for (let n = 1; !ref || taken.has(ref); n++) ref = n <= src.key.length ? src.key.slice(0, n).toUpperCase() : `${src.key.slice(0, 1).toUpperCase()}${n}`;
    taken.add(ref);
    return { ...src, ref };
  });
}
function allSources() {
  const list = BUILTIN.map((key) => ({ key, label: LABELS[key], search: SOURCE_FNS[key] }));
  for (const c of contributions("research")) {
    if (list.some((s) => s.key === c.key)) { console.warn(`[research] plugin ${c.plugin}: source "${c.key}" is taken, left out`); continue; }
    list.push({ key: String(c.key), label: c.label ?? String(c.key), search: (q, terms) => c.search(q, terms) });
  }
  return withRefs(list);
}
// A test's own sources: { key: async (q, terms) => hits }.
const givenSources = (fns) => withRefs(Object.entries(fns).map(([key, search]) => ({ key, label: LABELS[key] ?? key, search })));
const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_, reject) => setTimeout(() => reject(new Error(`${what}: no answer within ${ms / 1000} s`)), ms))]);

// ── the write-up: Claude, from the hits alone ──
// The write-up's sections, headed in the owner's language.
const HEADINGS = {
  en: ["In short", "Worth knowing", "In the code", "Docs & tickets", "People", "Open questions"],
  de: ["Kurz gesagt", "Wissenswertes", "Im Code", "Doku & Tickets", "Ansprechpartner", "Offen oder widersprüchlich"],
};
const headings = () => HEADINGS[language()] ?? HEADINGS.en;

function writeSystem() {
  const [short, worth, code, docs, people, open] = headings();
  const owner = ownerFirstName();
  return `You research for ${owner}. Write what is worth knowing about ${owner}'s question from the material below ALONE — never from your own knowledge. Every point carries the refs it rests on in square brackets, e.g. [N2][G1]. Where the material says nothing, say so plainly; where sources disagree, say which says what.
Write in ${languageName()}, unless the question is in another language: then in the question's. Markdown, these sections in this order, each left out when the material has nothing for it:
## ${short} — two or three sentences: what it is, what it does.
## ${worth} — five to ten bullets, the most useful first (how it works, how it is used, where it runs, gotchas, recent changes).
## ${code} — bullets "repo/path — what it is there".
## ${docs} — the pages and tickets worth opening, one line each on why.
## ${people} — who works on it or knows it, and why (from commits, the atlas, the facts).
## ${open} — what is unclear or contradictory.
(For a question in another language, translate the headings.) Be concrete, no filler.`;
}
function material(r) {
  const parts = [];
  for (const s of r.order ?? Object.keys(r.sources)) {
    const src = r.sources[s];
    if (!src?.hits.length) continue;
    parts.push(`### ${r.labels?.[s] ?? s}\n${src.hits.map((h) => `[${h.ref}] ${h.title}${h.meta ? ` (${h.meta})` : ""}${h.text ? ` — ${h.text}` : ""}${h.cluster ? ` · part of ${h.cluster}` : ""}${h.people?.length ? ` · people: ${h.people.join(", ")}` : ""}${h.tickets?.length ? ` · tickets: ${h.tickets.join(", ")}` : ""}`).join("\n")}`);
  }
  return parts.join("\n\n");
}
async function writeUp(r, onText) {
  const res = await dispatchChat({
    useCase: "research", caller: "research", interactive: true,
    question: `${ownerFirstName()}'s question: ${r.q}\n\n=== MATERIAL ===\n${material(r) || "(nothing found in any source)"}\n=== END ===`,
    systemInstruction: writeSystem(),
    claudeContext: { model: conf().model ?? chatModel(), maxTurns: 1, disableThinking: true, onTextDelta: onText },
  });
  return res.text;
}

// ── a research: started, its sources gathered side by side, its write-up streamed into it ──
const live = new Map(); // id → the research under way, and an hour after it ended (its deeper run as long as it runs)
const view = (r) => ({ ...r });
function prune(now = Date.now()) {
  for (const [id, r] of live) if (r.status !== "gathering" && r.status !== "writing" && r.deep?.state !== "running" && now - Date.parse(r.at) > 3_600_000) live.delete(id);
}
// sources: a test's own ({ key: fn }); else the built-in ones and the active plugins'. The research carries the sources'
// order and labels, so a page shows a plugin's source without knowing it.
export function startResearch(q, { sources = null, write = writeUp } = {}) {
  const query = String(q ?? "").trim().slice(0, 300);
  if (!query) throw Object.assign(new Error("nothing to search for"), { status: 400 });
  const list = sources ? givenSources(sources) : allSources();
  const r = {
    id: crypto.randomUUID(), q: query, at: new Date().toISOString(), terms: termsOf(query), status: "gathering",
    order: list.map((s) => s.key), labels: Object.fromEntries(list.map((s) => [s.key, s.label])),
    sources: Object.fromEntries(list.map((s) => [s.key, { state: "searching", hits: [], note: null }])), text: "", error: null, deep: null,
  };
  prune();
  live.set(r.id, r);
  const done = forOwner(() => gather(r, list, write)).catch((e) => { r.status = "failed"; r.error = e.message; }).finally(() => saveResearch(r));
  return { id: r.id, done };
}
async function gather(r, list, write) {
  await Promise.all(list.map(async (s) => {
    const src = r.sources[s.key];
    try {
      const hits = await withTimeout(s.search(r.q, r.terms), SOURCE_MS, s.key);
      src.hits = hits.map((h, i) => ({ ...h, ref: `${s.ref}${i + 1}` }));
      src.state = "done";
    } catch (e) {
      src.state = e.unavailable ? "unavailable" : "failed";
      src.note = e.message;
    }
  }));
  r.status = "writing";
  r.text = await write(r, (delta) => { r.text += delta; });
  r.status = "done";
}

export function getResearch(id) {
  const r = live.get(id) ?? readResearch(id);
  if (!r) throw Object.assign(new Error(`no research ${id}`), { status: 404 });
  return view(r);
}
export const recentResearch = () => listResearch();

// ── dig deeper: a reading run on the question and what the quick search found ──
const deepPrompt = (r) => {
  const owner = ownerFirstName();
  return `Research for ${owner}. The question: "${r.q}"

A quick search found the material below (refs in brackets). Read further yourself — ${owner}'s checkouts under ${atlasCheckouts()}, the knowledge tools (knowledge_search, knowledge_entity, atlas_lookup), and the reading MCP tools you have (a ticket tracker, a wiki). Verify what the material says, correct it where it is wrong, fill what it lacks: how it works, where it lives in the code (repo/path:line), how it is used, who knows it, the pages and tickets that matter.

Answer in ${languageName()} (in the question's language when that is another), in markdown with the sections: ${headings().join(", ")}. Cite files as repo/path:line, pages and tickets by link. Read only — change nothing.

=== MATERIAL ===
${material(r) || "(nothing)"}
=== END ===`;
};
const DEEP_EVERY_MS = 5000;
let following = null;
export async function digDeeper(id, { start = null } = {}) {
  const r = live.get(id) ?? readResearch(id);
  if (!r) throw Object.assign(new Error(`no research ${id}`), { status: 404 });
  if (r.status !== "done") throw Object.assign(new Error("the quick search is still under way"), { status: 409 });
  if (r.deep?.state === "running") return view(r);
  live.set(r.id, r);
  const c = conf();
  const { runId } = await (start ?? (await import("./runs.js")).startRun)({
    title: `Research: ${r.q}`.slice(0, 80), input: deepPrompt(r), repoPath: REPO_ROOT, workspace: "none", readOnly: "strict",
    maxBudgetUsd: c.deepBudgetUsd ?? 2, model: c.deepModel ?? chatModel(), mine: false, limited: false, interactive: true,
  });
  r.deep = { state: "running", runId, at: new Date().toISOString(), text: null, error: null };
  saveResearch(r);
  following ??= setInterval(followDeep, DEEP_EVERY_MS);
  return view(r);
}
// The deeper runs that ended: their answer into their research.
export function followDeep() {
  let open = 0;
  for (const r of live.values()) {
    if (r.deep?.state !== "running") continue;
    const run = getSessionRun(r.deep.runId);
    if (!run || !["done", "failed", "cancelled"].includes(run.status)) { open++; continue; }
    const text = readLatestRunEvent(r.deep.runId, "result")?.summary ?? null;
    r.deep = run.status === "done" && text ? { ...r.deep, state: "done", text } : { ...r.deep, state: "failed", error: run.error ?? "the run ended without an answer" };
    saveResearch(r);
  }
  if (!open && following) { clearInterval(following); following = null; }
}
