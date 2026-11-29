// Kepler on GitHub Copilot alone: no Anthropic key, no cloud provider, no Claude Code folder. The setup takes
// Copilot for both choices and finishes; the chat (with Kepler's tools), the boot warm-up and background work go to
// Copilot; sessions offer and default to Copilot; the orbit shows no Claude gauge. Every Claude path checks its access
// first (core/llm.js claudeEnv, dispatchChat), so a Claude call attempted here would throw — and fail these calls.
// Against the stand-in agent (fake-copilot-llm.mjs); no real Copilot or Claude is started.
import { test, before, after, mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { getConfig } from "../../core/config.js";
import { claudeAuthProblem, dispatchChat } from "../../core/llm.js";
import { createCopilotLlm, useCopilotLlmForTests, allowSessionServers } from "../../core/acpLlm.js";
import { serveToolsMcp } from "../../assistant/toolsMcp.js";
import { askKepler, prewarmChat } from "../../assistant/chatAgent.js";
import { providers, defaultProvider } from "../../assistant/sessionHost.js";
import { startSettings } from "../../assistant/orbitHost.js";
import createSetupRouter from "../../api/setup.js";

const HERE = path.dirname(fileURLToPath(import.meta.url)).replace(/\\/g, "/");
const LOGIN = () => ({ host: "https://github.com", login: "alex" });
const cfg = getConfig();
const saved = structuredClone({ agents: cfg.agents, llm: cfg.llm, copilot: cfg.copilot, setup: cfg.setup });
const CLOUD = ["CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"];
const ENV = ["ANTHROPIC_API_KEY", "USERPROFILE", "HOME", ...CLOUD];
const savedEnv = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
const homes = [], llms = [];
const newHome = () => { const h = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-copilot-only-")); homes.push(h); return h; };
const newLlm = (opts = {}) => { const l = createCopilotLlm({ home: newHome(), login: LOGIN, ...opts }); llms.push(l); return l; };
const logged = [];
let http;

before(async () => {
  // A home with Copilot signed in and no Claude Code at all (os.homedir() reads these).
  const home = newHome();
  fs.mkdirSync(path.join(home, ".copilot"));
  fs.writeFileSync(path.join(home, ".copilot", "config.json"), JSON.stringify({ lastLoggedInUser: { host: "https://github.com", login: "alex" } }));
  process.env.USERPROFILE = home;
  process.env.HOME = home;
  for (const k of ["ANTHROPIC_API_KEY", ...CLOUD]) delete process.env[k];
  cfg.llm = { auth: "api-key" };
  cfg.copilot = {};
  cfg.agents = { copilot: { command: "node", args: [`${HERE}/fake-copilot-llm.mjs`] } };
  useCopilotLlmForTests(newLlm(), "background");
  useCopilotLlmForTests(newLlm({ allow: allowSessionServers }), "chat");
  const app = express();
  await new Promise((ok) => { http = app.listen(0, "127.0.0.1", ok); });
  serveToolsMcp(app, http.address().port);
  for (const level of ["warn", "error"]) mock.method(console, level, (...a) => logged.push(a.join(" ")));
});
after(async () => {
  mock.restoreAll();
  for (const l of llms) l.close();
  useCopilotLlmForTests(null, "background");
  useCopilotLlmForTests(null, "chat");
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete cfg[k]; else cfg[k] = v; }
  for (const [k, v] of Object.entries(savedEnv)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  await new Promise((ok) => http.close(ok));
  // The stand-ins are killed asynchronously (taskkill on Windows): their folders free a moment later.
  await new Promise((r) => setTimeout(r, 1000));
  for (const h of homes) try { fs.rmSync(h, { recursive: true, force: true, maxRetries: 100, retryDelay: 100 }); } catch (e) { console.warn(`could not remove ${h}: ${e.code}`); }
});

test("Claude is really not reachable here", () => {
  assert.match(claudeAuthProblem(), /ANTHROPIC_API_KEY is not set/);
});

test("the setup: Copilot for the chat and the background work, without Claude, and the finish", async () => {
  const exits = [];
  const app = express();
  app.use(express.json());
  app.use(createSetupRouter({
    exit: (code) => exits.push(code), supervised: true,
    copilot: async () => ({ cli: { ok: true, version: "1.0.106" }, user: { login: "alex", host: "github.com" } }),
    copilotModels: async () => [{ id: "cheap", label: "Cheap (0.33x)", usage: "0.33x" }],
  }));
  const server = await new Promise((ok) => { const s = app.listen(0, "127.0.0.1", () => ok(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const send = (method, url, body) => fetch(base + url, { method, headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
  try {
    const r = await send("PUT", "/api/setup/models", { chatProvider: "copilot", chatModel: "big", backgroundProvider: "copilot", backgroundModel: "cheap", dailyRequests: 30 });
    assert.equal(r.status, 200, await r.clone().text());
    const state = await r.json();
    assert.equal(state.secrets.ANTHROPIC_API_KEY, false, "no Anthropic key here");
    assert.deepEqual([cfg.llm.chatProvider, cfg.llm.backgroundProvider, cfg.copilot.model, cfg.copilot.fastModel], ["copilot", "copilot", "big", "cheap"]);
    const f = await send("POST", "/api/setup/finish");
    assert.equal(f.status, 200, await f.clone().text());
    assert.deepEqual(exits, [42]);
  } finally {
    server.close();
  }
});

test("the boot warm-up, a chat turn with Kepler's tools and background work all go to Copilot", async () => {
  await prewarmChat();
  const chat = await askKepler("MCP:listAvailableRepos which repos do I have?", { chatId: "dashboard:owner" });
  const seen = JSON.parse(chat.text ?? chat);
  assert.equal(seen.model, "big", "the chat on copilot.model");
  assert.ok(seen.servers.includes("kepler"), "Kepler's tools over MCP");
  assert.equal(seen.mcp.permission, "y", "Kepler's own tool allowed");
  assert.equal(seen.mcp.isError, false, `the tool ran in the turn: ${seen.mcp.result ?? seen.mcp.error}`);
  const bg = await dispatchChat({ caller: "digest", question: "Sum up the day", systemInstruction: "Be brief." });
  assert.equal(JSON.parse(bg.text).model, "cheap", "background work on copilot.fastModel");
  assert.deepEqual(logged.filter((l) => /ANTHROPIC|Claude|claude/.test(l)), [], "nothing tried Claude");
});

test("sessions: only Copilot is offered, and a new one starts there", () => {
  assert.deepEqual(providers().map((p) => p.key), ["copilot"]);
  assert.equal(defaultProvider(), "copilot");
  assert.equal(startSettings().provider, "copilot");
});
