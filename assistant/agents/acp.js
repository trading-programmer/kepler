// assistant/agents/acp.js — an agent over the Agent Client Protocol (agentclientprotocol.com):
// JSON-RPC 2.0, one message per line, over the agent process's stdio. Kepler is the client: it
// starts the agent in a working directory, opens or loads a session, prompts it and answers its
// permission requests (assistant/agents/fence.js judges them). It offers the agent no file system
// and no terminal of its own, so the agent uses its built-in tools and asks before it runs one.

import { spawn, execFile } from "node:child_process";
import readline from "node:readline";

const WIN = process.platform === "win32";
const TAIL = 4000;

export class AcpAgent {
  // agent: an entry of assistant/agents/index.js; onPermission(toolCall, options) → true to allow, false to refuse, or the
  // kind of option to pick (a session tab: "allow_always", "cancelled"); onUpdate(update, sessionId) for every
  // session/update of a turn, and with replay also for the history a load replays (a session tab shows it, a run does not).
  constructor(agent, { cwd, model = null, effort = null, env = null, mcp = { stdioFile: null, http: [] }, replay = false, onPermission, onUpdate = () => {}, onExit = () => {} }) {
    Object.assign(this, { agent, cwd, model, effort, env, mcp, replay, onPermission, onUpdate, onExit });
    this.pending = new Map();
    this.nextId = 0;
    this.stderr = "";
    this.models = null;
    this.turnText = "";
    this.loading = false;
    this.dead = false;
  }

  args() {
    const a = this.agent, args = [...a.args];
    if (this.model && a.modelFlag) args.push(a.modelFlag, this.model);
    if (this.effort && a.effortFlag) args.push(a.effortFlag, this.effort);
    if (this.mcp.stdioFile && a.mcpFlag) args.push(a.mcpFlag, `@${this.mcp.stdioFile}`);
    for (const x of args) if (/[\s"'&|<>^]/.test(x)) throw new Error(`${a.key}: argument "${x}" needs quoting — not supported`);
    return args;
  }

  async start() {
    // On Windows the npm shim (copilot.cmd) needs the shell; the arguments carry no spaces or quotes (args()).
    this.proc = spawn(this.agent.command, this.args(), { cwd: this.cwd, env: { ...process.env, ...(this.env ?? {}) }, shell: WIN, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    this.proc.stderr.on("data", (d) => { this.stderr = (this.stderr + d).slice(-TAIL); });
    this.proc.on("error", (e) => this.exited(`could not start ${this.agent.command}: ${e.message}`));
    this.proc.on("exit", (code) => this.exited(`${this.agent.key} exited (${code})`));
    readline.createInterface({ input: this.proc.stdout }).on("line", (line) => this.receive(line));
    this.info = await this.call("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
    return this.info;
  }

  exited(why) {
    if (this.dead) return;
    this.dead = true;
    const err = new Error(`${why}${this.stderr ? ` — ${this.stderr.trim().split("\n").slice(-3).join(" | ")}` : ""}`);
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
    this.onExit(err);
  }

  send(msg) {
    if (this.dead) throw new Error(`${this.agent.key} is not running`);
    this.proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
  }

  call(method, params) {
    return new Promise((resolve, reject) => {
      const id = ++this.nextId;
      this.pending.set(id, { resolve, reject });
      try { this.send({ id, method, params }); } catch (e) { this.pending.delete(id); reject(e); }
    });
  }

  async receive(line) {
    let m;
    try { m = JSON.parse(line); } catch { return; } // the agent's own log lines
    if (m.id != null && !m.method) {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      if (m.error) p.reject(new Error(`${this.agent.key} ${m.error.code}: ${m.error.message}`));
      else p.resolve(m.result);
      return;
    }
    if (m.method === "session/update") {
      if (this.loading && !this.replay) return; // the history of a loaded session
      const u = m.params?.update ?? {};
      if (u.sessionUpdate === "agent_message_chunk" && u.content?.type === "text") this.turnText += u.content.text;
      this.onUpdate(u, m.params?.sessionId);
      return;
    }
    if (m.method === "session/request_permission") {
      const { toolCall, options = [] } = m.params ?? {};
      let answer = false;
      try { answer = await this.onPermission(toolCall ?? {}, options); } catch { answer = false; }
      const kind = typeof answer === "string" ? answer : answer ? "allow_once" : "reject_once";
      const pick = options.find((o) => o.kind === kind);
      this.send({ id: m.id, result: pick ? { outcome: { outcome: "selected", optionId: pick.optionId } } : { outcome: { outcome: "cancelled" } } });
      return;
    }
    // fs/* and terminal/*: offered to no agent (clientCapabilities).
    if (m.method && m.id != null) this.send({ id: m.id, error: { code: -32601, message: `${m.method} is not offered` } });
  }

  // mcpServers: this session's own (Kepler's chat: the tool endpoint of the turn's kind), else the agent's.
  async newSession(mcpServers = this.mcp.http) {
    const r = await this.call("session/new", { cwd: this.cwd, mcpServers });
    this.models = r.models ?? null;
    this.modes = r.modes ?? null;
    this.configOptions = r.configOptions ?? null;
    return r.sessionId;
  }

  // A session the agent keeps on disk (Copilot: ~/.copilot/session-state), across restarts of Kepler.
  async loadSession(sessionId) {
    if (!this.info?.agentCapabilities?.loadSession) throw new Error(`${this.agent.key} cannot load a session`);
    this.loading = true;
    try {
      const r = await this.call("session/load", { sessionId, cwd: this.cwd, mcpServers: this.mcp.http });
      this.models = r?.models ?? this.models;
      this.modes = r?.modes ?? this.modes;
      this.configOptions = r?.configOptions ?? this.configOptions;
    } finally { this.loading = false; }
    return sessionId;
  }

  // The sessions the agent keeps, newest first — one page (Copilot 1.0.105: 50, all folders; its cwd filter matches the
  // spelling exactly, c:\ is not C:\). ACP session/list, offered as sessionCapabilities.list.
  async listSessions() {
    if (!this.info?.agentCapabilities?.sessionCapabilities?.list) throw new Error(`${this.agent.key} lists no sessions`);
    return (await this.call("session/list", {}))?.sessions ?? [];
  }

  // One turn: resolves when the agent ends it. text: what it said in this turn. prompt: the text, or content blocks
  // (a session tab's screenshots go as image blocks).
  async prompt(sessionId, prompt) {
    this.turnText = "";
    const r = await this.call("session/prompt", { sessionId, prompt: Array.isArray(prompt) ? prompt : [{ type: "text", text: prompt }] });
    return { stopReason: r?.stopReason ?? null, usage: r?.usage ?? null, text: this.turnText };
  }

  // Another model or mode from the next prompt on (Copilot answers session/set_model and session/set_mode).
  async setModel(sessionId, modelId) {
    await this.call("session/set_model", { sessionId, modelId });
    this.model = modelId;
  }
  setMode(sessionId, modeId) { return this.call("session/set_mode", { sessionId, modeId }); }
  // One of the session's config options (Copilot: reasoning_effort, offered only for a model that reasons).
  setConfig(sessionId, configId, value) { return this.call("session/set_config_option", { sessionId, configId, value }); }

  cancel(sessionId) {
    if (!this.dead) this.send({ method: "session/cancel", params: { sessionId } });
  }

  // What one prompt costs on this model (else the agent's current one), for an agent that bills per prompt (Copilot's
  // multiplier, "1x" / "0.33x"); a model the agent names no multiplier for counts once.
  requestsPerPrompt(id = this.model ?? this.models?.currentModelId) {
    const list = this.models?.availableModels ?? [];
    const m = list.find((x) => x.modelId === id);
    const x = parseFloat(String(m?._meta?.copilotUsage ?? "1").replace(/x$/i, ""));
    return Number.isFinite(x) ? x : 1;
  }

  close() {
    if (!this.proc || this.dead) return;
    // What waits on the agent (a turn) fails now: marking it dead first would keep the exit from rejecting it.
    this.exited(`${this.agent.key} was stopped`);
    // With the shell in between, kill() would leave the agent itself running.
    if (WIN) execFile("taskkill", ["/pid", String(this.proc.pid), "/T", "/F"], { windowsHide: true }, () => {});
    else this.proc.kill();
  }
}

// Usage of a turn as ACP reports it → Kepler's counts: fresh = what the turn added (input not read
// from cache, output); cache reads apart.
export function tokensOf(usage) {
  const u = usage ?? {};
  return { fresh: Math.max(0, (u.inputTokens ?? 0) - (u.cachedReadTokens ?? 0)) + (u.outputTokens ?? 0), cacheRead: u.cachedReadTokens ?? 0 };
}

// The models an agent offers (its own list, with multipliers): a short-lived session in `cwd`. None under node --test:
// the machine's Copilot started in a test's worktree and still held it when the test removed it.
const modelCache = new Map();
// What agentModels found, without starting the agent (the phone's snapshot every 15 s); null before it was asked.
export const cachedAgentModels = (key) => modelCache.get(key) ?? null;
export async function agentModels(agent, cwd) {
  if (modelCache.has(agent.key)) return modelCache.get(agent.key);
  if (process.env.NODE_TEST_CONTEXT) throw new Error(`${agent.key}: not started under node --test`);
  const a = new AcpAgent(agent, { cwd, onPermission: () => false });
  try {
    await a.start();
    await a.newSession();
    // Copilot lists a model twice at times (its "auto" with and without a multiplier): once, the one with it.
    const byId = new Map();
    for (const m of a.models?.availableModels ?? []) {
      if (byId.has(m.modelId) && !m._meta?.copilotUsage) continue;
      byId.set(m.modelId, { id: m.modelId, label: m._meta?.copilotUsage ? `${m.name} (${m._meta.copilotUsage})` : m.name, usage: m._meta?.copilotUsage ?? null });
    }
    const models = [...byId.values()];
    modelCache.set(agent.key, models);
    return models;
  } finally { a.close(); }
}
