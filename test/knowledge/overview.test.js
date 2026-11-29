// The orbit's Knowledge station (assistant/knowledgeOverview.js): the net by state and source, the checks settled today with
// who decided and how, the one being researched, the hygiene's last report and the embeddings' last heal.
import { test } from "node:test";
import assert from "node:assert/strict";
import db, { insertMemory, insertFactCheck, updateFactCheck, insertAudit, setMeta } from "../../core/db.js";
import { knowledgeOverview } from "../../assistant/knowledgeOverview.js";

const vec = new Array(512).fill(0.01);
const fact = (content, set = {}) => {
  const id = Number(insertMemory({ content, embedding: vec, source: set.source ?? "session" }).lastInsertRowid);
  const cols = Object.keys(set).filter((k) => k !== "source");
  if (cols.length) db.prepare(`UPDATE memories SET ${cols.map((k) => `${k} = @${k}`).join(", ")} WHERE id = @id`).run({ ...set, id });
  return id;
};
const check = (factId, fields) => {
  const id = insertFactCheck({ fact: factId, origin: "used", source: "session", state: "queued" });
  updateFactCheck(id, fields);
  return id;
};

test("the net, the checks settled today and the care, as the station shows them", () => {
  const now = new Date();
  const today = now.toISOString(), yesterday = new Date(now.getTime() - 30 * 3_600_000).toISOString();
  const old = new Date(now.getTime() - 20 * 86_400_000).toISOString();
  const proxy = fact("proxy listens on 8080", { recall_count: 7, last_recalled_at: today, created_at: old });
  fact("The china cert has a wildcard SAN", { source: "claude-code", review_state: "pending", evaluation_status: "outdated", created_at: old });
  fact("an old fact", { archived_at: today, created_at: old });
  const wrong = fact("ORION runs on .NET 6");
  const fixed = fact("ORION runs on .NET 8");
  const yours = fact("Sam owns WEN passkeys", { source: "chat" });
  const before = fact("settled yesterday");
  const busy = fact("The monitoring FA deploys from feature branches");

  check(wrong, { state: "done", decidedBy: "kepler", answer: "other", verdict: "refuted", correction: fixed, evidence: "ai-service/src/Orion.csproj", answeredAt: today, checkedAt: today });
  check(yours, { state: "done", answer: "true", answeredAt: today });
  check(before, { state: "done", decidedBy: "kepler", answer: "true", verdict: "confirmed", answeredAt: yesterday, checkedAt: yesterday });
  check(busy, { state: "checking", runId: "run-1" });
  insertAudit({ action: "knowledge-hygiene", sender: "hygiene", exactDupes: 2, nearDupes: 0, personLinks: 5, durationMs: 4200 });
  setMeta("knowledge:embeddingHeal", JSON.stringify({ at: today, healed: 3, remaining: 12 }));

  const o = knowledgeOverview(now);
  assert.equal(o.net.live, 7);
  assert.equal(o.net.archived, 1);
  assert.equal(o.net.pending, 1);
  assert.equal(o.net.outdated, 1);
  assert.equal(o.net.newThisWeek, 5); // the four checked facts and the correction; the rest is three weeks old
  assert.equal(o.net.neverRecalled, 6);
  assert.deepEqual(o.net.bySource.map((s) => s.source), ["session", "chat", "claude-code"]);
  assert.equal(o.net.mostRecalled[0].id, proxy);

  assert.equal(o.checks.settledToday, 2);
  assert.equal(o.checks.researching.fact, "The monitoring FA deploys from feature branches");
  const [first, second] = o.checks.settled;
  assert.equal(o.checks.settled.length, 2, "yesterday's is not today's");
  const kepler = [first, second].find((s) => s.decidedBy === "kepler"), owner = [first, second].find((s) => s.decidedBy == null);
  assert.equal(kepler.fact, "ORION runs on .NET 6");
  assert.equal(kepler.correction, "ORION runs on .NET 8");
  assert.equal(kepler.evidence, "ai-service/src/Orion.csproj");
  assert.equal(owner.answer, "true");
  assert.equal(owner.source, "chat");

  assert.equal(o.atlas, null, "no unit, no atlas");
  assert.equal(o.care.hygiene.exactDupes, 2);
  assert.equal(o.care.hygiene.personLinks, 5);
  assert.equal(o.care.hygiene.action, undefined);
  assert.deepEqual(o.care.embeddings, { at: today, healed: 3, remaining: 12 });
  assert.equal(o.usage.days, 7);
});
