// Write-time resolution (assistant/factResolution.js): a fact's neighbours in the net, the model's word on them (a fake
// here), and what it does — what says the same is folded into the one that says all of it, what a newer fact makes
// false is history, Alex's notes and confirmed facts are only doubted; nothing is deleted, every fact once.
// In-memory database, no Claude.
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import axios from "axios";
import db, { insertMemory, readAllMemories, readPrimerFacts, readMemoriesByEntity, unarchiveMemory, insertFactCheck, updateFactCheck, setMeta, getMeta, readUnresolvedFacts } from "../../core/db.js";
import { getConfig } from "../../core/config.js";
import { addMemory, searchMemories, invalidateMemoryCache } from "../../assistant/memoryStore.js";
import {
  candidatesFor, parseResolution, looseJson, resolveFact, queueResolution, setResolutionCallForTests, questionFor, budgetLeft, system, MAX_CANDIDATES,
  resolutionTick, backfillOrder, BACKFILL_CALLS_PER_RUN,
} from "../../assistant/factResolution.js";
import { knowledgeSearch } from "../../mcp/knowledgeTools.mjs";

// A fact at similarity s to e0 (its other part on e1); cosines between two such: s1·s2 + √(1−s1²)·√(1−s2²).
const DIM = 512;
const at = (s, j = 1) => Array.from({ length: DIM }, (_, i) => (i === 0 ? s : i === j ? Math.sqrt(1 - s * s) : 0));
const e = (i) => Array.from({ length: DIM }, (_, k) => (k === i ? 1 : 0));
const post = axios.post;
axios.post = async (_url, body) => ({ data: { data: body.input.map(() => ({ embedding: e(0) })) } });
after(() => { axios.post = post; setResolutionCallForTests(null); });

const fact = (content, { vec = e(0), source = "session", entities = [], at: createdAt, ...cols } = {}) => {
  const id = Number(insertMemory({ content, embedding: vec, source, entities }).lastInsertRowid);
  const set = { ...(createdAt && { created_at: createdAt }), ...cols };
  if (Object.keys(set).length) db.prepare(`UPDATE memories SET ${Object.keys(set).map((k) => `${k} = @${k}`).join(", ")} WHERE id = @id`).run({ ...set, id });
  return id;
};
const row = (id) => db.prepare(`SELECT archived_at AS archivedAt, merged_into AS mergedInto, superseded_by AS supersededBy, invalid_at AS invalidAt,
  resolved_at AS resolvedAt, review_state AS reviewState, evaluation_status AS evaluationStatus, stale_reason AS staleReason, entities FROM memories WHERE id = ?`).get(id);
// The model: answers as told, and keeps what it was asked.
const model = (answer) => {
  const asked = [];
  const call = async (o) => { asked.push(o); return { json: typeof answer === "function" ? answer(o) : answer, text: "", tokensIn: 1500, tokensOut: 40 }; };
  call.asked = asked;
  return call;
};
const resolve = (id, call) => resolveFact(id, { facts: readAllMemories(), call });

beforeEach(() => {
  db.exec("DELETE FROM memories; DELETE FROM fact_checks; DELETE FROM kv_meta WHERE key LIKE 'factResolution:%'");
  invalidateMemoryCache();
});

test("a fact's candidates: the nearest live facts, a shared tag bringing nearer ones — not a repo's —, at most eight", () => {
  const f = { id: 0, embedding: at(1), entities: '["service:APIM","repo:infra"]' };
  const facts = [
    { id: 1, embedding: at(0.9), entities: "[]" },
    { id: 2, embedding: at(0.6), entities: "[]" },                         // too far, no tag in common
    { id: 3, embedding: at(0.55), entities: '["service:APIM"]' },          // a tag in common: near enough
    { id: 4, embedding: at(0.55), entities: '["repo:infra"]' },   // a repo's tag: every fact of the repo has it
    { id: 5, embedding: at(0.4), entities: '["service:APIM"]' },           // a tag in common, too far still
    { id: 6, embedding: at(0.95), entities: "[]", validUntil: "2020-01-01T00:00:00.000Z" }, // expired
  ];
  assert.deepEqual(candidatesFor(f, facts).map((c) => c.m.id), [1, 3]);
  const many = Array.from({ length: 12 }, (_, i) => ({ id: 10 + i, embedding: at(0.7 + i * 0.02), entities: "[]" }));
  assert.equal(candidatesFor(f, many).length, MAX_CANDIDATES);
  assert.equal(candidatesFor(f, many)[0].m.id, 21);
});

test("the answer is checked: only the candidates' numbers, each once, a candidate in both lists a contradiction", () => {
  const r = parseResolution({ same: [{ n: 1, only_fact: "the pin to 1.3.2", only_other: "" }, { n: 2, only_fact: "", only_other: "None" }, { n: 2, only_fact: "x" }, { n: 9 }, { n: 3, only_other: "y" }, { n: 4, only_fact: "a reason", only_other: "a commit date" }], contradicts: [{ n: 3, why: "moved" }, { n: 0 }] }, 4);
  // Each saying something the other does not: not merged, one detail would be lost.
  assert.deepEqual([...r.same], [[1, "fact"], [2, "either"]]);
  assert.deepEqual([...r.contradicts], [[3, "moved"]]);
  assert.deepEqual(parseResolution(null, 3), { same: new Map(), contradicts: new Map() });
  // A Windows path quoted from a fact is no valid JSON escape: read all the same.
  const answer = String.raw`{"same":[{"n":1,"only_other":"lives in C:\Git\Work\mcp-tools, \"there\""}],"contradicts":[]}`;
  assert.throws(() => JSON.parse(answer));
  assert.deepEqual(looseJson("```json\n" + answer + "\n```"), { same: [{ n: 1, only_other: String.raw`lives in C:\Git\Work\mcp-tools, "there"` }], contradicts: [] });
  assert.equal(looseJson("no object"), null);
});

test("the prompt asks what holds beside what, in the repo's terms; a note shows its name and description", () => {
  assert.match(system(), /cannot both hold as things stand today/);
  assert.match(system(), /When unsure, it is neither/);
  const q = questionFor({ source: "session", content: "Three MCP servers moved into Kepler's mcp/hub." }, "2026-11-19T14:35:00Z",
    [{ m: { source: "claude-code", name: "reference-mcp-servers", description: "Local MCP servers in mcp-tools", content: "x".repeat(2000) }, date: "2026-08-12T07:31:09Z" }]);
  assert.match(q, /^The fact \(noted 2026-11-19, a Claude Code session\) Three MCP servers/);
  assert.match(q, /1\. \(noted 2026-08-12, Alex Morgan's own note "reference-mcp-servers"\) Local MCP servers in mcp-tools — x+…/);
  assert.ok(q.length < 1200);
});

test("restatements fold into the one that says all of it, their tags joined; what was folded into the fact follows it", async () => {
  const a = fact("Stage Deployment V4 decoupled API Management into a standalone step.", { vec: at(0.8), entities: ["repo:infra"], at: "2026-08-25T14:03:57.000Z" });
  const b = fact("Stage Deployment V4: standalone 'Api Mgmt' step; deploy configs sync before ORION deploys.", { vec: at(0.75, 2), entities: ["service:APIM"], at: "2026-08-25T14:52:20.000Z" });
  const n = fact("Stage Deployment V4 introduced a standalone APIM deploy step.", { vec: e(0), entities: ["pipeline:Stage Deployment V4"], at: "2026-08-25T15:00:00.000Z" });
  const call = model({ same: [{ n: 1, only_fact: "", only_other: "" }, { n: 2, only_fact: "", only_other: "deploy configs sync before ORION deploys" }], contradicts: [] });
  const out = await resolve(n, call);
  assert.equal(call.asked.length, 1);
  assert.equal(call.asked[0].caller, "fact-resolution");
  assert.equal(call.asked[0].disableThinking, true);
  assert.deepEqual(out.merged.sort(), [a, n].sort());
  assert.equal(out.into, b);
  assert.deepEqual([row(a).mergedInto, row(n).mergedInto, row(b).archivedAt], [b, b, null], "one hop to the survivor");
  assert.ok(row(a).archivedAt && row(n).archivedAt);
  assert.deepEqual(JSON.parse(row(b).entities).sort(), ["pipeline:Stage Deployment V4", "repo:infra", "service:APIM"]);
  assert.ok(row(n).resolvedAt);
});

test("a newer fact makes the older history; a note or a confirmed fact is only doubted, unless Alex's answer holds it", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "resolution-"));
  const file = path.join(dir, "reference_mcp_servers.md");
  fs.writeFileSync(file, "x");
  fs.utimesSync(file, new Date("2026-08-12T07:31:09Z"), new Date("2026-08-12T07:31:09Z"));
  const note = fact("Three local stdio MCP servers live in C:\\Git\\Work\\ACME\\mcp-tools.", { source: "claude-code", vec: at(0.77), source_path: file, name: "reference-mcp-servers", review_state: "none" });
  const old = fact("The mcp-tools servers run from C:\\Git\\Work\\ACME\\mcp-tools.", { vec: at(0.8, 2), at: "2026-08-07T14:53:12.000Z" });
  const sure = fact("The mcp-tools servers are started by Claude Code itself.", { vec: at(0.7, 3), at: "2026-08-07T15:00:00.000Z", confirmed_at: "2026-09-01T00:00:00.000Z" });
  const pinned = fact("mcp-tools is pinned.", { vec: at(0.9, 4), at: "2026-08-01T00:00:00.000Z", protected_flag: 1 });
  const moved = fact("Three MCP servers were consolidated from mcp-tools into Kepler as mcp/hub on 2026-11-19.", { vec: e(0), at: "2026-11-19T14:35:01.000Z" });
  const call = model((o) => {
    const ns = [...o.question.matchAll(/^(\d+)\. /gm)].map((m) => Number(m[1]));
    return { same: [], contradicts: ns.map((n) => ({ n, why: "the servers moved into mcp/hub" })) };
  });
  const out = await resolve(moved, call);
  assert.deepEqual(out.superseded, [old]);
  assert.deepEqual([row(old).supersededBy, row(old).invalidAt, !!row(old).archivedAt], [moved, "2026-11-19T14:35:01.000Z", true]);
  assert.match(row(old).staleReason, /Superseded by #\d+ \(fact resolution\): the servers moved/);
  assert.deepEqual(out.flagged.sort(), [note, sure].sort());
  assert.deepEqual([row(note).archivedAt, row(note).reviewState, row(note).evaluationStatus], [null, "pending", "needs-update"]);
  assert.match(row(note).staleReason, /A newer fact \(#\d+, 2026-11-19\) says otherwise: Three MCP servers were consolidated/);
  assert.equal(row(pinned).archivedAt, null, "pinned: untouched");
  assert.equal(row(pinned).reviewState, "none");

  // His answer on a note holds: no doubt over it.
  db.exec("DELETE FROM memories");
  const held = fact("A note he answered.", { source: "claude-code", vec: at(0.8), review_state: "none" });
  const check = insertFactCheck({ fact: held, origin: "review", source: "claude-code", state: "done" });
  updateFactCheck(check, { answer: "true", answeredAt: new Date().toISOString() });
  const newer = fact("A newer fact against it.", { vec: e(0) });
  assert.deepEqual((await resolve(newer, model({ same: [], contradicts: [{ n: 1, why: "w" }] }))).flagged, []);
  assert.equal(row(held).reviewState, "none");
});

test("in the backfill the fact may be the older one: it becomes history; a note is never folded away", async () => {
  const older = fact("The proxy listens on 8080.", { vec: e(0), at: "2026-08-01T00:00:00.000Z" });
  const newer = fact("Since 1.25 the proxy listens on 80.", { vec: at(0.85), at: "2026-10-01T00:00:00.000Z" });
  const out = await resolveFact(older, { facts: readAllMemories(), call: model({ same: [], contradicts: [{ n: 1, why: "port changed" }] }), kind: "backfill" });
  assert.deepEqual([out.superseded, row(older).supersededBy, row(newer).archivedAt], [[older], newer, null]);

  db.exec("DELETE FROM memories");
  const note = fact("Alex's note: the proxy listens on 80.", { source: "claude-code", vec: at(0.9) });
  const same = fact("The proxy listens on port 80.", { vec: e(0) });
  // The model would keep the session fact; the note says less — both stay. Either: the note is kept.
  await resolve(same, model({ same: [{ n: 1, only_fact: "deploy configs sync first", only_other: "" }], contradicts: [] }));
  assert.deepEqual([row(note).archivedAt, row(same).archivedAt], [null, null]);
  db.prepare("DELETE FROM memories WHERE id = ?").run(same);
  const again = fact("The proxy listens on 80, as noted.", { vec: e(0) });
  await resolve(again, model({ same: [{ n: 1, only_fact: "", only_other: "" }], contradicts: [] }));
  assert.deepEqual([row(note).archivedAt, row(again).mergedInto], [null, note]);
});

test("each fact once; no candidates, no call; no answer to carry out: resolved, with the error", async () => {
  const lone = fact("A fact nothing is near.", { vec: e(5) });
  const call = model({ same: [], contradicts: [] });
  assert.equal((await resolve(lone, call)).called, false);
  assert.equal(call.asked.length, 0);
  assert.ok(row(lone).resolvedAt);
  const a = fact("A.", { vec: e(0) }), b = fact("B.", { vec: at(0.9) });
  await resolve(b, call);
  await resolve(b, call);
  assert.equal(call.asked.length, 1, "resolved once");
  const c = fact("C.", { vec: at(0.95) });
  await assert.rejects(resolve(c, async () => ({ json: null, text: "I think…" })), /no JSON/);
  assert.ok(row(c).resolvedAt);
  assert.equal(row(a).archivedAt, null);
});

test("a merged or superseded fact is gone from recall, the entity's facts, the session notes and knowledge_search; unarchived, it is back", async () => {
  const gone = fact("The APIM step runs inside the backend deploy.", { vec: at(0.8), entities: ["service:APIM"], at: "2026-08-01T00:00:00.000Z" });
  const folded = fact("APIM is its own step now.", { vec: at(0.9, 2), entities: ["service:APIM"], at: "2026-08-02T00:00:00.000Z" });
  const kept = fact("APIM has a standalone deploy step since Stage Deployment V4.", { vec: e(0), entities: ["service:APIM"], at: "2026-08-25T00:00:00.000Z" });
  await resolve(kept, model({ same: [{ n: 1, only_fact: "deploy configs sync first", only_other: "" }], contradicts: [{ n: 2, why: "split out" }] }));
  assert.deepEqual([row(folded).mergedInto, row(gone).supersededBy], [kept, kept]);
  invalidateMemoryCache();
  assert.deepEqual((await searchMemories("APIM deploy step", 10, 0, { countRecall: false })).map((h) => h.id), [kept]);
  assert.deepEqual(readMemoriesByEntity("service:APIM").map((f) => f.id), [kept]);
  assert.deepEqual(readPrimerFacts().map((f) => f.id), [kept]);
  const { text } = await knowledgeSearch(db, "APIM deploy step", { embed: async () => e(0), post: async () => ({}) });
  assert.doesNotMatch(text, /inside the backend deploy|its own step now/);
  assert.equal(unarchiveMemory(gone), 1);
  assert.deepEqual([row(gone).archivedAt, row(gone).supersededBy, row(gone).invalidAt], [null, null, null]);
});

test("the writer's queue: addMemory queues the fact, nothing is called in reserve or past the day's calls", async () => {
  const calls = [];
  setResolutionCallForTests(async (o) => { calls.push(o); return { json: { same: [{ n: 1, only_fact: "deploy configs sync first", only_other: "" }], contradicts: [] }, text: "" }; });
  try {
    const settled = async () => { await new Promise((r) => setTimeout(r, 50)); await queueResolution(-1); }; // the queue's tail: the jobs before it done
    const first = Number((await addMemory("The router caches markets for 60 s.", { kind: "chat" }, [], { source: "chat" })).lastInsertRowid);
    await settled();
    // Not a duplicate for addMemory's own guard (another number), the same fact for the model.
    const second = Number((await addMemory("The router keeps the markets 60 s in its cache, per 2026-11-25.", { kind: "chat" }, [], { source: "chat" })).lastInsertRowid);
    await settled();
    assert.equal(calls.length, 1, "the first had no neighbour");
    assert.equal(row(first).mergedInto, second);
    assert.ok(row(second).resolvedAt);

    const third = fact("The router caches markets.", { vec: e(0) });
    setMeta("factResolution:budget", JSON.stringify({ day: new Date().toLocaleDateString("sv-SE"), calls: 200, backfill: 0 }));
    assert.equal(budgetLeft("write"), 0);
    await queueResolution(third);
    assert.equal(calls.length, 1, "the day's calls spent");
    assert.equal(row(third).resolvedAt, null, "left for the backfill");
  } finally {
    setResolutionCallForTests(null);
  }
});

test("a fact is never folded into one that lacks a number, version or date it says, whatever the model thinks", async () => {
  const wider = fact("Stage Deployment V4 split APIM into a standalone step and pinned openapi-merge-cli to 1.3.2.", { vec: at(0.8) });
  const dated = fact("Stage Deployment V4 introduces a standalone APIM deploy step (commit 2026-08-24 06:59).", { vec: e(0) });
  // Haiku under-read the given fact's own commit time (live check): "only_fact" empty.
  const out = await resolve(dated, model({ same: [{ n: 1, only_fact: "", only_other: "openapi-merge-cli pinned to 1.3.2" }], contradicts: [] }));
  assert.deepEqual([out.merged, row(dated).archivedAt, row(wider).archivedAt], [[], null, null]);
  assert.ok(row(dated).resolvedAt);
});

test("the backfill's order: the entity with most unresolved facts first, its newest first, untagged facts last; a repo is no group", () => {
  const order = backfillOrder([
    { id: 1, entities: ["service:APIM"] }, { id: 2, entities: ["repo:ai-service"] }, { id: 3, entities: ["service:APIM", "ticket:PROJ-1"] },
    { id: 4, entities: ["ticket:PROJ-1"] }, { id: 5, entities: [] }, { id: 6, entities: ["service:APIM"] },
  ]);
  assert.deepEqual(order.map((o) => o.id), [6, 3, 1, 4, 5, 2]);
  assert.deepEqual(order.map((o) => o.group), ["service:APIM", "service:APIM", "service:APIM", "ticket:PROJ-1", null, null]);
});

test("the backfill: only while Alex is away and the day's calls allow, a few calls a run, resumable, progress in meta", async () => {
  db.exec("DELETE FROM entities; DELETE FROM entity_aliases; DELETE FROM entity_pairs_judged");
  const old = fact("The APIM step runs inside the backend deploy.", { vec: at(0.9), entities: ["service:APIM"], at: "2026-08-01T00:00:00.000Z" });
  const now = fact("APIM has its own deploy step since Stage Deployment V4.", { vec: e(0), entities: ["service:APIM"], at: "2026-08-25T00:00:00.000Z" });
  const lone = fact("Nothing is near this one.", { vec: e(7) });
  const asked = [];
  const call = async (o) => {
    asked.push(o.caller);
    return o.caller === "entity-aliases" ? { json: { pairs: [] } } : { json: { same: [], contradicts: [{ n: 1, why: "split out" }] }, tokensIn: 1500, tokensOut: 30 };
  };
  assert.equal(await resolutionTick({ call, isAway: async () => false }), null, "Alex at the PC");
  assert.equal(asked.length, 0);
  const r = await resolutionTick({ call, isAway: async () => true });
  assert.deepEqual(asked, ["fact-resolution-backfill"]);
  assert.deepEqual([r.resolved, r.calls, r.superseded, r.left], [2, 1, 1, 0]);
  assert.equal(row(old).supersededBy, now);
  assert.ok(row(lone).resolvedAt);
  const progress = JSON.parse(getMeta("factResolution:backfill"));
  assert.deepEqual([progress.runs, progress.resolved, progress.calls, progress.superseded, progress.left], [1, 2, 1, 1, 0]);
  // Nothing left: the next run calls nothing.
  await resolutionTick({ call, isAway: async () => true });
  assert.equal(asked.length, 1);
  assert.equal(JSON.parse(getMeta("factResolution:backfill")).runs, 2);

  // At most a few calls a run, the rest left for the next; none past the day's backfill calls.
  for (let i = 0; i < BACKFILL_CALLS_PER_RUN + 3; i++) fact(`Near fact ${i} about the router.`, { vec: at(0.95 - i * 0.001), entities: [`service:svc-${i}`] });
  const busy = await resolutionTick({ call: async () => ({ json: { same: [], contradicts: [] } }), isAway: async () => true });
  assert.equal(busy.calls, BACKFILL_CALLS_PER_RUN);
  assert.ok(readUnresolvedFacts().length > 0);
  setMeta("factResolution:budget", JSON.stringify({ day: new Date().toLocaleDateString("sv-SE"), calls: 0, backfill: 80 }));
  assert.equal(await resolutionTick({ call: async () => { throw new Error("no call past the budget"); }, isAway: async () => true }), null);
});
