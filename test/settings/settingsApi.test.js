// Settings (api/settings.js): the whole state read, changes checked whole before any is saved, null as the way back to
// the default, the keys read only at start named until a restart, the connections without a secret in them. Under
// node --test core/config.js keeps every save in memory (persistConfig), so data/config.json stays as it is — the test
// checks that too, and puts the config back as it found it.
import { test, after, mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import express from "express";
import { getConfig, persistConfig } from "../../core/config.js";
import { GROUPS, SETTINGS, KNOWN_MODELS } from "../../core/settingsSchema.js";
import createSettingsRouter, { connections } from "../../api/settings.js";

// The saves' own lines (🚀 Feature …, 🔇 Silent mode …) kept off stdout: written next to the runner's stream, they broke
// its parse now and then ("Unable to deserialize cloned data", Node 22.17) and failed the file without a failed test.
mock.method(console, "log", () => {});

const cfg = getConfig();
const saved = structuredClone(cfg);
cfg.scanTeamsMessages ??= {};
cfg.brainProactive ??= {};
const app = express();
app.use(express.json());
app.use("/api", createSettingsRouter({ copilotModels: async () => [] })); // no Copilot started under test
const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
after(() => { server.close(); persistConfig(saved); });
const base = `http://127.0.0.1:${server.address().port}/api/settings`;
const read = async () => (await fetch(base)).json();
const patch = (changes) => fetch(base, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ changes }) });
const setting = (state, path) => state.settings.find((s) => s.path === path);

test("the state: the groups, every setting with its value, the models", async () => {
  delete cfg.scanTeamsMessages?.maxReplyAgeMinutes;
  cfg.deep = { ...cfg.deep, mode: "manual" };
  const s = await read();
  assert.deepEqual(s.groups, GROUPS);
  assert.deepEqual(s.models, KNOWN_MODELS);
  assert.ok(Array.isArray(s.restartPending));
  assert.equal(s.settings.length, SETTINGS.length);
  for (const e of s.settings) assert.ok("value" in e && typeof e.isDefault === "boolean", e.path);
  assert.deepEqual([setting(s, "scanTeamsMessages.maxReplyAgeMinutes").value, setting(s, "scanTeamsMessages.maxReplyAgeMinutes").isDefault], [10, true]);
  assert.deepEqual([setting(s, "deep.mode").value, setting(s, "deep.mode").isDefault], ["manual", false]);
  const reply = setting(s, "scanTeamsMessages.dryRun");
  assert.deepEqual([reply.group, reply.section, reply.type, reply.default, reply.secret], ["plugins", "Replies", "bool", false, false]);
});

test("a missing model follows the setting it falls back to", async () => {
  delete cfg.brainSessionMiner?.model;
  cfg.fastModel = "claude-fable-5-1";
  const miner = setting(await read(), "brainSessionMiner.model");
  assert.deepEqual([miner.value, miner.isDefault], ["claude-fable-5-1", true]);
});

test("valid changes are saved, in memory only, and the answer is the new state", async () => {
  const res = await patch({ "remote.publicUrl": "https://settings-test.example.com", "brainProactive.minSeverityForVoice": "high", "scanTeamsMessages.mentions": ["@kepler", "@j"], "maxTurns": 12 });
  assert.equal(res.status, 200);
  const s = await res.json();
  assert.equal(cfg.remote.publicUrl, "https://settings-test.example.com");
  assert.equal(cfg.brainProactive.minSeverityForVoice, "high");
  assert.deepEqual(cfg.scanTeamsMessages.mentions, ["@kepler", "@j"]);
  assert.equal(cfg.maxTurns, 12);
  assert.equal(setting(s, "maxTurns").value, 12);
  assert.ok(!s.restartPending.includes("remote.publicUrl"), "read live — no restart");
  if (fs.existsSync("data/config.json")) assert.doesNotMatch(fs.readFileSync("data/config.json", "utf8"), /settings-test\.example\.com/);
});

test("one change that does not fit refuses them all, each wrong one with why", async () => {
  cfg.brainProactive.minSeverityForVoice = "med";
  const res = await patch({
    "brainProactive.minSeverityForVoice": "low", "maxTurns": 0, "deep.mode": "sometimes", "scanTeamsMessages.mentions": ["", "x"],
    "fastModel": "", "silentMode": "yes", "nope.key": 1,
  });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error, "INVALID");
  assert.deepEqual(Object.keys(body.errors).sort(), ["deep.mode", "fastModel", "maxTurns", "nope.key", "scanTeamsMessages.mentions", "silentMode"]);
  assert.equal(body.errors["nope.key"], "unknown setting");
  assert.equal(cfg.brainProactive.minSeverityForVoice, "med", "nothing saved");
  assert.equal((await patch({})).status, 400);
  assert.equal((await fetch(base, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ changes: ["maxTurns"] }) })).status, 400);
});

test("a pair that must fit is checked as the save would leave it: the Holodeck's model and thinking", async () => {
  delete cfg.holodeck;
  let res = await patch({ "holodeck.model": "claude-opus-5-5" });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).errors["holodeck.model"], "Opus 5.5 always thinks: Low at the least");
  res = await patch({ "holodeck.model": "claude-opus-5-5", "holodeck.thinking": "low" });
  assert.equal(res.status, 200);
  assert.deepEqual(cfg.holodeck, { model: "claude-opus-5-5", thinking: "low" });
  res = await patch({ "holodeck.thinking": null });
  assert.equal(res.status, 400, "the default (off) does not go with Opus 5.5");
  assert.match((await res.json()).errors["holodeck.thinking"], /always thinks/);
  delete cfg.holodeck;
});

test("null resets: the key goes, the default comes back; a key not there stays not there", async () => {
  cfg.deep = { ...cfg.deep, maxTurns: 99 };
  delete cfg.scanTeamsMessages.maxReplyAgeMinutes;
  const muteWindow = cfg.brainProactive.muteWindow;
  delete cfg.brainProactive.muteWindow;
  const res = await patch({ "deep.maxTurns": null, "scanTeamsMessages.maxReplyAgeMinutes": null, "brainProactive.muteWindow.startHour": null });
  assert.equal(res.status, 200);
  assert.ok(!Object.hasOwn(cfg.deep, "maxTurns"));
  assert.ok(!Object.hasOwn(cfg.scanTeamsMessages, "maxReplyAgeMinutes"));
  assert.ok(!Object.hasOwn(cfg.brainProactive, "muteWindow"), "no mute window made up by a reset");
  const turns = setting(await res.json(), "deep.maxTurns");
  assert.deepEqual([turns.value, turns.isDefault], [60, true]);
  cfg.brainProactive.muteWindow = muteWindow;
});

test("silent mode goes through the route's own function, and back to the default", async () => {
  assert.equal((await patch({ silentMode: true })).status, 200);
  assert.equal(cfg.silentMode, true);
  const s = await (await patch({ silentMode: null })).json();
  assert.ok(!Object.hasOwn(cfg, "silentMode"));
  assert.deepEqual([setting(s, "silentMode").value, setting(s, "silentMode").isDefault], [false, true]);
});

test("a key read only at start is pending until it is back where Kepler started", async () => {
  const start = cfg.embeddings?.ollamaUrl;
  let s = await (await patch({ "embeddings.ollamaUrl": "http://127.0.0.1:11435" })).json();
  assert.ok(s.restartPending.includes("embeddings.ollamaUrl"));
  s = await (await patch({ "embeddings.ollamaUrl": start ?? null })).json();
  assert.ok(!s.restartPending.includes("embeddings.ollamaUrl"));
});

test("a feature turned on whose task did not start with Kepler is pending; turned off again, it is not", async () => {
  cfg.gitActivity = { ...cfg.gitActivity, enabled: false };
  let s = await (await patch({ "gitActivity.enabled": true })).json();
  assert.equal(cfg.gitActivity.enabled, true, "saved through /feature's function");
  assert.ok(s.restartPending.includes("gitActivity.enabled"), "no git-activity task runs in this process");
  s = await (await patch({ "gitActivity.enabled": false })).json();
  assert.equal(cfg.gitActivity.enabled, false);
  assert.ok(!s.restartPending.includes("gitActivity.enabled"));
});

test("the connections: the core's and each plugin's keys, ok or not in a few words — never a secret", async () => {
  const names = ["ANTHROPIC_API_KEY", "VOYAGE_API_KEY", "OPENAI_API_KEY", "ELEVENLABS_API_KEY", "KEPLER_LAN_TOKEN", "OPENAI_ADMIN_KEY", "ACME_TOKEN"];
  const real = Object.fromEntries(names.map((n) => [n, process.env[n]]));
  const embeddings = cfg.embeddings, voice = cfg.voice;
  after(() => {
    for (const [n, v] of Object.entries(real)) if (v === undefined) delete process.env[n]; else process.env[n] = v;
    cfg.embeddings = embeddings;
    cfg.voice = voice;
  });
  for (const n of names) process.env[n] = `fake-${n.toLowerCase()}-0123456789`;
  cfg.embeddings = { provider: "voyage" };
  cfg.voice = { tts: { provider: "openai" }, stt: { provider: "openai" } };
  const res = await fetch(`${base}/connections`);
  assert.equal(res.status, 200);
  const text = await res.text();
  for (const v of [...names.map((n) => process.env[n]), ...Object.values(real)].filter((v) => v && v.length >= 8)) assert.ok(!text.includes(v), "a secret value went out");
  const list = JSON.parse(text);
  assert.deepEqual(list.filter((c) => c.kind === "core").map((c) => c.id), ["anthropic", "embeddings", "voice", "remote", "openaiCosts"]);
  for (const c of list) {
    assert.equal(typeof c.ok, "boolean", c.id);
    assert.ok(typeof c.detail === "string" && c.detail.length <= 160, c.id);
  }
  assert.ok(list.filter((c) => c.kind === "core").every((c) => c.ok));
  delete process.env.VOYAGE_API_KEY;
  assert.equal((await (await fetch(`${base}/connections`)).json()).find((c) => c.id === "embeddings").ok, false);

  // A plugin's keys: listed only when it declares some; a required one missing says so.
  const acme = { id: "acme-tracker", name: "Acme Tracker", state: "active", enabled: true, secrets: [{ env: "ACME_TOKEN", label: "Token", set: false, required: true }] };
  const quiet = { id: "no-keys", name: "No keys", state: "active", enabled: true, secrets: [] };
  const rows = connections([acme, quiet]).filter((c) => c.kind === "plugin");
  assert.deepEqual(rows.map((c) => [c.id, c.ok]), [["plugin:acme-tracker", false]]);
  assert.match(rows[0].detail, /ACME_TOKEN not set/);
});

test("a plugin with an account is ready only once the owner signed in, and its row offers the sign-in", () => {
  const keys = [{ env: "MUSIC_ID", label: "ID", set: true, required: true }];
  const out = { id: "music", name: "Music", state: "active", enabled: true, secrets: keys, account: { connected: false, detail: "account not connected", connectUrl: "/api/music/connect" } };
  const signedIn = { ...out, id: "music2", account: { connected: true, detail: null, connectUrl: null } };
  const noKeys = { ...out, id: "music3", secrets: [{ ...keys[0], set: false }] };
  const rows = Object.fromEntries(connections([out, signedIn, noKeys]).filter((c) => c.kind === "plugin").map((c) => [c.plugin, c]));
  assert.deepEqual([rows.music.ok, rows.music.connect, rows.music.detail], [false, "/api/music/connect", "1 of 1 set · account not connected"]);
  assert.deepEqual([rows.music2.ok, rows.music2.connect, rows.music2.detail], [true, null, "1 of 1 set · account connected"]);
  assert.deepEqual([rows.music3.ok, rows.music3.connect, rows.music3.detail], [false, null, "MUSIC_ID not set"], "the keys first: no sign-in without them");
});

test("a core connection's own key: saved when it has the right shape, cleared, tested — the value never answered", async () => {
  const real = process.env.OPENAI_ADMIN_KEY;
  after(() => { if (real === undefined) delete process.env.OPENAI_ADMIN_KEY; else process.env.OPENAI_ADMIN_KEY = real; });
  delete process.env.OPENAI_ADMIN_KEY;
  const put = (value) => fetch(`${base}/connections/openaiCosts/key`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ value }) });
  const row = async () => (await (await fetch(`${base}/connections`)).json()).find((c) => c.id === "openaiCosts");
  assert.deepEqual([(await row()).ok, (await row()).key.set], [false, false]);
  assert.equal((await fetch(`${base}/connections/openaiCosts/test`, { method: "POST" })).status, 400, "nothing to test yet");

  const project = await put("sk-proj-fake-0123456789abcdef");
  assert.equal(project.status, 400);
  assert.match((await project.json()).error, /sk-admin-/);
  const admin = "sk-admin-fake-0123456789abcdef";
  const res = await put(admin);
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.ok(!text.includes(admin));
  assert.deepEqual(JSON.parse(text), { ok: true, set: true });
  assert.equal(process.env.OPENAI_ADMIN_KEY, admin);
  assert.deepEqual([(await row()).ok, (await row()).key.env], [true, "OPENAI_ADMIN_KEY"]);

  assert.deepEqual(await (await put(null)).json(), { ok: true, set: false });
  assert.equal(process.env.OPENAI_ADMIN_KEY, undefined);
  assert.equal((await fetch(`${base}/connections/anthropic/key`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: "{}" })).status, 404);
});
