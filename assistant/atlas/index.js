// The atlas: what is where in the owner's repos and what belongs together — one
// graph learned from the code's history and wiring, with the facts linked to
// the code they are about. Units come from the build system (identity never
// from an LLM), edges from what changed together and what references what,
// clusters from Leiden warm-started run to run; the LLM only names clusters
// and describes units. P(B|A) plus the anatomy predicts what else changes
// better than "same build unit" does; the weekly backtest keeps measuring it.

import {
  getAtlasCluster, getMeta, insertAtlasHint, lastAtlasRun, maxAtlasClusterId, readAtlasChanged,
  readAtlasClusters, readAtlasDescriptions, readAtlasEdges, readAtlasEdits, readAtlasEvents, readAtlasFiles, readAtlasMembers,
  readAtlasNodes, readAtlasRelations, readFactsOfNode, readOpenAtlasHints, readActiveMemoryTexts,
  nextAtlasGraphFile, swapAtlasGraph, addAtlasLinks, replaceAtlasLinks, scoreAtlasHint, setMeta, startAtlasRun, finishAtlasRun, readAtlasLinks,
  knowledgeNetChanged, readAtlasPeopleChanged, countAtlasLinks,
} from "../../core/db.js";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { REPO_ROOT } from "../../core/workspace.js";
import { getConfig } from "../../core/config.js";
import { foldName, isOwnerName, peopleInText } from "../people.js";
import { createIdentityResolver } from "../../git/identityResolver.js";
import { describedNote } from "../../mcp/knowledgeTools.mjs";
import { buildInWorker, mergeChanged } from "./build.js";
import { fetchAll, headsOf, repoDirs } from "./git.js";
import { describerOn, describeDue, describeUnits, nameClusters, namingDue, spentToday, lastStop } from "./describe.js";
import { claudeReserve } from "../claudeReserve.js";
import { buildMatcher, buildPathIndex, linkAll, linksOf, namedIn, namesOf, pathsIn, ticketUnitsOf, unitOfPath } from "./links.js";
import { partnersOf, strongPartners } from "./partners.js";

export { REPO_ROOT };
// The repos the atlas learns on, as the owner picked them (config atlas.repos; none = the atlas is off). An entry is a
// repo's name under REPO_ROOT or a group { root, repos } under a root of its own (git.js repoDirs). Read at the start.
export const ATLAS_REPO_ENTRIES = getConfig().atlas?.repos ?? [];
// Each repo's folder, by name; the names.
export const ATLAS_REPO_DIRS = repoDirs(REPO_ROOT, ATLAS_REPO_ENTRIES);
export const ATLAS_REPOS = [...ATLAS_REPO_DIRS.keys()];
// Whether the atlas has repos to learn on. Off, nothing is built and every lookup finds nothing.
export const atlasOn = () => ATLAS_REPOS.length > 0;
export const ATLAS_OFF = "the atlas has no repos (pick them in Settings: atlas.repos)";
// Where the repos lie, for a prompt: "<root> (<repo>, …)" for each root.
export function atlasCheckouts() {
  const byRoot = new Map();
  for (const [repo, dir] of ATLAS_REPO_DIRS) {
    const root = dir.slice(0, -repo.length - 1);
    byRoot.set(root, [...(byRoot.get(root) ?? []), repo]);
  }
  return [...byRoot].map(([root, repos]) => `${root} (${repos.join(", ")})`).join(" and ");
}
const HINT_WINDOW_DAYS = 14;
const BACKTEST_EVERY_DAYS = 7;
const BACKTEST_MONTHS = 6;
const KEEP_BUILD_DAYS = 2;

// ---- The run ----------------------------------------------------------------------

let running = false;
let cache = null;           // per-run read models: matcher, path index, P(B|A), names
// The knowledge graph shows the names of this read model (displayOf): a new one is a change of the net.
export const invalidateAtlas = () => { cache = null; knowledgeNetChanged(); };

// A commit author → the person facts would name: the roster's spelling when
// it knows them, else the git name without "(ext.)"-like notes. The owner and
// GitHub's [bot] accounts are no colleagues.
export function personOfAuthor(name) {
  if (/\[bot\]/i.test(name ?? "")) return null;
  const clean = String(name ?? "").replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
  if (!clean || isOwnerName(clean)) return null;
  const hits = peopleInText(clean);
  if (hits.length === 1) return hits[0];
  return clean.split(" ").length >= 2 ? `person:${clean}` : null;
}

// The units' authors as colleagues: an author's mail and name through the identity map first (data/author_aliases.json:
// one person's many mails and names, and the bots, who are none), then personOfAuthor; one colleague under one
// spelling, case and diacritics aside ("sam rivera" and "Sam Rivera" are one): a capitalised one before one in lower
// case, then the one with the most commits.
// { mail: its colleague's entity, or null }; `commits`: each mail's. The build worker asks for it (build.js
// buildInWorker) and merges its rows itself (mergeChanged).
export function authorEntities(authors, commits, resolve = createIdentityResolver()) {
  const person = new Map(Object.entries(authors).map(([email, name]) => {
    const id = resolve({ author: name, authorEmail: email });
    return [email, id.isBot ? null : personOfAuthor(id.displayName ?? name)];
  }));
  const total = new Map();
  for (const [email, entity] of person) if (entity) total.set(entity, (total.get(entity) ?? 0) + (commits[email] ?? 0));
  const capitalised = (entity) => /\p{Lu}/u.test(entity.slice(entity.indexOf(":") + 1));
  const better = (a, b) => capitalised(a) !== capitalised(b) ? capitalised(a) : total.get(a) > total.get(b);
  const spelling = new Map();
  for (const entity of total.keys()) {
    const f = foldName(entity), best = spelling.get(f);
    if (!best || better(entity, best)) spelling.set(f, entity);
  }
  return Object.fromEntries([...person].map(([email, entity]) => [email, entity && spelling.get(foldName(entity))]));
}

// What tickets and authors changed as what tickets and colleagues did.
export function peopleOf(changed, authors, resolve = createIdentityResolver()) {
  const commits = {};
  for (const c of changed) if (c.entity.startsWith("author:")) commits[c.entity.slice(7)] = (commits[c.entity.slice(7)] ?? 0) + c.commits;
  return mergeChanged(changed, authorEntities(authors, commits, resolve));
}

// Scores the hints whose window has passed: which of the units they
// predicted changed in the commits that continued the work (commits touching
// a queried unit within HINT_WINDOW_DAYS).
function scoreHints(recent) {
  const now = Date.now();
  let scored = 0;
  for (const h of readOpenAtlasHints()) {
    const at = Date.parse(h.at);
    if (now - at < HINT_WINDOW_DAYS * 86_400_000) continue;
    // The run reads 30 days of commits: an older hint can't be scored fairly any more.
    if (now - at > (30 - 1) * 86_400_000) { scoreAtlasHint(h.id, { expired: true }); scored++; continue; }
    const query = new Set(h.query);
    const changed = new Set();
    for (const c of recent) {
      const t = Date.parse(c.at);
      if (t < at || t > at + HINT_WINDOW_DAYS * 86_400_000 || !c.nodes.some((n) => query.has(n))) continue;
      for (const n of c.nodes) if (!query.has(n)) changed.add(n);
    }
    const hits = h.predicted.filter((k) => changed.has(k));
    const rank = h.predicted.findIndex((k) => changed.has(k));
    scoreAtlasHint(h.id, { changed: [...changed], hits, rr: rank < 0 ? 0 : 1 / (rank + 1), recall: changed.size ? hits.length / Math.min(changed.size, h.predicted.length) : null });
    scored++;
  }
  return scored;
}

// The LLM part alone: what the day's run left unnamed or undescribed — it stops while the owner is at the keyboard —
// caught up in a later idle window (background.js).
export async function describeAtlas({ shouldContinue = () => true } = {}) {
  if (!atlasCatchUpDue()) return { named: 0, described: 0 };
  if (running) return { alreadyRunning: true };
  running = true;
  try {
    const named = await nameClusters({ shouldContinue });
    const described = describerOn() ? await describeUnits({ shouldContinue, neighboursOf: (k) => changesWithKeys([k], { limit: 5 }).map((x) => x.name) }) : 0;
    if (named || described) invalidateAtlas();
    if (named || described || lastStop()) console.log(`[atlas] caught up: ${named} named, ${described} described${lastStop() ? ` — stopped: ${lastStop()}` : ""}`);
    return { named, described };
  } finally {
    running = false;
  }
}

// Whether the LLM part has anything to catch up: units while today's describe budget has room, clusters while naming is
// due — and background work is not held (background.js atlasTick asks before it looks at the clock or the keyboard).
// 2026-11-30: ten catch-ups in an evening read the whole atlas, each only to be told Claude was held.
export const atlasCatchUpDue = () => atlasOn() && !claudeReserve() && (describeDue() || namingDue());

// What a build is made of: each repo's mainline head and the atlas's own code (this folder — the build's worker loads it
// afresh every run). Kept next to the last build (meta atlas:builtFrom).
async function sourceOf(root, repos) {
  const heads = await headsOf(root, repos);
  const dir = fileURLToPath(new URL(".", import.meta.url)), code = createHash("sha256");
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".js")).sort()) code.update(f).update(readFileSync(`${dir}/${f}`));
  return JSON.stringify({ heads, code: code.digest("hex") });
}

// One run: learn the graph (in a worker), store it, link the facts, name what
// needs a name, score the hints. `shouldContinue` stops the LLM part when
// the owner is back.
// fetch: false off the work network — a fetch would only wait on its connect; the build reads what the clones have.
// `root`, `repos`: a test's own world. No repos: the atlas is off and nothing runs.
let offSaid = false;
export async function runAtlas({ shouldContinue = () => true, backtest = null, fetch = true, root = REPO_ROOT, repos = ATLAS_REPO_ENTRIES } = {}) {
  if (!repos.length) {
    if (!offSaid) console.log(`[atlas] off: ${ATLAS_OFF}`);
    offSaid = true;
    return { off: true };
  }
  if (running) return { alreadyRunning: true };
  running = true;
  const runId = startAtlasRun();
  // Each phase's seconds go with the run's stats.
  const phases = {}, t0 = Date.now();
  let t = t0;
  const lap = (phase) => { const now = Date.now(); phases[phase] = (now - t) / 1000; t = now; };
  try {
    if (fetch) await fetchAll(root, repos);
    else console.log("[atlas] off the work network: building on what the clones have");
    lap("fetch");
    // The same heads built by the same code are the same graph: it is kept, not written again. The run is the day's all
    // the same; the LLM part is caught up in the idle windows (describeAtlas). Only while the build is fresh: its week,
    // the weeks before and the decay count from its day (build.js), so a graph kept on the same heads ages. A kept run's
    // stats say so, not the build's figures as if it had built.
    const source = await sourceOf(root, repos);
    lap("heads");
    const builtAt = getMeta("atlas:builtAt");
    if (getMeta("atlas:builtFrom") === source && builtAt && Date.now() - Date.parse(builtAt) <= KEEP_BUILD_DAYS * 86_400_000) {
      const at = new Date().toISOString(), last = lastAtlasRun();
      phases.total = (t - t0) / 1000;
      finishAtlasRun(runId, { heads: last?.heads ?? null, stats: { skipped: true, builtAt, phases } });
      setMeta("atlas:lastRunAt", at);
      if (fetch) setMeta("atlas:lastFetchedAt", at);
      console.log(`[atlas] the repos' heads and the atlas code are as at the build of ${builtAt}: the graph stays`);
      return { unchanged: true };
    }
    const prev = new Map();
    for (const n of readAtlasNodes()) if (n.cluster != null) { if (!prev.has(n.cluster)) prev.set(n.cluster, []); prev.get(n.cluster).push(n.key); }
    const lastBacktest = getMeta("atlas:backtestAt");
    const doBacktest = backtest ?? (!lastBacktest || Date.now() - Date.parse(lastBacktest) > BACKTEST_EVERY_DAYS * 86_400_000);
    // The worker links the facts to the new graph and writes it to a file of its own (build.js); it goes in here with
    // its links, in one piece for a reader. A fact stored meanwhile keeps what linkFact gave it on the old graph.
    const facts = readActiveMemoryTexts();
    const r = await buildInWorker({ root, repos, prev: [...prev], nextId: maxAtlasClusterId() + 1, backtestMonths: doBacktest ? BACKTEST_MONTHS : 0,
      file: nextAtlasGraphFile(), facts, descriptions: readAtlasDescriptions(), edits: readAtlasEdits() }, authorEntities);
    lap("build");
    const at = new Date().toISOString();
    swapAtlasGraph({ file: r.file, clusters: r.clusters, events: r.events, links: r.links, linkedThrough: facts.reduce((m, f) => Math.max(m, f.id), 0), at });
    invalidateAtlas();
    lap("swap");
    const hints = scoreHints(r.recent);
    if (r.backtest) { setMeta("atlas:backtest", JSON.stringify({ at, ...r.backtest })); setMeta("atlas:backtestAt", at); }
    const named = await nameClusters({ shouldContinue });
    const described = describerOn() ? await describeUnits({ shouldContinue, neighboursOf: (k) => changesWithKeys([k], { limit: 5 }).map((x) => x.name) }) : 0;
    if (named || described) invalidateAtlas();
    lap("llm");
    phases.total = (t - t0) / 1000;
    const stats = { ...r.stats, links: r.links.length, hintsScored: hints, named, described, spentToday: spentToday(), phases };
    finishAtlasRun(runId, { heads: r.heads, stats });
    setMeta("atlas:builtFrom", source);
    setMeta("atlas:builtAt", at);
    setMeta("atlas:lastRunAt", at);
    if (fetch) setMeta("atlas:lastFetchedAt", at); // the daily run waits for one that fetched (background.js atlasTick)
    console.log(`[atlas] ${r.stats.units} units, ${r.stats.clusters} clusters, ${r.stats.events} events, ${r.links.length} fact links, ${named} named, ${described} described in ${Math.round(phases.total)} s (${Object.entries(phases).filter(([k]) => k !== "total").map(([k, v]) => `${k} ${v.toFixed(1)}`).join(", ")})${lastStop() ? ` — the LLM part stopped: ${lastStop()}` : ""}`);
    return { stats };
  } catch (e) {
    finishAtlasRun(runId, { error: e.stack ?? String(e) });
    throw e;
  } finally {
    running = false;
  }
}

export const atlasRunning = () => running;

// ---- Read models ---------------------------------------------------------------------

// The names (units, descriptions, the owner's edits) at once; the rest the first time something asks for it, in two
// parts: the path index, the matcher and the facts' links (what links a fact), and what changes along and the wiring
// (the edges). The edges are the bulk of the graph: what needs only names, or only links a fact, never reads them.
function current() {
  if (cache) return cache;
  const nodes = new Map(readAtlasNodes().map((n) => [n.key, n]));
  const descriptions = new Map(readAtlasDescriptions().map((d) => [d.key, d]));
  const editRows = readAtlasEdits(), edits = new Map();
  for (const e of editRows) { if (!edits.has(e.key)) edits.set(e.key, {}); edits.get(e.key)[e.field] = e.value; }
  const popular = [...nodes.values()].sort((a, b) => b.activation - a.activation).map((n) => n.key);
  let lookup = null, wiring = null;
  const paths = () => (lookup ??= {
    paths: buildPathIndex(readAtlasFiles()), linked: new Set(readAtlasLinks().map((l) => l.fact)),
    matcher: buildMatcher(namesOf({ nodes: [...nodes.values()], descriptions: [...descriptions.values()], edits: editRows })),
  });
  const edges = () => (wiring ??= connections(nodes, paths().paths));
  cache = {
    nodes, descriptions, edits, popular, signals: null,
    get cond() { return edges().cond; }, get anatomy() { return edges().anatomy; }, get paths() { return paths().paths; },
    get matcher() { return paths().matcher; }, get linked() { return paths().linked; },
  };
  return cache;
}

function connections(nodes, paths) {
  const cond = new Map(), anatomy = new Map();
  const push = (m, a, v) => { if (!m.has(a)) m.set(a, []); m.get(a).push(v); };
  // What changes along is code the mainline still has: a deleted unit is no lead.
  const live = (k) => paths.units.has(k);
  for (const [a, b, together, support, wired] of readAtlasEdges()) {
    if (together > 0) {
      if (live(b)) push(cond, a, [together / (nodes.get(a)?.activation || 1), b, support]);
      if (live(a)) push(cond, b, [together / (nodes.get(b)?.activation || 1), a, support]);
    }
    if (wired > 0) { push(anatomy, a, [wired, b]); push(anatomy, b, [wired, a]); }
  }
  for (const m of [cond, anatomy]) for (const l of m.values()) l.sort((x, y) => y[0] - x[0]);
  return { cond, anatomy };
}

// Name, summary and aliases as shown: the owner's edit, else the description, else the build system's name.
export function displayOf(key) {
  const { nodes, descriptions, edits } = current();
  const n = nodes.get(key), d = descriptions.get(key), e = edits.get(key) ?? {};
  return {
    name: e.name ?? d?.name ?? n?.name ?? key.replace(/^[a-z]+:/, ""),
    summary: e.summary ?? d?.summary ?? null,
    aliases: [...new Set([...(e.aliases ?? []), ...(d?.aliases ?? []), ...(d?.names ?? [])])],
    hidden: !!e.hidden,
  };
}

// Code (and outside systems) a text names: paths and names.
export function nodesInText(text) {
  const c = current();
  return [...new Set([...pathsIn(c.paths, text), ...namedIn(c.matcher, text)])];
}

// The unit a repo path lands on (null when the atlas knows no such file or folder).
export const unitOf = (path, repo = null) => unitOfPath(current().paths, path, repo);

// Whether a file the atlas knows lies at or under a path ("repo/path", or a path within a repo; lower case): what a
// lookup names may be in no repo it covers (mcp/knowledgeTools.mjs notCovered).
export function atlasHasPath(p) {
  for (const [repo, files] of current().paths.byRepo) for (const path of files.keys()) if (`/${repo}/${path}/`.toLowerCase().includes(`/${p}/`)) return true;
  return false;
}

// Links a new fact right away (every run relinks all of them).
export function linkFact(fact) {
  const c = current();
  const tickets = (fact.entities ?? []).filter((t) => t.startsWith("ticket:"));
  const ticketUnits = ticketUnitsOf(tickets.flatMap((entity) => readAtlasChanged({ entity })));
  const links = linksOf(fact, { matcher: c.matcher, paths: c.paths, nodes: c.nodes, repos: ATLAS_REPO_ENTRIES, root: REPO_ROOT, ticketUnits });
  if (links.length) { addAtlasLinks(links); c.linked.add(fact.id); }
  return links.map((l) => l.node);
}

// Every fact linked again on the graph as it is (the owner renamed, aliased or hid a unit): on the main thread, with the
// loop's turn every few dozen ms (links.js linkAll).
export async function relinkAtlas() {
  invalidateAtlas();
  replaceAtlasLinks(await linkAll({ repos: ATLAS_REPO_ENTRIES, root: REPO_ROOT, facts: readActiveMemoryTexts(), nodes: readAtlasNodes(),
    files: readAtlasFiles(), descriptions: readAtlasDescriptions(), edits: readAtlasEdits(), changed: readAtlasChanged() }));
  invalidateAtlas();
}

// Whether a fact is about code of the atlas (a work anchor for sharing).
export const factHasCode = (id) => current().linked.has(id);

// ---- Questions ---------------------------------------------------------------------

// A file name's extension is no word of the query (as in mcp/knowledgeTools.mjs).
const EXTENSION = /(?<=[\p{L}\p{N}])\.(?:js|mjs|cjs|jsx|ts|tsx|cs|csproj|sln|slnx|groovy|tf|tfvars|json|ya?ml|py|kt|java|md|ps1|psm1|sh|sql|html|css|scss|xml|props|bicep)(?![\p{L}\p{N}])/giu;
const words = (s) => String(s).replace(EXTENSION, " ").toLowerCase().split(/[^a-z0-9äöüß]+/).filter((w) => w.length > 1);

// Units (and outside systems) matching a query, best first: a name or alias
// word counts 5, a path word 3, the summary and facts 1. `repo` is a
// preference, not a filter: a model guessing the wrong repo must still find
// the unit where it really lives.
export function searchAtlas(query, { limit = 8, repo = null } = {}) {
  const c = current();
  const q = words(query);
  if (!q.length) return [];
  // A code unit only while the atlas has it: a folder since split into its files keeps its old description.
  const keys = new Set([...c.nodes.keys(), ...[...c.descriptions.keys()].filter((k) => !k.startsWith("code:"))]);
  const live = c.paths.units;
  const scored = [];
  for (const key of keys) {
    const n = c.nodes.get(key), d = c.descriptions.get(key), show = displayOf(key);
    if (show.hidden) continue;
    const nameText = [show.name, n?.name, ...show.aliases].filter(Boolean).join(" ");
    const name = new Set(words(nameText));
    // "datalake" is "Data-Lake": a word also counts inside a name written with separators.
    const compact = nameText.toLowerCase().replace(/[^a-z0-9äöüß]+/g, "");
    // A path word of three letters on: "js" and "cs" are a path's extensions as often as its folders.
    const path = new Set(words(n ? `${n.repo} ${n.path}` : "").filter((w) => w.length >= 3));
    const text = new Set(words([show.summary, ...(d?.facts ?? [])].filter(Boolean).join(" ")));
    let s = 0;
    for (const w of q) s += name.has(w) || (w.length >= 5 && compact.includes(w)) ? 5 : path.has(w) ? 3 : text.has(w) ? 1 : 0;
    // The query is the whole name (or an alias): "Billing" is the system, not a unit mentioning it.
    if ([show.name, ...show.aliases].some((a) => words(a).join(" ") === q.join(" "))) s += 10;
    if (s && repo && n?.repo === repo) s += 2;
    // Code the mainline no longer has counts half: it came before the code that replaced it.
    if (n && !live.has(key)) s /= 2;
    if (s) scored.push([s + (n?.activation ?? 0) / 1000, key]);
  }
  return scored.sort((a, b) => b[0] - a[0]).slice(0, limit).map(([, k]) => k);
}

// What else usually changes when `keys` change: the sum of P(B|A) over them,
// then the anatomy, strongest first. [{ key, name, score, together }].
// minTogether: what changed with them fewer times stays out (a unit's record shows only what changed with it twice).
export function changesWithKeys(keys, { limit = 10, minTogether = 1 } = {}) {
  const c = current();
  const query = new Set(keys);
  const sum = new Map(), support = new Map();
  for (const k of query) for (const [p, b, s] of c.cond.get(k) ?? []) {
    if (query.has(b) || s < minTogether) continue;
    sum.set(b, (sum.get(b) ?? 0) + p);
    support.set(b, Math.max(support.get(b) ?? 0, s));
  }
  const out = [...sum].sort((a, b) => b[1] - a[1]).map(([key, score]) => ({ key, score, together: support.get(key), via: "history" }));
  if (out.length < limit) {
    const seen = new Set([...query, ...out.map((x) => x.key)]);
    const wired = new Map();
    for (const k of query) for (const [w, b] of c.anatomy.get(k) ?? []) if (!seen.has(b)) wired.set(b, (wired.get(b) ?? 0) + w);
    out.push(...[...wired].sort((a, b) => b[1] - a[1]).map(([key, score]) => ({ key, score, together: 0, via: "references" })));
  }
  return out.slice(0, limit).map((x) => ({ ...x, name: displayOf(x.key).name }));
}

// The same for files (paths, repo-relative or absolute) or unit keys, logged
// as a hint so the atlas can tell later whether it was right.
export function changesWith({ paths = [], keys = [], repo = null, limit = 10, context = "lookup" }) {
  const units = [...new Set([...keys, ...paths.map((p) => unitOf(p, repo)).filter(Boolean)])];
  if (!units.length) return { units: [], predicted: [] };
  const predicted = changesWithKeys(units, { limit });
  insertAtlasHint({ context, query: units, predicted: predicted.map((p) => p.key) });
  return { units, predicted };
}

// What usually changes with these files but is none of their units, by the partner rule (partners.js: in their repo at
// least 30 % of a unit's changes and 12 times, elsewhere 20 % and 3 times) — a round's diff names it as what the round
// may have missed. files: [{ repo, path, … }], a repo by the name the atlas has for it. [{ key, repo, dir (where the
// atlas keeps that repo, if it does), path, kind ("file", or "dir" for a unit that spans a folder), name, share,
// support, of (the entry of `files` whose unit it changes with) }], the round's repo first. None while the atlas knows
// no unit of the files: the edges are read only then.
export function partnersOfFiles(files) {
  const c = current();
  const of = new Map();
  for (const f of files) { const u = unitOf(f.path, f.repo); if (u && !of.has(u)) of.set(u, f); }
  if (!of.size) return [];
  const kindOf = (k) => c.nodes.get(k)?.kind, repoOf = (k) => c.nodes.get(k)?.repo;
  const count = new Map();
  for (const u of of.keys()) count.set(repoOf(u), (count.get(repoOf(u)) ?? 0) + 1);
  const repo = [...count].sort((a, b) => b[1] - a[1])[0][0];
  const { here, elsewhere } = strongPartners(partnersOf([...of.keys()], c.cond, kindOf), repo, repoOf);
  return [...here, ...elsewhere].map((x) => {
    const n = c.nodes.get(x.key);
    return { key: x.key, repo: n.repo, dir: ATLAS_REPO_DIRS.get(n.repo) ?? null, path: n.path, kind: n.kind === "file" ? "file" : "dir", name: displayOf(x.key).name, share: x.share, support: x.support, of: of.get(x.of) };
  });
}

// Everything the atlas knows about one node.
export function nodeRecord(key) {
  const c = current();
  const n = c.nodes.get(key) ?? null, d = c.descriptions.get(key) ?? null;
  const show = displayOf(key);
  const cluster = n?.cluster != null ? getAtlasCluster(n.cluster) : null;
  const changed = readAtlasChanged({ node: key });
  return {
    key, ...show, node: n, description: d,
    // Its words' age, as the knowledge MCP's atlas_lookup shows it (describedNote).
    described: c.edits.get(key)?.summary ? { by: "the owner" } : d?.summary ? { at: d.describedAt, basis: d.basis == null ? null : Number(d.basis) } : null,
    cluster: cluster && { id: cluster.id, name: cluster.name ?? cluster.topics.join(" / "), summary: cluster.summary },
    bridges: readAtlasMembers(key).map((m) => ({ cluster: m.cluster, share: m.share })),
    // Not what changed with it once: a share resting on a single change says nothing.
    changesWith: n ? changesWithKeys([key], { limit: 8, minTogether: 2 }) : [],
    references: (c.anatomy.get(key) ?? []).slice(0, 6).map(([w, b]) => ({ key: b, name: displayOf(b).name })),
    relations: readAtlasRelations(key).map((r) => ({ from: r.a, to: r.b, type: r.type })),
    tickets: changed.filter((x) => x.entity.startsWith("ticket:")).slice(0, 6).map((x) => ({ key: x.entity, commits: x.commits, lastAt: x.lastAt })),
    people: changed.filter((x) => x.entity.startsWith("person:")).slice(0, 5).map((x) => ({ key: x.entity, commits: x.commits, lastAt: x.lastAt })),
    facts: readFactsOfNode(key, { limit: 8 }),
  };
}

// For a prompt or a tool answer.
export function formatNode(r, { facts = true } = {}) {
  const n = r.node;
  const lines = [`## ${r.name}${n ? ` — ${n.repo}/${n.path}` : ""}`];
  if (r.summary) lines.push(r.summary);
  if (r.description?.facts?.length) lines.push(...r.description.facts.slice(0, 6).map((f) => `- ${f}`));
  if (r.cluster) lines.push(`Part of: ${r.cluster.name}${r.bridges.length > 1 ? ` (also ties into ${r.bridges.filter((b) => b.cluster !== r.cluster.id).map((b) => getAtlasCluster(b.cluster)?.name ?? `cluster ${b.cluster}`).join(", ")})` : ""}`);
  if (n) lines.push(`${n.commits} commits, last ${n.lastChangedAt ?? "never"}${n.week ? `, ${n.week} this week` : ""}; ${describedNote(r.described, n)}.`);
  if (r.changesWith.length) lines.push(`Usually changes with: ${r.changesWith.map((x) => x.via === "history" ? `${x.name} (${Math.round(Math.min(x.score, 1) * 100)}%)` : `${x.name} (references)`).join(", ")}`);
  if (r.references.length) lines.push(`Wired to: ${r.references.map((x) => x.name).join(", ")}`);
  if (r.relations.length) lines.push(`Relations: ${r.relations.slice(0, 8).map((x) => x.from === r.key ? `${x.type} → ${displayOf(x.to).name}` : `${displayOf(x.from).name} ${x.type} → it`).join("; ")}`);
  if (r.tickets.length) lines.push(`Tickets that changed it: ${r.tickets.map((t) => t.key.slice(7)).join(", ")}`);
  if (r.people.length) lines.push(`Worked on lately by: ${r.people.map((p) => p.key.slice(7)).join(", ")}`);
  if (facts && r.facts.length) lines.push("What happened:", ...r.facts.slice(0, 5).map((f) => `- [${String(f.createdAt).slice(0, 10)}] ${f.content.length > 300 ? f.content.slice(0, 299) + "…" : f.content}`));
  return lines.join("\n");
}

// The code a ticket or a person changed, strongest first.
export function codeOf(entity, { limit = 10 } = {}) {
  return readAtlasChanged({ entity }).slice(0, limit).map((c) => ({ key: c.node, name: displayOf(c.node).name, commits: c.commits, lastAt: c.lastAt, cluster: current().nodes.get(c.node)?.cluster ?? null }));
}

// The clusters an entity's code and facts lie in, with their share of its weight.
export function clustersOf(entity) {
  const c = current();
  const by = new Map();
  for (const x of readAtlasChanged({ entity })) {
    const id = c.nodes.get(x.node)?.cluster;
    if (id != null) by.set(id, (by.get(id) ?? 0) + x.weight);
  }
  const total = [...by.values()].reduce((s, w) => s + w, 0) || 1;
  return [...by].sort((a, b) => b[1] - a[1]).map(([id, w]) => ({ id, name: getAtlasCluster(id)?.name ?? `cluster ${id}`, share: w / total }));
}

// The map for the system prompt: the busiest clusters with their busiest units.
export function atlasDigest({ clusters = 12, units = 4 } = {}) {
  const cs = readAtlasClusters().slice(0, clusters);
  if (!cs.length) return "";
  const c = current();
  const lines = cs.map((cl) => {
    const top = [...c.nodes.values()].filter((n) => n.cluster === cl.id).sort((a, b) => b.activation - a.activation).slice(0, units);
    return `- ${cl.name ?? cl.topics.join(" / ")} (${Object.keys(cl.repos).join(", ")}): ${top.map((n) => `${displayOf(n.key).name} [${n.repo}/${n.path}]`).join("; ")}`;
  });
  return `## Atlas — the parts of the code that change together (busiest first)\n${lines.join("\n")}`;
}

// What the code is doing that no fact says: clusters whose commits spiked
// this week, busy clusters nobody wrote anything down about, active clusters
// only one person works on, and how the clusters split, merged or formed.
// The first three are the build's and kept with the read model: the Knowledge station, the proactive check and the
// briefing all ask, and each would read every change again. The regroupings are the week before now, read each time.
export function atlasSignals() {
  const c = current();
  c.signals ??= clusterSignals(c);
  const weekAgo = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const name = (id) => { const cl = getAtlasCluster(id); return cl ? nameOf(cl) : `cluster ${id}`; };
  const events = readAtlasEvents({ limit: 30 }).filter((e) => e.at >= weekAgo).map((e) => ({ kind: e.kind, from: e.from.map(name), to: e.to.map(name) }));
  return { ...c.signals, events };
}

const nameOf = (cl) => cl.name ?? cl.topics.join(" / ");

function clusterSignals(c) {
  const byCluster = new Map();
  for (const n of c.nodes.values()) {
    if (n.cluster == null) continue;
    const s = byCluster.get(n.cluster) ?? { week: 0, prior: 0 };
    s.week += n.week; s.prior += n.prior;
    byCluster.set(n.cluster, s);
  }
  const clusters = readAtlasClusters();
  const people = new Map();   // cluster → person → weight
  for (const [entity, node, weight] of readAtlasPeopleChanged()) {
    const id = c.nodes.get(node)?.cluster;
    if (id == null) continue;
    if (!people.has(id)) people.set(id, new Map());
    people.get(id).set(entity, (people.get(id).get(entity) ?? 0) + weight);
  }
  const bursts = [], gaps = [], oneHead = [];
  const median = [...clusters].map((cl) => cl.activation).sort((a, b) => a - b)[Math.floor(clusters.length / 2)] ?? 0;
  for (const cl of clusters) {
    const s = byCluster.get(cl.id) ?? { week: 0, prior: 0 };
    const baseline = s.prior / 4;
    if (s.week >= 3 && (baseline === 0 ? s.week >= 4 : s.week / baseline >= 2.5)) bursts.push({ id: cl.id, name: nameOf(cl), week: s.week, baselinePerWeek: +baseline.toFixed(1) });
    if (cl.activation > median && cl.facts === 0 && s.week + s.prior >= 10) gaps.push({ id: cl.id, name: nameOf(cl), commits: s.week + s.prior, size: cl.size });
    if (s.week + s.prior >= 10) {
      const who = people.get(cl.id) ?? new Map();
      const total = [...who.values()].reduce((a, w) => a + w, 0);
      const [top, w] = [...who].sort((a, b) => b[1] - a[1])[0] ?? [];
      if (top && total && w / total >= 0.8) oneHead.push({ id: cl.id, name: nameOf(cl), person: top.slice(7), share: +(w / total).toFixed(2) });
    }
  }
  return { bursts: bursts.sort((a, b) => b.week - a.week).slice(0, 5), gaps: gaps.sort((a, b) => b.commits - a.commits).slice(0, 4), oneHead: oneHead.slice(0, 3) };
}

export function formatAtlasSignals(s = atlasSignals()) {
  const parts = [];
  if (s.bursts.length) parts.push("Code areas with a burst of commits this week (vs their own average):", ...s.bursts.map((b) => `- ${b.name}: ${b.week} commits${b.baselinePerWeek ? ` (usually ${b.baselinePerWeek}/week)` : " (new activity)"}`));
  if (s.gaps.length) parts.push("Busy code areas no fact says anything about:", ...s.gaps.map((g) => `- ${g.name}: ${g.commits} commits in five weeks, ${g.size} units`));
  if (s.oneHead.length) parts.push("Active code areas only one person works on:", ...s.oneHead.map((o) => `- ${o.name}: ${Math.round(o.share * 100)}% ${o.person}`));
  if (s.events.length) parts.push("How the code areas regrouped this week:", ...s.events.map((e) => `- ${e.kind}: ${e.from.join(" + ") || "—"} → ${e.to.join(" + ") || "—"}`));
  return parts.join("\n");
}

// The code areas a set of repos moved in this week, busiest first, with their commits there: the morning edition's
// desk pages. From the read model, nothing read again.
export function busyAreas(repos, limit = 5) {
  const want = new Set(repos), week = new Map();
  for (const n of current().nodes.values()) {
    if (n.cluster == null || !n.week || !want.has(n.repo)) continue;
    week.set(n.cluster, (week.get(n.cluster) ?? 0) + n.week);
  }
  return [...week].sort((a, b) => b[1] - a[1]).slice(0, limit)
    .map(([id, commits]) => { const cl = getAtlasCluster(id); return { name: cl ? nameOf(cl) : `cluster ${id}`, commits }; });
}

export function atlasStatus() {
  const run = lastAtlasRun({ ok: false });
  return {
    running, on: atlasOn(), repos: ATLAS_REPOS, root: REPO_ROOT, lastRun: run && { at: run.finishedAt ?? run.startedAt, error: run.error, stats: run.stats, heads: run.heads },
    nodes: current().nodes.size, clusters: readAtlasClusters().length, links: countAtlasLinks(),
    backtest: (() => { try { return JSON.parse(getMeta("atlas:backtest") ?? "null"); } catch { return null; } })(),
    spentToday: spentToday(), events: readAtlasEvents({ limit: 10 }),
  };
}
