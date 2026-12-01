// The Teams plugin's persona-adapt task: once a day when due (core/daily.js), like the other daily jobs. Its first run
// had been 24 h after each start, and no start lived that long (2026-12-01: never ran). In-memory database; with no
// draft corrections the adaptation makes no LLM call.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { createContext } from "../../core/pluginContext.js";
import { getConfig } from "../../core/config.js";
import { getMeta, setMeta, deleteMeta } from "../../core/db.js";

const dir = fileURLToPath(new URL("../../plugins/teams/", import.meta.url));
const ctx = createContext({ manifest: JSON.parse(fs.readFileSync(`${dir}plugin.json`, "utf8")), dir, builtin: true });
await (await import("../../plugins/teams/server.js")).default(ctx);
const task = ctx.contributions.tasks.find((t) => t.name === "teams:persona-adapt");

const H = 3600_000;
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const reset = () => { for (const k of ["personaAdapt:lastRunAt", "personaAdapt:dueAt"]) deleteMeta(k); };

test("it is looked at every ten minutes from ten minutes after the start, not first a day after it", () => {
  assert.equal(task.every, 600);
  assert.equal(task.delay, 600);
  assert.equal(task.requiresClaude, true);
});

test("run within 20 h of the last: nothing, not even due", async () => {
  reset();
  const last = ago(H);
  setMeta("personaAdapt:lastRunAt", last);
  await task.run();
  assert.equal(getMeta("personaAdapt:lastRunAt"), last);
  assert.equal(getMeta("personaAdapt:dueAt"), null);
});

test("due two hours and more: it adapts and counts the day's run", async () => {
  reset();
  setMeta("personaAdapt:lastRunAt", ago(23 * H));
  setMeta("personaAdapt:dueAt", ago(3 * H));
  const before = Date.now();
  await task.run();
  assert.ok(Date.parse(getMeta("personaAdapt:lastRunAt")) >= before, "the run is recorded");
  assert.equal(getMeta("personaAdapt:dueAt"), null);
});

test("switched off: not looked at", async () => {
  reset();
  getConfig().personaAdapt = { enabled: false };
  try { await task.run(); } finally { delete getConfig().personaAdapt; }
  assert.equal(getMeta("personaAdapt:lastRunAt"), null);
  assert.equal(getMeta("personaAdapt:dueAt"), null);
});
