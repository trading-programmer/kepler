// Claude Code notes in the knowledge net (brain/modules/memorySync). A project note is about its own
// repo whether its text names it or not — 54 of 151 project notes went without their repo's tag
// (audit 2026-10-15) —, and a rewritten note is no longer the expired one. In-memory database.
import { test } from "node:test";
import assert from "node:assert/strict";
import db, { upsertSyncedMemory, listMemoriesNeedingEval, insertFactCheck, updateFactCheck, deleteMemoriesNotSyncedSince } from "../../core/db.js";
import { noteEntities, runSync } from "../../brain/modules/memorySync/sync.js";
import { patchConfig } from "../../core/config.js";

const repos = ["Kepler", "Harbor", "signal-desk"].map((name) => ({ name, path: `C:/Git/Private/${name}` }));
const note = (sourceScope, content) => ({ sourceScope, name: "deploy", description: "How it deploys", content });

test("a project note carries its own repo; a note of a scope without one only what it names", () => {
  assert.deepEqual(noteEntities(note("project:c--Git-Private-Kepler", "Restart with the supervisor."), repos), ["repo:Kepler"]);
  assert.deepEqual(noteEntities(note("project:C--Git-Private-signal-desk", "Harbor shares the Canvas code."), repos).sort(), ["repo:Harbor", "repo:signal-desk"]);
  assert.deepEqual(noteEntities(note("project:c--Git-Private", "Harbor runs on Azure Functions."), repos), ["repo:Harbor"]);
  assert.deepEqual(noteEntities(note("private", "Alex prefers short commits."), repos), []);
});

test("a rewritten note is valid again; an unchanged one stays expired", () => {
  const rec = (hash) => ({ sourcePath: "C:/notes/expiry.md", sourceScope: "private", content: `note ${hash}`, contentHash: hash, embedding: new Array(512).fill(0.01) });
  const validUntil = () => db.prepare("SELECT valid_until AS v FROM memories WHERE source_path = ?").get("C:/notes/expiry.md").v;
  upsertSyncedMemory(rec("h1"));
  db.prepare("UPDATE memories SET valid_until = '2026-10-01T00:00:00.000Z' WHERE source_path = ?").run("C:/notes/expiry.md");
  upsertSyncedMemory(rec("h1"));
  assert.equal(validUntil(), "2026-10-01T00:00:00.000Z");
  upsertSyncedMemory(rec("h2"));
  assert.equal(validUntil(), null);
});

test("a rewritten note is no confirmed one any more; an unchanged one stays confirmed", () => {
  const rec = (hash) => ({ sourcePath: "C:/notes/confirmed.md", sourceScope: "private", content: `note ${hash}`, contentHash: hash, embedding: new Array(512).fill(0.01) });
  const confirmed = () => db.prepare("SELECT confirmed_at AS c FROM memories WHERE source_path = ?").get("C:/notes/confirmed.md").c;
  upsertSyncedMemory(rec("h1"));
  db.prepare("UPDATE memories SET confirmed_at = '2026-10-20T00:00:00.000Z' WHERE source_path = ?").run("C:/notes/confirmed.md");
  upsertSyncedMemory(rec("h1"));
  assert.equal(confirmed(), "2026-10-20T00:00:00.000Z");
  upsertSyncedMemory(rec("h2"));
  assert.equal(confirmed(), null);
});

test("a note Alex answered is not judged again while his answer holds", () => {
  // 78 notes he had answered were judged again and queued to come back once the hold ran out.
  const rec = { sourcePath: "C:/notes/held.md", sourceScope: "private", content: "note held", contentHash: "held1", embedding: new Array(512).fill(0.01) };
  upsertSyncedMemory(rec);
  const id = db.prepare("SELECT id FROM memories WHERE source_path = ?").get(rec.sourcePath).id;
  const due = () => listMemoriesNeedingEval({ source: "claude-code", recheckBeforeIso: new Date().toISOString(), limit: 500 }).some((m) => m.id === id);
  assert.equal(due(), true);
  const check = insertFactCheck({ fact: id, origin: "review", source: "claude-code", state: "ask" });
  updateFactCheck(check, { state: "done", answer: "other", answeredAt: new Date().toISOString() });
  assert.equal(due(), false);
  updateFactCheck(check, { answeredAt: new Date(Date.now() - 70 * 86_400_000).toISOString() });
  assert.equal(due(), true);
});

test("Kepler's own decision on a note holds nothing: the note is judged again on the evaluator's schedule", () => {
  // 33 of the 160 held notes were held by Kepler's own research — reference_mcp_servers.md until January.
  const rec = { sourcePath: "C:/notes/kepler-held.md", sourceScope: "private", content: "note kepler held", contentHash: "jh1", embedding: new Array(512).fill(0.01) };
  upsertSyncedMemory(rec);
  const id = db.prepare("SELECT id FROM memories WHERE source_path = ?").get(rec.sourcePath).id;
  const due = () => listMemoriesNeedingEval({ source: "claude-code", recheckBeforeIso: new Date().toISOString(), limit: 500 }).some((m) => m.id === id);
  const check = insertFactCheck({ fact: id, origin: "review", source: "claude-code", state: "checking" });
  updateFactCheck(check, { state: "done", answer: "other", decidedBy: "kepler", answeredAt: new Date().toISOString() });
  assert.equal(due(), true);
  updateFactCheck(check, { decidedBy: null }); // the same answer, his: held
  assert.equal(due(), false);
});

test("a note checked lately is judged again early when its repo has commits since its last check, not before", () => {
  const rec = (path, hash) => ({ sourcePath: path, sourceScope: "work", content: `note ${hash}`, contentHash: hash, embedding: new Array(512).fill(0.01), entities: ["repo:mcp-tools"] });
  upsertSyncedMemory(rec("C:/notes/moved.md", "mv1"));
  upsertSyncedMemory(rec("C:/notes/still.md", "st1"));
  const idOf = (p) => db.prepare("SELECT id FROM memories WHERE source_path = ?").get(p).id;
  const [moved, still] = [idOf("C:/notes/moved.md"), idOf("C:/notes/still.md")];
  const days = (n) => new Date(Date.now() - n * 86_400_000).toISOString();
  db.prepare("UPDATE memories SET evaluation_status = 'current', last_evaluated_at = ? WHERE id IN (?, ?)").run(days(5), moved, still);
  db.prepare("UPDATE memories SET entities = '[\"repo:Kepler\"]' WHERE id = ?").run(still);
  db.prepare("INSERT INTO git_events (ts, repo, hash, subject) VALUES (?, 'mcp-tools', 'c0ffee1', 'Move the servers into Kepler')").run(days(2));
  db.prepare("INSERT INTO git_events (ts, repo, hash, subject) VALUES (?, 'Kepler', 'c0ffee2', 'Older than its check')").run(days(6));
  const due = (earlyDays) => listMemoriesNeedingEval({ source: "claude-code", recheckBeforeIso: days(14), earlyBeforeIso: earlyDays == null ? null : days(earlyDays), limit: 500 }).map((m) => m.id);
  assert.deepEqual([moved, still].map((id) => due(3).includes(id)), [true, false], "a commit since its check; one only before");
  assert.equal(due(null).includes(moved), false, "without the early cutoff: the 14 days");
  assert.equal(due(7).includes(moved), false, "checked 5 days ago: not before its early days are up");
  // A fact check's research after the commit counts as its last check.
  const check = insertFactCheck({ fact: moved, origin: "review", source: "claude-code", state: "done" });
  updateFactCheck(check, { checkedAt: days(1), answer: "true", decidedBy: "kepler", answeredAt: days(1) });
  assert.equal(due(3).includes(moved), false);
});

test("a note whose frontmatter alone changed takes its new name and description and keeps its evaluation", () => {
  // the hash covers the body only, so a new description never reached the DB, its card or its vector.
  const rec = (description, v) => ({ sourcePath: "C:/notes/meta.md", sourceScope: "private", name: "deploy", description, type: "project", content: "note body", contentHash: "m1", embedding: new Array(512).fill(v) });
  const row = () => db.prepare("SELECT description, evaluation_status AS s, embedding FROM memories WHERE source_path = ?").get("C:/notes/meta.md");
  upsertSyncedMemory(rec("How it deploys", 0.01));
  db.prepare("UPDATE memories SET evaluation_status = 'current' WHERE source_path = ?").run("C:/notes/meta.md");
  upsertSyncedMemory(rec("How it deploys since 1.25", 0.02));
  assert.equal(row().description, "How it deploys since 1.25");
  assert.equal(row().s, "current");
  assert.equal(new Float32Array(row().embedding.buffer, row().embedding.byteOffset, 1)[0].toFixed(2), "0.02");
});

test("a note past its expiry is put to Alex as outdated, his answer from before it holding no longer; his True after it does", async (t) => {
  t.mock.method(console, "log", () => {});
  const { runKnowledgeHygiene } = await import("../../assistant/knowledgeHygiene.js");
  const { factCheckCandidates } = await import("../../core/db/factChecks.js");
  // three notes past their valid_until stayed live — Claude Code loads them through MEMORY.md. Each had an
  // answer of Alex's from before its expiry, which held it as settled, and expired facts were never a check's candidate.
  const add = (p, set) => { upsertSyncedMemory({ sourcePath: p, sourceScope: "private", content: `note ${p}`, contentHash: p, embedding: new Array(512).fill(0.01) });
    db.prepare(`UPDATE memories SET valid_until = '2026-10-15T00:00:00.000Z', ${set} WHERE source_path = ?`).run(p);
    return db.prepare("SELECT id FROM memories WHERE source_path = ?").get(p).id; };
  const before = add("C:/notes/expired.md", "review_state = 'rejected', reviewed_at = '2026-10-02T00:00:00.000Z'");
  const check = insertFactCheck({ fact: before, origin: "review", source: "claude-code", state: "ask" });
  updateFactCheck(check, { state: "done", answer: "other", answeredAt: "2026-10-02T00:00:00.000Z" });
  const after = add("C:/notes/settled.md", "review_state = 'rejected', reviewed_at = '2026-10-20T00:00:00.000Z'");
  await runKnowledgeHygiene();
  const of = (p) => db.prepare("SELECT evaluation_status AS s, review_state AS r, archived_at AS a FROM memories WHERE source_path = ?").get(p);
  assert.deepEqual(of("C:/notes/expired.md"), { s: "outdated", r: "pending", a: null });
  assert.ok(factCheckCandidates({ limit: 500 }).some((c) => c.id === before && c.checkId === check));
  assert.equal(of("C:/notes/settled.md").r, "rejected");
  assert.ok(!factCheckCandidates({ limit: 500 }).some((c) => c.id === after));
  // His True on it now: no expired note any more, so search and recall show it again.
  const { factAnswered } = await import("../../assistant/factChecks.js");
  updateFactCheck(check, { state: "asked", answer: null, answeredAt: null });
  await factAnswered(check, "True");
  assert.equal(db.prepare("SELECT valid_until AS v FROM memories WHERE id = ?").get(before).v, null);
});

test("a sync pass deletes the untouched notes of the scopes it read, never a note of a scope it left out", () => {
  const old = "2026-11-01T00:00:00.000Z", pass = "2026-12-01T00:00:00.000Z";
  const rec = (scope, file) => ({ sourcePath: `C:/notes/${file}.md`, sourceScope: scope, content: `note ${file}`, contentHash: file,
    embedding: new Array(512).fill(0.01), lastSyncedAt: old });
  upsertSyncedMemory(rec("work", "work-gone"));
  upsertSyncedMemory(rec("global", "global-gone"));
  upsertSyncedMemory({ ...rec("global", "global-kept"), lastSyncedAt: pass });
  const removed = deleteMemoriesNotSyncedSince("claude-code", pass, (scope) => scope === "global");
  assert.deepEqual(removed.map((r) => r.source_path), ["C:/notes/global-gone.md"]);
  const left = db.prepare("SELECT source_path p FROM memories WHERE source_path LIKE 'C:/notes/%-gone.md' OR source_path = 'C:/notes/global-kept.md' ORDER BY 1").all().map((r) => r.p);
  assert.deepEqual(left, ["C:/notes/global-kept.md", "C:/notes/work-gone.md"], "the work note stays: its scope was not read");
  assert.throws(() => deleteMemoriesNotSyncedSince("claude-code", pass), /needs the scopes/);
});

test("a sync pass deletes by the scopes it read, not by a list widened while it ran", async (t) => {
  t.after(() => patchConfig({ workspace: { memoryScopes: null } }));
  patchConfig({ workspace: { memoryScopes: ["no-such-scope"] } });
  upsertSyncedMemory({ sourcePath: "C:/notes/global-unread.md", sourceScope: "global", content: "note unread", contentHash: "unread",
    embedding: new Array(512).fill(0.01), lastSyncedAt: "2026-11-01T00:00:00.000Z" });
  const pass = runSync(); // reads the scopes before its first await
  patchConfig({ workspace: { memoryScopes: ["no-such-scope", "global"] } });
  await pass;
  assert.ok(db.prepare("SELECT 1 FROM memories WHERE source_path = ?").get("C:/notes/global-unread.md"), "the pass never read global");
});
