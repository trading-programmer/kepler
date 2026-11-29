// The facts' write count (core/db/schema.js memory_rows_version, core/db/knowledge.js memoryRowsVersion): SQLite moves it
// on every write of a fact — the memory cache reads all facts again only then — and not on a recall, which the cache
// counts itself (and each search would void it). Also: the Teams senders come from their index, not the table.
import { test } from "node:test";
import assert from "node:assert/strict";
import db from "../../core/db/connection.js";
import { insertMemory, memoryRowsVersion, bumpMemoryRecalls, archiveMemoriesBulk, setMemoryReview, updateMemoryEmbedding } from "../../core/db.js";

const vec = (x) => new Array(512).fill(x);

test("every write of a fact moves the count, a recall does not", () => {
  const v0 = memoryRowsVersion();
  const id = Number(insertMemory({ content: "The orbit's sky is NASA's 16k star map.", embedding: vec(0.1), sourceContext: null }).lastInsertRowid);
  const v1 = memoryRowsVersion();
  assert.ok(v1 > v0, "a new fact");
  bumpMemoryRecalls([id]);
  assert.equal(memoryRowsVersion(), v1, "a recall is no write");
  updateMemoryEmbedding(id, vec(0.2));
  const v2 = memoryRowsVersion();
  assert.ok(v2 > v1, "a new embedding");
  setMemoryReview(id, "approved");
  const v3 = memoryRowsVersion();
  assert.ok(v3 > v2, "a review");
  archiveMemoriesBulk([id], "test");
  assert.ok(memoryRowsVersion() > v3, "archived");
});

test("the Teams senders are read from their index, not from the rows with their embeddings", () => {
  const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT author, authorId, COUNT(*) AS messages FROM embeddings
    WHERE author IS NOT NULL AND author != '' AND authorId IS NOT NULL GROUP BY author, authorId`).all().map((r) => r.detail).join(" | ");
  assert.match(plan, /COVERING INDEX idx_emb_authors/);
  assert.doesNotMatch(plan, /TEMP B-TREE/);
});
