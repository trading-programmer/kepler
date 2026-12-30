// The Teams senders come from their index, not the table.
import { test } from "node:test";
import assert from "node:assert/strict";
import db from "../../core/db/connection.js";
import "../../core/db.js";

test("the Teams senders are read from their index, not from the rows with their embeddings", () => {
  const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT author, authorId, COUNT(*) AS messages FROM embeddings
    WHERE author IS NOT NULL AND author != '' AND authorId IS NOT NULL GROUP BY author, authorId`).all().map((r) => r.detail).join(" | ");
  assert.match(plan, /COVERING INDEX idx_emb_authors/);
  assert.doesNotMatch(plan, /TEMP B-TREE/);
});
