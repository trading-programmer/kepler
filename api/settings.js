// api/settings.js — Settings: every switch and number of data/config.json that Kepler reads, as core/settingsSchema.js
// describes it, plus each plugin's own manifest settings (config plugins.<id>.<key>), read and saved here. A save is
// checked whole before anything is written — one wrong value refuses the lot — and answered with the whole state
// again, so the page shows what is saved, not what it sent. Next to it, the connections: what each one needs and
// whether it has it, never a value.

import express from "express";
import { isDeepStrictEqual } from "node:util";
import { getConfig, patchConfig } from "../core/config.js";
import { language } from "../core/identity.js";
import { keplerOne } from "../assistant/one/index.js";
import { GROUPS, SETTINGS, KNOWN_MODELS, settingError, optionsOf, lookup, effective } from "../core/settingsSchema.js";
import { pluginSummaries } from "../core/plugins.js";
import { isSecretSet, setSecret, deleteSecret } from "../core/secrets.js";
import { apiKey } from "../core/setup.js";
import { checkOpenAICosts } from "../core/openaiCosts.js";
import { bgHealth } from "../background.js";
import { updateState } from "../core/updates.js";
import { setFeature, setSilentMode } from "./system.js";
import { copilotModelsHere } from "../assistant/agents/copilotModels.js";
import { setSttProvider, sttProvider } from "../assistant/stt.js";
import { offlineStt } from "../assistant/sttLocal.js";
import { setTtsProvider, ttsConfig } from "../assistant/tts.js";
import { localTts } from "../assistant/ttsLocal.js";
import { dropWait, mustWait, settleWaits, voiceToSpeak, waitFor, waiting } from "../assistant/voiceWaits.js";

// A plugin's manifest settings as schema entries (group "plugins", in its panel): config plugins.<id>.<key>, read
// fresh by the plugin (ctx.settings()), so none waits for a restart. One kept at a path the schema has (a built-in
// plugin's own switch, as mail-calendar's provider) is the schema's: listed once, in the schema's place — its copy here
// saved plugins.<id>.<key>, which the plugin never read while the path held a value.
export function pluginSettingEntries(summaries, { schemaPaths = new Set() } = {}) {
  return summaries.flatMap((p) => (p.settings ?? []).filter((s) => !(s.path && schemaPaths.has(s.path))).map((s) => {
    const options = s.options?.map((o) => (o !== null && typeof o === "object" ? o : { value: o, label: String(o) }));
    if (s.type === "select" && !options?.length) throw new Error(`plugin ${p.id}: setting "${s.key}" is a select without options`);
    // Shown only while a model setting of the plugin's that offers Copilot is the provider's (a budget in its unit).
    let shownFor = null;
    if (s.shownFor) {
      const model = (p.settings ?? []).find((m) => m.key === s.shownFor.model);
      if (!(model?.type === "model" && model.copilot === true) || !["claude", "copilot"].includes(s.shownFor.provider)) {
        throw new Error(`plugin ${p.id}: setting "${s.key}" is shownFor { model: <a model setting with copilot: true>, provider: "claude" | "copilot" }`);
      }
      shownFor = { path: `plugins.${p.id}.${model.key}`, provider: s.shownFor.provider };
    }
    return {
      path: `plugins.${p.id}.${s.key}`, group: "plugins", section: "Settings", plugin: p.id, label: s.label, help: s.help ?? "",
      type: s.type, default: s.default ?? null, ...(options && { options }),
      ...(s.min !== undefined && { min: s.min }), ...(s.max !== undefined && { max: s.max }), ...(s.step !== undefined && { step: s.step }), ...(s.unit !== undefined && { unit: s.unit }),
      advanced: s.advanced === true, restart: false, secret: false, ...(s.type === "model" && s.copilot === true && { copilot: true }),
      ...(shownFor && { shownFor }),
    };
  }));
}

// The entries Settings has now: the schema's and the plugins' (discovered once, at start).
function allEntries() {
  return [...SETTINGS, ...pluginSettingEntries(pluginSummaries(), { schemaPaths: new Set(SETTINGS.map((e) => e.path)) })];
}
const byPathOf = (entries) => new Map(entries.map((e) => [e.path, e]));

// The routes that do more than save the key: a feature's switch starts or stops its background task with it; silent
// mode also stops the voice mid-sentence; listening and speech load or let go of the offline recognizer and voice.
const VIA = {
  "/feature": (entry, value) => setFeature(entry.path.split(".")[0], value),
  "/silent": (entry, value) => setSilentMode(value),
  "/stt": (entry, value) => setSttProvider(value),
  "/tts": (entry, value) => setTtsProvider(value),
};

// A config patch for patchConfig: { "a.b": v } as { a: { b: v } }.
function setAt(patch, path, value) {
  const keys = path.split(".");
  let node = patch;
  for (const key of keys.slice(0, -1)) node = node[key] ??= {};
  node[keys.at(-1)] = value;
}

// The paths changed here since this process started that it only reads at startup: path → the value it started on.
// Changed back to that value, a path needs no restart any more. A switch whose background task is registered only at
// boot needs one when it is turned on and the task is not there (it was off when Kepler started).
const restartBase = new Map();

function trackRestart(entry, before, now) {
  const base = restartBase.has(entry.path) ? restartBase.get(entry.path) : before;
  if (isDeepStrictEqual(now, base)) restartBase.delete(entry.path);
  else if (restartBase.has(entry.path) || entry.restart || (entry.task && now === true && !bgHealth[entry.task])) restartBase.set(entry.path, base);
}

function settingsState(copilotModels = []) {
  const cfg = getConfig();
  const entries = allEntries(), byPath = byPathOf(entries);
  return {
    groups: GROUPS,
    // check is code: it stays here, as options do that are read when asked for.
    settings: entries.map(({ check, ...entry }) => ({ ...entry, ...(entry.options && { options: optionsOf(entry) }), value: effective(cfg, entry, byPath), isDefault: !lookup(cfg, entry.path).found })),
    restartPending: [...restartBase.keys()],
    updates: updateState(),
    waits: waiting(), // path → value: chosen, and saved once its download is done
    models: KNOWN_MODELS,
    // [{ id, label, usage }] for the fields with copilot: true; empty without Copilot here.
    copilotModels,
  };
}

// Checked whole: { path: why } for every change that would not do, empty when all would. An entry's check sees the
// values the save would leave, so a pair that must fit (the Holodeck's model and thinking) can change together.
function changeErrors(changes, byPath) {
  const cfg = getConfig();
  const next = (path) => (Object.hasOwn(changes, path) ? changes[path] ?? byPath.get(path).default : effective(cfg, byPath.get(path), byPath));
  const errors = {};
  for (const [path, value] of Object.entries(changes)) {
    const entry = byPath.get(path);
    if (!entry) errors[path] = "unknown setting";
    else {
      const why = (value !== null && settingError(entry, value)) || entry.check?.(next(path), next);
      if (why) errors[path] = why;
    }
  }
  return errors;
}

// Saves checked changes. null resets a setting: its key deleted, where there is one. A `via` setting goes through its
// route's function (on a reset with the default, then its key deleted too); the rest in one patchConfig.
function applyChanges(changes, byPath) {
  const cfg = getConfig();
  const entries = Object.keys(changes).map((path) => byPath.get(path));
  const before = new Map(entries.map((e) => [e.path, structuredClone(effective(cfg, e, byPath))]));
  const plain = {};
  const resets = {};
  for (const entry of entries) {
    const value = changes[entry.path];
    if (entry.via) {
      if (value === null && lookup(cfg, entry.path).found) setAt(resets, entry.path, null);
    } else if (value !== null || lookup(cfg, entry.path).found) setAt(plain, entry.path, value);
  }
  if (Object.keys(plain).length) patchConfig(plain);
  for (const entry of entries.filter((e) => e.via)) VIA[entry.via](entry, changes[entry.path] ?? entry.default);
  if (Object.keys(resets).length) patchConfig(resets);
  const after = getConfig();
  for (const entry of entries) trackRestart(entry, before.get(entry.path), effective(after, entry, byPath));
}

const truthy = (v) => /^(1|true)$/i.test(String(v ?? "").trim());
// Claude through a cloud of its own: the Claude CLI's environment variables (documented, not set up here).
const CLOUDS = [["CLAUDE_CODE_USE_BEDROCK", "Amazon Bedrock"], ["CLAUDE_CODE_USE_VERTEX", "Google Vertex AI"], ["CLAUDE_CODE_USE_FOUNDRY", "Microsoft Foundry"]];
const EMBEDDERS = { voyage: ["Voyage", "VOYAGE_API_KEY"], openai: ["OpenAI", "OPENAI_API_KEY"], ollama: ["Ollama", null], local: ["this computer", null] };
const SPEAKERS = { openai: ["OpenAI", "OPENAI_API_KEY"], elevenlabs: ["ElevenLabs", "ELEVENLABS_API_KEY"], local: ["this computer (offline)", null], none: ["off", null] };
const LISTENERS = { openai: ["OpenAI", "OPENAI_API_KEY"], local: ["this computer (offline)", null], none: ["off", null] };

// The core connections whose key is set right here (Settings › Connections), each with its check: id → { env, label,
// help, prefix, check(key) }. The other core keys come from the setup wizard.
const CONNECTION_KEYS = {
  openaiCosts: {
    env: "OPENAI_ADMIN_KEY", label: "OpenAI Admin key", prefix: "sk-admin-",
    help: "OpenAI Admin key — reads this month's costs; create it under your organization's settings",
    check: (key, fetch) => checkOpenAICosts(key, { fetch }),
  },
};

function connectionKey(id) {
  if (!Object.hasOwn(CONNECTION_KEYS, id)) throw Object.assign(new Error(`no connection "${id}" takes a key here`), { status: 404 });
  return CONNECTION_KEYS[id];
}

function providerOf(table, value, path) {
  if (!Object.hasOwn(table, value)) throw new Error(`${path} is "${value}": one of ${Object.keys(table).join(", ")}, please`);
  return table[value];
}

// The connections: Kepler's own (Claude, embeddings, voice, remote access), then each plugin that declares secrets —
// { id, kind: "core" | "plugin", label, ok, detail, optional?, plugin?, state?, open?, key? }, never a value. open names the
// group of Settings where it is set up; key ({ env, label, help, set }) a key entered on the row itself.
export function connections(summaries = pluginSummaries()) {
  const cfg = getConfig();
  const key = (name) => (isSecretSet(name) ? `${name} set` : `${name} not set`);

  const cloud = CLOUDS.find(([env]) => truthy(process.env[env]));
  const anthropic = isSecretSet("ANTHROPIC_API_KEY");
  const rows = [{
    id: "anthropic", kind: "core", label: "Claude", ok: anthropic || !!cloud,
    detail: cloud ? `through ${cloud[1]} (the Claude CLI's own environment)` : anthropic ? "ANTHROPIC_API_KEY set" : "ANTHROPIC_API_KEY not set: the setup (/setup) asks for it",
  }];

  const emb = cfg.embeddings ?? {};
  const [embName, embKey] = providerOf(EMBEDDERS, emb.provider ?? "voyage", "embeddings.provider");
  rows.push({
    id: "embeddings", kind: "core", label: "Embeddings", ok: !embKey || isSecretSet(embKey), open: "knowledge",
    detail: embKey ? `${embName} — ${key(embKey)}` : emb.provider === "ollama" ? `Ollama at ${emb.ollamaUrl ?? "http://127.0.0.1:11434"}` : `on ${embName}, no key needed`,
  });

  const [ttsName, ttsKey] = providerOf(SPEAKERS, cfg.voice?.tts?.provider ?? "openai", "voice.tts.provider");
  const listening = cfg.voice?.stt?.provider ?? "openai";
  const [sttName, sttKey] = providerOf(LISTENERS, listening, "voice.stt.provider");
  const part = (what, name, env) => `${what}: ${name}${env ? isSecretSet(env) ? "" : ` (${env} not set)` : ""}`;
  // Offline listening needs no key but its model, and the binding on this computer.
  const offline = listening === "local" ? offlineStt().state() : null;
  const speechWhy = cfg.voice?.tts?.provider === "local" ? localTts().problem(ttsConfig(cfg).voice) : null;
  const offlineWhy = !offline ? null : !offline.support.ok ? "not available on this computer" : offline.state !== "ready" ? "its model is not downloaded" : null;
  rows.push({
    id: "voice", kind: "core", label: "Voice", ok: [ttsKey, sttKey].every((env) => !env || isSecretSet(env)) && !offlineWhy && !speechWhy, open: "voice",
    detail: `${part("speaking", ttsName, ttsKey)}${speechWhy ? ` (${speechWhy})` : ""} · ${part("listening", sttName, sttKey)}${offlineWhy ? ` (${offlineWhy})` : ""}`,
  });

  const token = isSecretSet("KEPLER_LAN_TOKEN");
  const publicUrl = cfg.remote?.publicUrl;
  rows.push({
    id: "remote", kind: "core", label: "Remote access", ok: token, optional: true, open: "remote",
    detail: !token ? "off: only this computer reaches the server — pairing a phone turns it on"
      : publicUrl ? `token set — reached at ${publicUrl}` : "token set — on this computer's local network address",
  });

  const admin = CONNECTION_KEYS.openaiCosts, adminSet = isSecretSet(admin.env);
  rows.push({
    id: "openaiCosts", kind: "core", label: "OpenAI costs", ok: adminSet, optional: true,
    detail: adminSet ? `${admin.env} set` : `off: ${admin.env} not set`,
    key: { env: admin.env, label: admin.label, help: admin.help, set: adminSet },
  });

  for (const p of summaries) {
    const secrets = p.secrets ?? [], account = p.account ?? null;
    if (!secrets.length && !account) continue;
    const missing = secrets.filter((s) => s.required !== false && !s.set);
    const setCount = secrets.filter((s) => s.set).length;
    const keys = !secrets.length ? null : missing.length ? `${missing.map((s) => s.env).join(", ")} not set` : `${setCount} of ${secrets.length} set`;
    // Its keys complete, a plugin with an account (ctx.account) is ready only once the owner signed in to it.
    const signIn = !missing.length && account && !account.connected;
    const what = [keys, account && !missing.length ? account.detail ?? (account.connected ? "account connected" : "account not connected") : null].filter(Boolean).join(" · ");
    rows.push({
      id: `plugin:${p.id}`, kind: "plugin", plugin: p.id, label: p.name, state: p.state, ok: !missing.length && !signIn, open: "plugins",
      connect: signIn ? account.connectUrl : null,
      detail: p.state === "active" ? what : `${p.enabled ? "on after a restart" : "switched off"} · ${what}`,
    });
  }
  return rows;
}

export default function createSettingsRouter({ copilotModels = copilotModelsHere, fetch = globalThis.fetch } = {}) {
  const router = express.Router();
  const copilotFor = (entries) => (entries.some((e) => e.copilot) ? copilotModels() : []);

  router.get("/settings", async (req, res) => {
    try { await keplerOne().look(); res.json(settingsState(await copilotFor(allEntries()))); } catch (e) { res.status(500).json({ error: e.message }); }
  });

  router.patch("/settings", async (req, res) => {
    const changes = req.body?.changes;
    if (changes === null || typeof changes !== "object" || Array.isArray(changes) || !Object.keys(changes).length) {
      return res.status(400).json({ error: "INVALID", errors: { changes: "send { changes: { path: value } } with at least one change" } });
    }
    try {
      const byPath = byPathOf(allEntries());
      // wait: a voice choice whose download is not here yet is kept until it is (assistant/voiceWaits.js), not refused;
      // speaking on this computer takes a voice that can.
      const now = { ...changes }, later = req.body.wait === true ? Object.keys(now).filter((path) => mustWait(path, now[path])) : [];
      for (const path of later) delete now[path];
      const speaks = req.body.wait === true && now["voice.tts.provider"] === "local" ? voiceToSpeak() : null;
      if (speaks) now["voice.tts.localVoice"] ??= speaks;
      const errors = changeErrors(now, byPath);
      if (Object.keys(errors).length) return res.status(400).json({ error: "INVALID", errors });
      if (Object.keys(now).length) applyChanges(now, byPath);
      for (const path of Object.keys(now)) dropWait(path);
      for (const path of later) waitFor(path, () => applyChanges({ [path]: changes[path], ...(path === "voice.tts.provider" && { "voice.tts.localVoice": voiceToSpeak() }) }, byPath));
      res.json(settingsState(await copilotFor([...byPath.values()])));
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // The offline speech model (Settings › Voice): its state, its download — answered at once, its progress read
  // here — and its removal, not while offline listening is the choice.
  router.get("/settings/stt-model", (req, res) => {
    try { settleWaits(); res.json(offlineStt().state()); } catch (e) { res.status(500).json({ error: e.message }); }
  });
  router.post("/settings/stt-model", (req, res) => {
    try {
      const o = offlineStt(), s = o.support();
      if (!s.ok) return res.status(409).json({ error: s.detail });
      o.model.download().catch(() => { /* the status keeps the error */ });
      res.status(202).json(o.state());
    } catch (e) { res.status(e.status ?? 500).json({ error: e.message }); }
  });
  router.delete("/settings/stt-model", async (req, res) => {
    try {
      if (sttProvider() === "local") return res.status(409).json({ error: "Offline listening is the choice: switch Listening to OpenAI or Off first" });
      const o = offlineStt();
      o.release();
      await o.model.remove();
      res.json(o.state());
    } catch (e) { res.status(e.status ?? 500).json({ error: e.message }); }
  });

  // The offline voices (Settings › Voice): what is there and what can be downloaded — the phonemizer they need, with a
  // starter voice or alone ({ voice }) — answered at once, the progress read here; a starter voice removed, not the one
  // that speaks.
  router.get("/settings/tts-voices", (req, res) => {
    try { settleWaits(); res.json(localTts().state()); } catch (e) { res.status(500).json({ error: e.message }); }
  });
  router.post("/settings/tts-voices", (req, res) => {
    try {
      const o = localTts(), s = o.support();
      if (!s.ok) return res.status(409).json({ error: s.detail });
      o.download(req.body?.voice ?? null).catch(() => { /* the status keeps the error */ });
      res.status(202).json(o.state());
    } catch (e) { res.status(e.status ?? 500).json({ error: e.message }); }
  });
  router.get("/settings/tts-voices/:id/example", async (req, res) => {
    try { res.json({ audio: (await localTts().example(req.params.id)).toString("base64") }); } catch (e) { res.status(e.status ?? 500).json({ error: e.message }); }
  });
  router.delete("/settings/tts-voices/:id", async (req, res) => {
    try {
      const conf = ttsConfig();
      if (conf.provider === "local" && conf.voice === req.params.id) return res.status(409).json({ error: "This voice is speaking: pick another one first" });
      res.json(await localTts().remove(req.params.id));
    } catch (e) { res.status(e.status ?? 500).json({ error: e.message }); }
  });

  // The live voices (assistant/liveVoice.js; their state comes with the offline voices'): installed or taken off again.
  router.post("/settings/live-voices", (req, res) => {
    const { live, installLive } = localTts();
    installLive(language()).catch(() => { /* the status keeps the error */ });
    res.status(202).json(live.status());
  });
  router.delete("/settings/live-voices", async (req, res) => {
    try {
      const conf = ttsConfig(), o = localTts();
      if (conf.provider === "local" && o.voices().find((v) => v.id === conf.voice)?.live) return res.status(409).json({ error: "A live voice is speaking: pick another one first" });
      await o.live.remove();
      res.json(o.live.status());
    } catch (e) { res.status(e.status ?? 500).json({ error: e.message }); }
  });
  router.get("/settings/connections", (req, res) => {
    try { res.json(connections()); } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // A core connection's key: { value } saves it (checked for its shape, not against the service), { value: null }
  // clears it. Answered with whether it is set, never the value.
  router.put("/settings/connections/:id/key", (req, res) => {
    try {
      const c = connectionKey(req.params.id), value = req.body?.value;
      if (value === null) deleteSecret(c.env);
      else setSecret(c.env, apiKey(value, c.label, { prefix: c.prefix }));
      res.json({ ok: true, set: isSecretSet(c.env) });
    } catch (e) { res.status(e.status ?? 500).json({ error: e.message }); }
  });

  // Its test: the stored key against the service, { ok, detail }.
  router.post("/settings/connections/:id/test", async (req, res) => {
    try {
      const c = connectionKey(req.params.id), key = process.env[c.env]?.trim();
      if (!key) return res.status(400).json({ error: `${c.env} is not set: paste the key first` });
      res.json(await c.check(key, fetch));
    } catch (e) { res.status(e.status ?? 500).json({ error: e.message }); }
  });

  return router;
}
