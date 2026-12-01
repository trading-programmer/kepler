// The Knowledge Net plugin (plugins/knowledge-net): the layout that stays put when the net grows, the facts with their
// home and their trust, the forgiving search, what a session's knowledge call or file touch lights up, and the
// station's server — its graph, side panel and search over a database, the live pulses while a page watches.
import { test } from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { layoutGraph, hash } from "../../plugins/knowledge-net/lib/layout.js";
import { graphSig, trustOf, indexOf, factsLayer, unitsForPath, namesIn, pulseOfCall, pulseOfFile, payload, TRUST } from "../../plugins/knowledge-net/lib/net.js";
import { fuzzy, rank, factTerms } from "../../plugins/knowledge-net/lib/search.js";

// A small net as the core's knowledge graph gives it: entities, atlas units in two clusters, their links.
const GRAPH = {
  nodes: [
    { key: "repo:billing-api", kind: "repo", name: "billing-api", factCount: 5 },
    { key: "ticket:PROJ-1", kind: "ticket", name: "PROJ-1", factCount: 2 },
    { key: "person:Sam Rivera", kind: "person", name: "Sam Rivera", factCount: 3 },
    { key: "topic:Terraform", kind: "topic", name: "Terraform", factCount: 2 },
    { key: "service:Billing", kind: "service", name: "Billing", factCount: 1 },
    { key: "code:billing-api/src/Invoices", kind: "code", name: "Invoices", factCount: 2, repo: "billing-api", area: "Invoicing", cluster: 1 },
    { key: "code:billing-api/src/Invoices/Export", kind: "code", name: "Invoice export", factCount: 1, repo: "billing-api", area: "Invoicing", cluster: 1 },
    { key: "code:billing-api/", kind: "code", name: "billing-api", factCount: 0, repo: "billing-api", area: "Platform", cluster: 2 },
    { key: "code:billing-web/app", kind: "code", name: "Web app", factCount: 0, repo: "billing-web", area: "Platform", cluster: 2 },
  ],
  edges: [
    { a: "repo:billing-api", b: "ticket:PROJ-1", w: 2 },
    { a: "repo:billing-api", b: "person:Sam Rivera", w: 1 },
    { a: "topic:Terraform", b: "service:Billing", w: 1 },
    { a: "code:billing-api/src/Invoices", b: "code:billing-api/src/Invoices/Export", w: 0.6, rel: "changes" },
    { a: "code:billing-api/", b: "code:billing-web/app", w: 0.3, rel: "references" },
    { a: "ticket:PROJ-1", b: "code:billing-api/src/Invoices/Export", w: 0.8, rel: "changed" },
  ],
};
const graphWith = (extra) => ({ nodes: [...GRAPH.nodes, ...extra.nodes], edges: [...GRAPH.edges, ...extra.edges] });

test("the layout: every node placed, the same graph the same picture, a cluster's units together", async () => {
  const a = await layoutGraph(GRAPH, { budgetMs: Infinity }), b = await layoutGraph(GRAPH, { budgetMs: Infinity });
  assert.equal(a.size, GRAPH.nodes.length);
  assert.deepEqual([...a], [...b], "deterministic: seeded by the keys");
  for (const [x, y] of a.values()) assert.ok(Number.isFinite(x) && Number.isFinite(y));
  const d = (p, q) => Math.hypot(a.get(p)[0] - a.get(q)[0], a.get(p)[1] - a.get(q)[1]);
  assert.ok(d("code:billing-api/src/Invoices", "code:billing-api/src/Invoices/Export") < d("code:billing-api/src/Invoices", "code:billing-web/app"),
    "units changing together stand closer than units of another cluster");
});

test("the layout grows in place: one node more and the known ones barely move", async () => {
  const before = await layoutGraph(GRAPH, { budgetMs: Infinity });
  const grown = graphWith({ nodes: [{ key: "ticket:PROJ-2", kind: "ticket", name: "PROJ-2", factCount: 1 }], edges: [{ a: "ticket:PROJ-2", b: "repo:billing-api", w: 1 }] });
  const after = await layoutGraph(grown, { prev: before, budgetMs: Infinity });
  const moved = GRAPH.nodes.map((n) => Math.hypot(after.get(n.key)[0] - before.get(n.key)[0], after.get(n.key)[1] - before.get(n.key)[1]));
  assert.ok(Math.max(...moved) < 25, `the known nodes stay (moved at most ${Math.max(...moved).toFixed(1)})`);
  const nb = Math.hypot(after.get("ticket:PROJ-2")[0] - after.get("repo:billing-api")[0], after.get("ticket:PROJ-2")[1] - after.get("repo:billing-api")[1]);
  assert.ok(nb < 200, "the newcomer lands beside the node it is linked to");
});

test("a graph's signature follows its nodes and edges, not their fact counts", () => {
  const more = { ...GRAPH, nodes: GRAPH.nodes.map((n) => ({ ...n, factCount: n.factCount + 1 })) };
  assert.equal(graphSig(more), graphSig(GRAPH));
  assert.notEqual(graphSig({ ...GRAPH, edges: GRAPH.edges.slice(1) }), graphSig(GRAPH));
});

test("trust: expired fades, a doubt or an open or false check is doubtful, a confirmation or a note is confirmed", () => {
  const now = "2026-12-01T00:00:00.000Z";
  assert.equal(trustOf({ validUntil: "2026-11-30T00:00:00.000Z", confirmedAt: now }, null, now), "stale");
  for (const evaluation of ["pending", "needs-update", "outdated"]) assert.equal(trustOf({ evaluation, source: "claude-code" }, null, now), "doubtful");
  assert.equal(trustOf({ confirmedAt: now }, { state: "asked" }, now), "doubtful", "a fact check under way");
  assert.equal(trustOf({}, { state: "done", answer: "false" }, now), "doubtful");
  assert.equal(trustOf({}, { state: "done", answer: null, verdict: "refuted" }, now), "doubtful");
  assert.equal(trustOf({ confirmedAt: now }, { state: "done", answer: "true", verdict: "confirmed" }, now), "confirmed");
  assert.equal(trustOf({ source: "claude-code", evaluation: "current" }, null, now), "confirmed");
  assert.equal(trustOf({ source: "session", validUntil: "2027-01-01T00:00:00.000Z" }, null, now), "plain");
});

test("a fact's home is its most specific drawn node — the code the atlas links it to counts; one on no node is counted, not drawn", () => {
  const idx = indexOf(GRAPH);
  const layer = factsLayer({
    facts: [
      { id: 3, entities: '["repo:billing-api","ticket:PROJ-1"]' },
      { id: 1, entities: '["repo:billing-api"]', source: "claude-code" },
      { id: 2, entities: null },
      { id: 4, entities: '["ticket:PROJ-404"]' },
      { id: 5, entities: "not json" },
    ],
    checks: [{ fact: 3, state: "queued" }],
    links: [{ fact: 2, node: "code:billing-api/src/Invoices/Export" }, { fact: 2, node: "code:billing-api/src/Invoices" }],
  }, GRAPH.nodes, idx.index);
  const at = (key) => idx.index.get(key);
  assert.deepEqual(layer.facts, [[1, at("repo:billing-api"), TRUST.indexOf("confirmed")], [2, at("code:billing-api/src/Invoices/Export"), 0], [3, at("ticket:PROJ-1"), TRUST.indexOf("doubtful")]]);
  assert.equal(layer.total, 5);
  assert.deepEqual(layer.counts, { plain: 3, confirmed: 1, doubtful: 1, stale: 0 });
  const p = payload(GRAPH, new Map([["repo:billing-api", [1, 2]]]), idx.index, layer, null);
  assert.deepEqual(p.nodes[0], { key: "repo:billing-api", kind: "repo", name: "billing-api", f: 5, x: 1, y: 2 });
  assert.deepEqual(p.edges.at(-1), [at("ticket:PROJ-1"), at("code:billing-api/src/Invoices/Export"), 0.8, 3]);
  assert.equal(p.swarm, null);
});

test("a touched file lights its deepest drawn unit and its repository", () => {
  const idx = indexOf(GRAPH);
  assert.deepEqual(unitsForPath("C:\\code\\billing-api\\src\\Invoices\\Export\\Csv.cs", idx), ["code:billing-api/src/Invoices/Export", "repo:billing-api"]);
  assert.deepEqual(unitsForPath("C:/code/Billing-API/src/invoices/Totals.cs", idx), ["code:billing-api/src/Invoices", "repo:billing-api"], "case aside");
  assert.deepEqual(unitsForPath("C:/code/billing-api/README.md", idx), ["code:billing-api/", "repo:billing-api"], "the repo's root unit");
  assert.deepEqual(unitsForPath("/home/me/billing-web/app/main.ts", idx), ["code:billing-web/app"]);
  assert.deepEqual(unitsForPath("C:/elsewhere/notes.md", idx), []);
  assert.equal(pulseOfFile({ path: "C:/elsewhere/x", tool: "Read", repo: "x", at: "t" }, idx), null);
  assert.deepEqual(pulseOfFile({ path: "C:/code/billing-api/src/Invoices/A.cs", tool: "Edit", repo: "billing-api", at: "t", edit: true }, idx),
    { source: "edit", label: "edit · Invoices/A.cs", who: "billing-api", at: "t", keys: ["code:billing-api/src/Invoices", "repo:billing-api"], facts: [] });
});

test("a knowledge call lights the nodes it names; a session's start notes their facts", () => {
  const idx = indexOf(GRAPH);
  assert.deepEqual(namesIn("who owns Billing and proj-1? (billing-api)", idx).sort(), ["repo:billing-api", "service:Billing", "ticket:PROJ-1"]);
  assert.deepEqual(namesIn("billingservice", idx), [], "whole words only");
  const call = (tool, input) => pulseOfCall({ id: 1, ts: "t", tool, cwd: "C:\\code\\billing-api", input: JSON.stringify(input) }, idx);
  assert.deepEqual(call("knowledge_search", { query: "Terraform state for Billing" }), { source: "search", who: "billing-api", at: "t", keys: ["topic:Terraform", "service:Billing"], facts: [], label: "knowledge_search · Terraform state for Billing" });
  assert.deepEqual(call("knowledge_entity", { key: "ticket:PROJ-1" }).keys, ["ticket:PROJ-1"]);
  assert.deepEqual(call("knowledge_entity", { key: "person:Sam" }).keys, [], "a key not drawn, a name too short to say");
  assert.deepEqual(call("atlas_lookup", { query: "invoice export" }).keys, ["code:billing-api/src/Invoices/Export"]);
  assert.deepEqual(call("atlas_changes_with", { paths: ["src/Invoices/Export/Csv.cs"] }).keys, ["code:billing-api/src/Invoices/Export", "repo:billing-api"], "relative to the session");
  assert.deepEqual(call("session-start", { task: "fix it", facts: [{ id: 7, sim: 0.6 }, { id: "x" }] }).facts, [7]);
  assert.equal(call("holodeck_build", {}), null);
  assert.deepEqual(pulseOfCall({ id: 2, ts: "t", tool: "knowledge_search", cwd: null, input: "{broken" }, idx).keys, []);
});

test("the search forgives: names first, a unit by its path, facts by their words, each hit says where to fly", () => {
  assert.equal(fuzzy("Billing", "billing"), 1);
  assert.ok(fuzzy("bill", "billing-api") > fuzzy("api", "billing-api"), "the start beats the middle");
  assert.ok(fuzzy("blng", "billing") > 0, "letters in order");
  assert.equal(fuzzy("xyz", "billing"), 0);
  assert.equal(fuzzy("bl", "billing"), 0, "two letters are no subsequence search");
  assert.deepEqual(factTerms("The nightly CSV-export, again"), ["csv-export", "nightly", "again"]);
  const homes = new Map([[11, 1]]);
  const hits = rank("export", GRAPH.nodes, [{ id: 11, content: "The nightly invoice export writes CSV to blob storage." }, { id: 12, content: "export, nowhere drawn" }], homes);
  assert.equal(hits[0].key, "code:billing-api/src/Invoices/Export");
  assert.equal(hits[0].type, "unit");
  const fact = hits.find((h) => h.type === "fact");
  assert.equal(fact.key, "ticket:PROJ-1");
  assert.equal(fact.factId, 11);
  assert.match(fact.label, /invoice export/);
  assert.ok(!hits.some((h) => h.factId === 12), "a fact on no drawn node is no hit");
  assert.equal(rank("src/invoices", GRAPH.nodes, [], new Map())[0].key, "code:billing-api/src/Invoices", "a unit by its path");
});

// ── the plugin, over a database ──
function dbWith() {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE memories (id INTEGER PRIMARY KEY, content TEXT, entities TEXT, source TEXT, archived_at TEXT, valid_until TEXT,
      evaluation_status TEXT, created_at TEXT, confirmed_at TEXT, last_recalled_at TEXT);
    CREATE TABLE fact_checks (id INTEGER PRIMARY KEY, fact INTEGER UNIQUE, state TEXT, answer TEXT, verdict TEXT);
    CREATE TABLE atlas_links (fact INTEGER, node TEXT, how TEXT);
    CREATE TABLE knowledge_calls (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, tool TEXT, cwd TEXT, input TEXT, chars INTEGER, empty INTEGER, ms INTEGER, error TEXT);`);
  const fact = (id, content, entities, extra = {}) => db.prepare(`INSERT INTO memories (id, content, entities, source, created_at, confirmed_at, evaluation_status, valid_until, archived_at)
    VALUES (@id, @content, @entities, @source, @created, @confirmed, @evaluation, @validUntil, @archived)`)
    .run({ id, content, entities: entities && JSON.stringify(entities), source: "session", created: `2026-11-${String(10 + id).padStart(2, "0")}T00:00:00.000Z`, confirmed: null, evaluation: null, validUntil: null, archived: null, ...extra });
  fact(1, "The invoice export runs nightly at 02:00.", ["repo:billing-api", "ticket:PROJ-1"]);
  fact(2, "Sam Rivera owns the billing API.", ["person:Sam Rivera", "repo:billing-api"], { confirmed: "2026-11-20T00:00:00.000Z" });
  fact(3, "Terraform state lives in the shared storage account.", ["topic:Terraform"], { source: "claude-code" });
  fact(4, "Billing retries a failed charge three times.", ["service:Billing"], { evaluation: "needs-update" });
  fact(5, "Terraform 1.5 is pinned until the upgrade.", ["topic:Terraform"], { validUntil: "2026-01-01T00:00:00.000Z" });
  fact(6, "The export's CSV uses semicolons.", null);
  fact(7, "An archived fact.", ["repo:billing-api"], { archived: "2026-11-01T00:00:00.000Z" });
  fact(8, "A dossier.", ["repo:billing-api"], { source: "dossier" });
  db.prepare("INSERT INTO atlas_links (fact, node, how) VALUES (6, 'code:billing-api/src/Invoices/Export', 'path')").run();
  db.prepare("INSERT INTO fact_checks (fact, state) VALUES (1, 'asked')").run();
  return db;
}

async function activated(db, graphs = { full: GRAPH, linked: GRAPH }) {
  const on = {}, sent = [], stops = [], logs = [];
  let listener = null, sessions = [];
  const stubs = {
    "api/knowledge.js": { knowledgeGraph: async (mode) => graphs[mode] },
    "assistant/deck.js": { onDeckChange: (fn) => { listener = fn; return () => { listener = null; }; }, deckState: () => sessions },
  };
  const ctx = {
    import: async (rel) => stubs[rel] ?? assert.fail(`unexpected import ${rel}`),
    migrate: async (_, sql) => db.exec(sql), db: async () => db,
    orbit: { on: (type, fn) => { on[type] = fn; }, broadcast: async (type, data) => { sent.push({ type, data }); } },
    onStop: (fn) => stops.push(fn),
    log: { info: (...a) => logs.push(a.join(" ")), warn: (...a) => logs.push(a.join(" ")) },
  };
  const { default: activate } = await import("../../plugins/knowledge-net/server.js");
  await activate(ctx);
  return { on, sent, stops, logs, deck: { emit: (ev) => listener?.(ev), set: (s) => { sessions = s; }, get listening() { return !!listener; } } };
}

test("the station's net: nodes in place, facts with home and trust, laid out once and kept across starts", async () => {
  const db = dbWith(), p = await activated(db);
  const g = await p.on.graph({ mode: "full" });
  assert.equal(g.mode, "full");
  assert.equal(g.nodes.length, GRAPH.nodes.length);
  assert.ok(g.nodes.every((n) => Number.isFinite(n.x) && Number.isFinite(n.y)));
  const at = (key) => g.nodes.findIndex((n) => n.key === key);
  assert.deepEqual(g.facts, [
    [1, at("ticket:PROJ-1"), TRUST.indexOf("doubtful")], [2, at("person:Sam Rivera"), TRUST.indexOf("confirmed")], [3, at("topic:Terraform"), TRUST.indexOf("confirmed")],
    [4, at("service:Billing"), TRUST.indexOf("doubtful")], [5, at("topic:Terraform"), TRUST.indexOf("stale")], [6, at("code:billing-api/src/Invoices/Export"), 0],
  ], "archived facts and dossiers are not in the net");
  assert.deepEqual(g.trust, { plain: 1, confirmed: 2, doubtful: 2, stale: 1 });
  assert.equal(g.swarm, null, "no swarm tables, no swarm layer");
  assert.deepEqual(await p.on.graph({ mode: "full", have: g.sig }), { same: true, sig: g.sig });
  assert.equal(p.logs.filter((l) => /laid out/.test(l)).length, 1);

  db.prepare("UPDATE memories SET evaluation_status = 'current' WHERE id = 4").run();
  const again = await p.on.graph({ mode: "full", have: g.sig });
  assert.ok(!again.same, "a fact's trust changed: a new payload");
  assert.deepEqual(again.nodes.map((n) => [n.x, n.y]), g.nodes.map((n) => [n.x, n.y]), "the same graph keeps its places");
  assert.equal(p.logs.filter((l) => /laid out/.test(l)).length, 1, "and is not laid out again");

  const restarted = await activated(db);
  const g2 = await restarted.on.graph({ mode: "full" });
  assert.deepEqual(g2.nodes.map((n) => [n.x, n.y]), g.nodes.map((n) => [n.x, n.y]), "the layout is kept in the plugin's table");
  assert.equal(restarted.logs.filter((l) => /laid out/.test(l)).length, 0);
});

test("the side panel: a node's facts with their trust, its code and what is beside it; the search flies to facts' homes", async () => {
  const db = dbWith(), p = await activated(db);
  const e = await p.on.entity({ key: "ticket:PROJ-1", mode: "full" });
  assert.equal(e.name, "PROJ-1");
  assert.deepEqual(e.facts.map((f) => [f.id, f.trust, f.source]), [[1, "doubtful", "session"]]);
  assert.deepEqual(e.units.map((u) => [u.key, u.name, u.inNet]), [["code:billing-api/src/Invoices/Export", "Invoice export", true]]);
  assert.deepEqual(e.neighbours.map((n) => n.key), ["repo:billing-api"]);
  const t = await p.on.entity({ key: "topic:Terraform", mode: "full" });
  assert.deepEqual(t.facts.map((f) => [f.id, f.trust]), [[5, "stale"], [3, "confirmed"]], "newest first; expired ones too");
  assert.deepEqual(t.trust, { plain: 0, confirmed: 1, doubtful: 0, stale: 1 });
  const u = await p.on.entity({ key: "code:billing-api/src/Invoices/Export", mode: "full" });
  assert.deepEqual(u.facts.map((f) => f.id), [6]);
  assert.equal(u.repo, "billing-api");
  await assert.rejects(async () => p.on.entity({}), /a node's key/);

  const s = await p.on.search({ q: "semicolons", mode: "full" });
  assert.deepEqual(s.hits.map((h) => [h.type, h.key, h.factId]), [["fact", "code:billing-api/src/Invoices/Export", 6]]);
  assert.equal((await p.on.search({ q: "terrafrm", mode: "full" })).hits[0].key, "topic:Terraform", "a letter missing");
  assert.deepEqual(await p.on.search({ q: "  " }), { q: "", hits: [] });
});

test("the swarm layer: the lessons that came in, without muted authors", async () => {
  const db = dbWith();
  db.exec(`CREATE TABLE swarm_lessons (event_id TEXT PRIMARY KEY, circle TEXT, pubkey TEXT, d TEXT, content TEXT, topics TEXT, version TEXT,
      created_at INTEGER, received_at TEXT, up INTEGER DEFAULT 0, down INTEGER DEFAULT 0, embedding BLOB);
    CREATE TABLE swarm_muted (pubkey TEXT PRIMARY KEY, at TEXT);`);
  const lesson = (id, pubkey, topics, at) => db.prepare("INSERT INTO swarm_lessons (event_id, circle, pubkey, d, content, topics, created_at, received_at, up) VALUES (?, 'public', ?, ?, ?, ?, ?, ?, 2)")
    .run(id, pubkey, id, `Lesson ${id}`, JSON.stringify(topics), at, new Date(at * 1000).toISOString());
  lesson("e1", "a".repeat(64), ["terraform"], 1_700_000_000);
  lesson("e2", "b".repeat(64), ["kafka"], 1_700_000_100);
  db.prepare("INSERT INTO swarm_muted (pubkey, at) VALUES (?, 'x')").run("b".repeat(64));
  const p = await activated(db);
  const g = await p.on.graph({ mode: "full" });
  assert.deepEqual(g.swarm.lessons, [{ id: "e1", text: "Lesson e1", topics: ["terraform"], circle: "public", at: 1_700_000_000_000, up: 2 }]);
});

test("the live pulses: only while a page watches — a session's search with the facts it recalled, a file it read", async (t) => {
  const db = dbWith(), p = await activated(db);
  await p.on.graph({ mode: "full" });
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  db.prepare("INSERT INTO knowledge_calls (ts, tool, cwd, input, chars, empty, ms) VALUES ('2026-11-30T10:00:00.000Z', 'knowledge_search', 'C:/code/billing-api', '{\"query\":\"old\"}', 1, 0, 1)").run();
  p.deck.set([{ id: "s1", repo: "billing-api", reads: [{ path: "C:/code/billing-api/src/Invoices/Old.cs", tool: "Read", at: "2026-11-30T10:00:00.000Z" }], edits: [] }]);
  assert.deepEqual(await p.on.watch({ page: "p1" }), { watching: true });
  assert.ok(p.deck.listening);
  const settle = async () => { for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r)); };

  // A session's knowledge_search and the facts it returned, recalled.
  db.prepare("INSERT INTO knowledge_calls (ts, tool, cwd, input, chars, empty, ms) VALUES (?, 'knowledge_search', 'C:\\code\\billing-api', ?, 10, 0, 5)")
    .run(new Date().toISOString(), JSON.stringify({ query: "who owns Billing and PROJ-1" }));
  db.prepare("UPDATE memories SET last_recalled_at = ? WHERE id IN (1, 2)").run(new Date(Date.now() + 1000).toISOString());
  t.mock.timers.tick(3000);
  await settle();
  t.mock.timers.tick(250);
  await settle();
  assert.equal(p.sent.length, 1);
  const [pulse] = p.sent[0].data.pulses;
  assert.equal(p.sent[0].type, "pulse");
  assert.equal(pulse.label, "knowledge_search · who owns Billing and PROJ-1");
  assert.equal(pulse.who, "billing-api");
  assert.deepEqual(pulse.keys.sort(), ["service:Billing", "ticket:PROJ-1"]);
  assert.deepEqual(pulse.facts, [1, 2], "the call that came before the watch lit nothing; the recalled facts ride with the search");

  // A file a session reads, as the deck hears it.
  p.deck.set([{ id: "s1", repo: "billing-api", reads: [{ path: "C:/code/billing-api/src/Invoices/Export/Csv.cs", tool: "Read", at: "2026-12-01T10:00:00.000Z" },
    { path: "C:/code/billing-api/src/Invoices/Old.cs", tool: "Read", at: "2026-11-30T10:00:00.000Z" }], edits: [] }]);
  p.deck.emit("session");
  p.deck.emit("drop");
  t.mock.timers.tick(250);
  await settle();
  assert.equal(p.sent.length, 2);
  assert.deepEqual(p.sent[1].data.pulses.map((x) => [x.source, x.keys]), [["read", ["code:billing-api/src/Invoices/Export", "repo:billing-api"]]]);

  // The page leaves: no listener, no timer — nothing more goes out.
  assert.deepEqual(await p.on.watch({ page: "p1", on: false }), { watching: false });
  assert.ok(!p.deck.listening);
  db.prepare("INSERT INTO knowledge_calls (ts, tool, cwd, input, chars, empty, ms) VALUES (?, 'knowledge_entity', null, '{\"key\":\"topic:Terraform\"}', 1, 0, 1)").run(new Date().toISOString());
  t.mock.timers.tick(10_000);
  await settle();
  assert.equal(p.sent.length, 2);
  for (const fn of p.stops) fn();
});

test("the seeds and the hash the layout and the page share", () => {
  assert.equal(hash("repo:billing-api"), hash("repo:billing-api"));
  assert.notEqual(hash("a"), hash("b"));
});
