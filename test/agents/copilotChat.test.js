// Kepler's chat on GitHub Copilot: its tools over HTTP MCP (assistant/toolsMcp.js) — the token per kind of turn, served
// only during a turn of that kind and only its tools — and the chat turn on Copilot (core/acpLlm.js askCopilotChat):
// Kepler's tools allowed, Copilot's own refused, tool calls and words streamed, deep work on its own process.
// Against a stand-in agent (fake-copilot-llm.mjs) that calls the endpoint as Copilot does; no real Copilot is started.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { serveToolsMcp, toolsMcpServer, scopeTools, toolScopeOf } from "../../assistant/toolsMcp.js";
import { turn } from "../../assistant/tools/turn.js";
import { setToolCallHook, OUTWARD_TOOLS } from "../../assistant/tools/index.js";
import { createCopilotLlm, useCopilotLlmForTests, allowSessionServers, toolNameOf, effortValue } from "../../core/acpLlm.js";
import { dispatchChat } from "../../core/llm.js";
import { getConfig } from "../../core/config.js";

const HERE = path.dirname(fileURLToPath(import.meta.url)).replace(/\\/g, "/");
const LOGIN = () => ({ host: "https://github.com", login: "alex" });
const cfg = getConfig();
const saved = { agents: cfg.agents, llm: cfg.llm, copilot: cfg.copilot };
const homes = [], llms = [];
const newHome = () => { const h = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-copilot-chat-")); homes.push(h); return h; };
const newLlm = (opts = {}) => { const l = createCopilotLlm({ home: newHome(), login: LOGIN, allow: allowSessionServers, ...opts }); llms.push(l); return l; };
const seen = (r) => JSON.parse(r.text);
let http;

before(async () => {
  cfg.agents = { copilot: { command: "node", args: [`${HERE}/fake-copilot-llm.mjs`] } };
  const app = express();
  await new Promise((ok) => { http = app.listen(0, "127.0.0.1", ok); });
  serveToolsMcp(app, http.address().port);
});
beforeEach(() => { cfg.llm = {}; cfg.copilot = {}; turn.scope = null; turn.tools = null; });
after(async () => {
  for (const l of llms) l.close();
  useCopilotLlmForTests(null, "chat");
  useCopilotLlmForTests(null, "deep");
  setToolCallHook(null);
  turn.scope = null; turn.tools = null;
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete cfg[k]; else cfg[k] = v; }
  await new Promise((ok) => http.close(ok));
  // The stand-ins are killed asynchronously (taskkill on Windows): their folders free a moment later.
  await new Promise((r) => setTimeout(r, 1000));
  for (const h of homes) try { fs.rmSync(h, { recursive: true, force: true, maxRetries: 100, retryDelay: 100 }); } catch (e) { console.warn(`could not remove ${h}: ${e.code}`); }
});

async function connect(scope, authorization = toolsMcpServer(scope).headers[0].value) {
  const c = new Client({ name: "test", version: "1" });
  await c.connect(new StreamableHTTPClientTransport(new URL(toolsMcpServer(scope).url), { requestInit: { headers: { Authorization: authorization } } }));
  return c;
}
// An unknown tool: refused by the SDK, as an error result or a thrown McpError.
const call = (c, name) => c.callTool({ name, arguments: {} }).catch((e) => ({ isError: true, content: [{ text: e.message }] }));
const inTurn = async (scope, names, fn) => {
  Object.assign(turn, { scope, tools: new Set(names) });
  try { return await fn(); } finally { Object.assign(turn, { scope: null, tools: null }); }
};

test("names and efforts as Kepler keeps them", () => {
  assert.equal(toolNameOf("kepler-recallMemory", ["kepler", "kepler-jenkins"]), "mcp__kepler__recallMemory");
  assert.equal(toolNameOf("kepler-jenkins-jenkins_status", ["kepler", "kepler-jenkins"]), "mcp__kepler-jenkins__jenkins_status");
  assert.equal(toolNameOf("Viewing file a.js", ["kepler"]), "Viewing file a.js");
  const opts = [{ id: "reasoning_effort", options: [{ value: "low" }, { value: "high" }] }];
  assert.equal(effortValue(opts, { disableThinking: true }), "low");
  assert.equal(effortValue(opts, { effort: "high" }), "high");
  assert.equal(effortValue(opts, { effort: "max" }), null);
  assert.equal(effortValue(null, { disableThinking: true }), null);
  assert.deepEqual([toolScopeOf({ forOwner: true }), toolScopeOf({ forOwner: true, readOnly: true }), toolScopeOf({ forOwner: false, readOnly: true })], ["owner", "ownerRead", "core"]);
});

test("the endpoint: a wrong token is refused; a call outside a turn of its kind or of its tools is refused; within it reaches executeAgentTool", async () => {
  const post = (authorization) => fetch(toolsMcpServer("owner").url, { method: "POST", headers: { Authorization: authorization, "Content-Type": "application/json" }, body: "{}" });
  assert.equal((await post("Bearer nope")).status, 401);
  assert.equal((await post(toolsMcpServer("core").headers[0].value.slice(0, -1))).status, 401);
  const calls = [];
  setToolCallHook((name) => calls.push(name));
  const c = await connect("owner");
  try {
    assert.ok((await c.listTools()).tools.some((t) => t.name === "listAvailableRepos"));
    assert.match((await call(c, "listAvailableRepos")).content[0].text, /No owner chat turn is in flight/);
    await inTurn("core", ["listAvailableRepos"], async () => assert.match((await call(c, "listAvailableRepos")).content[0].text, /No owner chat turn/));
    await inTurn("owner", ["recallMemory"], async () => assert.match((await call(c, "listAvailableRepos")).content[0].text, /not one of this turn's tools/));
    assert.deepEqual(calls, []);
    const r = await inTurn("owner", ["listAvailableRepos"], () => call(c, "listAvailableRepos"));
    assert.ok(!r.isError, r.content[0].text);
    assert.deepEqual(calls, ["listAvailableRepos"]);
  } finally { await c.close(); }
});

test("the colleague endpoint has no outward, owner-only or dashboard tool; the read-only owner endpoint nothing outward", async () => {
  const core = await connect("core");
  try {
    const names = (await core.listTools()).tools.map((t) => t.name);
    assert.ok(names.length > 0);
    assert.deepEqual(names.filter((n) => OUTWARD_TOOLS.has(n) || ["listAvailableRepos", "recallPast", "sessionsOverview"].includes(n)), []);
    assert.deepEqual(names.sort(), scopeTools("core").map((t) => t.name).sort());
    const r = await inTurn("core", ["sessionAssign"], () => call(core, "sessionAssign"));
    assert.ok(r.isError);
  } finally { await core.close(); }
  const read = scopeTools("ownerRead").map((t) => t.name);
  assert.ok(read.includes("listAvailableRepos"));
  assert.deepEqual(read.filter((n) => OUTWARD_TOOLS.has(n)), []);
});

test("a chat turn on Copilot: Kepler's tools over HTTP MCP, Copilot's own refused, tool calls and words streamed", async () => {
  useCopilotLlmForTests(newLlm(), "chat");
  cfg.llm = { chatProvider: "copilot" };
  cfg.copilot = { model: "cheap", fastModel: "big" };
  const tools = [], deltas = [];
  const r = await inTurn("owner", ["listAvailableRepos"], () => dispatchChat({
    caller: "chat", interactive: true, toolScope: "owner", question: "MCP:listAvailableRepos TOOL", systemInstruction: "Be Kepler.",
    claudeContext: { mcpServer: {}, userMcp: true, disableThinking: true, onToolCall: (n) => tools.push(n), onTextDelta: (t) => deltas.push(t) },
  }));
  const s = seen(r);
  assert.equal(s.mcp.permission, "y");
  assert.equal(s.mcp.isError, false, s.mcp.result);
  assert.ok(s.mcp.tools.includes("sessionAssign"), "the owner's endpoint has every tool");
  assert.equal(s.tool, "n", "Copilot's own shell is refused");
  assert.deepEqual(s.servers, ["kepler"]);
  assert.equal(s.model, "cheap");
  assert.equal(s.effort, "low");
  assert.ok(s.prompt.startsWith("<instructions>\nBe Kepler.\n</instructions>"));
  assert.deepEqual(r.toolsUsed, ["mcp__kepler__listAvailableRepos"]);
  assert.deepEqual(tools, ["mcp__kepler__listAvailableRepos"]);
  assert.ok(deltas.join("").startsWith("draft{"));
});

test("a colleague's turn on Copilot reaches the core endpoint: an outward tool is not there", async () => {
  useCopilotLlmForTests(newLlm(), "chat");
  cfg.llm = { chatProvider: "copilot" };
  const r = await inTurn("core", ["recallMemory"], () => dispatchChat({
    caller: "chat", toolScope: "core", question: "MCP:sessionAssign", systemInstruction: "x", claudeContext: { mcpServer: {} },
  }));
  const s = seen(r);
  assert.ok(!s.mcp.tools.includes("sessionAssign"));
  assert.ok(s.mcp.isError || s.mcp.error, JSON.stringify(s.mcp));
});

test("deep work on Copilot runs on its own process; a turn with tools needs its scope", async () => {
  const cwd = newHome();
  useCopilotLlmForTests(newLlm({ cwd, allow: () => true }), "deep");
  useCopilotLlmForTests(newLlm(), "chat");
  cfg.llm = { chatProvider: "copilot" };
  const r = await inTurn("owner", ["listAvailableRepos"], () => dispatchChat({
    caller: "chat", interactive: true, toolScope: "owner", question: "TOOL", systemInstruction: "x", claudeContext: { mcpServer: {}, deepWork: true },
  }));
  // Real paths: macOS's temp folder is /var, a link to /private/var, and the folder handed on is resolved.
  assert.equal(fs.realpathSync(seen(r).cwd), fs.realpathSync(cwd));
  assert.equal(seen(r).tool, "y", "deep work allows Copilot's own tools");
  await assert.rejects(dispatchChat({ caller: "chat", question: "Hi", systemInstruction: "x", claudeContext: { mcpServer: {} } }), /needs its toolScope/);
});
