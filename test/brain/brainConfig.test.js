// A brain module runs on its config block over the Settings schema's defaults (core/settingsSchema.js brainConfig). A
// missing block was a module switched off while Settings showed it on: no fresh install has brain blocks, and on one PC
// the session miner, the memory sync and the reflection never ran from 2026-11-29 to 12-01.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { getConfig } from "../../core/config.js";
import { SETTINGS, brainConfig, lookup } from "../../core/settingsSchema.js";
import { getModules, moduleConfig } from "../../brain/scheduler.js";

const BLOCKS = ["brainReflection", "brainMemorySync", "brainProactive", "brainSessionMiner"];

test("a config without brain blocks runs every module on the schema's defaults", async () => {
  const cfg = getConfig();
  for (const b of BLOCKS) assert.ok(!Object.hasOwn(cfg, b), `the test config has no ${b}`);
  for (const [name, entry] of Object.entries(await getModules())) {
    if (entry.impl.plugin) continue;
    assert.equal(moduleConfig(entry)?.enabled, true, name);
  }
  assert.equal(brainConfig("brainMemorySync").intervalSeconds, 43200);
  assert.equal(brainConfig("brainReflection").intervalSeconds, 14400);
  assert.equal(brainConfig("brainReflection").runRetentionDays, 7);
  assert.equal(brainConfig("brainProactive").triggerDebounceMs, 180000);
  assert.deepEqual([brainConfig("brainSessionMiner").intervalSeconds, brainConfig("brainSessionMiner").maxFilesPerCycle], [0, 4]);
});

test("a model left unset follows the setting the code falls back to", () => {
  const cfg = { model: "claude-opus-5-5", fastModel: "claude-sonnet-5-5" };
  assert.equal(brainConfig("brainReflection", cfg).model, "claude-sonnet-5-5");
  assert.equal(brainConfig("brainSessionMiner", cfg).model, "claude-sonnet-5-5");
  assert.equal(brainConfig("brainProactive", cfg).model, "claude-opus-5-5");
  assert.equal(brainConfig("brainMemorySync", cfg).evalModel, "claude-opus-5-5");
  // Neither set: the main model's own default.
  assert.equal(brainConfig("brainProactive", {}).model, "claude-sonnet-5-5");
  assert.equal(brainConfig("brainProactive", { brainProactive: { model: "claude-haiku-5-5" } }).model, "claude-haiku-5-5");
});

test("an explicit enabled: false switches a module off; saved keys win, the rest keep their defaults", async (t) => {
  const cfg = getConfig();
  cfg.brainSessionMiner = { enabled: false, maxFilesPerCycle: 9 };
  t.after(() => { delete cfg.brainSessionMiner; });
  const modules = await getModules();
  assert.equal(moduleConfig(modules.sessionMiner), null);
  const miner = brainConfig("brainSessionMiner");
  assert.deepEqual([miner.enabled, miner.maxFilesPerCycle, miner.idleMinutes], [false, 9, 30]);
  assert.equal(moduleConfig(modules.memorySync)?.enabled, true, "the others run on");
});

test("a sub-block stays as the config has it: no quiet hours, no facts from reflection", () => {
  assert.equal(brainConfig("brainProactive", {}).muteWindow, undefined);
  assert.equal(brainConfig("brainReflection", {}).memoryExtraction, undefined);
  assert.equal(SETTINGS.find((e) => e.path === "brainReflection.memoryExtraction.enabled").default, false);
  const on = { brainReflection: { memoryExtraction: { enabled: true } } };
  assert.deepEqual(brainConfig("brainReflection", on).memoryExtraction, { enabled: true });
});

test("the example config's brain blocks say what the schema says", () => {
  const example = JSON.parse(fs.readFileSync(new URL("../../config/defaults.example.json", import.meta.url), "utf8"));
  for (const b of BLOCKS) {
    assert.equal(example[b]?.enabled, true, `${b} in the example`);
    for (const e of SETTINGS.filter((s) => s.path.startsWith(`${b}.`))) {
      const { found, value } = lookup(example, e.path);
      if (found) assert.deepEqual(value, e.default, e.path);
    }
  }
});
