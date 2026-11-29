// What Alex's yes to the evaluator's pending verdict does (assistant/curation.js), on the Curation page and in a
// fact check. core/db.js is in memory under node --test.
import { test } from "node:test";
import assert from "node:assert/strict";
import db, { insertMemory, readMemory } from "../../core/db.js";
import { approvePending } from "../../assistant/curation.js";

const pending = (source, evaluation_status) => {
  const id = Number(insertMemory({ content: `${source} fact`, embedding: new Array(512).fill(0.01), source }).lastInsertRowid);
  db.prepare(`UPDATE memories SET review_state = 'pending', evaluation_status = ?, stale_reason = 'moved on in 1.24' WHERE id = ?`).run(evaluation_status, id);
  return id;
};

test("an outdated mined fact leaves the net with the evaluator's reason; a chat fact goes; others keep only the verdict", () => {
  const session = pending("session", "outdated");
  assert.deepEqual(approvePending(readMemory(session)), { deleted: false });
  const s = readMemory(session);
  assert.ok(s.archivedAt);
  assert.deepEqual([s.reviewState, s.staleReason], ["approved", "moved on in 1.24"]);

  const chat = pending("chat", "outdated");
  assert.deepEqual(approvePending(readMemory(chat)), { deleted: true });
  assert.equal(readMemory(chat), undefined);

  const unsure = pending("session", "needs-update");
  approvePending(readMemory(unsure));
  assert.deepEqual([readMemory(unsure).archivedAt, readMemory(unsure).reviewState], [null, "approved"]);
});

test("an outdated note of Alex's is never archived by the evaluator alone; its deletion takes its index line", async () => {
  // twelve notes archived in the database stayed on disk and in their MEMORY.md, read by Claude Code on.
  const { autoActionFor } = await import("../../brain/modules/memorySync/evaluator.js");
  assert.equal(autoActionFor({ id: 1e9, source: "claude-code" }, { evaluationStatus: "outdated", confidence: 0.99 }, {}).reviewState, "pending");
  assert.ok(autoActionFor({ id: 1e9 + 1, source: "session" }, { evaluationStatus: "outdated", confidence: 0.99 }, {}).archivedAt);
  const fs = await import("node:fs"), os = await import("node:os"), path = await import("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "notes-"));
  try {
    const note = path.join(dir, "project_old_plan.md");
    fs.writeFileSync(note, "---\nname: old-plan\n---\nThe old plan.\n");
    fs.writeFileSync(path.join(dir, "MEMORY.md"), "# Index\n- [Old plan](project_old_plan.md) — gone\n- [Kept](project_kept.md) — stays\n");
    const id = Number(insertMemory({ content: "The old plan.", embedding: new Array(512).fill(0.01), source: "claude-code" }).lastInsertRowid);
    db.prepare(`UPDATE memories SET review_state = 'pending', evaluation_status = 'outdated', source_path = ? WHERE id = ?`).run(note, id);
    approvePending(readMemory(id));
    assert.equal(fs.existsSync(note), false);
    assert.equal(fs.readFileSync(path.join(dir, "MEMORY.md"), "utf8"), "# Index\n- [Kept](project_kept.md) — stays\n");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
