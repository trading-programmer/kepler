// The setup wizard's server side (api/setup.js, setup/): the choices it offers, the checks of what the owner enters (an
// API key answered by its service, an Ollama that answers, a work-network remote that is reachable), the tools Kepler
// needs on this machine, the home town's coordinates and the git repositories under the owner's folders. A key passed
// to a check is used for that one request and never kept, logged or put into an answer.

import fs from "fs";
import os from "os";
import path from "path";
import { execFile, spawn } from "child_process";
import { createRequire } from "module";
import Anthropic from "@anthropic-ai/sdk";

// What the wizard offers for Claude. Prices are USD list prices, shown as estimates; the client formats them. Copilot's
// models are its seat's own list, read live (GET /api/setup/copilot/models).
export const CATALOG = {
  chatModels: [
    { id: "claude-sonnet-5-5", inUsdPerM: 2, outUsdPerM: 10, recommended: true },
    { id: "claude-sonnet-5-6", inUsdPerM: 2, outUsdPerM: 10 },
    { id: "claude-opus-5-6", inUsdPerM: 4, outUsdPerM: 20 },
    { id: "claude-haiku-5-5", inUsdPerM: 0.1, outUsdPerM: 0.5 },
  ],
  fastModels: [
    { id: "claude-haiku-5-5", inUsdPerM: 0.1, outUsdPerM: 0.5, recommended: true },
    { id: "claude-sonnet-5-5", inUsdPerM: 2, outUsdPerM: 10 },
  ],
  embeddings: {
    voyage: { model: "voyage-3-lite", usdPerM: 0.02 },
    openai: { model: "text-embedding-3-small", usdPerM: 0.02 },
    ollama: { model: "nomic-embed-text", url: "http://127.0.0.1:11434" },
    local: {},
  },
  tts: {
    openai: {
      // gpt-4o-mini-tts: ~$0.015 a minute of speech (about $15 per million characters), takes a style instruction and
      // has two voices more (ballad, verse).
      models: [{ id: "gpt-4o-mini-tts", usdPerMChars: 15, steerable: true }, { id: "tts-1", usdPerMChars: 15 }, { id: "tts-1-hd", usdPerMChars: 30 }],
      voices: ["alloy", "ash", "ballad", "coral", "echo", "fable", "nova", "onyx", "sage", "shimmer", "verse"],
      steerableOnly: ["ballad", "verse"],
      voice: "fable",
    },
    elevenlabs: { models: ["eleven_flash_v2_5", "eleven_multilingual_v2"], planFromUsdPerMonth: 5 },
  },
  stt: { openai: { usdPerMinute: 0.006 } },
};

export const DEFAULTS = { model: "claude-sonnet-5-5", fastModel: "claude-haiku-5-5", dailyUsd: 3, dailyRequests: 50 };

const TIMEOUT_MS = 15_000;
const SETUP_CHECK_TEXT = "Kepler setup check";

// ── Validation helpers: each throws a 400 with the field's name ─────────────

export function badRequest(message) {
  return Object.assign(new Error(message), { status: 400 });
}

export function text(value, name, { max = 200, required = false, multiline = false } = {}) {
  if (value === undefined || value === null) {
    if (required) throw badRequest(`${name} is required`);
    return "";
  }
  if (typeof value !== "string") throw badRequest(`${name} must be text`);
  const v = value.trim();
  if (required && !v) throw badRequest(`${name} is required`);
  if (v.length > max) throw badRequest(`${name} is longer than ${max} characters`);
  // Control characters break prompts and config files; a multi-line field keeps its line breaks and tabs.
  if ((multiline ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/ : /[\u0000-\u001f\u007f]/).test(v)) throw badRequest(`${name} contains control characters`);
  return v;
}

export function oneOf(value, name, allowed) {
  if (!allowed.includes(value)) throw badRequest(`${name} must be one of ${allowed.join(", ")}`);
  return value;
}

export function onlyKeys(body, allowed, what = "the body") {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw badRequest(`${what} must be a JSON object`);
  const extra = Object.keys(body).filter((k) => !allowed.includes(k));
  if (extra.length) throw badRequest(`${what} has unknown fields: ${extra.join(", ")}`);
  return body;
}

// A model id as Claude Code takes it: the first-party ids, or a cloud provider's (Bedrock's "us.anthropic.…").
export function modelId(value, name) {
  const v = text(value, name, { max: 120, required: true });
  if (!/^[A-Za-z0-9][\w.:/@[\]-]{2,119}$/.test(v)) throw badRequest(`${name} is not a model id`);
  return v;
}

export function isTimezone(tz) {
  if (typeof tz !== "string" || !tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function httpUrl(value, name, { required = false } = {}) {
  const v = text(value, name, { max: 300, required });
  if (!v) return "";
  let u;
  try { u = new URL(v); } catch { throw badRequest(`${name} is not a URL`); }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw badRequest(`${name} must start with http:// or https://`);
  if (u.username || u.password) throw badRequest(`${name} must not contain a user name or password`);
  return v.replace(/\/+$/, "");
}

// An API key as typed: one line, no spaces, a sane length. The service decides whether it is valid.
export function apiKey(value, name, { prefix } = {}) {
  if (typeof value !== "string") throw badRequest(`${name} must be text`);
  const v = value.trim();
  if (v.length < 16 || v.length > 400 || /\s/.test(v) || /[^\x21-\x7e]/.test(v)) throw badRequest(`${name} does not look like an API key`);
  if (prefix && !v.startsWith(prefix)) throw badRequest(`${name} should start with ${prefix}`);
  return v;
}

// ── Checks of the accounts ──────────────────────────────────────────────────

// A short reason from an error answer, without the key (should a service ever echo it).
async function reasonOf(res, key) {
  let body = "";
  try { body = await res.text(); } catch { /* no body */ }
  let msg = body;
  try {
    const j = JSON.parse(body);
    msg = j?.error?.message ?? j?.detail?.message ?? (typeof j?.detail === "string" ? j.detail : null) ?? j?.message ?? body;
  } catch { /* not JSON */ }
  msg = String(msg ?? "");
  if (key) msg = msg.split(key).join("…"); // before the cut: a cut through the key would leave its start unmatched
  msg = msg.replace(/\s+/g, " ").trim().slice(0, 200);
  return msg ? `HTTP ${res.status}: ${msg}` : `HTTP ${res.status}`;
}

const unreachable = (host, e) => ({ ok: false, detail: `${host} could not be reached (${e.name === "TimeoutError" ? "timed out" : e.cause?.code ?? e.message})` });

// The Anthropic key: the models it may use (GET /v1/models). baseURL and authToken are pinned, so a variable in the
// environment can neither send the key elsewhere nor add a second credential.
export async function checkAnthropic(key, { fetch = globalThis.fetch } = {}) {
  const client = new Anthropic({ apiKey: key, authToken: null, baseURL: "https://api.anthropic.com", maxRetries: 0, timeout: TIMEOUT_MS, fetch });
  try {
    const page = await client.models.list({ limit: 100 });
    const models = page.data.map((m) => m.id);
    return { ok: true, detail: `The key works: ${models.length} models available.`, models };
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) return { ok: false, detail: "Anthropic refused the key (401): check that it is complete and not revoked." };
    if (e instanceof Anthropic.PermissionDeniedError) return { ok: false, detail: "Anthropic accepted the key but denies access (403): check the key's workspace and the organization's billing." };
    if (e instanceof Anthropic.RateLimitError) return { ok: true, detail: "The key works (Anthropic is rate-limiting right now).", models: [] };
    if (e instanceof Anthropic.APIConnectionError) return { ok: false, detail: "api.anthropic.com could not be reached: check the network or a proxy." };
    if (e instanceof Anthropic.APIError) return { ok: false, detail: `Anthropic answered HTTP ${e.status ?? "?"}.` };
    throw e;
  }
}

export async function checkVoyage(key, { fetch = globalThis.fetch, model = CATALOG.embeddings.voyage.model } = {}) {
  let res;
  try {
    res = await fetch("https://api.voyageai.com/v1/embeddings", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ input: [SETUP_CHECK_TEXT], model }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) { return unreachable("api.voyageai.com", e); }
  if (res.ok) {
    const j = await res.json();
    return { ok: true, detail: `The key works (${model}, ${j?.data?.[0]?.embedding?.length ?? "?"} dimensions).` };
  }
  if (res.status === 401 || res.status === 403) return { ok: false, detail: "Voyage refused the key: check that it is complete." };
  if (res.status === 429) return { ok: true, detail: "The key works (Voyage is rate-limiting right now: an account without a payment method has a low limit)." };
  return { ok: false, detail: `Voyage: ${await reasonOf(res, key)}` };
}

export async function checkOpenAI(key, { fetch = globalThis.fetch, model = CATALOG.embeddings.openai.model } = {}) {
  let res;
  try {
    res = await fetch("https://api.openai.com/v1/embeddings", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ input: SETUP_CHECK_TEXT, model }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) { return unreachable("api.openai.com", e); }
  if (res.ok) return { ok: true, detail: "The key works." };
  if (res.status === 401) return { ok: false, detail: "OpenAI refused the key: check that it is complete and not revoked." };
  if (res.status === 429) {
    const reason = await reasonOf(res, key);
    if (/quota|billing/i.test(reason)) return { ok: false, detail: "The key works, but the OpenAI account has no credit: add a payment method or credit at platform.openai.com." };
    return { ok: true, detail: "The key works (OpenAI is rate-limiting right now)." };
  }
  return { ok: false, detail: `OpenAI: ${await reasonOf(res, key)}` };
}

// Ollama: it answers, the embedding model is pulled, and it embeds.
export async function checkOllama(url, model, { fetch = globalThis.fetch } = {}) {
  let tags;
  try {
    const res = await fetch(`${url}/api/tags`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) return { ok: false, detail: `Ollama at ${url}: ${await reasonOf(res)}` };
    tags = await res.json();
  } catch (e) {
    return { ok: false, detail: `Ollama does not answer at ${url}: is it running? (${e.name === "TimeoutError" ? "timed out" : e.cause?.code ?? e.message})` };
  }
  const names = (tags?.models ?? []).map((m) => String(m.name ?? m.model ?? ""));
  const base = model.includes(":") ? model : `${model}:latest`;
  if (!names.includes(model) && !names.includes(base)) {
    return { ok: false, detail: `Ollama answers, but the model ${model} is not pulled: run "ollama pull ${model}".`, models: names };
  }
  try {
    const res = await fetch(`${url}/api/embed`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, input: SETUP_CHECK_TEXT }),
      signal: AbortSignal.timeout(60_000), // the first call loads the model
    });
    if (!res.ok) return { ok: false, detail: `Ollama could not embed with ${model}: ${await reasonOf(res)}` };
    const j = await res.json();
    return { ok: true, detail: `Ollama works (${model}, ${j?.embeddings?.[0]?.length ?? "?"} dimensions).`, models: names };
  } catch (e) {
    return { ok: false, detail: `Ollama could not embed with ${model} (${e.name === "TimeoutError" ? "timed out" : e.message})` };
  }
}

// ElevenLabs: the key and the voices it can use (for the voice picker).
export async function checkElevenLabs(key, { fetch = globalThis.fetch } = {}) {
  let res;
  try {
    res = await fetch("https://api.elevenlabs.io/v1/voices", { headers: { "xi-api-key": key }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) { return unreachable("api.elevenlabs.io", e); }
  if (res.ok) {
    const j = await res.json();
    const voices = (j?.voices ?? []).slice(0, 200).map((v) => ({ id: String(v.voice_id), name: String(v.name ?? v.voice_id) }));
    return { ok: true, detail: `The key works: ${voices.length} voices.`, voices };
  }
  if (res.status === 401) return { ok: false, detail: `ElevenLabs refused the key: ${await reasonOf(res, key)}` };
  return { ok: false, detail: `ElevenLabs: ${await reasonOf(res, key)}` };
}

// A short sample of a voice, before it is saved: the provider's speech API with the key given (or the stored one).
// Returns { audio: base64 mp3 }; a refusal says why without the key.
export async function previewSpeech({ provider, voice, model, key, text, instructions = "" }, { fetch = globalThis.fetch } = {}) {
  const req = provider === "elevenlabs"
    ? {
      url: `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voice)}?output_format=mp3_44100_128`,
      headers: { "xi-api-key": key, "Content-Type": "application/json", Accept: "audio/mpeg" },
      body: { text, model_id: model },
      host: "api.elevenlabs.io",
    }
    : {
      url: "https://api.openai.com/v1/audio/speech",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: { model, voice, input: text, response_format: "mp3", ...(instructions ? { instructions } : {}) },
      host: "api.openai.com",
    };
  let res;
  try {
    res = await fetch(req.url, { method: "POST", headers: req.headers, body: JSON.stringify(req.body), signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) { return unreachable(req.host, e); }
  if (!res.ok) return { ok: false, detail: `${provider === "elevenlabs" ? "ElevenLabs" : "OpenAI"}: ${await reasonOf(res, key)}` };
  return { ok: true, audio: Buffer.from(await res.arrayBuffer()).toString("base64") };
}

// ── The home town ───────────────────────────────────────────────────────────

// Open-Meteo's free geocoding (no key): up to five places by name.
export async function geocode(name, { fetch = globalThis.fetch, language = "en" } = {}) {
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=5&language=${language}&format=json`;
  let res;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    throw Object.assign(new Error(`The place lookup could not be reached (${e.name === "TimeoutError" ? "timed out" : e.cause?.code ?? e.message})`), { status: 502 });
  }
  if (!res.ok) throw Object.assign(new Error(`The place lookup answered HTTP ${res.status}`), { status: 502 });
  const j = await res.json();
  return (j?.results ?? [])
    .filter((r) => Number.isFinite(r.latitude) && Number.isFinite(r.longitude))
    .map((r) => ({
      name: String(r.name ?? ""), region: String(r.admin1 ?? ""), country: String(r.country ?? ""),
      lat: Math.round(r.latitude * 1e4) / 1e4, lon: Math.round(r.longitude * 1e4) / 1e4, timezone: r.timezone ?? null,
    }));
}

// ── Tools on this machine ───────────────────────────────────────────────────

function run(file, args, { timeout = 20_000, env } = {}) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout, windowsHide: true, env: env ?? process.env }, (err, stdout, stderr) => {
      if (err) resolve({ ok: false, error: err.code === "ENOENT" ? "not found" : err.killed ? "timed out" : (String(stderr).trim().split(/\r?\n/)[0] || err.message) });
      else resolve({ ok: true, out: String(stdout || stderr).trim().split(/\r?\n/)[0] });
    });
  });
}

// Tailscale on this computer: { url } — Kepler's address in the tailnet, http://<MagicDNS name>:<port> (without MagicDNS
// its first Tailscale IPv4 address) — and whether a phone is in the tailnet; null when Tailscale is not installed, not
// running or not signed in. Windows and macOS keep the CLI in its install folder, not on PATH.
const TAILSCALE_CLI = {
  win32: [path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Tailscale", "tailscale.exe"), "tailscale"],
  darwin: ["/Applications/Tailscale.app/Contents/MacOS/Tailscale", "tailscale"],
};
export async function tailscaleOf(port) {
  for (const file of TAILSCALE_CLI[process.platform] ?? ["tailscale"]) {
    const out = await new Promise((resolve) => {
      execFile(file, ["status", "--json"], { timeout: 5000, windowsHide: true, maxBuffer: 8 << 20 }, (err, stdout) => resolve(err ? null : String(stdout)));
    });
    if (out != null) return tailscaleFrom(JSON.parse(out), port);
  }
  return null;
}

export function tailscaleFrom(status, port) {
  if (status?.BackendState !== "Running" || !status.Self) return null;
  const name = status.CurrentTailnet?.MagicDNSEnabled ? String(status.Self.DNSName ?? "").replace(/\.$/, "") : "";
  const host = name || (status.Self.TailscaleIPs ?? []).find((ip) => /^\d+\.\d+\.\d+\.\d+$/.test(ip));
  if (!host) return null;
  const phone = Object.values(status.Peer ?? {}).some((p) => /^(android|ios)$/i.test(String(p.OS ?? "")));
  return { url: `http://${host}:${port}`, phone };
}

// The Claude Code CLI the Agent SDK runs: its native package for this platform (@anthropic-ai/claude-agent-sdk-<os>-<arch>),
// or the cli.js older SDK versions shipped inside themselves.
export function agentSdkCli() {
  const require = createRequire(import.meta.url);
  const exe = process.platform === "win32" ? "claude.exe" : "claude";
  for (const pkg of [`${process.platform}-${process.arch}`, `${process.platform}-${process.arch}-musl`]) {
    try {
      const dir = path.dirname(require.resolve(`@anthropic-ai/claude-agent-sdk-${pkg}/package.json`));
      if (fs.existsSync(path.join(dir, exe))) return { file: path.join(dir, exe), args: [] };
    } catch { /* not installed for this platform */ }
  }
  let sdkDir;
  try { sdkDir = path.dirname(require.resolve("@anthropic-ai/claude-agent-sdk/package.json")); } catch { return null; }
  const cliJs = path.join(sdkDir, "cli.js");
  if (fs.existsSync(cliJs)) return { file: process.execPath, args: [cliJs] };
  return { missing: `the Agent SDK is installed, but no CLI for ${process.platform}-${process.arch} came with it` };
}

// ── GitHub Copilot: the CLI a Copilot session runs (copilot --acp) ──
// Installed: its version (npm gives it a .cmd shim on Windows, which only a shell starts — the arguments are fixed).
// Signed in: the account its own config names (~/.copilot/config.json, with // comments); its tokens stay in the
// system's keyring and are never read here.
export function copilotVersion() {
  return new Promise((resolve) => {
    execFile("copilot", ["--version"], { timeout: 20_000, windowsHide: true, shell: process.platform === "win32" }, (err, stdout, stderr) => {
      if (err) {
        const said = String(stderr || err.message).trim().split(/\r?\n/)[0];
        return resolve({ ok: false, error: err.code === "ENOENT" || /not recognized|not found/i.test(said) ? "not found" : said });
      }
      resolve({ ok: true, version: /(\d+\.\d+\.\d+)/.exec(String(stdout))?.[1] ?? String(stdout).trim() });
    });
  });
}

export function copilotUser(dir = path.join(os.homedir(), ".copilot")) {
  const file = path.join(dir, "config.json");
  if (!fs.existsSync(file)) return null;
  const c = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\s*\/\/.*$/gm, ""));
  const u = c.lastLoggedInUser ?? c.loggedInUsers?.[0];
  return u?.login ? { login: u.login, host: String(u.host ?? "").replace(/^https?:\/\//, "").replace(/\/+$/, "") } : null;
}

// A terminal with copilot in it, for its /login: on the owner's screen, in their home folder (it asks to trust the
// folder it starts in).
export function openCopilotTerminal() {
  const opts = { cwd: os.homedir(), detached: true, stdio: "ignore" };
  if (process.platform === "win32") spawn("cmd.exe", ["/c", "start", "Copilot", "cmd", "/k", "copilot"], { ...opts, windowsHide: true }).unref();
  else if (process.platform === "darwin") spawn("osascript", ["-e", 'tell application "Terminal" to do script "copilot"', "-e", 'tell application "Terminal" to activate'], opts).unref();
  else throw Object.assign(new Error("open a terminal and run copilot there"), { status: 409 });
}

// ── Kepler's knowledge server in Claude Code and the Copilot CLI ──
// mcp/knowledge-server.mjs as Claude Code knows it: read from Claude Code's user config (~/.claude.json, or the one in
// $CLAUDE_CONFIG_DIR), changed only through its CLI (claude mcp add/remove) — the one that comes with the Agent SDK, so
// no claude on PATH is needed. Kepler on another port than 8081: the server is told where by an argument (--url), not
// by env — ACP agents take the user's MCP servers and refuse a stdio one with env (assistant/agents/mcp.js).
export const MCP_NAME = "kepler-knowledge";
export const claudeUserConfig = () => path.join(process.env.CLAUDE_CONFIG_DIR || os.homedir(), ".claude.json");
const samePath = (a, b) => {
  const norm = (p) => path.resolve(String(p)).replace(/\\/g, "/");
  return process.platform === "win32" ? norm(a).toLowerCase() === norm(b).toLowerCase() : norm(a) === norm(b);
};

// The node a registration names. process.execPath has its links resolved: under Homebrew a versioned Cellar folder
// that the next upgrade removes, and the knowledge server with it. Off Windows the first node on PATH that is this same
// binary is named instead (/opt/homebrew/bin/node, an opt or nvm link), else process.execPath. The arguments: a test's.
export function stableNodePath({ platform = process.platform, execPath = process.execPath, pathEnv = process.env.PATH ?? "", realpath = fs.realpathSync } = {}) {
  if (platform === "win32") return execPath;
  let real;
  try { real = realpath(execPath); } catch { return execPath; }
  for (const dir of pathEnv.split(":").filter((d) => path.posix.isAbsolute(d))) {
    const node = path.posix.join(dir, "node");
    try { if (realpath(node) === real) return node; } catch { /* no node in this folder */ }
  }
  return execPath;
}

export function mcpWanted({ server, port, node = stableNodePath() }) {
  return { command: node, args: [server, ...(port === 8081 ? [] : ["--url", `http://127.0.0.1:${port}`])] };
}

// { registered, current } of the entry in an MCP config file (Claude Code's or Copilot's, both { mcpServers: {…} }):
// current when it starts this Kepler's server, for this port.
function entryOf(configFile, owner) {
  try {
    return JSON.parse(fs.readFileSync(configFile, "utf8")).mcpServers?.[MCP_NAME] ?? null;
  } catch (e) {
    if (e.code !== "ENOENT") throw new Error(`${owner}'s config (${configFile}) could not be read: ${e.message}`);
    return null;
  }
}
function entryStatus(configFile, owner, { server, port }) {
  const entry = entryOf(configFile, owner);
  if (!entry) return { registered: false, current: false };
  const want = mcpWanted({ server, port });
  const args = entry.args ?? [];
  const current = args.length === want.args.length && samePath(args[0], server) && args.slice(1).join(" ") === want.args.slice(1).join(" ")
    && (entry.command === "node" || samePath(entry.command, want.command))
    && !Object.keys(entry.env ?? {}).length;
  return { registered: true, current };
}

export function mcpStatus({ server, port, configFile = claudeUserConfig() }) {
  return entryStatus(configFile, "Claude Code", { server, port });
}

// Registers the server for every project of this user (a registration that starts another server or port is replaced).
export async function registerMcp({ server, port, cli = agentSdkCli(), configFile = claudeUserConfig() }) {
  if (!cli?.file) throw new Error(cli?.missing ?? "Claude Code's CLI is missing: run npm install in Kepler's folder");
  const run = (args) => new Promise((resolve, reject) => {
    execFile(cli.file, [...cli.args, ...args], { timeout: 60_000, windowsHide: true }, (err, stdout, stderr) => {
      if (err) reject(new Error(String(stderr || stdout).trim().split(/\r?\n/)[0] || err.message));
      else resolve();
    });
  });
  if (mcpStatus({ server, port, configFile }).registered) await run(["mcp", "remove", "--scope", "user", MCP_NAME]);
  const want = mcpWanted({ server, port });
  await run(["mcp", "add", "--scope", "user", MCP_NAME, "--", want.command, ...want.args]);
  return mcpStatus({ server, port, configFile });
}

// The same server in the Copilot CLI: its user config ($COPILOT_HOME, else ~/.copilot, mcp-config.json), changed only
// through `copilot mcp add/remove`. The orbit's Copilot sessions run with the owner's Copilot home and find it there;
// Kepler's own isolated Copilot processes are given it directly (assistant/agents/mcp.js).
const copilotMcpConfig = () => path.join(process.env.COPILOT_HOME || path.join(os.homedir(), ".copilot"), "mcp-config.json");

export function copilotMcpStatus({ server, port, configFile = copilotMcpConfig() }) {
  return entryStatus(configFile, "Copilot", { server, port });
}

// npm's copilot is a .cmd shim on Windows, which only a shell starts: arguments with spaces are quoted for it.
function runCopilot(args) {
  const win = process.platform === "win32";
  const argv = win ? args.map((a) => (/[\s&|<>^]/.test(a) ? `"${a}"` : a)) : args;
  return new Promise((resolve, reject) => {
    execFile("copilot", argv, { timeout: 60_000, windowsHide: true, shell: win }, (err, stdout, stderr) => {
      if (err) reject(new Error(String(stderr || stdout).trim().split(/\r?\n/)[0] || err.message));
      else resolve();
    });
  });
}

export async function registerCopilotMcp({ server, port, run = runCopilot, configFile = copilotMcpConfig() }) {
  if (copilotMcpStatus({ server, port, configFile }).registered) await run(["mcp", "remove", MCP_NAME]);
  const want = mcpWanted({ server, port });
  await run(["mcp", "add", MCP_NAME, "--", want.command, ...want.args]);
  return copilotMcpStatus({ server, port, configFile });
}

// Takes the server out of both again, where the entry is this Kepler's: another one may stand there since. → whose it left.
export async function unregisterMcp({ server, cli = agentSdkCli(), configFile = claudeUserConfig(), copilotConfig = copilotMcpConfig(), run = runCopilot }) {
  const left = [], ours = (file, owner) => { const entry = entryOf(file, owner); return !!entry?.args?.[0] && samePath(entry.args[0], server); };
  if (ours(configFile, "Claude Code")) {
    if (!cli?.file) throw new Error(cli?.missing ?? "Claude Code's CLI is missing");
    await new Promise((resolve, reject) => execFile(cli.file, [...cli.args, "mcp", "remove", "--scope", "user", MCP_NAME], { timeout: 60_000, windowsHide: true },
      (err, stdout, stderr) => (err ? reject(new Error(String(stderr || stdout).trim().split(/\r?\n/)[0] || err.message)) : resolve())));
    left.push("Claude Code");
  }
  if (ours(copilotConfig, "Copilot")) { await run(["mcp", "remove", MCP_NAME]); left.push("Copilot"); }
  return left;
}

let toolsCache = null;
const TOOLS_FRESH_MS = 5 * 60_000;

// { claudeCli, git, sox, ffmpeg }: each { ok, detail }. ok null = could not be checked. ffmpeg: offline speech
// recognition reads what is no WAV with it (the phone app's tap-to-talk sends AAC).
export async function checkTools({ fresh = false, runner = run } = {}) {
  if (!fresh && toolsCache && Date.now() - toolsCache.at < TOOLS_FRESH_MS) return toolsCache.result;
  const cli = agentSdkCli();
  const [claude, git, sox, ffmpeg] = await Promise.all([
    cli?.file ? runner(cli.file, [...cli.args, "--version"], { env: { ...process.env, DISABLE_AUTOUPDATER: "1" } }) : null,
    runner("git", ["--version"]),
    runner("sox", ["--version"]),
    runner("ffmpeg", ["-version"]),
  ]);
  const result = {
    claudeCli: !cli ? { ok: false, detail: "The Claude Agent SDK is not installed: run npm install in the Kepler folder." }
      : cli.missing ? { ok: null, detail: `Could not check: ${cli.missing}. Run npm install again.` }
      : claude.ok ? { ok: true, detail: claude.out } : { ok: false, detail: `The Agent SDK's CLI did not start: ${claude.error}` },
    git: git.ok ? { ok: true, detail: git.out } : { ok: false, detail: git.error === "not found" ? "git is not installed or not on PATH" : git.error },
    sox: sox.ok ? { ok: true, detail: sox.out.replace(/^.*?(SoX v)/, "$1") } : { ok: false, detail: sox.error === "not found" ? "SoX is not on PATH" : sox.error },
    ffmpeg: ffmpeg.ok ? { ok: true, detail: ffmpeg.out.replace(/\s+Copyright.*$/, "") } : { ok: false, detail: ffmpeg.error === "not found" ? "ffmpeg is not on PATH" : ffmpeg.error },
  };
  toolsCache = { at: Date.now(), result };
  return result;
}

// ── The owner's code ────────────────────────────────────────────────────────

export const slash = (p) => p.replace(/\\/g, "/");

// Folders that commonly hold repositories: the one Kepler was checked out in, and the usual ones in the home folder.
export function suggestedRoots({ keplerDir = process.cwd(), home = os.homedir() } = {}) {
  const candidates = [path.dirname(path.resolve(keplerDir)), ...["code", "src", "projects", "git", "repos"].map((d) => path.join(home, d))];
  const seen = new Set();
  const out = [];
  for (const c of candidates) {
    let real;
    try { real = fs.realpathSync(c); } catch { continue; }
    const key = process.platform === "win32" ? real.toLowerCase() : real;
    if (seen.has(key) || !fs.statSync(real).isDirectory()) continue;
    seen.add(key);
    out.push(slash(real));
  }
  return out;
}

export function absoluteDir(value, name) {
  const v = text(value, name, { max: 400, required: true });
  if (!path.isAbsolute(v)) throw badRequest(`${name} must be an absolute path: ${v}`);
  let st;
  try { st = fs.statSync(v); } catch { throw badRequest(`${name} does not exist: ${v}`); }
  if (!st.isDirectory()) throw badRequest(`${name} is not a folder: ${v}`);
  return slash(path.resolve(v));
}

const SKIP_DIRS = new Set(["node_modules", "bin", "obj", "target", "dist", "build", "out", "vendor", "__pycache__", "AppData", "Library"]);
const isRepo = async (dir) => {
  try { return (await fs.promises.stat(path.join(dir, ".git"))).isDirectory(); } catch { return false; }
};

// The git repositories under a folder, at most `depth` levels down; a repo's own folders are not searched (worktrees,
// whose .git is a file, are left out). Links are not followed.
export async function findRepos(root, { depth = 3, maxRepos = 1000, maxDirs = 20_000 } = {}) {
  const repos = [];
  let dirs = 0, truncated = false;
  let level = [root];
  for (let d = 0; d <= depth && level.length; d++) {
    const next = [];
    for (const dir of level) {
      if (repos.length >= maxRepos || ++dirs > maxDirs) { truncated = true; break; }
      if (await isRepo(dir)) { repos.push({ name: path.basename(dir), path: slash(dir) }); continue; }
      if (d === depth) continue;
      let entries;
      try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { continue; }
      for (const e of entries) {
        if (e.isDirectory() && !e.name.startsWith(".") && !e.name.startsWith("$") && !SKIP_DIRS.has(e.name)) next.push(path.join(dir, e.name));
      }
    }
    if (truncated) break;
    level = next;
  }
  repos.sort((a, b) => a.path.localeCompare(b.path));
  return { repos, truncated };
}

// atlas.repos from the repos picked: a bare name for a repo right under repoRoot, else { root, repos } per parent
// folder (assistant/atlas/git.js repoDirs). A name is a unit key's repo, so two repos of one name cannot both be mapped.
export function atlasEntries(repoPaths, repoRoot) {
  const byName = new Map();
  for (const p of repoPaths) {
    const name = path.basename(p);
    if (byName.has(name) && byName.get(name) !== p) throw badRequest(`Two repositories are named "${name}" (${byName.get(name)} and ${p}): the atlas can map only one of them`);
    byName.set(name, p);
  }
  const groups = new Map();
  const bare = [];
  const same = (a, b) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);
  for (const p of byName.values()) {
    const parent = slash(path.dirname(p));
    if (repoRoot && same(parent, repoRoot)) bare.push(path.basename(p));
    else {
      if (!groups.has(parent)) groups.set(parent, []);
      groups.get(parent).push(path.basename(p));
    }
  }
  return [...bare, ...[...groups].map(([root, repos]) => ({ root, repos }))];
}

// The picked repos' paths back from atlas.repos (for the wizard reopened later).
export function atlasPaths(entries, repoRoot) {
  const out = [];
  for (const e of entries ?? []) {
    if (typeof e === "string") { if (repoRoot) out.push(`${repoRoot}/${e}`); }
    else if (e && typeof e.root === "string" && Array.isArray(e.repos)) for (const r of e.repos) out.push(`${slash(e.root)}/${r}`);
  }
  return out;
}

export function _resetToolsCacheForTests() {
  toolsCache = null;
}
