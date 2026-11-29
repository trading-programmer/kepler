// An atlas run (assistant/atlas/index.js runAtlas) on the synthetic world (synthetic.mjs), written to a temp folder. No
// call to the model: the describer's budget is 0. core/db.js is in memory under node --test.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getConfig } from "../../core/config.js";
import db, { getMeta, lastAtlasRun, readAtlasEdges, readAtlasLinks, readAtlasNodes, setMeta } from "../../core/db.js";
import { runAtlas } from "../../assistant/atlas/index.js";
import { createSyntheticWorld, REPOS } from "./synthetic.mjs";

const atlas = getConfig().atlas;
let root;
before(() => {
  getConfig().atlas = { ...atlas, dailyBudgetUsd: 0 };
  root = mkdtempSync(join(tmpdir(), "atlas-run-"));
  createSyntheticWorld(root);
});
after(() => {
  getConfig().atlas = atlas;
  rmSync(root, { recursive: true, force: true });
});
const run = (o) => runAtlas({ root, repos: REPOS, shouldContinue: () => false, backtest: false, ...o });

// The daily run waits for one that fetched (background.js atlasTick).
test("a run that fetched says so; one off the network does not", async () => {
  await run({ fetch: false });
  assert.ok(getMeta("atlas:lastRunAt"));
  assert.equal(getMeta("atlas:lastFetchedAt"), null);
  await run({ fetch: true }); // the synthetic repos have no origin: the fetch fails, as one can on the network
  assert.equal(getMeta("atlas:lastFetchedAt"), getMeta("atlas:lastRunAt"));
});

// On 11-15 a run took 185 s, its build 49 s: the rest showed nowhere.
test("a build's stats say how long each phase of the run took", async () => {
  setMeta("atlas:builtFrom", "another build"); // the first test's runs built it already
  await run({ fetch: false });
  const { phases } = lastAtlasRun().stats;
  assert.deepEqual(Object.keys(phases).sort(), ["build", "fetch", "heads", "llm", "swap", "total"]);
  for (const [k, v] of Object.entries(phases)) assert.ok(typeof v === "number" && v >= 0, `${k}: ${v}`);
  const sum = Object.entries(phases).filter(([k]) => k !== "total").reduce((s, [, v]) => s + v, 0);
  assert.ok(Math.abs(phases.total - sum) < 0.05, `total ${phases.total}, phases ${sum}`);
});

// The worker builds the graph, links the facts and writes its file; the main thread only puts it in (the
// rows handed back whole held the loop 15.1 s while it decoded them). A reader meanwhile sees the old atlas whole.
test("while a run builds and writes, a reader sees the old atlas whole, then the new one", async () => {
  setMeta("atlas:builtFrom", "another build");
  const look = () => `${getMeta("atlas:graphFile")} ${readAtlasNodes().length}/${readAtlasEdges().length}/${readAtlasLinks().length}`;
  const before = look(), seen = new Set();
  let reading = true;
  const reader = () => { if (!reading) return; seen.add(look()); setImmediate(reader); };
  setImmediate(reader);
  await run({ fetch: false });
  reading = false;
  const after = look();
  assert.notEqual(after.split(" ")[0], before.split(" ")[0], "a graph file of its own");
  assert.ok(Number(after.split(" ")[1].split("/")[0]) > 0);
  assert.ok(seen.has(before), "the old atlas while the worker built");
  assert.deepEqual([...seen].filter((x) => x !== before && x !== after), []);
});

// Written again with nothing changed, the graph held the main thread for 51 s.
test("the same heads and the same code: the run keeps the graph; a new commit builds it again", async () => {
  await run({ fetch: false });
  db.prepare("UPDATE atlas_nodes SET activation = -1").run(); // a mark a build's write would wipe
  const marked = () => db.prepare("SELECT COUNT(*) AS n FROM atlas_nodes WHERE activation = -1").get().n;
  const before = marked();
  assert.ok(before > 0);

  const kept = await run({ fetch: false });
  assert.equal(kept.unchanged, true);
  assert.equal(marked(), before, "nothing written");

  const api = join(root, "api"), at = "2026-11-12T09:00:00+01:00";
  writeFileSync(join(api, "src/Api/Services/CaseService.cs"), "namespace Api.Services { public class CaseService { } }\n");
  execFileSync("git", ["-C", api, "commit", "-q", "-am", "SYN-9 Rework the case service"], { env: { ...process.env,
    GIT_AUTHOR_NAME: "Alice Example", GIT_AUTHOR_EMAIL: "alice@example.com", GIT_AUTHOR_DATE: at,
    GIT_COMMITTER_NAME: "Alice Example", GIT_COMMITTER_EMAIL: "alice@example.com", GIT_COMMITTER_DATE: at } });
  execFileSync("git", ["-C", api, "update-ref", "refs/remotes/origin/main", "main"]); // the fetch brought it
  const built = await run({ fetch: false });
  assert.equal(built.unchanged, undefined);
  assert.equal(marked(), 0, "built and written again");
});

// A build's week, the weeks before and the decay count from its day: kept on the same heads, the graph aged — the code
// signals' "bursts this week" were 2 days old. A kept run copied the build's figures as if it had built.
test("the graph is kept only while its build is at most 2 days old, and a kept run says it built nothing", async () => {
  setMeta("atlas:builtFrom", "another build");
  await run({ fetch: false });
  const builtAt = getMeta("atlas:builtAt");
  assert.ok(Date.now() - Date.parse(builtAt) < 60_000);
  assert.equal((await run({ fetch: false })).unchanged, true);
  const { stats } = lastAtlasRun();
  assert.deepEqual([stats.skipped, stats.builtAt, stats.seconds, stats.units, Object.keys(stats.phases)], [true, builtAt, undefined, undefined, ["fetch", "heads", "total"]]);
  setMeta("atlas:builtAt", new Date(Date.now() - 2.1 * 86_400_000).toISOString());
  assert.equal((await run({ fetch: false })).unchanged, undefined, "built again");
  assert.ok(Date.now() - Date.parse(getMeta("atlas:builtAt")) < 60_000);
  assert.equal(lastAtlasRun().stats.skipped, undefined);
});
