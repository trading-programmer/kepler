// One atlas run's heavy part, in a worker thread so Kepler keeps answering:
// read the repos, map the history onto units, learn, wire the anatomy,
// cluster warm-started from the last run, link the facts, write the graph's file.

import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { getConfig } from "../../core/config.js";
import { graphRows, writeAtlasGraphFile } from "../../core/db/atlasGraph.js";
import { anatomyEdges, readAnatomy } from "./anatomy.js";
import { evaluate, folds, month, weeks } from "./backtest.js";
import { clusterRun, topics } from "./clusters.js";
import { edges as edgeWeights, HALF_LIFE, learn, sittings, ticketProjects, unitsOfWork } from "./learn.js";
import { linkAll } from "./links.js";
import { evaluatePartners, sumPartners, timeline } from "./partners.js";
import { leftOut, loadWorld } from "./world.js";

const DAY = 86_400_000;
// Code the mainline has no file of any more and nobody changed for this long is left out of the graph.
export const KEEP_DELETED_DAYS = 183;
const day = (iso) => Date.parse(`${iso.slice(0, 10)}T00:00:00Z`) / DAY;
const add = (m, k, v) => m.set(k, (m.get(k) ?? 0) + v);
// A mail's author: the name it carried most often with a first and a last name, else the one it carried most — not its
// latest commit's, which may be a login, a user id or a CI account's name.
export function authorName(byName) {
  const all = [...byName].sort((a, b) => b[1] - a[1]);
  return (all.find(([n]) => /\S\s+\S/.test(String(n).trim())) ?? all[0])[0];
}

// root: where the repos lie; repos: their names (or groups under roots of their own, git.js repoDirs); prev: [[cluster id, [keys]]]
// of the last run; nextId: the first id a new cluster may take;
// backtestMonths: score that many months (0: skip). botAuthors: the mails or names of authors that are bots without
// "[bot]" in them — theirs and release bookkeeping alone are left out of everything the atlas learns (world.js leftOut).
export async function build({ root, repos, prev = [], nextId = 0, backtestMonths = 0, botAuthors = [], today = new Date().toISOString().slice(0, 10) }) {
  const t0 = Date.now();
  const bots = new Set(botAuthors.map((b) => String(b).trim().toLowerCase()).filter(Boolean));
  const world = await loadWorld(root, repos, { leaveOut: (c) => leftOut(c, bots) });
  if (!world.commits.length) throw new Error(`no commits in ${Object.keys(world.repos).join(", ")}`);
  const since = world.commits.reduce((m, c) => (c.date.slice(0, 10) < m ? c.date.slice(0, 10) : m), "9999");
  const until = new Date(Date.parse(`${today}T00:00:00Z`) + DAY).toISOString().slice(0, 10);
  const projects = ticketProjects(world.commits);
  const units = unitsOfWork(world, since, until, projects);
  const sits = sittings(world, since, until, projects);
  const L = learn(world, since, until, { units, sits });
  const tWorld = Date.now();
  const anatomy = anatomyEdges(world, await readAnatomy(world.repos));
  const tAnatomy = Date.now();
  const E = edgeWeights(L.learned, anatomy);

  // Per unit: how often and when it last changed. Per ticket and author: which
  // units their commits changed, decayed like everything the atlas learns.
  const end = day(until);
  const commits = new Map(), last = new Map(), changed = new Map(), names = new Map();
  const week = new Map(), prior = new Map(), subjects = new Map(), recent = [];
  const touch = (entity, node, w, at) => {
    const k = `${entity}\0${node}`;
    const c = changed.get(k) ?? { entity, node, weight: 0, commits: 0, lastAt: at };
    c.weight += w; c.commits++; if (at > c.lastAt) c.lastAt = at;
    changed.set(k, c);
  };
  for (const c of world.commits) {
    const hits = world.touched(c);
    if (!hits) continue;
    const at = c.date.slice(0, 10), w = 0.5 ** ((end - day(at)) / HALF_LIFE);
    const tickets = c.tickets.filter((t) => projects.has(t.slice(0, t.lastIndexOf("-"))));
    if (!names.has(c.author)) names.set(c.author, new Map());
    names.get(c.author).set(c.authorName, (names.get(c.author).get(c.authorName) ?? 0) + 1);
    const age = end - 1 - day(at);                                 // days before today
    // Not a sweep: it changed nearly everything and would score every hint right.
    if (age < 30 && world.hits(c)) recent.push({ at: c.date, repo: c.repo, sha: c.sha, nodes: [...hits] });
    for (const n of hits) {
      add(commits, n, 1);
      if (!last.has(n) || at > last.get(n)) last.set(n, at);
      if (age < 7) add(week, n, 1);
      else if (age < 35) add(prior, n, 1);
      if (age < 180) {
        const s = subjects.get(n) ?? [];
        if (s.length < 6) { s.push(`${at} ${c.subject}`); subjects.set(n, s); }
      }
      for (const t of tickets) touch(`ticket:${t}`, n, w, at);
      touch(`author:${c.author}`, n, w, at);
    }
  }

  // Code the mainline has no file of and nobody changed for half a year stays out — its unit, edges, changes and
  // clusters: in a long history it can be a large share of the graph, and it would rank above the code that replaced
  // it. Code deleted since stays; a lookup ranks it below the live code. The backtest learns on the whole history: a
  // month's origin knew the code of its time.
  const files = Object.fromEntries(Object.entries(world.files).map(([repo, fs]) => [repo, [...fs].map((p) => [p, world.unitOf(repo, p).key])]));
  const live = new Set(Object.values(files).flatMap((list) => list.map(([, node]) => node)));
  const keepSince = new Date(Date.parse(`${today}T00:00:00Z`) - KEEP_DELETED_DAYS * DAY).toISOString().slice(0, 10);
  const longGone = (k) => !live.has(k) && !(last.get(k) >= keepSince);
  const bothKept = (p) => !p.split("|").some(longGone);
  const graph = new Map([...E].filter(([p]) => bothKept(p)));

  const mass = (k) => 1 + (L.act.get(k) ?? 0);
  let next = nextId;
  const run = clusterRun(graph, prev.map(([id, keys]) => [id, new Set(keys)]), mass, () => next++);

  const keys = new Set([...L.act.keys(), ...[...E.keys()].flatMap((p) => p.split("|"))]);
  for (const k of commits.keys()) keys.add(k);
  const nodes = [...keys].filter((key) => !longGone(key)).map((key) => {
    const u = world.units.get(key);
    return { key, repo: u.repo, kind: u.kind, path: u.path, name: world.name(key), activation: L.act.get(key) ?? 0,
      commits: commits.get(key) ?? 0, week: week.get(key) ?? 0, prior: prior.get(key) ?? 0, lastChangedAt: last.get(key) ?? null,
      cluster: run.cluster.get(key) ?? null, subjects: subjects.get(key) ?? [] };
  });
  const clustered = run.groups.map((g, i) => ({ id: run.ids[i], members: g })).filter((c) => c.members.length >= 2);
  const kept = new Set(clustered.map((c) => c.id));
  for (const n of nodes) if (!kept.has(n.cluster)) n.cluster = null;
  const words = topics(clustered.map((c) => c.members), (k) => world.name(k), mass);
  const clusters = clustered.map((c, i) => {
    const repoCount = {};
    for (const k of c.members) repoCount[world.units.get(k).repo] = (repoCount[world.units.get(k).repo] ?? 0) + 1;
    return { id: c.id, size: c.members.length, activation: c.members.reduce((s, k) => s + (L.act.get(k) ?? 0), 0), repos: repoCount, topics: words[i], members: c.members };
  });
  const members = [];
  for (const [node, b] of run.bridges) for (const [id, share] of Object.entries(b.shares)) if (kept.has(Number(id))) members.push({ node, cluster: Number(id), share });

  const pairs = [...new Set([...L.together.keys(), ...anatomy.keys()])].filter(bothKept);
  const edges = pairs.map((p) => {
    const [a, b] = p.split("|");
    return { a, b, together: L.together.get(p) ?? 0, coact: L.coact.get(p) ?? 0, support: L.support.get(p) ?? 0, anatomy: anatomy.get(p) ?? 0, weight: E.get(p) ?? 0 };
  });

  let backtest = null;
  if (backtestMonths > 0) {
    const scores = [], byMonth = [], partners = [];
    const line = timeline(world), now = Date.parse(`${until}T00:00:00Z`);
    const learnedBefore = (start) => ({ units: unitsOfWork(world, since, start, projects), sits: sittings(world, since, start, projects) });
    // The partner rule's replay runs week by week up to today: its changes need only their 14 days since.
    for (const [testStart, testEnd] of weeks(month(until, -backtestMonths), until))
      partners.push(evaluatePartners(world, { ...learnedBefore(testStart), learnSince: since, since: testStart, until: testEnd, now, line }));
    for (const [testStart, testEnd] of folds(month(until, -backtestMonths), month(until, 0))) {
      const learnedOn = learnedBefore(testStart);
      const { scores: s } = evaluate(world, {
        ...learnedOn, test: unitsOfWork(world, testStart, testEnd, projects), since, until: testStart,
        anatomy: anatomyEdges(world, await readAnatomy(world.repos, testStart)),
      });
      scores.push(...s);
      byMonth.push({ month: testStart.slice(0, 7), queries: s.length, mrr: s.reduce((a, x) => a + x[1], 0) / (s.length || 1), recall: s.reduce((a, x) => a + x[0], 0) / (s.length || 1) });
    }
    backtest = { months: byMonth, queries: scores.length, mrr: scores.reduce((a, x) => a + x[1], 0) / (scores.length || 1), recall: scores.reduce((a, x) => a + x[0], 0) / (scores.length || 1),
      partners: sumPartners(partners)[0] };
  }

  return {
    heads: Object.fromEntries(Object.entries(world.repos).map(([r, x]) => [r, x.head])),
    nodes, edges, clusters, members, events: run.events,
    changed: [...changed.values()].filter((c) => !longGone(c.node)), authors: Object.fromEntries([...names].map(([email, byName]) => [email, authorName(byName)])), recent,
    // Every file at the mainline and its unit: what a path in a fact or a diff names.
    files,
    backtest,
    stats: { ...L.stats, commits: world.commits.length, leftOut: world.leftOut, units: nodes.length, pruned: keys.size - nodes.length, edges: edges.length, clusters: clusters.length,
      events: run.events.length, bridges: run.bridges.size, seconds: { world: (tWorld - t0) / 1000, anatomy: (tAnatomy - tWorld) / 1000, total: (Date.now() - t0) / 1000 } },
  };
}

// The changes per ticket and colleague: an author's rows under the entity `entityOf` names for their mail (none: no
// colleague — the owner, a bot), the rows one entity then has twice for a unit summed.
export function mergeChanged(changed, entityOf) {
  const out = new Map();
  for (const c of changed) {
    const entity = c.entity.startsWith("author:") ? entityOf[c.entity.slice(7)] : c.entity;
    if (!entity) continue;
    const k = `${entity}\0${c.node}`;
    const o = out.get(k);
    if (!o) out.set(k, { ...c, entity });
    else { o.weight += c.weight; o.commits += c.commits; if (c.lastAt > o.lastAt) o.lastAt = c.lastAt; }
  }
  return [...out.values()];
}

// A run's build in a worker thread, the graph written to `file` there too (core/db/atlasGraph.js): the main thread gets
// what it puts in beside it — clusters, events, the facts' links, the last month's commits for the hints, the stats — and
// none of the graph's rows: decoding them, and linking the facts on them, would hold the main thread for seconds on a
// big graph. `facts`, `descriptions`, `edits`: what links a fact,
// read on the main thread (the worker opens no connection to kepler.db). `entitiesOf(authors, commits)`: the colleague
// each author's mail is (assistant/people.js reads the roster), asked for once the authors are known. The owner's bot
// authors (atlas.botAuthors) are read here, on the main thread: the worker reads no config.
export function buildInWorker(args, entitiesOf) {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL(import.meta.url), { workerData: { atlasBuild: { botAuthors: getConfig().atlas?.botAuthors ?? [], ...args } } });
    w.on("message", (m) => {
      if (m.kind === "authors") {
        try { w.postMessage({ entities: entitiesOf(m.authors, m.commits) }); } catch (e) { reject(e); w.terminate(); }
      } else if (m.kind === "done") resolve(m.result);
      else reject(new Error(m.error));
    });
    w.once("error", reject);
    w.once("exit", (code) => { if (code !== 0) reject(new Error(`atlas build worker exited with ${code}`)); });
  });
}

async function buildAndWrite({ file, facts, descriptions, edits, ...args }) {
  const r = await build(args);
  const commits = {};
  for (const c of r.changed) if (c.entity.startsWith("author:")) commits[c.entity.slice(7)] = (commits[c.entity.slice(7)] ?? 0) + c.commits;
  const answer = new Promise((resolve) => parentPort.once("message", (m) => resolve(m.entities)));
  parentPort.postMessage({ kind: "authors", authors: r.authors, commits });
  const changed = mergeChanged(r.changed, await answer);
  const t0 = Date.now();
  const files = Object.entries(r.files).flatMap(([repo, list]) => list.map(([path, node]) => ({ repo, path, node })));
  const links = await linkAll({ repos: args.repos, root: args.root, facts, nodes: r.nodes, files, descriptions, edits, changed: r.changed });
  const link = (Date.now() - t0) / 1000;
  const write = writeAtlasGraphFile(file, graphRows({ files: r.files, nodes: r.nodes, edges: r.edges, changed, members: r.members }));
  return {
    file, heads: r.heads, clusters: r.clusters.map(({ members, ...c }) => c), events: r.events, links, recent: r.recent, backtest: r.backtest,
    stats: { ...r.stats, seconds: { ...r.stats.seconds, link, write } },
  };
}

if (!isMainThread && workerData?.atlasBuild) {
  buildAndWrite(workerData.atlasBuild).then(
    (result) => parentPort.postMessage({ kind: "done", result }),
    (e) => parentPort.postMessage({ kind: "failed", error: e.stack ?? String(e) }),
  );
}
