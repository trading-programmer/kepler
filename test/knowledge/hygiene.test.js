// The hygiene's near-duplicate pass (assistant/knowledgeHygiene.js): a rephrasing folds into the newer fact, a different
// statement on the same subject stays. at 0.93 it never fired — the closest live pair stood at 0.877 —
// while a dry run at 0.85 folded two different statements (which regions lack a service endpoint, 0.852). core/db.js
// is in memory under node --test.
import { test } from "node:test";
import assert from "node:assert/strict";
import db, { insertMemory, readMemory } from "../../core/db.js";
import { runKnowledgeHygiene } from "../../assistant/knowledgeHygiene.js";

// Dense, mutually orthogonal directions (Walsh functions): a sparse vector is a blind one, which the pass skips.
const bits = (n) => n.toString(2).replace(/0/g, "").length;
const walsh = (k) => Array.from({ length: 512 }, (_, i) => (bits(i & k) % 2 ? -1 : 1) / Math.sqrt(512));
// A vector at cosine `cos` from walsh(k).
const near = (k, cos) => { const a = walsh(k), b = walsh(k + 1), s = Math.sqrt(1 - cos * cos); return a.map((x, i) => cos * x + s * b[i]); };
const insert = (content, embedding, createdAt) => {
  const id = Number(insertMemory({ content, embedding, source: "session" }).lastInsertRowid);
  db.prepare("UPDATE memories SET created_at = ? WHERE id = ?").run(createdAt, id);
  return id;
};

test("a rephrasing folds into the newer fact; a different statement on the same subject and a changed number stay", async (t) => {
  t.mock.method(console, "log", () => {});
  const older = insert("The Redis provisioning cron targets emea, but Terraform only adopts dev and qa.", walsh(1), "2026-09-18T10:00:00Z");
  const newer = insert("The Redis provisioning pipeline's cron defaults to emea while Terraform adopts only dev/qa.", near(1, 0.87), "2026-09-18T11:00:00Z");
  const lacks = insert("QA, America and China lack the storage service endpoint on their proxy subnets.", walsh(3), "2026-09-02T10:00:00Z");
  const has = insert("DEV has the storage service endpoint on its proxy subnet; the other regions should copy it.", near(3, 0.852), "2026-09-02T11:00:00Z");
  const planned = insert("Release 1.25.0 is planned for 2026-11-20.", walsh(5), "2026-10-01T10:00:00Z");
  const moved = insert("Release 1.25.0 is planned for 2026-12-04.", near(5, 0.95), "2026-10-02T10:00:00Z");
  const report = await runKnowledgeHygiene();
  assert.equal(report.nearDupes, 1);
  assert.ok(readMemory(older).archivedAt);
  assert.deepEqual([newer, lacks, has, planned, moved].map((id) => readMemory(id).archivedAt), [null, null, null, null, null]);
});
