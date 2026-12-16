// A model field that offers Copilot too (a plugin's "copilot": true): the "copilot:<id>" value, where Settings takes
// it and where not, the flag carried from the manifest, Copilot's list served with the settings, and the day's Copilot
// requests holding a caller that runs on Copilot while background work runs on Claude.
import { test, after, mock } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { getConfig } from "../../core/config.js";
import { modelChoice } from "../../core/providers.js";
import { SETTINGS, settingError } from "../../core/settingsSchema.js";
import createSettingsRouter, { pluginSettingEntries } from "../../api/settings.js";
import { copilotModelsHere } from "../../assistant/agents/copilotModels.js";
import { claudeReserve, holdForReserve, noteRequests, isReserved, reserveFor } from "../../assistant/claudeReserve.js";
import { agentFor } from "../../assistant/agents/quota.js";

mock.method(console, "log", () => {});
const cfg = getConfig();
const saved = { llm: structuredClone(cfg.llm), copilot: structuredClone(cfg.copilot), budget: structuredClone(cfg.budget) };
after(() => { cfg.llm = saved.llm; cfg.copilot = saved.copilot; cfg.budget = saved.budget; });

test("a model value: copilot:<id> is Copilot's, anything else Claude's", () => {
  assert.deepEqual(modelChoice("copilot:gpt-5.2"), { provider: "copilot", model: "gpt-5.2" });
  assert.deepEqual(modelChoice("copilot:"), { provider: "copilot", model: null });
  assert.deepEqual(modelChoice("claude-sonnet-5-5"), { provider: "claude", model: "claude-sonnet-5-5" });
  assert.deepEqual(modelChoice(""), { provider: "claude", model: null });
  assert.deepEqual(modelChoice(null), { provider: "claude", model: null });
});

test("Settings takes a Copilot model only where the field offers Copilot", () => {
  const core = SETTINGS.find((e) => e.path === "model");
  assert.match(settingError(core, "copilot:gpt-5.2"), /Claude only/);
  assert.equal(settingError(core, "claude-opus-5-5"), null);
  const [field] = pluginSettingEntries([{ id: "watchdog", settings: [{ key: "model", label: "Model", type: "model", default: "", copilot: true }] }]);
  assert.deepEqual([field.path, field.copilot], ["plugins.watchdog.model", true]);
  assert.equal(settingError(field, "copilot:gpt-5.2"), null);
  assert.equal(settingError(field, "claude-haiku-5-5"), null);
  assert.match(settingError(field, "copilot:"), /one of Copilot's models/);
  // A budget bound to the model's provider: its path, and a manifest that names no model offering Copilot refused.
  const manifest = (shownFor) => [{ id: "watchdog", settings: [{ key: "model", label: "Model", type: "model", copilot: true }, { key: "dailyRequests", label: "Requests", type: "number", shownFor }] }];
  assert.deepEqual(pluginSettingEntries(manifest({ model: "model", provider: "copilot" }))[1].shownFor, { path: "plugins.watchdog.model", provider: "copilot" });
  assert.equal("shownFor" in pluginSettingEntries(manifest(undefined))[1], false);
  assert.throws(() => pluginSettingEntries(manifest({ model: "nope", provider: "copilot" })), /shownFor/);
  assert.throws(() => pluginSettingEntries(manifest({ model: "model", provider: "gemini" })), /shownFor/);
  // A select of models (the Holodeck's) takes a Copilot model too; another select does not.
  const holo = SETTINGS.find((e) => e.path === "holodeck.model"), lens = { path: "x", type: "select", options: [{ value: "a" }] };
  assert.equal(settingError(holo, "copilot:gpt-5.2"), null);
  assert.match(settingError(holo, "copilot:"), /must be one of/);
  assert.match(settingError(lens, "copilot:gpt-5.2"), /must be one of/);
  // The flag means something on a model field only.
  const [text] = pluginSettingEntries([{ id: "p", settings: [{ key: "t", label: "T", type: "text", copilot: true }] }]);
  assert.equal("copilot" in text, false);
});

test("the knowledge net's, the plugins' and the session pane's models offer Copilot, the core ones Claude only; Copilot's list comes with the settings", async () => {
  const calls = [];
  const app = express();
  app.use(express.json());
  app.use("/api", createSettingsRouter({ copilotModels: async () => { calls.push(1); return [{ id: "gpt-5.2", label: "GPT-5.2 (1x)", usage: "1x" }]; } }));
  const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
  try {
    const s = await (await fetch(`http://127.0.0.1:${server.address().port}/api/settings`)).json();
    assert.deepEqual(s.settings.filter((e) => e.copilot).map((e) => e.path), ["sessions.asideModel", "sessions.mapModel", "sessions.sketchModel", "sessions.timelineModel", "brainMemorySync.evalModel", "brainSessionMiner.model", "factChecks.model",
      "research.model", "research.deepModel", "mail.triageModel", "spotify.model", "morningBriefing.model", "holodeck.model"]);
    assert.deepEqual([s.copilotModels, calls.length], [[{ id: "gpt-5.2", label: "GPT-5.2 (1x)", usage: "1x" }], 1]);
  } finally { server.close(); }
  assert.deepEqual(await copilotModelsHere({ signedIn: () => null }), []);
  assert.deepEqual(await copilotModelsHere({ signedIn: () => { throw new Error("config.json: unexpected token"); } }), []);
});

test("the day's Copilot requests used hold a caller on Copilot, while background work on Claude goes on", () => {
  cfg.llm = { ...cfg.llm, backgroundProvider: "claude" };
  cfg.copilot = { ...cfg.copilot, dailyRequests: 3 };
  assert.equal(claudeReserve(Date.now(), "copilot"), null);
  noteRequests(3);
  assert.deepEqual([claudeReserve(Date.now(), "copilot").kind, claudeReserve(Date.now(), "copilot").limitRequests], ["requests", 3]);
  assert.equal(claudeReserve(), null);
  assert.doesNotThrow(() => holdForReserve("Watchdog outlier"));
  assert.throws(() => holdForReserve("Watchdog outlier", { provider: "copilot" }), (e) => isReserved(e) && /Copilot is held/.test(e.message));
  assert.doesNotThrow(() => holdForReserve("Watchdog outlier", { provider: "copilot", interactive: true }));
});

test("a caller's hold and agent follow its model: Copilot's for one of Copilot's, else background work's", () => {
  cfg.llm = { ...cfg.llm, backgroundProvider: "claude" };
  cfg.budget = { ...cfg.budget, dailyUsd: 0 }; // Claude's day spent
  try {
    assert.equal(reserveFor("claude-haiku-5-5").kind, "budget");
    assert.equal(reserveFor(null).kind, "budget");
    assert.deepEqual([agentFor("copilot:gpt-5.2"), agentFor("claude-haiku-5-5"), agentFor(null)], ["copilot", "claude", "claude"]);
    cfg.llm = { ...cfg.llm, backgroundProvider: "copilot" };
    assert.deepEqual([agentFor("claude-haiku-5-5"), agentFor(null)], ["copilot", "copilot"]); // runs.js sends them to Copilot
  } finally { cfg.budget = saved.budget; cfg.llm = { ...cfg.llm, backgroundProvider: "claude" }; }
});
