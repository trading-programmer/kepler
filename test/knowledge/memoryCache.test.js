// The memory cache (assistant/memoryStore.js getCache) reads all facts once, then only the ones changed since its last
// read (core/db/schema.js memory_changes): after every kind of write it must hold exactly what a full read gives —
// order, recall counts and all — while the facts nothing changed stay the objects it already had. In-memory database,
// Voyage stubbed.
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import axios from "axios";
import db, { insertMemory, readAllMemories, memoryChangeSeq, readMemoriesChangedSince, bumpMemoryRecalls, archiveMemoriesBulk,
  unarchiveMemory, updateMemoryEmbedding, setMemoryEntities, setMemoryReview, markResolved } from "../../core/db.js";
import { addMemory, cachedFacts } from "../../assistant/memoryStore.js";

// One direction a fact: no two are near duplicates.
const vec = (i) => Array.from({ length: 512 }, (_, j) => (j === i ? 1 : 0));
const post = axios.post;
axios.post = async (_url, body) => ({ data: { data: body.input.map(() => ({ embedding: vec(500) })) } });
after(() => { axios.post = post; });

let next = 0;
const fact = (content, createdAt) => {
  const id = Number(insertMemory({ content, embedding: vec(next++), sourceContext: null, source: "chat" }).lastInsertRowid);
  db.prepare("UPDATE memories SET created_at = ? WHERE id = ?").run(createdAt, id);
  return id;
};
const sameAsFullRead = (why) => assert.deepEqual(cachedFacts(), readAllMemories(), why);
const byId = (list, id) => list.find((m) => m.id === id);

beforeEach(() => { db.exec("DELETE FROM memories"); });

test("after inserts, updates, archives, deletes and recalls the cache is what a full read gives, read only where it changed", async () => {
  const a = fact("The orbit's sky is NASA's 16k star map.", "2026-11-01T10:00:00.000Z");
  const b = fact("Kepler's port is 8081.", "2026-11-02T10:00:00.000Z");
  const c = fact("The flights widget lives in plugins/flights.", "2026-11-02T10:00:00.000Z"); // the same moment as b: the later id first
  const d = fact("The atlas graph is a file of its own.", "2026-11-03T10:00:00.000Z");
  sameAsFullRead("the first read");
  assert.deepEqual(cachedFacts().map((m) => m.id), [d, c, b, a]);

  const held = cachedFacts();
  const e = fact("The morning edition comes out on weekdays.", "2026-11-02T12:00:00.000Z");
  const now = cachedFacts();
  sameAsFullRead("an insert, put in its place by its date");
  assert.notEqual(now, held, "a new array");
  assert.equal(held.length, 4, "the one a caller holds stays as it was");
  for (const id of [a, b, c, d]) assert.equal(byId(now, id), byId(held, id), `#${id} unchanged: not read again`);

  db.prepare("UPDATE memories SET content = ?, created_at = ? WHERE id = ?").run("The orbit's sky is NASA's Deep Star Maps 2020.", "2026-11-04T00:00:00.000Z", a);
  updateMemoryEmbedding(b, vec(400));
  setMemoryEntities(c, ["repo:kepler"]);
  db.prepare("UPDATE memories SET valid_until = ?, protected_flag = 1, confirmed_at = ? WHERE id = ?").run("2027-01-01T00:00:00.000Z", "2026-11-05T00:00:00.000Z", d);
  sameAsFullRead("updates: content, date (a new place), embedding, tags, expiry, pin, confirmation");
  assert.equal(cachedFacts()[0].id, a, "moved to the front by its new date");

  setMemoryReview(e, "pending");
  db.exec("UPDATE memories SET evaluation_status = 'current', last_evaluated_at = '2026-11-06T00:00:00.000Z'");
  sameAsFullRead("a review and a statement over every row");

  archiveMemoriesBulk([b], "test");
  sameAsFullRead("archived: dropped");
  assert.equal(byId(cachedFacts(), b), undefined);
  assert.equal(unarchiveMemory(b), 1);
  sameAsFullRead("unarchived: back");
  db.prepare("DELETE FROM memories WHERE id = ?").run(c);
  sameAsFullRead("deleted: dropped");

  // A recall by another path than the cache's own search (the session-start notes, a session's knowledge_search).
  bumpMemoryRecalls([a, a, d]);
  sameAsFullRead("recalls");
  assert.equal(byId(cachedFacts(), a).recallCount, 2);

  // A column the cache does not hold changes nothing it holds: the same array.
  const before = cachedFacts();
  markResolved(e);
  assert.equal(cachedFacts(), before);

  // addMemory puts its new fact into the cache at once (a partial row); the next read has the row as stored.
  const r = await addMemory("The VPN session ends after 15 hours and 33 minutes.", { kind: "chat" }, null, { source: "chat" });
  assert.ok(r, "stored");
  sameAsFullRead("a fact addMemory stored");
});

test("the change log: one row a fact, a new number for every change — a recall's too —, a deleted fact kept as gone", () => {
  const a = fact("Fact A.", "2026-11-01T10:00:00.000Z");
  const b = fact("Fact B.", "2026-11-01T11:00:00.000Z");
  const s0 = memoryChangeSeq();

  updateMemoryEmbedding(a, vec(401));
  const s1 = memoryChangeSeq();
  assert.ok(s1 > s0);
  updateMemoryEmbedding(a, vec(402)); // a held the latest number: its next change still takes a higher one
  const s2 = memoryChangeSeq();
  assert.ok(s2 > s1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM memory_changes WHERE id = ?").get(a).n, 1, "one row a fact");

  bumpMemoryRecalls([b]);
  const s3 = memoryChangeSeq();
  assert.ok(s3 > s2, "a recall");
  markResolved(b);
  assert.equal(memoryChangeSeq(), s3, "a column the cache does not hold");

  db.prepare("DELETE FROM memories WHERE id = ?").run(a);
  const changed = readMemoriesChangedSince(s1);
  assert.deepEqual(changed.gone, [a]);
  assert.deepEqual(changed.facts.map((m) => m.id), [b]);
  assert.deepEqual(changed.facts[0], readAllMemories().find((m) => m.id === b), "a changed fact as a full read gives it");
  assert.equal(changed.to, memoryChangeSeq());
  assert.deepEqual(readMemoriesChangedSince(changed.to), { to: changed.to, facts: [], gone: [] }, "nothing since");
});
