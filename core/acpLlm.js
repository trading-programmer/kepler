// core/acpLlm.js — Kepler's own model calls on GitHub Copilot (core/providers.js): Copilot CLI processes in ACP mode
// (assistant/agents/acp.js), kept running, and a new session per call.
//
// Isolated like a bare Claude call (core/llm.js): its own COPILOT_HOME — none of the owner's plugins, MCP servers or
// skills, and its sessions stay out of the owner's Copilot session list — an empty working folder, no custom
// instructions, no built-in MCP servers. Three processes, each started on first use:
// - background: no tools at all. "--available-tools=none" leaves Copilot's allowlist with nothing it knows (an empty
//   value would be ignored); a permission request is refused all the same.
// - chat: only the MCP servers each session is given — Kepler's tools over HTTP (assistant/toolsMcp.js) and the hub's
//   (assistant/mcpHub.js) — and none of Copilot's built-ins.
// - deep work: the owner's deep-mode turns, in the workspace root with Copilot's built-ins and its instruction files,
//   every call allowed, as Claude's bypassPermissions deep turns.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AcpAgent } from "../assistant/agents/acp.js";
import { agent } from "../assistant/agents/index.js";
import { copilotLogin } from "../assistant/agents/quota.js";
import { recordUsage } from "./usage.js";
import { REPO_ROOT } from "./workspace.js";

const ISOLATION = ["--no-custom-instructions", "--disable-builtin-mcps"];
// Under node --test a folder of the run's own, so no test touches data/.
const HOME = process.env.NODE_TEST_CONTEXT ? fs.mkdtempSync(path.join(os.tmpdir(), "kepler-copilot-")) : path.resolve("data", "copilot");
// Copilot keeps every session on disk (~40 KB each): the ones older than this go when a process starts.
const KEEP_SESSIONS_MS = 24 * 3_600_000;
// Each session also stays in the process's memory: after this many calls the process is replaced once it is idle.
const RECYCLE_AFTER = 200;

// The Copilot ACP agent (assistant/agents/index.js, cfg.agents.copilot may override it) with these flags.
const copilotSpec = (flags) => () => { const a = agent("copilot"); return { ...a, args: [...a.args, ...flags] }; };

// The isolated home under `home` (state: COPILOT_HOME, work: an empty folder) with the owner's login — only its host
// and name: the token stays in the system's credential store, keyed by both. Old sessions are removed.
export function prepareCopilotHome(home, login) {
  const state = path.join(home, "home"), work = path.join(home, "work");
  const { host, login: user } = login();
  fs.mkdirSync(state, { recursive: true });
  fs.mkdirSync(work, { recursive: true });
  fs.writeFileSync(path.join(state, "config.json"), JSON.stringify({ lastLoggedInUser: { host, login: user }, loggedInUsers: [{ host, login: user }] }));
  const sessions = path.join(state, "session-state");
  if (fs.existsSync(sessions)) {
    for (const d of fs.readdirSync(sessions)) {
      const p = path.join(sessions, d);
      try { if (Date.now() - fs.statSync(p).mtimeMs > KEEP_SESSIONS_MS) fs.rmSync(p, { recursive: true, force: true }); }
      catch (e) { console.warn(`[copilot] could not remove the old session ${d}: ${e.message}`); }
    }
  }
  return { state, work };
}

// The ACP prompt has no system field: the instructions go in front of the question, marked as such.
export function promptText(systemInstruction, question) {
  const q = question || "(no text)";
  return systemInstruction ? `<instructions>\n${systemInstruction}\n</instructions>\n\n${q}` : q;
}

// ACP usage → Kepler's usage columns. ACP's inputTokens include the cache reads and writes; Claude's input_tokens do not.
export function usageOf(u = {}) {
  const cacheRead = u.cachedReadTokens ?? 0, cacheCreate = u.cachedWriteTokens ?? 0;
  return { input: Math.max(0, (u.inputTokens ?? 0) - cacheRead - cacheCreate), output: u.outputTokens ?? 0, cacheCreate, cacheRead };
}

// Copilot titles an MCP tool call "<server>-<tool>"; Kepler names it as the Agent SDK does (mcp__<server>__<tool>), so
// both providers' tool lists read alike. Longest server name first: "kepler-jenkins-x" is not kepler's.
export function toolNameOf(title, servers) {
  const t = String(title ?? "");
  const server = [...servers].sort((a, b) => b.length - a.length).find((s) => t.startsWith(`${s}-`));
  return server ? `mcp__${server}__${t.slice(server.length + 1)}` : t;
}

// The value of a session's reasoning_effort option to use: the asked effort, or for disableThinking the lowest one
// offered; null when the model offers no such option (one that does not reason) or not that value.
export function effortValue(configOptions, { effort = null, disableThinking = false } = {}) {
  const opt = (configOptions ?? []).find((o) => o.id === "reasoning_effort");
  const values = (opt?.options ?? []).map((o) => o.value);
  if (effort) return values.includes(effort) ? effort : null;
  if (disableThinking) return ["none", "minimal", "low"].find((v) => values.includes(v)) ?? null;
  return null;
}

// spec(): the agent with its flags (read per start: the chat's names the hub servers, which change with the plugins);
// home, login: a test's own (a temp folder, a fictional login); cwd: the process's working folder (else the empty one);
// allow(toolCall, call): the answer to a permission request.
export function createCopilotLlm({ spec = copilotSpec([...ISOLATION, "--available-tools=none"]), home = HOME, login = copilotLogin, cwd = null, allow = () => false } = {}) {
  const turns = new Map(); // sessionId → { text, messageId, onTextDelta, onToolCall, servers, tools: Map(toolCallId → name), toolsUsed, configOptions }
  let live = null;         // Promise<AcpAgent> of the running process
  let liveArgs = null;     // the arguments it was started with
  let calls = 0, inflight = 0;

  // Only the model's own words: Copilot also sends its notices ("Info: Disabled tools: …") as message chunks, those
  // without a messageId. A new message replaces the last one — the final message is the answer, as on Claude.
  function onUpdate(u, sessionId) {
    const t = turns.get(sessionId);
    if (!t) return;
    if (u.sessionUpdate === "config_option_update") { t.configOptions = u.configOptions ?? t.configOptions; return; }
    if (u.sessionUpdate === "tool_call") {
      const name = toolNameOf(u.title, t.servers);
      t.tools.set(u.toolCallId, name);
      t.toolsUsed.push(name);
      if (t.onToolCall) try { t.onToolCall(name, u.rawInput ?? {}); } catch { /* display only */ }
      return;
    }
    if (u.sessionUpdate !== "agent_message_chunk" || u.content?.type !== "text" || !u.messageId) return;
    if (u.messageId !== t.messageId) { t.messageId = u.messageId; t.text = ""; }
    t.text += u.content.text;
    if (t.onTextDelta) try { t.onTextDelta(u.content.text); } catch (e) { console.warn("[copilot] onTextDelta error:", e.message); }
  }

  // The permission request names the tool without its server: the session's own tool_call update before it has both.
  function onPermission(tc) {
    const t = [...turns.values()].find((x) => x.tools.has(tc.toolCallId));
    const ok = allow(tc, { name: t?.tools.get(tc.toolCallId) ?? null, servers: t?.servers ?? [] });
    if (!ok) console.warn(`[copilot] refused a tool call: ${tc.kind ?? "?"} ${tc.title ?? ""}`);
    return ok;
  }

  function start(s) {
    const { state, work } = prepareCopilotHome(home, login);
    const a = new AcpAgent(s, {
      cwd: cwd ?? work, env: { COPILOT_HOME: state }, onUpdate, onPermission,
      onExit: (e) => { if (live === p) live = null; if (!/was stopped/.test(e.message)) console.warn(`[copilot] ${e.message}`); },
    });
    const p = a.start().then(() => a);
    // A start that failed is tried again by the next call.
    p.catch(() => { if (live === p) live = null; });
    liveArgs = JSON.stringify(s.args);
    return p;
  }

  function retire() {
    const old = live;
    live = null;
    old?.then((x) => x.close(), () => {});
  }

  // The process, started if none runs; one started with other flags is replaced once nothing waits on it.
  function ensure() {
    const s = spec();
    if (live && liveArgs !== JSON.stringify(s.args) && inflight === 1) retire();
    live ??= start(s);
    return live;
  }

  // One call: { text, stopReason, usage, model, requests, toolsUsed }. model: an id from Copilot's own list, null its
  // default. mcpServers: the session's (ACP http entries, each with its name).
  async function ask({ systemInstruction, question, model = null, images = null, onTextDelta = null, onToolCall = null, mcpServers = [], effort = null, disableThinking = false }) {
    inflight++; // before the wait: a recycle must not close the process this call is about to use
    let sessionId = null;
    try {
      const a = await ensure();
      sessionId = await a.newSession(mcpServers);
      const t = { text: "", messageId: null, onTextDelta, onToolCall, servers: mcpServers.map((m) => m.name), tools: new Map(), toolsUsed: [], configOptions: a.configOptions };
      turns.set(sessionId, t);
      const list = a.models?.availableModels ?? [];
      if (model && !list.some((m) => m.modelId === model)) {
        throw new Error(`"${model}" is not one of Copilot's models here (${list.map((m) => m.modelId).join(", ")})`);
      }
      if (model) await a.setModel(sessionId, model);
      // Thinking only delays a spoken answer; the effort a caller asks for. A model that does not reason has no such
      // option, as the Claude CLI drops a "disabled" for a model that always thinks.
      const value = effortValue(t.configOptions, { effort, disableThinking });
      if (value) await a.setConfig(sessionId, "reasoning_effort", value);
      const text = promptText(systemInstruction, question);
      const prompt = images?.length
        ? [{ type: "text", text }, ...images.map((img) => ({ type: "image", mimeType: img.contentType || "image/png", data: img.base64 }))]
        : text;
      const r = await a.prompt(sessionId, prompt);
      const used = model ?? a.models?.currentModelId ?? null;
      return { text: t.text.trim(), stopReason: r.stopReason, usage: r.usage, model: used, requests: a.requestsPerPrompt(used), toolsUsed: t.toolsUsed };
    } finally {
      if (sessionId) turns.delete(sessionId);
      inflight--;
      if (++calls >= RECYCLE_AFTER && inflight === 0 && live) { calls = 0; retire(); }
    }
  }

  // The process up without a call (the chat's at boot, as Claude's warm pool).
  const warm = () => { inflight++; try { return ensure().then(() => {}); } finally { inflight--; } };

  return { ask, warm, close: retire };
}

// The chat's process: none of Copilot's built-ins, only the MCP servers named here (Kepler's tools and the hub's —
// the same names for every kind of turn; which endpoint a session reaches is its own). Each session's servers are
// Kepler's own, so their calls are allowed; anything else is refused.
async function chatServerNames() {
  const { hubServers } = await import("../assistant/mcpHub.js");
  return ["kepler", ...hubServers().filter((s) => !s.command).map((s) => s.name)];
}
let chatNames = ["kepler"];
export const allowSessionServers = (tc, { name, servers }) => !!name && servers.some((s) => name.startsWith(`mcp__${s}__`));
const createChatLlm = () => createCopilotLlm({
  spec: () => copilotSpec([...ISOLATION, `--available-tools=${chatNames.join(",")}`])(),
  allow: allowSessionServers,
});
// Deep work: the workspace root, Copilot's built-ins (sub-agents off, as on Claude: nothing renders them here) and the
// repos' instruction files; every call allowed.
const createDeepLlm = () => createCopilotLlm({
  spec: copilotSpec(["--disable-builtin-mcps", "--allow-all-tools", "--excluded-tools=task"]),
  cwd: REPO_ROOT, allow: () => true,
});

const instances = { background: null, chat: null, deep: null };
const FACTORIES = { background: () => createCopilotLlm(), chat: createChatLlm, deep: createDeepLlm };
const copilotLlm = (kind = "background") => (instances[kind] ??= FACTORIES[kind]());
// Tests only: calls of that kind go to this instance (a stand-in agent) instead.
export function useCopilotLlmForTests(x, kind = "background") { instances[kind]?.close(); instances[kind] = x; }

// A call on Copilot, recorded like a Claude call (core/usage.js): its tokens and the premium requests it used, which
// count against the day's background budget unless the owner started it. The caller checked the hold.
export async function askCopilot({ caller, interactive = false, kind = "background", ...params }) {
  const startedAt = Date.now();
  const r = await copilotLlm(kind).ask(params);
  const rec = recordUsage({ caller, model: r.model, ...usageOf(r.usage ?? {}), requests: r.requests, stopReason: r.stopReason, durationMs: Date.now() - startedAt, interactive });
  return { ...r, rec };
}

// A chat turn with Kepler's tools on Copilot. scope: the turn's tool endpoint (assistant/toolsMcp.js); the hub's
// servers as on Claude — every tool for the owner's own turns, the read-only endpoint for the rest. deep: the
// deep-work process instead.
export async function askCopilotChat({ scope, deep = false, ...params }) {
  const { toolsMcpServer } = await import("../assistant/toolsMcp.js");
  const { hubMcpServers } = await import("../assistant/mcpHub.js");
  chatNames = await chatServerNames();
  const hub = Object.entries(hubMcpServers({ read: scope !== "owner" }))
    .map(([name, s]) => ({ type: s.type, name, url: s.url, headers: Object.entries(s.headers ?? {}).map(([n, value]) => ({ name: n, value })) }));
  return askCopilot({ ...params, kind: deep ? "deep" : "chat", mcpServers: [toolsMcpServer(scope), ...hub] });
}

// At boot, when the chat is on Copilot: its process up before the first question (assistant/chatAgent.js prewarmChat).
export async function warmCopilotChat() {
  chatNames = await chatServerNames();
  await copilotLlm("chat").warm();
}

// A run on Copilot (assistant/runs.js agentRun): the isolated home, no instruction files or built-in MCP servers, and
// for a reading run Copilot's reading built-ins, its shell and the run's MCP servers — nothing that edits a file.
const READING_TOOLS = ["view", "glob", "grep", "rg", "web_fetch"];
// The shell, as a Claude run has it (git log, git show, git grep …: 31 of 32 fact checks used it): Copilot asks for
// every command it runs, and the fence judges it with the same guard (assistant/agents/fence.js → delegate-guard.mjs),
// a reading run's read-only rules included. Its names are Copilot's own: PowerShell on Windows, bash elsewhere. Never
// write_<shell>: what is typed into a shell already running is not asked for.
export const SHELL_TOOLS = process.platform === "win32" ? ["powershell", "read_powershell", "list_powershell", "stop_powershell"] : ["bash", "read_bash", "list_bash", "stop_bash"];
let runLogin = copilotLogin;
// Tests only: the login an isolated run's home names.
export function useCopilotLoginForTests(fn) { runLogin = fn ?? copilotLogin; }
export function copilotRunIsolation({ readOnly, mcpNames = [] }) {
  const { state } = prepareCopilotHome(HOME, runLogin);
  const args = [...ISOLATION, ...(readOnly ? [`--available-tools=${[...READING_TOOLS, ...SHELL_TOOLS, ...mcpNames].join(",")}`] : [])];
  return { env: { COPILOT_HOME: state }, args };
}
