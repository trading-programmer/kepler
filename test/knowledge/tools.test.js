// What the knowledge MCP server answers with (mcp/knowledgeTools.mjs) and what it reports
// (assistant/knowledgeCalls.js): a lookup names the files the query means, a worktree's paths and
// facts are its repo's, each call is counted, and the facts a search returns count as recalled.
// core/db.js is in memory under node --test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import express from "express";
import db, { replaceAtlasGraph, insertMemory, addAtlasLinks, touchEntities, insertGitEventsTx } from "../../core/db.js";
import { atlasUnits, filesByUnit, searchAtlas, namedFiles, unitOfPath, inRepo, callerOf, excerptFor, factsOfUnit, knowledgeSearch, RECALLED_URL, matchEntities, changesWith, unitText, factLabel, spelledOut, scoreAtlas, fileWords, ticketInCode, whoChanges, lookupUnits, hologramText, semanticHits, freshness } from "../../mcp/knowledgeTools.mjs";
import { recordKnowledgeCall, knowledgeCallSummary } from "../../assistant/knowledgeCalls.js";
import createKnowledgeRouter from "../../api/knowledge.js";
import { worktreeRepoOf } from "../../git/repoRegistry.js";

// Fixtures with Windows paths (backslashes, drive letters): a backslash is no separator elsewhere.
const windowsPaths = { skip: process.platform !== "win32" && "its fixtures are Windows paths" };

const node = (key, repo, p, activation = 0) => ({ key, repo, kind: "unit", path: p, name: p, commits: 10, lastChangedAt: "2026-09-27", activation });
await replaceAtlasGraph({
  files: {
    Harbor: [
      ["api/Functions/ConsoleFleetsApi.cs", "code:Harbor/api/Functions"], ["api/Functions/KnowledgeApi.cs", "code:Harbor/api/Functions"],
      ["api/Functions/AnchorWatchApi.cs", "code:Harbor/api/Functions"], ["api/Functions/TwinApi.cs", "code:Harbor/api/Functions"],
      ["web/src/lib/anchorWatch.ts", "code:Harbor/web/src/lib"], ["web/src/lib/weather.ts", "code:Harbor/web/src/lib"],
      ["web/src/pages/app/tabs/KnowledgeTab.tsx", "code:Harbor/web/src/pages/app/tabs"], ["web/src/pages/app/tabs/ChatTab.tsx", "code:Harbor/web/src/pages/app/tabs"],
    ],
    Kepler: Array.from({ length: 30 }, (_, i) => [`assistant/knowledge${i}.js`, "code:Kepler/kepler"]),
  },
  nodes: [
    node("code:Harbor/api/Functions", "Harbor", "api/Functions", 900),
    node("code:Harbor/api", "Harbor", "api", 50),
    node("code:Harbor/web/src/lib", "Harbor", "web/src/lib", 800),
    node("code:Harbor/web/src/pages/app/tabs", "Harbor", "web/src/pages/app/tabs", 100),
    node("code:Kepler/kepler", "Kepler", "kepler", 950),
  ],
  edges: [], changed: [], members: [], clusters: [], events: [], at: new Date().toISOString(),
});

test("a lookup names the files the query means, first", () => {
  const units = atlasUnits(db), files = filesByUnit(db);
  const [top] = searchAtlas(units, "console fleets ConsoleFleetsApi", "Harbor", 4, files);
  assert.equal(top.key, "code:Harbor/api/Functions");
  assert.deepEqual(namedFiles(files.get(top.key), "console fleets ConsoleFleetsApi", files, "Harbor"), ["api/Functions/ConsoleFleetsApi.cs"]);
  // Whole words: "watch" names AnchorWatchApi.cs and anchorWatch.ts, never a word fragment.
  assert.deepEqual(namedFiles(files.get("code:Harbor/web/src/lib"), "anchor watch", files, "Harbor"), ["web/src/lib/anchorWatch.ts"]);
  assert.deepEqual(namedFiles(files.get("code:Harbor/web/src/lib"), "atch", files, "Harbor"), []);
  // A session on a folder of repositories names the folder, which the atlas has no file of: it narrows nothing.
  assert.deepEqual(namedFiles(files.get("code:Harbor/web/src/lib"), "anchor watch", files, "Workspace"), ["web/src/lib/anchorWatch.ts"]);
  // Kepler's thirty knowledge*.js do not make "knowledge" common for Harbor, and a word asked twice counts once.
  const q = "knowledge tab knowledge";
  assert.equal(searchAtlas(units, q, "Harbor", 4, files)[0].key, "code:Harbor/web/src/pages/app/tabs");
  assert.deepEqual(namedFiles(files.get("code:Harbor/web/src/pages/app/tabs"), q, files, "Harbor"), ["web/src/pages/app/tabs/KnowledgeTab.tsx", "web/src/pages/app/tabs/ChatTab.tsx"]);
  assert.deepEqual(namedFiles(files.get("code:Harbor/api/Functions"), q, files, "Harbor"), ["api/Functions/KnowledgeApi.cs"]);
});

test("a worktree's paths are its repo's: relative to the worktree, with or without the repo, or absolute", windowsPaths, () => {
  const caller = { top: "C:/Git/Private/Harbor-worker", repo: "Harbor", near: ["harbor", "harbor-worker", "kepler"] };
  const at = (p) => unitOfPath(db, p, caller.top, caller);
  assert.equal(at("api/Functions/TwinApi.cs"), "code:Harbor/api/Functions");
  assert.equal(at("Harbor/api/Functions/TwinApi.cs"), "code:Harbor/api/Functions");
  assert.equal(at("C:/Git/Private/Harbor/web/src/lib/weather.ts"), "code:Harbor/web/src/lib");
  assert.equal(at("C:/Git/Private/Harbor-worker/web/src/lib"), "code:Harbor/web/src/lib");
  assert.equal(at("api/Nowhere.cs"), null);
  // The session's cwd in another case than the path (c:\ against C:\) is the same folder on Windows.
  if (process.platform === "win32") {
    assert.equal(unitOfPath(db, "C:\\Git\\Private\\Harbor-worker\\api\\Functions\\TwinApi.cs", "c:\\Git\\Private\\Harbor-worker", { top: "c:/Git/Private/Harbor-worker", repo: "Harbor", near: [] }), "code:Harbor/api/Functions");
  }
  // A folder that is a unit itself is that unit, not the one under it; a plain folder is its one unit or none.
  assert.equal(at("api"), "code:Harbor/api");
  assert.equal(at("web/src/pages/app"), "code:Harbor/web/src/pages/app/tabs");
  assert.equal(at("web"), null); // several units under it
  // Another repo's path from a session in Harbor: its repo is the folder it names, not the session's.
  assert.equal(unitOfPath(db, "Kepler/assistant/knowledge3.js", "C:/Git/Private/Harbor", { top: "C:/Git/Private/Harbor", repo: "Harbor", near: [] }), "code:Kepler/kepler");
});

test("a worktree's knowledge is its workspace's: facts about a repo beside it stay in, another workspace's stay out", () => {
  const caller = { top: "C:/Git/Private/Harbor-worker", repo: "Harbor", near: ["harbor", "harbor-worker", "kepler"] };
  assert.equal(inRepo(["repo:billing-service", "topic:etag"], caller), false);
  assert.equal(inRepo(["repo:Harbor", "repo:Kepler"], caller), true);
  assert.equal(inRepo(["repo:Kepler"], caller), true);           // a repo beside it (ai-service's facts were out of billing-service's sessions)
  assert.equal(inRepo(["repo:harbor"], caller), true);            // in any case
  assert.equal(inRepo(["repo:Harbor-worker"], caller), true); // mined in a session in the worktree
  assert.equal(inRepo(["topic:etag"], caller), true);
  assert.equal(inRepo(["repo:QUASAR"], null), true);          // outside a repo: everything
});

test("the session's repo: a worktree is the repo it belongs to", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "caller-"));
  try {
    const main = path.join(dir, "Harbor"), wt = path.join(dir, "Harbor-worker");
    const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { stdio: "pipe" });
    fs.mkdirSync(main);
    git(main, "init", "-q");
    git(main, "-c", "user.name=x", "-c", "user.email=x@x.de", "commit", "-q", "--allow-empty", "-m", "start");
    git(main, "worktree", "add", "-q", wt);
    // native: expands an 8.3 short name in TEMP ("ALEXMO~1"), as git's own paths do.
    const norm = (p) => fs.realpathSync.native(p).replaceAll("\\", "/");
    assert.deepEqual(callerOf(wt), { top: norm(wt), repo: "Harbor", near: ["harbor", "harbor-worker"] });
    assert.deepEqual(callerOf(main), { top: norm(main), repo: "Harbor", near: ["harbor", "harbor-worker"] });
    // The folder that holds them: a workspace of its own repos (VS Code's C:/Git/Work/ACME was no caller,
    // so its sessions saw every workspace's facts); a folder without a repo is none.
    assert.deepEqual(callerOf(dir), { top: norm(dir), repo: path.basename(norm(dir)), near: ["harbor", "harbor-worker"] });
    fs.mkdirSync(path.join(dir, "notes"));
    assert.equal(callerOf(path.join(dir, "notes")), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("each call is counted: which tool, who asked, how often nothing came back", windowsPaths, () => {
  recordKnowledgeCall({ tool: "atlas_lookup", cwd: "C:\\Work\\kc-bugs\\", input: { query: "anchor watch" }, chars: 1200, empty: false, ms: 40 });
  recordKnowledgeCall({ tool: "atlas_lookup", cwd: "C:/Git/Private/Kepler", input: { query: "x" }, chars: 60, empty: true, ms: 5 });
  recordKnowledgeCall({ tool: "knowledge_search", cwd: "C:/Git/Private/Harbor", input: { query: "QPAY timeout" }, chars: 0, empty: true, ms: 12, error: "Cannot read properties of null (reading 'includes')" });
  recordKnowledgeCall({ tool: "knowledge_search", cwd: "C:/Git/Private/Harbor", input: { query: "etag" }, chars: 300, empty: false, ms: 900 });
  assert.throws(() => recordKnowledgeCall({ tool: "handoff_card", chars: 1, ms: 1 }), /tool: one of/);
  const s = knowledgeCallSummary(7);
  assert.equal(s.calls, 4);
  assert.deepEqual(s.tools.atlas_lookup, { calls: 2, empty: 1, failed: 0, avgChars: 630 });
  assert.equal(s.tools.knowledge_search.failed, 1, "a call that threw is counted, with why");
  assert.match(s.recent[1].error, /null/);
  assert.deepEqual(s.askers, { "kc-bugs": 1, Kepler: 1, Harbor: 2 });
  assert.deepEqual(s.recent[0], { ts: s.recent[0].ts, who: "Harbor", tool: "knowledge_search", input: { query: "etag" }, chars: 300, empty: false });
});

const oneHot = (i) => Array.from({ length: 512 }, (_, k) => (k === i ? 1 : 0));
const addFact = (content, embedding, entities) => Number(insertMemory({ content, embedding, source: "session", entities }).lastInsertRowid);
const recallsOf = (id) => db.prepare("SELECT recall_count AS n, last_recalled_at AS at FROM memories WHERE id = ?").get(id);

test("knowledge_search's hits count as recalled: their ids go to Kepler, a failed report costs no answer", async (t) => {
  const caller = { top: "C:/Git/Private/Harbor-worker", repo: "Harbor", near: ["harbor", "harbor-worker", "kepler"] };
  const listed = addFact("The ETag check runs before every blob write.", oneHot(7), ["repo:Harbor", "topic:etagcheck"]);
  const near = addFact("Blob writes retry on a 412 from the storage account.", oneHot(9), ["repo:Harbor"]);
  const elsewhere = addFact("QUASAR writes its blobs without an ETag.", oneHot(9), ["repo:QUASAR"]);
  const embed = async () => oneHot(9);
  const posts = [];
  const post = async (url, body) => { posts.push([url, body]); return { data: { ok: true } }; };

  const found = await knowledgeSearch(db, "etagcheck", { caller, embed, post });
  assert.match(found.text, /ETag check runs/);
  assert.match(found.text, /retry on a 412/);
  assert.doesNotMatch(found.text, /QUASAR/);
  // The semantic hits are recalled; the entity's newest facts are listed for it, not found for the question
  //; another workspace's fact was not returned, so it is not recalled.
  assert.deepEqual(posts, [[RECALLED_URL, { ids: [near] }]]);
  assert.ok(!posts[0][1].ids.includes(listed) && !posts[0][1].ids.includes(elsewhere));

  // Kepler down: the same answer, the lost report on stderr.
  const errors = t.mock.method(console, "error", () => {});
  const again = await knowledgeSearch(db, "etagcheck", { caller, embed, post: async () => { throw new Error("connect ECONNREFUSED 127.0.0.1:8081"); } });
  assert.deepEqual(again, found);
  await new Promise(setImmediate);
  assert.match(String(errors.mock.calls[0]?.arguments[0]), /recalls not reported \(connect ECONNREFUSED/);

  // Nothing returned, nothing reported.
  posts.length = 0;
  const none = await knowledgeSearch(db, "nothing like it", { caller, embed: async () => null, post });
  assert.equal(none.empty, true);
  assert.deepEqual(posts, []);
});

test("POST /api/knowledge/recalled bumps the reported facts' recall counts and refuses anything but fact ids", async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", createKnowledgeRouter());
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  try {
    // The URL the knowledge MCP server reports to, on this test's port.
    const url = RECALLED_URL.replace("127.0.0.1:8081", `127.0.0.1:${server.address().port}`);
    const post = (body) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    // Repos no other test searches for: the entity search test shares this database.
    const a = addFact("The functions app runs on Flex Consumption.", oneHot(11), ["repo:Harbor"]);
    const b = addFact("The trip log deploys from release/*.", oneHot(12), ["repo:Harbor"]);

    const res = await post({ ids: [a, b, a] });
    assert.equal(res.status, 200);
    assert.equal(recallsOf(a).n, 1); // a duplicate counts once
    assert.equal(recallsOf(b).n, 1);
    assert.ok(recallsOf(a).at);

    for (const body of [{ ids: [String(a)] }, { ids: [1.5] }, { ids: [a, "x"] }, { ids: [-1] }, { ids: [] }, { ids: a }, {}]) {
      const r = await post(body);
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.match((await r.json()).error, /ids/);
    }
    assert.equal(recallsOf(a).n, 1);
  } finally {
    server.close();
  }
});

test("a search names every entity its query names, in any spelling — not the whole query as one name", () => {
  touchEntities(["service:Cosmos DB", "pipeline:EMEA", "service:ACME", "service:App Config", "service:App Configuration", "topic:Azure China", "service:signfree-api"]);
  for (let i = 0; i < 3; i++) touchEntities(["service:acme-proxy"]);
  db.prepare("INSERT INTO entities (key, kind, name, factCount, lastSeenAt) VALUES ('service:EMEA', 'service', 'EMEA', 0, '2026-10-01')").run();
  const keys = (q) => matchEntities(db, q).map((e) => e.key).sort();
  // "Cosmos" names Cosmos DB (a last word of one or two letters may be left out), EMEA is a word of
  // the query; an entity without facts takes no slot.
  assert.deepEqual(keys("Cosmos firewall EMEA"), ["pipeline:EMEA", "service:Cosmos DB"]);
  assert.deepEqual(keys("CosmosDB"), ["service:Cosmos DB"]);
  assert.deepEqual(keys("cosmos-db throttling"), ["service:Cosmos DB"]);
  // Its words in any order; a hyphenated name is one word (ai-service is not ACME), a last word bound by
  // a hyphen no qualifier.
  assert.deepEqual(keys("china on azure"), ["topic:Azure China"]);
  assert.deepEqual(keys("ACME on Azure China"), ["service:ACME", "topic:Azure China"]);
  assert.deepEqual(keys("ai-service deploy"), []);
  assert.deepEqual(keys("App Configuration labels"), ["service:App Configuration"]);
  // A one-word query still finds the names it is part of — after the ones it names.
  assert.deepEqual(keys("signfree"), ["service:signfree-api"]);
  assert.deepEqual(matchEntities(db, "acme").map((e) => e.key), ["service:ACME", "service:acme-proxy"]);
});

test("a long fact comes as an excerpt: its lead and the sections the query names, in order", () => {
  const short = "Harbor deploys through the SWA pipeline.";
  assert.equal(excerptFor(short, "deploy", 600), short);
  const note = [
    "# Harbor notes",
    `## Billing\n${"Stripe webhooks retry for three days. ".repeat(12)}`,
    `## Logbook\n${"The trip log keeps gaps, never guesses. ".repeat(12)}`,
    `## Deploy\n${"The SWA pipeline deploys on merge. ".repeat(12)}`,
  ].join("\n\n");
  const ex = excerptFor(note, "logbook gaps", 600);
  assert.ok(ex.startsWith("# Harbor notes"));
  assert.ok(ex.includes("## Logbook") && !ex.includes("## Billing"));
  assert.ok(ex.endsWith(`(excerpt of ${note.length} chars)`));
  assert.ok(ex.length <= 600 + `\n(excerpt of ${note.length} chars)`.length);
  // The section the query is about longer than the room left: cut, not passed over for one that fits — the incident
  // note showed its access notes, not its causes; a long lead leaves it room.
  const incident = [
    `# EMEA login incident\n${"Status and links to the dashboards. ".repeat(20)}`,
    `## Root causes\n${"The SFT whitelist lacked the EMEA region; dual identities failed. ".repeat(20)}`,
    `## Access notes\n${"Workspace ids for the log queries. ".repeat(4)}`,
  ].join("\n\n");
  const why = excerptFor(incident, "root causes login whitelist", 1000);
  assert.ok(why.includes("## Root causes"), why);
  assert.ok(why.length <= 1000 + `\n(excerpt of ${incident.length} chars)`.length);
});

test("a code unit's facts are the ones the atlas links to it, not an entity tag's", () => {
  const add = (content) => insertMemory({ content, embedding: new Array(512).fill(0.01), source: "session", entities: ["repo:Harbor"] }).lastInsertRowid;
  const linked = add("The functions app reads its settings from the SWA config.");
  add("Unrelated fact about the web app.");
  addAtlasLinks([{ fact: Number(linked), node: "code:Harbor/api/Functions", how: "path" }]);
  assert.deepEqual(factsOfUnit(db, "code:Harbor/api/Functions"), ["The functions app reads its settings from the SWA config."]);
  assert.deepEqual(factsOfUnit(db, "code:Harbor/web/src/lib"), []);
});

test("a git worktree is its repo's, a submodule stays a repo of its own", windowsPaths, () => {
  assert.equal(worktreeRepoOf("gitdir: C:/Git/Private/Harbor/.git/worktrees/Harbor-worker\n"), "Harbor");
  assert.equal(worktreeRepoOf(String.raw`gitdir: C:\Git\Work\billing-service\.git\worktrees\wt-1`), "billing-service");
  assert.equal(worktreeRepoOf("gitdir: ../.git/modules/vendor-lib"), null);
});

test("knowledge_search leaves out expired facts and lists a fact once, under its entity or among the hits", async () => {
  const caller = { top: "C:/Git/Private/Harbor", repo: "Harbor", near: ["harbor", "kepler"] };
  const both = addFact("The anchor alarm sounds after 30 s outside the circle.", oneHot(40), ["repo:Harbor", "topic:anchoralarm"]);
  const expired = addFact("The anchor alarm is muted until the 1.4 release.", oneHot(40), ["repo:Harbor", "topic:anchoralarm"]);
  db.prepare("UPDATE memories SET valid_until = '2026-10-15T00:00:00Z' WHERE id = ?").run(expired);
  const posts = [];
  const found = await knowledgeSearch(db, "anchoralarm", { caller, embed: async () => oneHot(40), post: async (url, body) => { posts.push(body.ids); } });
  assert.doesNotMatch(found.text, /muted until/);
  assert.equal(found.text.match(/sounds after 30 s/g).length, 1);
  assert.deepEqual(posts, [[both]]); // a hit, though listed under its entity: found for the question
});

test("a lookup finds a file by its exact name among many sharing its first word; a file's extension is no word", async () => {
  const unit = (key, p, activation) => ({ key, repo: "billing-service", kind: "unit", path: p, name: p, commits: 10, lastChangedAt: "2026-10-20", activation });
  await replaceAtlasGraph({
    files: { "billing-service": [
      ["Tsrd/TsrdErrorCodes.cs", "code:billing-service/Tsrd"], ...Array.from({ length: 30 }, (_, i) => [`Tsrd/TsrdClient${i}.cs`, "code:billing-service/Tsrd"]),
      ["Protocoling/cs/Mapper.cs", "code:billing-service/Protocoling/cs"],
    ] },
    nodes: [unit("code:billing-service/Tsrd", "Tsrd", 10), unit("code:billing-service/Protocoling/cs", "Protocoling/cs", 500)],
    edges: [], changed: [], members: [], clusters: [], events: [], at: new Date().toISOString(),
  });
  const units = atlasUnits(db), files = filesByUnit(db);
  // "tsrderrorcodes" begins with "tsrd", named all 31 files, and was dropped as common.
  assert.deepEqual(namedFiles(files.get("code:billing-service/Tsrd"), "TsrdErrorCodes", files, "billing-service"), ["Tsrd/TsrdErrorCodes.cs"]);
  // ".cs" made every unit with a "cs" in its path a hit.
  assert.deepEqual(searchAtlas(units, "TsrdErrorCodes.cs", "billing-service", 4, files).map((u) => u.key), ["code:billing-service/Tsrd"]);
});

test("code the mainline no longer has is marked as removed and changes with nothing now", async () => {
  const unit = (key, p) => ({ key, repo: "Harbor", kind: "unit", path: p, name: p, commits: 10, lastChangedAt: "2026-10-20", activation: 10 });
  const edge = (a, b, together) => ({ a, b, together, coact: 0, support: together, anatomy: 0, weight: 1 });
  await replaceAtlasGraph({
    files: { Harbor: [["api/Trips.cs", "code:Harbor/api"], ["web/trips.ts", "code:Harbor/web"]] },
    nodes: [unit("code:Harbor/api", "api"), unit("code:Harbor/old", "old"), unit("code:Harbor/web", "web")],
    edges: [edge("code:Harbor/api", "code:Harbor/old", 3), edge("code:Harbor/api", "code:Harbor/web", 2)],
    changed: [], members: [], clusters: [], events: [], at: new Date().toISOString(),
  });
  assert.deepEqual(changesWith(db, ["code:Harbor/api"]).map((x) => x.key), ["code:Harbor/web"]);
  const units = atlasUnits(db);
  assert.deepEqual([units.get("code:Harbor/old").gone, units.get("code:Harbor/api").gone], [true, false]);
  assert.match(unitText(db, units.get("code:Harbor/old"), units), /removed: the mainline has no file of it any more/);
  assert.doesNotMatch(unitText(db, units.get("code:Harbor/api"), units), /removed/);
});

test("a listed fact says when it was noted and what is known of it since", async () => {
  assert.equal(factLabel({ source: "session", createdAt: "2026-06-25T10:00:00Z" }), "[noted 2026-06-25]");
  assert.equal(factLabel({ source: "factcheck", createdAt: "2026-10-20T10:00:00Z", confirmedAt: "2026-10-20T10:00:00Z" }), "[noted 2026-10-20 · confirmed]");
  // A synced note is rewritten in place: its first sync's date would date a fresh text (a June status note
  // marked needs-update topped a search as if it were today's).
  assert.equal(factLabel({ source: "claude-code", createdAt: "2026-06-25T10:00:00Z", evaluationStatus: "needs-update" }), "[note · evaluator: needs an update]");
  assert.equal(factLabel({ source: "claude-code", createdAt: "2026-06-25T10:00:00Z", evaluationStatus: "current" }), "[note]");
  // Alex said True, so the evaluator's flag was rejected: no doubt beside his confirmation.
  assert.equal(factLabel({ source: "claude-code", createdAt: "2026-06-25T10:00:00Z", confirmedAt: "2026-10-20T10:00:00Z", evaluationStatus: "outdated", reviewState: "rejected" }), "[note · confirmed]");
  const caller = { top: "C:/Git/Private/Harbor", repo: "Harbor", near: ["harbor"] };
  addFact("The tide table refreshes every six hours.", oneHot(60), ["repo:Harbor", "topic:tidetable"]);
  const found = await knowledgeSearch(db, "tidetable", { caller, embed: async () => null, post: async () => {} });
  assert.match(found.text, /^- \[noted \d{4}-\d{2}-\d{2}\] The tide table refreshes every six hours\.$/m);
});

test("an acronym the facts hardly write is searched with their spellings of it; one they write means what it means there", async () => {
  // "SFT whitelist" found nothing on the session-from-token whitelist — the facts never wrote SFT.
  const caller = { top: "C:/Git/Private/Harbor", repo: "Harbor", near: ["harbor", "kepler"] };
  addFact("The quiet-zone-watch mutes the alarm in the marina.", oneHot(50), ["repo:Harbor"]);
  addFact("A quiet-zone-watch ends at sunrise.", oneHot(50), ["repo:Harbor"]);
  addFact("QuietZoneWatch lives in web/src/lib.", oneHot(50), ["repo:Harbor"]); // once: no spelling of it yet
  for (let i = 0; i < 3; i++) addFact(`The BLT export runs nightly (${i}); the boat-log-tracker feeds it.`, oneHot(51), ["repo:Harbor"]);
  const texts = () => db.prepare("SELECT content FROM memories WHERE archived_at IS NULL").all().map((r) => r.content);
  assert.equal(spelledOut(texts(), "QZW in the marina"), "QZW (quiet-zone-watch) in the marina");
  assert.equal(spelledOut(texts(), "BLT export"), "BLT export");
  // One a fact writes takes only a spelling that fact has: "ODF", in two facts, became OpsDrilldownFunction.
  addFact("The ODF state flips on a heartbeat.", oneHot(52), ["repo:Harbor"]);
  for (let i = 0; i < 2; i++) addFact(`The OverDueFlag (${i}) marks late invoices.`, oneHot(52), ["repo:Harbor"]);
  assert.equal(spelledOut(texts(), "ODF state"), "ODF state");
  // A fact holding the acronym only inside a word, and no acronym of its own: it threw (null.includes) — every
  // search for ACME, QPAY, XRD … failed from 2026-10-30, unlogged.
  assert.equal(spelledOut(["The QPAYClient retries twice.", "billing-service calls the QPAY gateway"], "QPAY timeout"), "QPAY timeout");
  const asked = [];
  await knowledgeSearch(db, "QZW sunrise", { caller, embed: async (q) => { asked.push(q); return oneHot(50); }, post: async () => {} });
  assert.deepEqual(asked, ["QZW (quiet-zone-watch) sunrise"]);
});

test("a lookup counts each word once, and finds a file a longer identifier begins with", async () => {
  const unit = (key, p, activation) => ({ key, repo: "ops", kind: "unit", path: p, name: p, commits: 10, lastChangedAt: "2026-10-20", activation });
  await replaceAtlasGraph({
    files: { ops: [["modules/RestModule.groovy", "code:ops/modules"], ["fixtures/post_up/post_up.json", "code:ops/fixtures/post_up"],
      ["Monitoring/ApiPeriodicTestsFunction.cs", "code:ops/Monitoring"]] },
    nodes: [unit("code:ops/modules", "modules", 10), unit("code:ops/fixtures/post_up", "fixtures/post_up", 10), unit("code:ops/Monitoring", "Monitoring", 10)],
    edges: [], changed: [], members: [], clusters: [], events: [], at: new Date().toISOString(),
  });
  const units = atlasUnits(db), files = filesByUnit(db);
  // "post" twice counted twice — a fixture "…_post_up" won over RestModule.groovy.
  const fixture = scoreAtlas(units, "RestModule GET_CustomHeader POST_CustomHeader POST_BodyFile", null, files).find((x) => x.u.key === "code:ops/fixtures/post_up");
  assert.equal(Math.floor(fixture.score), 5);
  // A function's name with what follows it: nothing was found.
  assert.deepEqual(searchAtlas(units, "ApiPeriodicTestsFunctionVehicleStage", "ops", 4, files).map((u) => u.key), ["code:ops/Monitoring"]);
});

test("what a query names literally is found by its letters, and what no fact names is said first", async () => {
  const caller = { top: "C:/Git/Work/ACME", repo: "ACME", near: ["infra"] };
  const near = Array.from({ length: 512 }, (_, k) => (k === 70 ? 1 : 0));
  // "PR #367" brought #366, #363 and #357 at 0.70-0.60; the fact on #367 stayed out.
  const right = addFact("infra PR #367 removed the old App Config sync job.", oneHot(71), ["repo:infra"]);
  addFact("infra PR #366 renamed the dispatcher job.", near, ["repo:infra"]);
  addFact("PR #3670 is someone else's.", oneHot(72), ["repo:infra"]);
  const posts = [];
  const r = await knowledgeSearch(db, "what did PR #367 change", { caller, embed: async () => near, post: async (url, body) => { posts.push(body.ids); } });
  assert.match(r.text, /^## Facts that name #367\n- \[noted [^\]]+\] infra PR #367 removed/);
  assert.doesNotMatch(r.text, /#3670/);
  assert.ok(posts[0].includes(right)); // found for the question: recalled
  // FIND-07 in no fact: said, not hidden behind the nearest facts (one session asked five times).
  const none = await knowledgeSearch(db, "FIND-07 numbering", { caller, embed: async () => near, post: async () => {} });
  assert.match(none.text, /^No fact names FIND-07 — the facts below are only near the question in meaning\.\n\n## Semantic matches/);
});

test("a word in capitals the facts write rarely is found by its letters; one they write everywhere names nothing", async () => {
  // five facts said ZORBEX; "Where is the ZORBEX protocol created?" brought none of them.
  const caller = { top: "C:/Git/Work/ACME", repo: "ACME", near: ["billing-service"] };
  addFact("The ZORBEX protocol is created on case close by ZorbexProtocolingEventHandler.", oneHot(80), ["repo:billing-service"]);
  for (let i = 0; i < 11; i++) addFact(`MARINA note ${i}: the harbour office opens at nine.`, oneHot(81), ["repo:billing-service"]);
  const r = await knowledgeSearch(db, "Where is the ZORBEX protocol created?", { caller, embed: async () => oneHot(90), post: async () => {} });
  assert.match(r.text, /## Facts that name ZORBEX\n- \[noted [^\]]+\] The ZORBEX protocol is created/);
  const common = await knowledgeSearch(db, "MARINA opening hours", { caller, embed: async () => oneHot(90), post: async () => {} });
  assert.doesNotMatch(common.text, /Facts that name MARINA/);
});

test("an entity among other words lists its facts nearest the question; a repo's entity is listed by no search", async () => {
  const caller = { top: "C:/Git/Work/ACME", repo: "ACME", near: ["ai-service"] };
  const mix = (c) => Array.from({ length: 512 }, (_, k) => (k === 80 ? c : k === 81 ? Math.sqrt(1 - c * c) : 0));
  const on = addFact("ORION defect analysis gets a roadmap with three stages.", mix(0.9), ["service:ORION", "repo:ai-service"]);
  addFact("ORION App Config edits go through the dispatcher.", mix(0.2), ["service:ORION", "repo:ai-service"]);
  addFact("ORION hotfixes are back-merged by a PR.", mix(0.3), ["service:ORION", "repo:ai-service"]);
  // six ORION facts on App Config and hotfixes for a question on the defect-analysis roadmap.
  const r = await knowledgeSearch(db, "ORION defect analysis roadmap ai-service", { caller, embed: async () => mix(1), post: async () => {} });
  const section = r.text.split("\n\n").find((p) => p.startsWith("## service:ORION"));
  assert.match(section, /roadmap/);
  assert.doesNotMatch(section, /App Config|hotfixes/);
  assert.doesNotMatch(r.text, /## repo:ai-service/);
  // Asked for the entity alone: its newest facts, as before.
  const alone = await knowledgeSearch(db, "ORION", { caller, embed: async () => mix(1), post: async () => {} });
  assert.match(alone.text, /## service:ORION[^\n]*\n[^\n]*hotfixes/);
  assert.ok(on);
});

test("the semantic hits stay near the best one, and a search without a query vector says so", async (t) => {
  const caller = { top: "C:/Git/Work/ACME", repo: "ACME", near: ["billing-service"] };
  const mix = (c) => Array.from({ length: 512 }, (_, k) => (k === 90 ? c : k === 91 ? Math.sqrt(1 - c * c) : 0));
  addFact("The heartbeat stop flag is set by the case service.", mix(0.95), ["repo:billing-service"]);
  addFact("A heartbeat is sent every 30 s.", mix(0.88), ["repo:billing-service"]);
  addFact("The proxy VM restarts nightly.", mix(0.6), ["repo:billing-service"]);
  const r = await knowledgeSearch(db, "heartbeat stop flag", { caller, embed: async () => mix(1), post: async () => {} });
  assert.match(r.text, /stop flag[\s\S]*every 30 s/);
  assert.doesNotMatch(r.text, /proxy VM/); // 0.35 under the best: no answer to this question
  // a Voyage outage read as "No knowledge-net facts", and the session took the net for empty.
  t.mock.method(console, "error", () => {});
  const blind = await knowledgeSearch(db, "heartbeat stop flag", { caller, embed: async () => { throw new Error("timeout of 15000ms exceeded"); }, post: async () => {} });
  assert.match(blind.text, /^Semantic search unavailable \(timeout of 15000ms exceeded\)/);
  assert.notEqual(blind.empty, true);
});

test("the atlas ranks the code that is there and was changed last: a run of capitals is a word of its own", () => {
  // "XRD gate client" brought four legacy Service Fabric units (their long history won the tie) and not
  // NAV-LINK's XRD client, whose XRDGateSettings.cs was the one word "xrdgate"; NAV-LINK's deleted units came first.
  const unit = (key, name, lastChangedAt, activation, gone = false) => [key, { key, name, summary: null, aliases: [], facts: [], gone,
    node: { key, repo: "billing-service", path: key.slice("code:billing-service/".length), name, activation, lastChangedAt } }];
  const units = new Map([
    unit("code:billing-service/Acme.Billing/src/Core.Infrastructure/XRD/Client", "Client", "2026-10-20", 3.5),
    unit("code:billing-service/Services/xrdclient-default-service/Client", "Client", "2025-06-01", 10.4),
    unit("code:billing-service/Acme.Billing/src/Old/NavLinkBus", "NAV-LINK bus", "2026-01-10", 9, true),
    unit("code:billing-service/Acme.Billing/src/Host/NavLinkHost", "NAV-LINK host", "2026-10-28", 1),
  ]);
  const files = new Map([
    ["code:billing-service/Acme.Billing/src/Core.Infrastructure/XRD/Client", ["XRDClient.cs", "XRDGateSettings.cs"].map((p) => ({ repo: "billing-service", path: p, words: fileWords(p) }))],
    ["code:billing-service/Services/xrdclient-default-service/Client", ["XRDClient.cs"].map((p) => ({ repo: "billing-service", path: p, words: fileWords(p) }))],
  ]);
  assert.deepEqual([...fileWords("XRDGateSettings.cs")], ["xrd", "gate", "settings", "xrdgatesettings"]);
  assert.equal(scoreAtlas(units, "XRD gate client", "billing-service", files)[0].u.key, "code:billing-service/Acme.Billing/src/Core.Infrastructure/XRD/Client");
  assert.equal(scoreAtlas(units, "NAV-LINK", "billing-service", files)[0].u.key, "code:billing-service/Acme.Billing/src/Host/NavLinkHost");
});

test("a ticket no fact names is found in the commits and the atlas; a who-question in the people who change the code", async () => {
  // knowledge_entity said "No entity matches" for PROJ-71119, the Testmodule migration of 143 units; "who
  // works on the frontend" brought a backend colleague's facts.
  insertGitEventsTx([
    { ts: "2026-10-14T09:00:00Z", repo: "Harbor", hash: "t1", author: "Omar Haddad", subject: "PROJ-71119 move Testmodule to NAV-LINK" },
    { ts: "2026-10-14T09:00:00Z", repo: "Harbor-worker", hash: "t1", author: "Omar Haddad", subject: "PROJ-71119 move Testmodule to NAV-LINK" },
    { ts: "2026-10-15T09:00:00Z", repo: "Harbor", hash: "t2", author: "Omar Haddad", subject: "PROJ-71119: tests" },
    { ts: "2026-10-16T09:00:00Z", repo: "Harbor", hash: "t3", author: "Someone Else", subject: "PROJ-711190 unrelated" },
  ]);
  // Its own atlas: the tests before left theirs.
  const row = (entity, node, weight, commits, lastAt) => ({ entity, node, weight, commits, lastAt });
  await replaceAtlasGraph({
    files: { Harbor: [["api/Functions/AnchorWatchApi.cs", "code:Harbor/api/Functions"], ["web/src/lib/anchorWatch.ts", "code:Harbor/web/src/lib"], ["web/src/lib/weather.ts", "code:Harbor/web/src/lib"]] },
    nodes: [node("code:Harbor/api/Functions", "Harbor", "api/Functions", 900), node("code:Harbor/web/src/lib", "Harbor", "web/src/lib", 800)],
    edges: [], members: [], clusters: [], events: [], at: new Date().toISOString(),
    changed: [row("ticket:PROJ-71119", "code:Harbor/api/Functions", 2, 2, "2026-10-15"), row("person:Marina Webdev", "code:Harbor/web/src/lib", 9, 40, "2026-10-30"),
      row("person:Bert Backend", "code:Harbor/api/Functions", 7, 30, "2026-10-29")],
  });
  const t = ticketInCode(db, "PROJ-71119");
  assert.match(t, /commits naming it by: Omar Haddad \(2, last 2026-10-15\)/);
  assert.match(t, /code it changed: Harbor\/api\/Functions \(2 commits/);
  assert.doesNotMatch(t, /Someone Else/, "PROJ-711190 is another ticket");
  assert.equal(ticketInCode(db, "PROJ-1"), null);
  const caller = { top: "C:/Git/Private/Harbor", repo: "Harbor", near: ["harbor"] };
  assert.match(whoChanges(db, "who works on the weather", caller), /Marina Webdev: 40 commits/);
  const r = await knowledgeSearch(db, "who did PROJ-71119", { caller, embed: async () => null, post: async () => {} });
  assert.match(r.text, /## PROJ-71119 in the code \(the atlas, the commits\)\ncommits naming it by: Omar Haddad/);
});

test("a day the question names finds its facts, the nearest first; a lookup shows two of one family at most", async () => {
  // "why did the EMEA login fail on 2026-08-26" — the incident note, one long vector, stayed out; of the
  // facts naming the day the newest came first. And four legacy XRD units of one service kept NAV-LINK's out of four.
  const caller = { top: "C:/Git/Work/ACME", repo: "ACME", near: ["billing-service"] };
  const incident = addFact("# Login incident 2026-03-14: the SFT whitelist lacked the region.", oneHot(100), ["repo:billing-service"]);
  for (let i = 0; i < 6; i++) addFact(`Chat forensics note ${i} from 2026-03-14.`, oneHot(101), ["repo:billing-service"]);
  const r = await knowledgeSearch(db, "why did the login fail on 2026-03-14", { caller, embed: async () => oneHot(100), post: async () => {} });
  assert.match(r.text, /## Facts that name 2026-03-14\n- \[noted [^\]]+\] # Login incident 2026-03-14/);
  assert.ok(incident);
  const unit = (key, name) => [key, { key, name, summary: null, aliases: [], facts: [], gone: false,
    node: { key, repo: "billing-service", path: key.slice("code:billing-service/".length), name, activation: 1, lastChangedAt: "2026-09-23" } }];
  const units = new Map([
    ...["Logic", "Logic/Models", "Logic/Repository", "Test/Mocks"].map((p) => unit(`code:billing-service/Services/xrdclient/${p}`, "XRD Client")),
    unit("code:billing-service/Acme.Billing/src/Core/XRD/Client", "XRD Client"),
  ]);
  const top = lookupUnits(units, "XRD client", null, new Map(), 4).map((u) => u.key);
  assert.equal(top.filter((k) => k.includes("/Services/xrdclient/")).length, 2);
  assert.ok(top.includes("code:billing-service/Acme.Billing/src/Core/XRD/Client"));
});

test("a hologram reads for a session as what it is, its groups and parts by id, its links and its changes", () => {
  const text = hologramText({
    id: "h1", title: "Water", subject: "Water", status: "done", model: "claude-sonnet-5",
    lines: [
      { t: "obj", lens: "object", title: "Water", summary: "Two hydrogen atoms on an oxygen.", size: [1, 1, 1] },
      { t: "grp", id: "mol", name: "Molecule" },
      { t: "part", id: "h", name: "Hydrogen atom", in: "mol", shape: "sphere", r: 0.3 },
      { t: "part", id: "o", name: "Oxygen atom", shape: "sphere", r: 0.4 },
      { t: "link", from: "h", to: "o", style: "solid", label: "bond" },
      { t: "info", id: "o", text: "The heavier one." },
    ],
    changes: [
      { text: "verbinde die beiden", status: "done", added: [{ t: "link" }], refused: [] },
      { text: "noch eins", status: "writing", added: [], refused: [] },
    ],
  });
  assert.equal(text, [
    "Water (id h1): done, object, drawn by claude-sonnet-5",
    "Two hydrogen atoms on an oxygen.",
    "Groups:", "- mol: Molecule",
    "Parts:", "- h: Hydrogen atom (in mol)", "- o: Oxygen atom",
    "Links:", "- h → o: bond (solid)",
    "Changes:", '- "verbinde die beiden": 1 line added', '- "noch eins": writing',
  ].join("\n"));
});

test("a session reads a hologram as it stands: what a del took away is not listed", () => {
  const text = hologramText({
    id: "h2", title: "T", subject: "T", status: "done",
    lines: [
      { t: "obj", title: "T", size: [1, 1, 1] },
      { t: "part", id: "a", name: "A", shape: "sphere", r: 1 },
      { t: "part", id: "b", name: "B", shape: "sphere", r: 1 },
      { t: "link", from: "a", to: "b" },
      { t: "del", id: "b" },
    ],
    changes: [{ text: "remove B", status: "done", added: [], removed: ["b"], refused: [] }],
  });
  assert.equal(text, ["T (id h2): done", "Parts:", "- a: A", "Changes:", '- "remove B": 0 lines added, 1 removed'].join("\n"));
});

// knowledge_search ranked by cosine alone (chat's recall weighs recency, this search nothing): five
// restatements of an August fact stood above what had changed since. A near tie goes to the newer or confirmed fact;
// a clear lead in meaning still wins.
test("knowledge_search: a near tie goes to the newer or confirmed fact, a note counts as fresh, meaning still decides", () => {
  const now = Date.parse("2026-11-25T12:00:00Z");
  const q = [1, 0];
  const v = (s) => new Float32Array([s, Math.sqrt(1 - s * s)]);
  const f = (id, sim, createdAt, more = {}) => ({ id, content: `fact ${id}`, createdAt, source: "session", confirmedAt: null, entities: [], embedding: Buffer.from(v(sim).buffer), ...more });
  const ids = (facts) => semanticHits(facts, q, { now }).map((h) => h.id);
  assert.deepEqual(ids([f(1, 0.80, "2026-08-25T00:00:00Z"), f(2, 0.79, "2026-11-20T00:00:00Z")]), [2, 1], "newer wins the near tie");
  assert.deepEqual(ids([f(1, 0.80, "2026-08-25T00:00:00Z", { confirmedAt: "2026-11-24T00:00:00Z" }), f(2, 0.79, "2026-11-01T00:00:00Z")]), [1, 2], "a confirmation dates it anew");
  assert.deepEqual(ids([f(1, 0.80, "2026-06-01T00:00:00Z", { source: "claude-code" }), f(2, 0.79, "2026-11-24T00:00:00Z")]), [1, 2], "a note is fresh");
  assert.deepEqual(ids([f(1, 0.85, "2026-06-01T00:00:00Z"), f(2, 0.80, "2026-11-25T00:00:00Z")]), [1, 2], "a clear lead in meaning");
  assert.equal(freshness({ source: "session", createdAt: "2026-10-26T12:00:00Z" }, now), 0.5);
});
