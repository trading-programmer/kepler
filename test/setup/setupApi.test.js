// The setup wizard's API (api/setup.js, core/setup.js): every input checked, secrets stored but never answered, the
// loopback guard before the setup is complete, the finish that marks it complete and asks for the restart. The outside
// services are a fake fetch; under node --test the config and the secrets change in memory only.
import { test, after, mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { getConfig, persistConfig } from "../../core/config.js";
import createSetupRouter from "../../api/setup.js";
import { createOne, _useOneForTests } from "../../assistant/one/index.js";
import { DEFAULT_ASSISTANT_NAME } from "../../core/identity.js";
import { atlasEntries, atlasPaths, findRepos, checkTools, _resetToolsCacheForTests, tailscaleFrom, copilotUser, checkVoyage } from "../../core/setup.js";

mock.method(console, "log", () => {});

const cfg = getConfig();
const savedCfg = structuredClone(cfg);
const SECRET_NAMES = ["ANTHROPIC_API_KEY", "VOYAGE_API_KEY", "OPENAI_API_KEY", "ELEVENLABS_API_KEY", "KEPLER_LAN_TOKEN"];
const savedEnv = Object.fromEntries(SECRET_NAMES.map((k) => [k, process.env[k]]));
for (const k of SECRET_NAMES) delete process.env[k];
delete cfg.setup?.completedAt;

const GOOD_KEY = "sk-ant-api03-GOODKEY-0123456789abcdef";
const BAD_KEY = "sk-ant-api03-BADKEY-0123456789abcdef";
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const calls = [];
async function fakeFetch(url, init = {}) {
  const u = String(url);
  const headers = new Headers(init.headers);
  calls.push(u);
  if (u.startsWith("https://api.anthropic.com/v1/models")) {
    return headers.get("x-api-key") === GOOD_KEY
      ? json({ data: [{ id: "claude-sonnet-5-5", type: "model" }, { id: "claude-haiku-5-5", type: "model" }], has_more: false, first_id: "a", last_id: "b" })
      : json({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }, 401);
  }
  if (u === "https://api.voyageai.com/v1/embeddings") {
    return headers.get("authorization") === "Bearer voyage-good-key-0123456789" ? json({ data: [{ embedding: new Array(512).fill(0) }] }) : json({ detail: "Provided API key is invalid." }, 401);
  }
  if (u === "https://api.openai.com/v1/embeddings") return json({ error: { message: "You exceeded your current quota", code: "insufficient_quota" } }, 429);
  if (u.endsWith("/api/tags")) return json({ models: [{ name: "llama3:latest" }] });
  if (u.startsWith("https://geocoding-api.open-meteo.com/")) {
    return json({ results: [{ name: "Lisbon", admin1: "Lisbon", country: "Portugal", latitude: 38.71667, longitude: -9.13333, timezone: "Europe/Lisbon" }] });
  }
  throw new Error(`unexpected fetch ${u}`);
}
const fakeRunner = async (file, args) => (file === "git" && args[0] === "ls-remote"
  ? (args[1].includes("reachable") ? { ok: true, out: "abc HEAD" } : { ok: false, error: "Could not resolve host" })
  : { ok: true, out: `${path.basename(file)} 1.0` });

// The Copilot CLI here, as the test sets it.
let copilotNow = { cli: { ok: false, error: "not found" }, user: null };
const COPILOT_MODELS = [{ id: "claude-haiku-4.5", label: "Claude Haiku 4.5 (0.33x)", usage: "0.33x" }, { id: "gpt-5", label: "GPT-5 (1x)", usage: "1x" }];
const fakes = { copilot: async () => copilotNow, copilotModels: async () => COPILOT_MODELS };

const exits = [];
function serve(opts) {
  const app = express();
  app.use(express.json());
  app.use(createSetupRouter({ fetch: fakeFetch, runner: fakeRunner, exit: (code) => exits.push(code), ...fakes, ...opts }));
  return new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
}
const server = await serve({ supervised: true });
const base = `http://127.0.0.1:${server.address().port}`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-setup-"));
after(() => {
  server.close();
  persistConfig(savedCfg);
  for (const [k, v] of Object.entries(savedEnv)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  fs.rmSync(tmp, { recursive: true, force: true });
});

const call = async (method, url, body) => {
  const res = await fetch(base + url, { method, headers: body !== undefined ? { "Content-Type": "application/json" } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, text };
};

test("the page and its files are served, the page with a strict content policy", async () => {
  const res = await fetch(`${base}/setup`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-security-policy"), /script-src 'self'/);
  assert.match(await res.text(), /<script type="module" src="\/setup\/app.js">/);
  for (const f of ["app.js", "i18n.js", "markdown.js", "style.css"]) assert.equal((await fetch(`${base}/setup/${f}`)).status, 200, f);
  assert.equal((await fetch(`${base}/setup/../package.json`)).status, 404);
});

test("identity: required name, a real timezone, coordinates in range, no unknown fields", async () => {
  const ok = { ownerName: "Alex Morgan", assistantName: "", language: "en", timezone: "Europe/Lisbon", location: null, about: "Backend developer at Acme.\nWorks on billing-service." };
  assert.equal((await call("PUT", "/api/setup/identity", { ...ok, ownerName: "  " })).status, 400);
  assert.equal((await call("PUT", "/api/setup/identity", { ...ok, timezone: "Mars/Olympus" })).status, 400);
  assert.equal((await call("PUT", "/api/setup/identity", { ...ok, language: "fr" })).status, 400);
  assert.equal((await call("PUT", "/api/setup/identity", { ...ok, isAdmin: true })).status, 400);
  assert.equal((await call("PUT", "/api/setup/identity", { ...ok, location: { name: "Nowhere", lat: 120, lon: 0 } })).status, 400);
  assert.equal((await call("PUT", "/api/setup/identity", { ...ok, ownerName: "Alex\u0007" })).status, 400);
  const r = await call("PUT", "/api/setup/identity", { ...ok, location: { name: "Lisbon, Portugal", lat: 38.7167, lon: -9.1333 } });
  assert.equal(r.status, 200);
  assert.equal(cfg.identity.ownerName, "Alex Morgan");
  assert.equal(cfg.identity.assistantName, DEFAULT_ASSISTANT_NAME, "an empty name is the default one");
  assert.deepEqual(cfg.identity.location, { name: "Lisbon, Portugal", lat: 38.7167, lon: -9.1333 });
  assert.ok(r.data.steps.identity.at);
  await call("PUT", "/api/setup/identity", ok);
  assert.equal(cfg.identity.location, undefined, "no home town removes the old one");
});

test("models: Claude by key or cloud provider, checked before anything is stored", async () => {
  const body = { chatProvider: "claude", chatModel: "claude-sonnet-5-5", backgroundProvider: "claude", backgroundModel: "claude-haiku-5-5", dailyUsd: 3 };
  assert.equal((await call("PUT", "/api/setup/models", body)).status, 400, "no key and no cloud provider");
  assert.equal((await call("PUT", "/api/setup/models", { ...body, apiKey: "not-a-key-0123456789" })).status, 400);
  assert.equal((await call("PUT", "/api/setup/models", { ...body, apiKey: GOOD_KEY, dailyUsd: -1 })).status, 400);
  assert.equal((await call("PUT", "/api/setup/models", { ...body, apiKey: GOOD_KEY, chatModel: "claude sonnet; rm -rf" })).status, 400);
  assert.equal((await call("PUT", "/api/setup/models", { ...body, subscription: true })).status, 400, "no Claude Code login in this edition");
  assert.equal((await call("PUT", "/api/setup/models", { ...body, apiKey: GOOD_KEY, chatProvider: "gemini" })).status, 400);
  assert.equal(process.env.ANTHROPIC_API_KEY, undefined, "a refused save stores nothing");
  const r = await call("PUT", "/api/setup/models", { ...body, apiKey: GOOD_KEY, dailyUsd: 2.5 });
  assert.equal(r.status, 200);
  assert.equal(process.env.ANTHROPIC_API_KEY, GOOD_KEY);
  assert.ok(!r.text.includes(GOOD_KEY));
  assert.equal(r.data.secrets.ANTHROPIC_API_KEY, true);
  assert.deepEqual([cfg.model, cfg.fastModel, cfg.budget.dailyUsd, cfg.llm.chatProvider, cfg.llm.backgroundProvider], ["claude-sonnet-5-5", "claude-haiku-5-5", 2.5, "claude", "claude"]);
  assert.ok(r.data.steps.models.at);
  delete process.env.ANTHROPIC_API_KEY;
  const cloud = await call("PUT", "/api/setup/models", { ...body, cloud: true });
  assert.equal(cloud.status, 200, "a cloud provider needs no key");
  assert.equal(cloud.data.models.claude.cloud, true);
});

test("models: Copilot only when its CLI is installed and signed in; Claude then not needed", async () => {
  const body = { chatProvider: "copilot", chatModel: "", backgroundProvider: "copilot", backgroundModel: "claude-haiku-4.5", dailyRequests: 20 };
  assert.equal((await call("PUT", "/api/setup/models", body)).status, 400, "no Copilot CLI");
  copilotNow = { cli: { ok: true, version: "1.0.106" }, user: null };
  assert.equal((await call("PUT", "/api/setup/models", body)).status, 400, "not signed in");
  copilotNow = { cli: { ok: true, version: "1.0.106" }, user: { login: "alex", host: "github.com" } };
  assert.equal((await call("PUT", "/api/setup/models", { ...body, dailyRequests: 1.5 })).status, 400);
  assert.equal((await call("PUT", "/api/setup/models", { ...body, chatProvider: "claude", chatModel: "claude-sonnet-5-5" })).status, 400, "the chat on Claude, which does not answer");
  assert.deepEqual((await call("GET", "/api/setup/copilot/models")).data, { models: COPILOT_MODELS });
  const r = await call("PUT", "/api/setup/models", body);
  assert.equal(r.status, 200);
  assert.deepEqual([cfg.llm.chatProvider, cfg.llm.backgroundProvider, cfg.copilot.model, cfg.copilot.fastModel, cfg.copilot.dailyRequests], ["copilot", "copilot", undefined, "claude-haiku-4.5", 20]);
  assert.deepEqual(r.data.models.copilot, { model: null, fastModel: "claude-haiku-4.5" });
  assert.equal(r.data.models.dailyRequests, 20);
  copilotNow = { cli: { ok: false, error: "not found" }, user: null };
});

test("a setup from before the models step: its Claude step counts while Claude still answers", async () => {
  const saved = structuredClone(cfg.setup.steps);
  const savedLlm = structuredClone(cfg.llm);
  cfg.setup.steps = { identity: saved.identity, claude: { at: "2026-11-01T10:00:00.000Z", cloud: true }, copilot: { at: "2026-11-01T10:01:00.000Z" } };
  let r = await call("GET", "/api/setup/state");
  assert.deepEqual(r.data.steps.models, { at: "2026-11-01T10:00:00.000Z", cloud: true });
  assert.equal("claude" in r.data.steps || "copilot" in r.data.steps, false, "the old steps are not steps any more");
  cfg.setup.steps = { identity: saved.identity, claude: { at: "2026-11-01T10:00:00.000Z", cloud: false } };
  r = await call("GET", "/api/setup/state");
  assert.equal(r.data.steps.models, undefined, "a key-based Claude step without the key: to do again");
  cfg.setup.steps = { identity: saved.identity, copilot: { at: "2026-11-01T10:01:00.000Z" } };
  assert.equal((await call("GET", "/api/setup/state")).data.steps.models, undefined, "the Copilot step alone chose nothing");
  cfg.setup.steps = saved;
  cfg.llm = savedLlm;
});

test("the state says which secrets are set, never their values", async () => {
  process.env.OPENAI_API_KEY = "sk-openai-STATEVALUE-0123456789";
  process.env.KEPLER_LAN_TOKEN = "lan-token-STATEVALUE-0123456789";
  const r = await call("GET", "/api/setup/state");
  assert.equal(r.status, 200);
  assert.ok(!r.text.includes("STATEVALUE"));
  assert.equal(r.data.secrets.OPENAI_API_KEY, true);
  assert.equal(r.data.secrets.VOYAGE_API_KEY, false);
  assert.equal(r.data.identity.ownerName, "Alex Morgan");
  assert.ok(r.data.bootedAt && r.data.catalog.chatModels.length && r.data.paths.knowledgeServer.endsWith("mcp/knowledge-server.mjs"));
  delete process.env.OPENAI_API_KEY;
  delete process.env.KEPLER_LAN_TOKEN;
});

test("memory: each provider with what it needs", async () => {
  assert.equal((await call("PUT", "/api/setup/memory", { provider: "pinecone" })).status, 400);
  assert.equal((await call("PUT", "/api/setup/memory", { provider: "voyage" })).status, 400, "no Voyage key");
  assert.equal((await call("PUT", "/api/setup/memory", { provider: "ollama", ollamaUrl: "file:///etc/passwd" })).status, 400);
  assert.equal((await call("PUT", "/api/setup/memory", { provider: "local", apiKey: "voyage-good-key-0123456789" })).status, 400);
  let r = await call("PUT", "/api/setup/memory", { provider: "voyage", apiKey: "voyage-good-key-0123456789" });
  assert.equal(r.status, 200);
  assert.deepEqual(cfg.embeddings, { provider: "voyage", model: "voyage-3-lite" });
  assert.ok(!r.text.includes("voyage-good-key"));
  r = await call("PUT", "/api/setup/memory", { provider: "ollama", ollamaUrl: "http://127.0.0.1:11434/", model: "nomic-embed-text" });
  assert.deepEqual(cfg.embeddings, { provider: "ollama", model: "nomic-embed-text", ollamaUrl: "http://127.0.0.1:11434" });
  r = await call("PUT", "/api/setup/memory", { provider: "local" });
  assert.deepEqual(cfg.embeddings, { provider: "local" });
  delete process.env.VOYAGE_API_KEY;
});

test("voice: known voices and models only, the keys a choice needs", async () => {
  assert.equal((await call("PUT", "/api/setup/voice", { provider: "openai", voice: "nobody", openaiKey: "sk-openai-test-0123456789" })).status, 400);
  assert.equal((await call("PUT", "/api/setup/voice", { provider: "elevenlabs", voice: "abcdefgh12" })).status, 400, "no ElevenLabs key");
  assert.equal((await call("PUT", "/api/setup/listening", { provider: "openai" })).status, 400, "no OpenAI key");
  let r = await call("PUT", "/api/setup/voice", { provider: "openai", voice: "nova", model: "tts-1", openaiKey: "sk-openai-test-0123456789" });
  assert.equal(r.status, 200);
  assert.deepEqual([cfg.voice, !!r.data.steps.voice, r.data.steps.listening], [{ tts: { provider: "openai", voice: "nova", model: "tts-1" } }, true, undefined], "listening is a step of its own");
  r = await call("PUT", "/api/setup/listening", { provider: "openai" });
  assert.deepEqual([r.status, !!r.data.steps.listening], [200, true], "the key given for speaking serves listening too");
  assert.deepEqual(cfg.voice, { tts: { provider: "openai", voice: "nova", model: "tts-1" }, stt: { provider: "openai" } });
  delete cfg.setup.steps.listening;
  assert.deepEqual((await call("GET", "/api/setup/state")).data.steps.listening, cfg.setup.steps.voice, "chosen in the voice step, before listening had its own");
  await call("PUT", "/api/setup/voice", { provider: "none" });
  await call("PUT", "/api/setup/listening", { provider: "none" });
  assert.deepEqual(cfg.voice, { tts: { provider: "none" }, stt: { provider: "none" } }, "switching off drops the old voice");
  delete process.env.OPENAI_API_KEY;
});

test("Kepler One: a screen that is there, or skipped; one picked in the orbit counts", async () => {
  _useOneForTests(createOne({ providers: () => [{ key: "monitor", list: async () => [{ id: "1", name: "Desk", main: true }], open: async () => {}, close: async () => {} }], chosen: () => cfg.one?.screen ?? null, choose: (id) => { cfg.one = { screen: id }; } }));
  after(() => _useOneForTests(null));
  assert.deepEqual((await call("GET", "/api/setup/screens")).data.screens.map((s) => s.id), ["monitor:1"]);
  assert.equal((await call("PUT", "/api/setup/one", { screen: "monitor:9" })).status, 404);
  let r = await call("PUT", "/api/setup/one", { screen: "monitor:1" });
  assert.deepEqual([r.status, r.data.one, !!r.data.steps.one.at], [200, { screen: "monitor:1" }, true]);
  delete cfg.setup.steps.one;
  assert.ok((await call("GET", "/api/setup/state")).data.steps.one);
  delete cfg.one;
  r = await call("POST", "/api/setup/step/one", { skipped: true });
  assert.equal(r.data.steps.one.skipped, true);
  assert.equal((await call("PUT", "/api/setup/one", { screen: "monitor:1" })).data.steps.one.skipped, false, "skipped once, done now");
});

test("code: repos found three levels deep, picked inside the folders, written as atlas entries", async () => {
  const mk = (...p) => fs.mkdirSync(path.join(tmp, ...p), { recursive: true });
  mk("billing-service", ".git");
  mk("billing-service", "nested", ".git"); // inside a repo: not searched
  mk("team", "web-app", ".git");
  mk("node_modules", "lib", ".git");
  mk("a", "b", "c", "too-deep", ".git");
  fs.writeFileSync(path.join(tmp, "team", "worktree-file"), "");
  const root = tmp.replace(/\\/g, "/");
  const scan = await call("POST", "/api/setup/scan-repos", { roots: [root] });
  assert.equal(scan.status, 200);
  assert.deepEqual(scan.data.roots[0].repos.map((r) => r.name), ["billing-service", "web-app"]);
  assert.equal((await call("POST", "/api/setup/scan-repos", { roots: ["relative/path"] })).status, 400);
  assert.equal((await call("PUT", "/api/setup/code", { repoRoots: [root], atlasRepos: [os.homedir().replace(/\\/g, "/")] })).status, 400, "a repo outside the folders");
  assert.equal((await call("PUT", "/api/setup/code", { repoRoots: [root], atlasRepos: [], workNetworkCheck: "--upload-pack=evil" })).status, 400);
  const r = await call("PUT", "/api/setup/code", { repoRoots: [root], atlasRepos: [`${root}/billing-service`, `${root}/team/web-app`], workNetworkCheck: "https://git.example.com/team/infra.git" });
  assert.equal(r.status, 200);
  assert.deepEqual(cfg.workspace, { repoRoots: [root], repoRoot: root });
  assert.deepEqual(cfg.atlas.repos, ["billing-service", { root: `${root}/team`, repos: ["web-app"] }]);
  assert.equal(cfg.workNetwork.check, "https://git.example.com/team/infra.git");
  assert.deepEqual(r.data.code.atlasRepos, [`${root}/billing-service`, `${root}/team/web-app`]);
  await call("PUT", "/api/setup/code", { repoRoots: [root], atlasRepos: [], workNetworkCheck: "" });
  assert.equal(cfg.workNetwork.check, undefined);
});

test("atlas entries: one name once, bare under the repo root, grouped elsewhere", () => {
  assert.deepEqual(atlasEntries(["/src/a", "/src/x/b", "/src/x/c"], "/src"), ["a", { root: "/src/x", repos: ["b", "c"] }]);
  assert.throws(() => atlasEntries(["/src/a", "/src/x/a"], "/src"), /Two repositories are named "a"/);
  assert.deepEqual(atlasPaths(["a", { root: "/src/x", repos: ["b"] }], "/src"), ["/src/a", "/src/x/b"]);
});

test("findRepos stops at its limits and says so", async () => {
  const r = await findRepos(tmp.replace(/\\/g, "/"), { maxRepos: 1 });
  assert.equal(r.repos.length, 1);
  assert.equal(r.truncated, true);
});

test("checks: a key the service accepts or refuses, never echoed", async () => {
  let r = await call("POST", "/api/setup/validate/anthropic", { key: GOOD_KEY });
  assert.deepEqual([r.status, r.data.ok, r.data.models], [200, true, ["claude-sonnet-5-5", "claude-haiku-5-5"]]);
  r = await call("POST", "/api/setup/validate/anthropic", { key: BAD_KEY });
  assert.equal(r.data.ok, false);
  assert.ok(!r.text.includes(BAD_KEY));
  assert.equal((await call("POST", "/api/setup/validate/anthropic", {})).status, 400, "no key typed and none stored");
  assert.equal((await call("POST", "/api/setup/validate/anthropic", { key: "short" })).status, 400);
  assert.equal((await call("POST", "/api/setup/validate/github", { key: GOOD_KEY })).status, 400);
  r = await call("POST", "/api/setup/validate/voyage", { key: "voyage-bad-key-0123456789" }); // gitleaks:allow (a made-up key the fake rejects)
  assert.equal(r.data.ok, false);
  r = await call("POST", "/api/setup/validate/openai", { key: "sk-openai-test-0123456789" });
  assert.equal(r.data.ok, false);
  assert.match(r.data.detail, /no credit/);
  r = await call("POST", "/api/setup/validate/ollama", { url: "http://127.0.0.1:11434", model: "nomic-embed-text" });
  assert.equal(r.data.ok, false);
  assert.match(r.data.detail, /ollama pull nomic-embed-text/);
});

test("the place lookup, the work-network check and the tools", async () => {
  const g = await call("POST", "/api/setup/geocode", { name: "Lisbon" });
  assert.deepEqual(g.data.results[0], { name: "Lisbon", region: "Lisbon", country: "Portugal", lat: 38.7167, lon: -9.1333, timezone: "Europe/Lisbon" });
  assert.equal((await call("POST", "/api/setup/geocode", { name: "L" })).status, 400);
  assert.equal((await call("POST", "/api/setup/check-network", { url: "git@reachable.example.com:team/x.git" })).data.ok, true);
  assert.equal((await call("POST", "/api/setup/check-network", { url: "git@offline.example.com:team/x.git" })).data.ok, false);
  _resetToolsCacheForTests();
  const tools = await checkTools({ runner: fakeRunner });
  assert.equal(tools.git.ok, true);
  assert.ok("claudeCli" in tools && "sox" in tools);
});

test("optional steps are marked seen or skipped", async () => {
  assert.equal((await call("POST", "/api/setup/step/identity", {})).status, 400);
  const r = await call("POST", "/api/setup/step/voice", { skipped: true });
  assert.equal(r.status, 200);
  assert.equal(r.data.steps.voice.skipped, true);
});

test("before the setup is complete only loopback callers reach the wizard", async () => {
  const router = createSetupRouter({ fetch: fakeFetch, exit: () => {}, ...fakes });
  const ask = (remoteAddress, url = "/api/setup/state") => new Promise((resolve) => {
    const req = { method: "GET", url, headers: {}, socket: { remoteAddress } };
    const res = { statusCode: 200, set() { return this; }, status(c) { this.statusCode = c; return this; }, json(b) { resolve({ status: this.statusCode, body: b }); } };
    router(req, res, () => resolve({ status: 404 }));
  });
  delete cfg.setup.completedAt;
  assert.equal((await ask("192.168.1.50")).status, 403);
  assert.equal((await ask("192.168.1.50", "/setup")).status, 403);
  assert.equal((await ask("::ffff:10.0.0.7")).status, 403);
  assert.equal((await ask("127.0.0.1")).status, 200);
  cfg.setup.completedAt = new Date().toISOString();
  assert.equal((await ask("192.168.1.50")).status, 200, "once set up, the access guard (token) decides");
  delete cfg.setup.completedAt;
});

test("finish: needs the name and the models, each choice's provider answering; marks the setup complete, asks for the restart", async () => {
  const name = cfg.identity.ownerName;
  delete cfg.identity.ownerName;
  assert.equal((await call("POST", "/api/setup/finish")).status, 409);
  cfg.identity.ownerName = name;
  assert.equal(cfg.llm.chatProvider, "copilot");
  copilotNow = { cli: { ok: true, version: "1.0.106" }, user: null };
  assert.equal((await call("POST", "/api/setup/finish")).status, 409, "on Copilot, which is signed out");
  copilotNow = { cli: { ok: true, version: "1.0.106" }, user: { login: "alex", host: "github.com" } };
  const r = await call("POST", "/api/setup/finish");
  assert.equal(r.status, 200);
  assert.deepEqual(r.data, { ok: true, restart: "auto" });
  assert.ok(cfg.setup.completedAt);
  assert.deepEqual(exits, [42]);
  const plain = await serve({ supervised: false });
  const res = await fetch(`http://127.0.0.1:${plain.address().port}/api/setup/finish`, { method: "POST" });
  assert.deepEqual(await res.json(), { ok: true, restart: "manual" });
  assert.deepEqual(exits, [42, 0], "without a supervisor Kepler stops and is started again by hand");
  plain.close();
});

test("Tailscale here: its MagicDNS name (else its IPv4 address) with Kepler's port, and whether a phone is in the tailnet", () => {
  const status = {
    BackendState: "Running", CurrentTailnet: { MagicDNSEnabled: true },
    Self: { DNSName: "my-pc.tailnet-name.ts.net.", TailscaleIPs: ["100.64.0.5", "fd7a:115c:a1e0::5"] },
    Peer: { a: { OS: "windows" } },
  };
  assert.deepEqual(tailscaleFrom(status, 8099), { url: "http://my-pc.tailnet-name.ts.net:8099", phone: false });
  assert.deepEqual(tailscaleFrom({ ...status, CurrentTailnet: { MagicDNSEnabled: false }, Peer: { b: { OS: "android" } } }, 8081), { url: "http://100.64.0.5:8081", phone: true });
  assert.equal(tailscaleFrom({ ...status, BackendState: "NeedsLogin" }, 8081), null);
});

test("Copilot: who is signed in, from its own config (comments in it); no step of its own", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-copilot-"));
  assert.equal(copilotUser(dir), null, "no config: nobody");
  fs.writeFileSync(path.join(dir, "config.json"), '// User settings belong in settings.json.\n{ "loggedInUsers": [{ "host": "https://example.ghe.com", "login": "alex" }] }');
  assert.deepEqual(copilotUser(dir), { login: "alex", host: "example.ghe.com" });
  fs.rmSync(dir, { recursive: true, force: true });

  assert.equal((await call("POST", "/api/setup/step/copilot", { skipped: false })).status, 400, "no step of its own: the models step holds it");
  assert.equal((await call("PUT", "/api/setup/claude", {})).status, 404);
});

test("an account check's long error answer cut where the key stands keeps none of it: masked before it is cut", async () => {
  const key = "pa-fake-0123456789abcdefghij";
  const fetch = async () => new Response(JSON.stringify({ detail: `${"x".repeat(190)} ${key}` }), { status: 500 });
  const r = await checkVoyage(key, { fetch });
  assert.equal(r.ok, false);
  assert.ok(!r.detail.includes(key.slice(0, 9)), r.detail);
});
