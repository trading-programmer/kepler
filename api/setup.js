// The setup wizard: its page (/setup, the files in setup/) and its API (/api/setup/*). Every step saves as it goes
// (config through patchConfig, keys through core/secrets.js), so the wizard can be left and resumed, and opened again
// from Settings once Kepler runs. Before the setup is complete, page and API answer loopback callers only: a device on
// the network must not configure a fresh Kepler. No answer carries a secret's value, only whether it is set.

import express from "express";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import { getConfig, patchConfig } from "../core/config.js";
import { isSetUp } from "../core/setupState.js";
import { LOOPBACK } from "../core/access.js";
import { parseWorkNetworkTarget, probeWorkNetwork, headStatus, insideBy } from "../core/workNetwork.js";
import { firewallState, allowThroughFirewall } from "../core/firewall.js";
import { serviceStatus, installService } from "../core/service.js";
import { isSecretSet, secretStatus, setSecret } from "../core/secrets.js";
import { pluginSummaries, pluginConfig, settingValue } from "../core/plugins.js";
import { installsSettled } from "../core/pluginDeps.js";
import { DEFAULT_ASSISTANT_NAME } from "../core/identity.js";
import { KEPLER_VERSION } from "../core/version.js";
import {
  CATALOG, DEFAULTS, badRequest, text, oneOf, onlyKeys, modelId, isTimezone, httpUrl, apiKey, absoluteDir,
  checkAnthropic, checkVoyage, checkOpenAI, checkOllama, checkElevenLabs, geocode, checkTools,
  suggestedRoots, findRepos, atlasEntries, atlasPaths, slash, previewSpeech, tailscaleOf, mcpStatus, registerMcp,
  copilotVersion, copilotUser, openCopilotTerminal, copilotMcpStatus, registerCopilotMcp,
} from "../core/setup.js";
import { PROVIDERS } from "../core/providers.js";
import { agent } from "../assistant/agents/index.js";
import { agentModels } from "../assistant/agents/acp.js";
import { keplerOne } from "../assistant/one/index.js";
import { borrowedLabel } from "../assistant/keplers/voice.js";
import { STT_PROVIDERS } from "../assistant/stt.js";
import { offlineStt } from "../assistant/sttLocal.js";
import { localTts } from "../assistant/ttsLocal.js";
import { dropWait, mustWait, settleWaits, voiceToSpeak, waitFor, waiting } from "../assistant/voiceWaits.js";

const SETUP_DIR = fileURLToPath(new URL("../setup/", import.meta.url));
const KEPLER_DIR = fileURLToPath(new URL("../", import.meta.url));
// Changes with every start: the finished wizard waits for a new one before it opens the orbit.
const BOOTED_AT = new Date().toISOString();

const SECRETS = ["ANTHROPIC_API_KEY", "VOYAGE_API_KEY", "OPENAI_API_KEY", "ELEVENLABS_API_KEY", "KEPLER_LAN_TOKEN"];
const MARKABLE_STEPS = ["voice", "listening", "one", "plugins", "phone", "vscode"];
const CLOUD_ENV = { CLAUDE_CODE_USE_BEDROCK: "Amazon Bedrock", CLAUDE_CODE_USE_VERTEX: "Google Vertex AI", CLAUDE_CODE_USE_FOUNDRY: "Microsoft Foundry" };

// The Copilot CLI here: installed (its version) and who is signed in.
const copilotHere = async () => ({ cli: await copilotVersion(), user: copilotUser() });

// Whether Claude can answer with these choices: a cloud provider (its own environment), or a key.
const claudeReady = ({ cloud }) => cloud || isSecretSet("ANTHROPIC_API_KEY");

// The models step as saved, or for a setup from before it (separate Claude and Copilot steps): the Claude step counts
// when Claude still answers — chat and background were on Claude then. A Copilot step alone saved no choice.
function modelsStep(cfg) {
  const steps = cfg.setup?.steps ?? {};
  if (steps.models) return steps.models;
  const old = steps.claude;
  if (!old) return null;
  const choices = { cloud: old.cloud === true };
  return claudeReady(choices) ? { at: old.at, ...choices } : null;
}

// What is wrong with the chosen providers right now, or null: each slot's provider must answer.
async function providersProblem(cfg, { copilot }) {
  const step = modelsStep(cfg);
  if (!step) return "Pick the models first (step 2)";
  const used = new Set([cfg.llm?.chatProvider ?? "claude", cfg.llm?.backgroundProvider ?? "claude"]);
  if (used.has("claude") && !claudeReady({ cloud: step.cloud })) return "Claude does not answer with the saved choice (step 2)";
  if (used.has("copilot")) {
    const c = await copilot();
    if (!c.cli.ok || !c.user) return "GitHub Copilot is not installed and signed in on this computer (step 2)";
  }
  return null;
}

const CSP = [
  "default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self' data:", "media-src 'self' data:", "font-src 'self'",
  "connect-src 'self'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
].join("; ");

// A config section to merge: null removes a key the section has (patchConfig's deepMerge), and is left out where the
// section has no such key, since a section that does not exist yet is assigned whole, nulls and all.
const cfgAt = (...keys) => keys.reduce((o, k) => (o && typeof o === "object" ? o[k] : undefined), getConfig());
const settled = (current, next) => Object.fromEntries(Object.entries(next).filter(([k, v]) => v !== null || current?.[k] !== undefined));

// The two steps whose choice may have to wait for its download: kept by the server until it is there, not by the page.
const WAITING = { voice: "voice.tts.provider", listening: "voice.stt.provider" };
const waitingSteps = () => Object.keys(WAITING).filter((step) => waiting()[WAITING[step]] !== undefined);

// skipped always written: the mark is merged into the one before, and a step skipped once can be done later.
const stepMark = (id, extra = {}) => ({ setup: { steps: { [id]: { at: new Date().toISOString(), skipped: false, ...extra } } } });

// supervised: a supervisor starts Kepler again after exit code 42 (scripts/supervise.js sets KEPLER_SUPERVISED=1);
// without one, finishing stops Kepler and the owner starts it again. fetch, exit, runner: a test's own.
// An OpenAI voice the model has: ballad and verse only on gpt-4o-mini-tts.
function openaiVoice(value, model) {
  const o = CATALOG.tts.openai;
  const voice = oneOf(value, "The OpenAI voice", o.voices);
  if (o.steerableOnly.includes(voice) && !o.models.find((m) => m.id === model)?.steerable) throw badRequest(`The voice ${voice} needs gpt-4o-mini-tts`);
  return voice;
}

// The style instruction (how the voice speaks), only for a model that takes one; empty = none.
function speechStyle(value, model) {
  if (!CATALOG.tts.openai.models.find((m) => m.id === model)?.steerable) return null;
  return text(value, "The speaking style", { max: 400 }) || null;
}

export default function createSetupRouter({
  fetch = globalThis.fetch,
  supervised = process.env.KEPLER_SUPERVISED === "1",
  exit = (code) => setTimeout(() => process.exit(code), 400),
  runner,
  copilot = copilotHere,
  copilotModels = () => agentModels(agent("copilot"), os.homedir()),
  copilotMcpRun,
} = {}) {
  const router = express.Router();
  const state = () => readState({ supervised });

  // Before the setup is complete only this machine may open or drive the wizard.
  const guard = (req, res, next) => {
    if (isSetUp() || LOOPBACK.has(req.socket.remoteAddress)) return next();
    res.status(403).json({ error: "Kepler is not set up yet: open the setup on the computer Kepler runs on (http://localhost/setup on its port)" });
  };
  router.use(["/setup", "/api/setup"], guard);

  router.get("/setup", (req, res) => {
    res.set({ "Content-Security-Policy": CSP, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" });
    res.sendFile(path.join(SETUP_DIR, "index.html"));
  });
  router.use("/setup", express.static(SETUP_DIR, { index: false, redirect: false, setHeaders: (res) => res.set("Cache-Control", "no-cache") }));

  const handle = (fn) => async (req, res) => {
    try {
      res.json(await fn(req));
    } catch (e) {
      if (!e.status || e.status >= 500) console.error(`[setup] ${req.method} ${req.path} failed: ${e.stack ?? e.message}`);
      res.status(e.status ?? 500).json({ error: e.message });
    }
  };

  router.get("/api/setup/state", handle(() => state()));

  router.get("/api/setup/tools", handle((req) => checkTools({ fresh: req.query.fresh === "1", ...(runner ? { runner } : {}) })));

  // The offline speech model for step 5: its state (polled while it downloads) and its download, answered at once.
  router.get("/api/setup/stt-model", handle(() => { settleWaits(); return offlineStt().state(); }));
  router.post("/api/setup/stt-model", handle(() => {
    const o = offlineStt(), s = o.support();
    if (!s.ok) throw Object.assign(new Error(s.detail), { status: 409 });
    o.model.download().catch(() => { /* the status keeps the error */ });
    return o.state();
  }));

  // The offline voices for step 4, the same way: { voice } a starter voice, without one the phonemizer alone.
  router.get("/api/setup/tts-voices", handle(() => { settleWaits(); return localTts().state(); }));
  router.post("/api/setup/tts-voices", handle((req) => {
    const b = onlyKeys(req.body ?? {}, ["voice"]);
    const o = localTts(), s = o.support();
    if (!s.ok) throw Object.assign(new Error(s.detail), { status: 409 });
    o.download(b.voice ?? null).catch(() => { /* the status keeps the error */ });
    return o.state();
  }));

  // Step 1: who the owner is and how the assistant speaks.
  router.put("/api/setup/identity", handle((req) => {
    const b = onlyKeys(req.body, ["ownerName", "assistantName", "language", "timezone", "location", "about"]);
    const identity = {
      ownerName: text(b.ownerName, "Your name", { max: 80, required: true }),
      assistantName: text(b.assistantName, "The assistant's name", { max: 40 }) || DEFAULT_ASSISTANT_NAME,
      language: oneOf(b.language ?? "en", "Language", ["en", "de"]),
      timezone: text(b.timezone, "Timezone", { max: 64, required: true }),
      about: text(b.about, "About you", { max: 2000, multiline: true }),
      location: null,
    };
    if (!isTimezone(identity.timezone)) throw badRequest(`Unknown timezone: ${identity.timezone}`);
    if (b.location != null) {
      const l = onlyKeys(b.location, ["name", "lat", "lon"], "location");
      const name = text(l.name, "Home town", { max: 120, required: true });
      if (!Number.isFinite(l.lat) || l.lat < -90 || l.lat > 90 || !Number.isFinite(l.lon) || l.lon < -180 || l.lon > 180) throw badRequest("The home town's coordinates are out of range");
      identity.location = { name, lat: l.lat, lon: l.lon };
    }
    patchConfig({ identity: settled(cfgAt("identity"), identity), ...stepMark("identity") });
    console.log("[setup] saved: identity");
    return state();
  }));

  // Step 2: the models — how Claude is reached (a key, or a cloud provider through Claude Code's own environment), and
  // who answers the chat and the background work, on which model, within which daily budget. Neither provider is
  // required; each slot's must answer.
  router.put("/api/setup/models", handle(async (req) => {
    const b = onlyKeys(req.body, ["apiKey", "cloud", "chatProvider", "chatModel", "backgroundProvider", "backgroundModel", "dailyUsd", "dailyRequests"]);
    if (b.cloud !== undefined && typeof b.cloud !== "boolean") throw badRequest("cloud must be true or false");
    const cloud = b.cloud === true;
    const chatProvider = oneOf(b.chatProvider ?? "claude", "The chat's provider", PROVIDERS);
    const backgroundProvider = oneOf(b.backgroundProvider ?? "claude", "The background's provider", PROVIDERS);
    // On Copilot an empty model leaves the pick to Copilot (core/providers.js).
    const model = (provider, value, fallback, name) => (provider === "claude" ? modelId(value ?? fallback, name) : value ? modelId(value, name) : null);
    const chatModel = model(chatProvider, b.chatModel, DEFAULTS.model, "Chat model");
    const backgroundModel = model(backgroundProvider, b.backgroundModel, DEFAULTS.fastModel, "Background model");
    const key = b.apiKey ? apiKey(b.apiKey, "The Anthropic API key", { prefix: "sk-ant-" }) : null;
    const patch = { llm: { chatProvider, backgroundProvider }, copilot: {}, budget: {} };
    if (backgroundProvider === "claude") {
      const dailyUsd = b.dailyUsd ?? DEFAULTS.dailyUsd;
      if (typeof dailyUsd !== "number" || !Number.isFinite(dailyUsd) || dailyUsd < 0 || dailyUsd > 1000) throw badRequest("The daily budget must be a number from 0 to 1000 (USD)");
      patch.budget.dailyUsd = dailyUsd;
    } else {
      const dailyRequests = b.dailyRequests ?? DEFAULTS.dailyRequests;
      if (!Number.isInteger(dailyRequests) || dailyRequests < 0 || dailyRequests > 10000) throw badRequest("The daily premium requests must be a whole number from 0 to 10000");
      patch.copilot.dailyRequests = dailyRequests;
    }
    const used = new Set([chatProvider, backgroundProvider]);
    if (used.has("claude") && !key && !claudeReady({ cloud })) {
      throw badRequest("An Anthropic API key is needed for Claude, unless you use Claude through Amazon Bedrock, Google Vertex AI or Microsoft Foundry");
    }
    if (used.has("copilot")) {
      const c = await copilot();
      if (!c.cli.ok) throw badRequest("The Copilot CLI is not installed on this computer: install it, or keep Claude for chat and background");
      if (!c.user) throw badRequest("The Copilot CLI is not signed in: open a terminal with copilot and type /login, or keep Claude for chat and background");
    }
    if (chatProvider === "claude") patch.model = chatModel; else patch.copilot.model = chatModel;
    if (backgroundProvider === "claude") patch.fastModel = backgroundModel; else patch.copilot.fastModel = backgroundModel;
    patch.copilot = settled(cfgAt("copilot"), patch.copilot);
    for (const k of ["copilot", "budget"]) if (!Object.keys(patch[k]).length) delete patch[k];
    if (key) setSecret("ANTHROPIC_API_KEY", key);
    // The steps before this one (claude, copilot) go: this step holds both now.
    patchConfig({ ...patch, setup: { steps: { models: { at: new Date().toISOString(), cloud }, ...settled(cfgAt("setup", "steps"), { claude: null, copilot: null }) } } });
    console.log(`[setup] saved: models (chat on ${chatProvider}, background on ${backgroundProvider})`);
    return state();
  }));

  // Step 3: the embeddings behind the knowledge net.
  router.put("/api/setup/memory", handle((req) => {
    const b = onlyKeys(req.body, ["provider", "apiKey", "model", "ollamaUrl"]);
    const provider = oneOf(b.provider, "Memory provider", ["voyage", "openai", "ollama", "local"]);
    const embeddings = { provider, model: null, ollamaUrl: null };
    if (provider === "voyage" || provider === "openai") {
      const env = provider === "voyage" ? "VOYAGE_API_KEY" : "OPENAI_API_KEY";
      if (b.apiKey) setSecret(env, apiKey(b.apiKey, `The ${provider === "voyage" ? "Voyage" : "OpenAI"} API key`));
      if (!isSecretSet(env)) throw badRequest(`The ${provider === "voyage" ? "Voyage" : "OpenAI"} API key is needed for this choice`);
      embeddings.model = CATALOG.embeddings[provider].model;
    } else if (provider === "ollama") {
      if (b.apiKey) throw badRequest("Ollama takes no API key");
      embeddings.ollamaUrl = httpUrl(b.ollamaUrl ?? CATALOG.embeddings.ollama.url, "The Ollama URL", { required: true });
      embeddings.model = text(b.model, "The Ollama model", { max: 80 }) || CATALOG.embeddings.ollama.model;
      if (!/^[\w.:/-]{2,80}$/.test(embeddings.model)) throw badRequest("The Ollama model is not a model name");
    } else if (b.apiKey) {
      throw badRequest("The built-in option takes no API key");
    }
    patchConfig({ embeddings: settled(cfgAt("embeddings"), embeddings), ...stepMark("memory") });
    console.log("[setup] saved: memory");
    return state();
  }));

  // Step 4: who speaks (optional).
  router.put("/api/setup/voice", handle((req) => {
    const b = onlyKeys(req.body, ["provider", "voice", "model", "instructions", "openaiKey", "elevenlabsKey", "wait"]);
    const ttsProvider = oneOf(b.provider, "Speech output", ["openai", "elevenlabs", "local", "none"]);
    if (b.wait === true && mustWait(WAITING.voice, ttsProvider)) {
      waitFor(WAITING.voice, () => patchConfig({ voice: { tts: { provider: "local", localVoice: voiceToSpeak() } }, ...stepMark("voice") }));
      return state();
    }
    const openaiKey = b.openaiKey ? apiKey(b.openaiKey, "The OpenAI API key") : null;
    const elevenlabsKey = b.elevenlabsKey ? apiKey(b.elevenlabsKey, "The ElevenLabs API key") : null;
    // An offline voice has its own key: the other providers' voice stays as it is.
    const tts = ttsProvider === "local" ? { provider: ttsProvider } : { provider: ttsProvider, voice: null, model: null, instructions: null };
    if (ttsProvider === "openai") {
      const o = CATALOG.tts.openai;
      tts.model = oneOf(b.model ?? o.models[0].id, "The OpenAI speech model", o.models.map((m) => m.id));
      tts.voice = openaiVoice(b.voice ?? o.voice, tts.model);
      tts.instructions = speechStyle(b.instructions, tts.model);
    } else if (ttsProvider === "elevenlabs") {
      tts.model = oneOf(b.model ?? CATALOG.tts.elevenlabs.models[0], "The ElevenLabs model", CATALOG.tts.elevenlabs.models);
      tts.voice = text(b.voice, "The ElevenLabs voice id", { max: 40, required: true });
      if (!/^[A-Za-z0-9]{8,40}$/.test(tts.voice)) throw badRequest("The ElevenLabs voice id is letters and digits (copy it from the voice's page)");
      if (!elevenlabsKey && !isSecretSet("ELEVENLABS_API_KEY")) throw badRequest("The ElevenLabs API key is needed for this choice");
    }
    if (ttsProvider === "local") {
      tts.localVoice = b.voice || (b.wait === true ? voiceToSpeak() : null);
      const why = localTts().problem(tts.localVoice);
      if (why) throw badRequest(why);
    }
    if (ttsProvider === "openai" && !openaiKey && !isSecretSet("OPENAI_API_KEY")) throw badRequest("The OpenAI API key is needed for this choice");
    if (openaiKey) setSecret("OPENAI_API_KEY", openaiKey);
    if (elevenlabsKey) setSecret("ELEVENLABS_API_KEY", elevenlabsKey);
    patchConfig({ voice: { tts: settled(cfgAt("voice", "tts"), tts) }, ...stepMark("voice") });
    dropWait(WAITING.voice);
    console.log("[setup] saved: voice");
    return state();
  }));

  // Step 5: who listens (optional).
  router.put("/api/setup/listening", handle((req) => {
    const b = onlyKeys(req.body, ["provider", "openaiKey", "wait"]);
    const provider = oneOf(b.provider, "Speech input", STT_PROVIDERS);
    if (b.wait === true && mustWait(WAITING.listening, provider)) {
      waitFor(WAITING.listening, () => patchConfig({ voice: { stt: { provider } }, ...stepMark("listening") }));
      return state();
    }
    const offlineWhy = provider === "local" ? offlineStt().problem() : null;
    if (offlineWhy) throw badRequest(offlineWhy);
    const openaiKey = b.openaiKey ? apiKey(b.openaiKey, "The OpenAI API key") : null;
    if (provider === "openai" && !openaiKey && !isSecretSet("OPENAI_API_KEY")) throw badRequest("The OpenAI API key is needed for this choice");
    if (openaiKey) setSecret("OPENAI_API_KEY", openaiKey);
    patchConfig({ voice: { stt: { provider } }, ...stepMark("listening") });
    dropWait(WAITING.listening);
    console.log("[setup] saved: listening");
    return state();
  }));

  // With both: the screen for Kepler One (assistant/one/), optional. A television's plugin runs only after the setup.
  router.get("/api/setup/screens", handle(async () => ({ screens: (await keplerOne().screens(), keplerOne().options()) })));
  router.put("/api/setup/one", handle(async (req) => {
    const b = onlyKeys(req.body, ["screen"]);
    if (b.screen !== cfgAt("one", "screen")) await keplerOne().pick(String(b.screen ?? "")); // the one chosen may be away for now
    patchConfig(stepMark("one"));
    console.log("[setup] saved: Kepler One's screen");
    return state();
  }));

  // Something else picked in a step whose choice still waits: the old one is not saved over it.
  router.delete("/api/setup/wait/:step", handle((req) => {
    dropWait(WAITING[oneOf(req.params.step, "step", Object.keys(WAITING))]);
    return state();
  }));

  // Step 6: where the owner's code lives, the repos the atlas maps, the optional work-network check.
  router.put("/api/setup/code", handle((req) => {
    const b = onlyKeys(req.body, ["repoRoots", "atlasRepos", "workNetworkCheck"]);
    if (!Array.isArray(b.repoRoots ?? []) || (b.repoRoots ?? []).length > 20) throw badRequest("repoRoots must be a list of at most 20 folders");
    if (!Array.isArray(b.atlasRepos ?? []) || (b.atlasRepos ?? []).length > 500) throw badRequest("atlasRepos must be a list of at most 500 repositories");
    const fold = (p) => (process.platform === "win32" ? p.toLowerCase() : p);
    const roots = [];
    for (const r of b.repoRoots ?? []) {
      const dir = absoluteDir(r, "A code folder");
      if (!roots.some((x) => fold(x) === fold(dir))) roots.push(dir);
    }
    const repos = [];
    for (const r of b.atlasRepos ?? []) {
      const dir = absoluteDir(r, "A repository");
      if (!roots.some((root) => fold(dir).startsWith(fold(root).replace(/\/?$/, "/")))) throw badRequest(`${dir} is not inside one of your code folders`);
      if (!repos.some((x) => fold(x) === fold(dir))) repos.push(dir);
    }
    const repoRoot = roots[0] ?? null;
    const entries = atlasEntries(repos, repoRoot);
    const check = parseWorkNetworkTarget(b.workNetworkCheck);
    patchConfig({ workspace: settled(cfgAt("workspace"), { repoRoots: roots, repoRoot }), atlas: { repos: entries }, workNetwork: settled(cfgAt("workNetwork"), { check: check?.url ?? null }), ...stepMark("code") });
    console.log(`[setup] saved: code (${roots.length} folders, ${repos.length} atlas repos)`);
    return state();
  }));

  // Step 8: the address a paired phone reaches Kepler by, when it is not this PC's LAN address.
  router.put("/api/setup/phone", handle((req) => {
    const b = onlyKeys(req.body, ["publicUrl"]);
    const publicUrl = httpUrl(b.publicUrl, "The public address");
    patchConfig({ remote: settled(cfgAt("remote"), { publicUrl: publicUrl || null }), ...stepMark("phone") });
    console.log("[setup] saved: phone");
    return state();
  }));

  // GitHub Copilot in the models step: the CLI's version and who is signed in, its seat's models (read live: a Copilot
  // started for a moment, seconds), and a terminal for its /login (only from this computer, where the owner sees it).
  router.get("/api/setup/copilot", handle(() => copilot()));
  router.get("/api/setup/copilot/models", handle(async () => ({ models: await copilotModels() })));
  router.post("/api/setup/copilot/terminal", handle((req) => {
    if (!LOOPBACK.has(req.socket.remoteAddress)) throw Object.assign(new Error("only from this computer"), { status: 403 });
    openCopilotTerminal();
    return { opened: true };
  }));

  // The optional steps that save nothing of their own (plugins save through /api/plugins): seen, or skipped.
  router.post("/api/setup/step/:id", handle((req) => {
    const id = oneOf(req.params.id, "step", MARKABLE_STEPS);
    const b = onlyKeys(req.body ?? {}, ["skipped"]);
    if (b.skipped !== undefined && typeof b.skipped !== "boolean") throw badRequest("skipped must be true or false");
    if (WAITING[id]) dropWait(WAITING[id]);
    patchConfig(stepMark(id, { skipped: b.skipped === true }));
    return state();
  }));

  // A key or a service checked before it is saved. Without a key in the body the stored one is checked.
  router.post("/api/setup/validate/:kind", handle(async (req) => {
    const kind = oneOf(req.params.kind, "kind", ["anthropic", "voyage", "openai", "ollama", "elevenlabs"]);
    const b = req.body ?? {};
    if (kind === "ollama") {
      onlyKeys(b, ["url", "model"]);
      const url = httpUrl(b.url ?? CATALOG.embeddings.ollama.url, "The Ollama URL", { required: true });
      const model = text(b.model, "The Ollama model", { max: 80 }) || CATALOG.embeddings.ollama.model;
      if (!/^[\w.:/-]{2,80}$/.test(model)) throw badRequest("The Ollama model is not a model name");
      return checkOllama(url, model, { fetch });
    }
    onlyKeys(b, ["key"]);
    const env = { anthropic: "ANTHROPIC_API_KEY", voyage: "VOYAGE_API_KEY", openai: "OPENAI_API_KEY", elevenlabs: "ELEVENLABS_API_KEY" }[kind];
    const key = b.key ? apiKey(b.key, "The key", kind === "anthropic" ? { prefix: "sk-ant-" } : {}) : process.env[env]?.trim();
    if (!key) throw badRequest("Enter a key to check");
    const check = { anthropic: checkAnthropic, voyage: checkVoyage, openai: checkOpenAI, elevenlabs: checkElevenLabs }[kind];
    return check(key, { fetch });
  }));

  // A sample of the chosen voice (step 4), before anything is saved. Short and fixed, so it costs next to nothing.
  router.post("/api/setup/voice/preview", handle(async (req) => {
    const b = onlyKeys(req.body, ["provider", "voice", "model", "key", "language", "instructions"]);
    const provider = oneOf(b.provider, "Speech output", ["openai", "elevenlabs", "local"]);
    const lang = oneOf(b.language ?? "en", "language", ["en", "de"]);
    const name = getConfig().identity?.assistantName?.trim() || "Kepler";
    const sampleIn = (l) => (l === "de" ? `Hallo, ich bin ${name}. So klinge ich.` : `Hello, I'm ${name}. This is how I sound.`);
    if (provider === "local") {
      const o = localTts(), why = o.problem(b.voice);
      if (why) throw badRequest(why);
      // In the voice's own language: one trained on English cannot read German.
      const { language, live } = o.voices().find((v) => v.id === b.voice);
      try {
        if (live) await o.warm(b.voice, { soon: true }); // itself, not the one that speaks while it loads
        return { ok: true, audio: (await o.synthesize({ text: sampleIn(language), voice: b.voice })).toString("base64") };
      } catch (e) { return { ok: false, detail: e.message }; }
    }
    let voice, model;
    if (provider === "openai") {
      model = oneOf(b.model, "The OpenAI speech model", CATALOG.tts.openai.models.map((m) => m.id));
      voice = openaiVoice(b.voice, model);
    } else {
      voice = text(b.voice, "The ElevenLabs voice", { max: 64, required: true });
      if (!/^[A-Za-z0-9]{8,64}$/.test(voice)) throw badRequest("The ElevenLabs voice is not a voice id");
      model = oneOf(b.model, "The ElevenLabs model", CATALOG.tts.elevenlabs.models);
    }
    const env = provider === "openai" ? "OPENAI_API_KEY" : "ELEVENLABS_API_KEY";
    const key = b.key ? apiKey(b.key, "The key") : process.env[env]?.trim();
    if (!key) throw badRequest("Enter the key first");
    const instructions = provider === "openai" ? speechStyle(b.instructions, model) : null;
    return previewSpeech({ provider, voice, model, key, text: sampleIn(lang), instructions: instructions ?? "" }, { fetch });
  }));

  router.post("/api/setup/geocode", handle(async (req) => {
    const b = onlyKeys(req.body, ["name", "language"]);
    const name = text(b.name, "The place", { max: 120, required: true });
    if (name.length < 2) throw badRequest("Type at least two letters of the place");
    return { results: await geocode(name, { fetch, language: oneOf(b.language ?? "en", "language", ["en", "de"]) }) };
  }));

  router.post("/api/setup/scan-repos", handle(async (req) => {
    const b = onlyKeys(req.body, ["roots"]);
    if (!Array.isArray(b.roots) || b.roots.length > 20) throw badRequest("roots must be a list of at most 20 folders");
    const out = [];
    for (const r of b.roots) {
      const root = absoluteDir(r, "A code folder");
      out.push({ root, ...(await findRepos(root)) });
    }
    return { roots: out };
  }));

  // The phone step: this computer's Tailscale address for Kepler, offered as the public address ({ tailscale: null } when
  // Tailscale does not run here), and on Windows whether the firewall lets the phone through to Kepler's port.
  const keplerPort = () => Number(process.env.PORT || 8081);
  router.get("/api/setup/tailscale", handle(async () => {
    const tailscale = await tailscaleOf(keplerPort());
    if (!tailscale) return { tailscale, firewall: null };
    return { tailscale, firewall: await firewallState(keplerPort()).catch((e) => ({ error: e.message })) };
  }));

  // The firewall rule for Kepler over Tailscale, made in an elevated PowerShell after Windows asks the owner: only from
  // this computer, where the owner sees that question.
  router.post("/api/setup/firewall", handle(async (req) => {
    if (!LOOPBACK.has(req.socket.remoteAddress)) throw Object.assign(new Error("only from this computer"), { status: 403 });
    return { firewall: await allowThroughFirewall(keplerPort()) };
  }));

  // Kepler's knowledge server in Claude Code and, where its CLI is installed, in Copilot (the VS Code step): whether it
  // is registered for this Kepler ({ …claude, copilot: null without the Copilot CLI }), and the registration through
  // each CLI — only from this computer, whose Claude Code and Copilot it changes.
  const mcpTarget = () => ({ server: path.resolve(KEPLER_DIR, "mcp", "knowledge-server.mjs"), port: keplerPort() });
  const withCopilot = async (claude, fn) => ({ ...claude, copilot: (await copilot()).cli.ok ? await fn() : null });
  router.get("/api/setup/mcp", handle(() => withCopilot(mcpStatus(mcpTarget()), () => copilotMcpStatus(mcpTarget()))));
  router.post("/api/setup/mcp", handle(async (req) => {
    if (!LOOPBACK.has(req.socket.remoteAddress)) throw Object.assign(new Error("only from this computer"), { status: 403 });
    const claude = await registerMcp(mcpTarget());
    return withCopilot(claude, () => registerCopilotMcp({ ...mcpTarget(), ...(copilotMcpRun ? { run: copilotMcpRun } : {}) }));
  }));

  // Kepler in the tray (Windows): its state ({ service: null } elsewhere), and the install — which ends this server and
  // starts Kepler again in the tray, so it answers before it runs. Only from this computer.
  router.get("/api/setup/service", handle(async () => ({ service: await serviceStatus(keplerPort()) })));
  router.post("/api/setup/service", handle(async (req) => {
    if (!LOOPBACK.has(req.socket.remoteAddress)) throw Object.assign(new Error("only from this computer"), { status: 403 });
    await installService(keplerPort());
    return { started: true };
  }));

  router.post("/api/setup/check-network", handle(async (req) => {
    const b = onlyKeys(req.body, ["url"]);
    const target = parseWorkNetworkTarget(b.url);
    if (!target) throw badRequest("Enter an address to check");
    const notNow = `${target.url} does not answer from here right now: connect the VPN and test again, or pick an address that answers there.`;
    if (target.kind === "git") {
      const up = await probeWorkNetwork(target, 15_000, { ...(runner ? { git: async (url, timeout) => (await runner("git", ["ls-remote", url, "HEAD"], { timeout })).ok } : {}) });
      return up ? { ok: true, detail: `${target.url} answers: connected.` } : { ok: false, detail: notNow };
    }
    const status = await headStatus(target.url, 15_000);
    if (status === null) return { ok: false, detail: notNow };
    if (!insideBy(status)) return { ok: false, detail: `${target.url} answers with HTTP ${status}, a gateway's answer from outside the VPN: counted as not connected. Test again inside the VPN.` };
    const how = status === 0 ? "with a certificate this computer does not trust" : `HTTP ${status}`;
    return { ok: true, detail: `${target.url} answers (${how}): counted as connected. Test once more without the VPN: then it should not answer, or answer with 999.` };
  }));

  // Done: the setup marked complete, then a restart into the full Kepler (background tasks, plugins' starts).
  router.post("/api/setup/finish", handle(async () => {
    const cfg = getConfig();
    if (!cfg.identity?.ownerName?.trim()) throw Object.assign(new Error("Your name is still missing (step 1)"), { status: 409 });
    const problem = await providersProblem(cfg, { copilot });
    if (problem) throw Object.assign(new Error(problem), { status: 409 });
    if (waitingSteps().length) throw Object.assign(new Error(`Still waiting for a download: ${waitingSteps().join(", ")}`), { status: 409 }); // the restart would end it
    // Looking for new versions: the page this button stands on says what that is (setup/app.js updatesText).
    patchConfig({ setup: { completedAt: new Date().toISOString() }, ...(cfg.updates?.check === undefined && { updates: { check: true } }) });
    console.log(supervised
      ? "[setup] complete: restarting into Kepler"
      : "[setup] complete: Kepler stops now; start it again (npm start) to run with the new setup");
    await installsSettled(); // the page shows that it starts
    exit(supervised ? 42 : 0);
    return { ok: true, restart: supervised ? "auto" : "manual" };
  }));

  return router;
}

// Everything the wizard shows, prefilled: settings as saved, secrets as set or not, never their values.
export function readState({ supervised }) {
  const cfg = getConfig();
  const models = modelsStep(cfg);
  const { claude: _claude, copilot: _copilot, ...steps } = cfg.setup?.steps ?? {};
  const id = cfg.identity ?? {};
  const emb = cfg.embeddings ?? {};
  const ws = cfg.workspace ?? {};
  const repoRoot = ws.repoRoot ?? ws.repoRoots?.[0] ?? null;
  const plugins = pluginSummaries();
  const pluginSettings = {};
  for (const p of plugins) {
    const own = pluginConfig(p.id);
    pluginSettings[p.id] = Object.fromEntries(p.settings.map((s) => [s.key, s.path ? settingValue(p.id, s) : own[s.key]]).filter(([, v]) => v !== undefined));
  }
  return {
    bootedAt: BOOTED_AT,
    version: KEPLER_VERSION,
    completedAt: cfg.setup?.completedAt ?? null,
    waiting: waitingSteps(),
    supervised,
    // A setup from before listening had a step of its own chose it in the voice step.
    steps: { ...steps, ...(models ? { models } : {}), ...(!steps.listening && steps.voice && cfg.voice?.stt?.provider ? { listening: steps.voice } : {}), ...((!steps.one || steps.one.skipped) && cfg.one?.screen ? { one: { at: null } } : {}) }, // picked in the orbit
    identity: {
      ownerName: id.ownerName ?? "", assistantName: id.assistantName ?? "", language: id.language ?? null,
      timezone: id.timezone ?? "", location: id.location ?? null, about: id.about ?? "",
    },
    models: {
      chatProvider: cfg.llm?.chatProvider ?? "claude", backgroundProvider: cfg.llm?.backgroundProvider ?? "claude",
      dailyUsd: cfg.budget?.dailyUsd ?? null, dailyRequests: cfg.copilot?.dailyRequests ?? null,
      claude: {
        model: cfg.model ?? null, fastModel: cfg.fastModel ?? null,
        cloud: models?.cloud === true,
        cloudEnv: Object.entries(CLOUD_ENV).filter(([k]) => /^(1|true)$/i.test(process.env[k] ?? "")).map(([, v]) => v),
      },
      copilot: { model: cfg.copilot?.model ?? null, fastModel: cfg.copilot?.fastModel ?? null },
    },
    memory: { provider: emb.provider ?? null, model: emb.model ?? null, ollamaUrl: emb.ollamaUrl ?? null },
    voice: {
      tts: { provider: cfg.voice?.tts?.provider ?? null, voice: cfg.voice?.tts?.voice ?? null, model: cfg.voice?.tts?.model ?? null, instructions: cfg.voice?.tts?.instructions ?? null, localVoice: cfg.voice?.tts?.localVoice ?? null },
      stt: { provider: cfg.voice?.stt?.provider ?? null }, lent: !!borrowedLabel(),
    },
    one: { screen: cfg.one?.screen ?? null },
    code: {
      repoRoots: ws.repoRoots ?? [], repoRoot,
      atlasRepos: atlasPaths(cfg.atlas?.repos, repoRoot),
      workNetworkCheck: cfg.workNetwork?.check ?? "",
      suggestedRoots: suggestedRoots({ keplerDir: KEPLER_DIR }),
    },
    phone: { publicUrl: cfg.remote?.publicUrl ?? "" },
    secrets: secretStatus(SECRETS),
    plugins,
    pluginSettings,
    paths: { kepler: slash(path.resolve(KEPLER_DIR)), knowledgeServer: slash(path.resolve(KEPLER_DIR, "mcp", "knowledge-server.mjs")) },
    platform: process.platform,
    catalog: CATALOG,
    defaults: { ...DEFAULTS, assistantName: DEFAULT_ASSISTANT_NAME },
  };
}
