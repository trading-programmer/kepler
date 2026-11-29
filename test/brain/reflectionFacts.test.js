// The facts a reflection insight leaves (brain/modules/reflection/memoryExtract.js): stored as the
// reflection's, not as chat, and never the extractor's own words about the insight ("This is a
// transient budget status update … No durable preference … is established here.", a lead-in ending
// at its colon). In-memory database, embeddings stubbed.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import axios from "axios";
import db from "../../core/db.js";
import { storeInsightFacts } from "../../brain/modules/reflection/memoryExtract.js";

// One one-hot vector per text: no two facts are near duplicates.
let n = 0;
const oneHot = (k) => Array.from({ length: 512 }, (_, i) => (i === k % 512 ? 1 : 0));
const post = axios.post;
axios.post = async (_url, body) => ({ data: { data: body.input.map(() => ({ embedding: oneHot(n++) })) } });
after(() => { axios.post = post; });

test("a reflection's facts are the reflection's; its meta-commentary is no fact", async () => {
  const reply = [
    "Telemetry for three Acme features ships with the 2026-10-02 release.",
    "This is a transient budget status update (weekly spending at 90%). No durable preference, architectural decision, or long-term project state is established here.",
    "The reflection reports current status for the October 2 release:",
    "Billing detection correction completed but awaiting verification (transient state, not yet confirmed)",
  ].join("\n");
  const { candidates, storedCount } = await storeInsightFacts(reply, { ts: "2026-10-15T08:00:00.000Z", lookbackHours: 4 });
  assert.deepEqual(candidates, ["Telemetry for three Acme features ships with the 2026-10-02 release."]);
  assert.equal(storedCount, 1);
  const rows = db.prepare("SELECT source, source_context FROM memories").all();
  assert.deepEqual(rows.map((r) => [r.source, JSON.parse(r.source_context).kind]), [["reflection", "reflection"]]);
});

test("a reply far longer than three lines is the extractor reasoning, and its verdict lines are no facts", async () => {
  const before = db.prepare("SELECT COUNT(*) AS n FROM memories").get().n;
  // Thousands of tokens of reasoning: its short lines are no facts.
  const reasoning = [
    "Let me go through the observations against the exclusion criteria.",
    ...Array.from({ length: 12 }, (_, i) => `Observation ${i + 1} describes a transient sprint detail that is visible in the commit history and therefore not durable at all.`),
    "Visible in git log: Branch names and commit counts are introspectable from version control alone.",
    "Overlap with known facts: The performance baseline work is already captured as web-app PR #318.",
  ].join("\n");
  assert.deepEqual(await storeInsightFacts(reasoning, { ts: "2026-10-25T08:00:00.000Z", lookbackHours: 4 }), { candidates: [], storedCount: 0 });
  // Short replies: the same verdict lines are no facts either.
  const short = [
    "Node.js pinning to 24.22.1 — Already documented in ALREADY KNOWN FACTS: the apps use Node.js 24.22.1.",
    "Neither entry reveals a durable preference that wasn't already captured in the on-call records.",
    "Overlap with known facts: The baseline is captured as PR #318.",
  ].join("\n");
  assert.deepEqual((await storeInsightFacts(short, { ts: "2026-10-25T09:00:00.000Z", lookbackHours: 4 })).candidates, []);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM memories").get().n, before);
});
