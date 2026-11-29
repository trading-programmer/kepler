// What the reads of facts leave out (core/db/knowledge.js, mcp/knowledgeTools.mjs) and the window recallPast reads
// (assistant/tools/knowledge.js). core/db.js is in memory under node --test.
import { test } from "node:test";
import assert from "node:assert/strict";
import db, { insertMemory, readMemoriesByEntity, readMemoriesForRange } from "../../core/db.js";
import { untilOf } from "../../assistant/tools/knowledge.js";

const vec = new Array(512).fill(0.01);
const fact = (content, entities, set = {}) => {
  const id = Number(insertMemory({ content, embedding: vec, source: "session", entities }).lastInsertRowid);
  for (const [k, v] of Object.entries(set)) db.prepare(`UPDATE memories SET ${k} = ? WHERE id = ?`).run(v, id);
  return id;
};

test("an entity's facts leave out an expired one; recallPast's window leaves out a refuted one", () => {
  // lookupEntity and the Knowledge page showed facts past their valid_until; recallPast narrated archived ones.
  fact("The anchor alarm is muted until 1.4.", ["topic:anchoralarm"], { valid_until: "2026-10-15T00:00:00Z" });
  fact("The anchor alarm sounds after 30 s.", ["topic:anchoralarm"]);
  assert.deepEqual(readMemoriesByEntity("topic:anchoralarm").map((f) => f.content), ["The anchor alarm sounds after 30 s."]);
  fact("The marina closes at 22:00.", ["topic:marina"], { created_at: "2026-10-01T09:00:00Z", archived_at: "2026-10-02T00:00:00Z" });
  fact("The marina opens at 07:00.", ["topic:marina"], { created_at: "2026-10-01T10:00:00Z" });
  assert.deepEqual(readMemoriesForRange("2026-10-01", untilOf("2026-10-01")).map((f) => f.content), ["The marina opens at 07:00."]);
});

test("recallPast's 'to' without a time is that whole day", () => {
  assert.equal(untilOf("2026-10-01"), "2026-10-02");
  assert.equal(untilOf("2026-10-31"), "2026-11-01");
  assert.equal(untilOf("2026-10-31T12:00:00Z"), "2026-10-31T12:00:00Z");
});
