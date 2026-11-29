// addMemory (assistant/memoryStore.js): a near-duplicate is not stored — unless the caller's new fact supersedes the one it
// resembles: then that one is archived and the new one kept (on-call answers: Alex's "wrong" of 2026-11-02 was dropped
// as a duplicate of the "confirmed" lesson of 2026-09-30, and the net kept the wrong one). In-memory database, Voyage
// stubbed.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import axios from "axios";
import fs from "fs";
import db from "../../core/db.js";
import { getConfig } from "../../core/config.js";
import { SETTINGS } from "../../core/settingsSchema.js";
import { addMemory, invalidateMemoryCache } from "../../assistant/memoryStore.js";

// Every text one vector: the same subject, the same direction.
const same = Array.from({ length: 512 }, (_, i) => (i === 7 ? 1 : 0));
const post = axios.post;
axios.post = async (_url, body) => ({ data: { data: body.input.map(() => ({ embedding: same })) } });
after(() => { axios.post = post; });

const row = (id) => db.prepare("SELECT content, archived_at AS archivedAt FROM memories WHERE id = ?").get(id);

test("a near-duplicate is not stored; one that supersedes it archives it and is kept", async () => {
  invalidateMemoryCache();
  const first = await addMemory("On-call 2026-09-30: Protocol CaseNotFound on EMEA latest. Alex confirmed it.", { kind: "oncall" }, null, { source: "oncall" });
  const firstId = Number(first.lastInsertRowid);
  assert.equal(await addMemory("On-call 2026-09-30: Alex confirmed Protocol CaseNotFound on EMEA latest.", { kind: "chat" }, null, { source: "chat" }), null, "a duplicate");

  const onlyOncall = (m) => m.source === "oncall";
  const next = await addMemory("On-call 2026-11-02: Protocol CaseNotFound on EMEA legacy. Alex: a false alarm.", { kind: "oncall" }, null, { source: "oncall", supersedes: onlyOncall });
  assert.ok(next, "kept");
  assert.match(row(Number(next.lastInsertRowid)).content, /a false alarm/);
  assert.ok(row(firstId).archivedAt, "the lesson it supersedes archived");

  // what it does not supersede still stops it, and nothing is archived for it
  const chat = await addMemory("On-call 2026-11-02: Alex called Protocol CaseNotFound on EMEA legacy a false alarm.", { kind: "chat" }, null, { source: "chat", supersedes: () => false });
  assert.equal(chat, null);
  assert.equal(row(Number(next.lastInsertRowid)).archivedAt, null);
});

// a near-identical fact was dropped whatever it said — "goes live on 2026-11-27" as a duplicate of "... on
// 2026-11-20". The hygiene folds no such pair (factSignature); the insert keeps it too.
test("a near-identical fact with another number or a negation is stored; a rephrasing is not", async () => {
  const known = (content) => [{ id: -1, content, embedding: same, source: "chat" }];
  assert.ok(await addMemory("Release 1.24 goes live on 2026-11-27.", { kind: "chat" }, known("Release 1.24 goes live on 2026-11-20."), { source: "chat" }), "another date");
  assert.ok(await addMemory("The EMEA proxy is not enabled.", { kind: "chat" }, known("The EMEA proxy is enabled."), { source: "chat" }), "negated");
  assert.equal(await addMemory("Release 1.24 will go live on 2026-11-20.", { kind: "chat" }, known("Release 1.24 goes live on 2026-11-20."), { source: "chat" }), null, "a rephrasing");
});

test("an on-call answer supersedes the earlier on-call lesson of another day, though their dates differ", async () => {
  const lesson = await addMemory("On-call 2026-10-14: QPAY 5xx on EMEA latest. Alex: a real problem.", { kind: "oncall" }, [], { source: "oncall" });
  const lessonRow = { id: Number(lesson.lastInsertRowid), content: row(Number(lesson.lastInsertRowid)).content, embedding: same, source: "oncall" };
  const answer = await addMemory("On-call 2026-11-09: QPAY 5xx on EMEA latest. Alex: a false alarm.", { kind: "oncall" }, [lessonRow], { source: "oncall", supersedes: (m) => m.source === "oncall" });
  assert.ok(answer, "kept");
  assert.ok(row(lessonRow.id).archivedAt, "the earlier lesson archived");
});

test("a fact with its days holds that long, then the hygiene lets it go", async () => {
  // mail news ("the workshop has 7 seats") and on-call verdicts stood in the net with no end.
  const r = await addMemory("The harbour workshop has seven seats left.", { kind: "mail" }, null, { source: "mail", validDays: 90, supersedes: () => true }); // one vector for every text here
  const until = db.prepare("SELECT valid_until FROM memories WHERE id = ?").get(Number(r.lastInsertRowid)).valid_until;
  assert.ok(Math.abs(Date.parse(until) - (Date.now() + 90 * 86_400_000)) < 60_000, until);
});

// The insert drops what the hygiene folds (knowledgeHygiene.js NEAR_DUP, 0.86): at 0.85 it dropped a pair at 0.852, which
// the hygiene's dry run of 2026-11-12 found to be two statements. Settings could not set 0.86 (step 0.05).
test("by default a near-duplicate is one from 0.86, as in the hygiene, and Settings can set that", async (t) => {
  const memory = getConfig().memory;
  const configured = memory?.dedupThreshold;
  if (memory) delete memory.dedupThreshold;
  t.after(() => { if (configured !== undefined) memory.dedupThreshold = configured; });
  const alike = (cos) => Array.from({ length: 512 }, (_, i) => (i === 7 ? cos : i === 8 ? Math.sqrt(1 - cos * cos) : 0));
  const known = (cos) => [{ id: -1, content: "Release 1.24 goes live on 2026-11-20.", embedding: alike(cos), source: "chat" }];
  const rephrased = "Release 1.24 will go live on 2026-11-20.";
  assert.ok(await addMemory(rephrased, { kind: "chat" }, known(0.852), { source: "chat" }), "0.852: another statement");
  assert.equal(await addMemory(rephrased, { kind: "chat" }, known(0.87), { source: "chat" }), null, "0.87: the same");

  const entry = SETTINGS.find((e) => e.path === "memory.dedupThreshold");
  assert.deepEqual([entry.default, entry.step], [0.86, 0.01]);
  const example = JSON.parse(fs.readFileSync(new URL("../../config/defaults.example.json", import.meta.url), "utf8"));
  assert.equal(example.memory.dedupThreshold, 0.86);
});
