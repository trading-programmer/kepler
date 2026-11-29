// What the daily prune removes (core/db/retention.js, the session miner's watermarks): the tables that only grew
// (14k run events since August, 2.7k unread insights, 3,600 watermarks for some 400 transcripts).
// core/db.js is in memory under node --test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import db, { pruneOldData, setMeta, getMeta } from "../../core/db.js";
import { pruneWatermarks } from "../../brain/modules/sessionMiner/index.js";

const daysAgo = (d) => new Date(Date.now() - d * 86_400_000).toISOString();

test("runs and their events, CI runs and insights go once past their window; recent ones stay", () => {
  const add = (sql, ...rows) => { const st = db.prepare(sql); for (const r of rows) st.run(...r); };
  add("INSERT INTO session_run_events (runId, ts, type, summary) VALUES (?, ?, 'status', 'x')", ["r-old", daysAgo(61)], ["r-new", daysAgo(5)]);
  // A run goes with its events: 690 runs and 9 MB of their prompts since August, none ever pruned.
  add("INSERT INTO session_runs (id, kind, input, status, createdAt, updatedAt) VALUES (?, 'new', 'x', 'done', ?, ?)", ["r-old", daysAgo(62), daysAgo(61)], ["r-new", daysAgo(5), daysAgo(5)]);
  add("INSERT INTO github_runs (repo, run_id, name, status, conclusion, created_at, updated_at) VALUES ('r', ?, 'ci', 'completed', 'success', ?, ?)", [1, daysAgo(92), daysAgo(91)], [2, daysAgo(2), daysAgo(2)]);
  add("INSERT INTO insights (ts, summary) VALUES (?, 's')", [daysAgo(91)], [daysAgo(1)]);
  pruneOldData();
  const count = (t) => db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
  assert.deepEqual(["session_run_events", "session_runs", "github_runs", "insights"].map(count), [1, 1, 1, 1]);
});

test("a transcript's watermark goes with the transcript", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "miner-"));
  try {
    const kept = path.join(dir, "kept.jsonl");
    fs.writeFileSync(kept, "{}\n");
    setMeta(`sessionMiner:${kept}`, JSON.stringify({ size: 3 }));
    setMeta(`sessionMiner:${path.join(dir, "gone.jsonl")}`, JSON.stringify({ size: 9 }));
    assert.equal(pruneWatermarks(), 1);
    assert.ok(getMeta(`sessionMiner:${kept}`));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
