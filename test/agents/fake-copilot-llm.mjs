// A stand-in Copilot for core/acpLlm.js: per prompt it sends a notice without a messageId (as Copilot's "Info: …"), a
// draft message, then its final message — JSON of what it saw (its model, pid, arguments, COPILOT_HOME, cwd, the
// prompt, the session's MCP servers and reasoning effort). "TOOL" in the prompt asks to run a shell command first,
// "MCP:<tool>" calls that tool of the session's "kepler" MCP server over HTTP (as Copilot: a tool_call update, a
// permission request, then the call), "SLOW" answers late, "DIE" exits mid-turn.
import readline from "node:readline";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const out = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);
const waiting = new Map();
const models = new Map(); // sessionId → model
const servers = new Map(); // sessionId → its mcpServers
const efforts = new Map(); // sessionId → reasoning_effort
let nextId = 1000, sessions = 0;
const ask = (method, params) => new Promise((resolve) => { const id = ++nextId; waiting.set(id, resolve); out({ id, method, params }); });
const say = (sessionId, text, messageId) => out({ method: "session/update", params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text }, ...(messageId && { messageId }) } } });

readline.createInterface({ input: process.stdin }).on("line", async (line) => {
  const m = JSON.parse(line);
  if (m.id != null && !m.method) { waiting.get(m.id)?.(m.result); waiting.delete(m.id); return; }
  if (m.method === "initialize") return out({ id: m.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  if (m.method === "session/new") {
    const sessionId = `s-${++sessions}`;
    models.set(sessionId, "big");
    servers.set(sessionId, m.params.mcpServers ?? []);
    const configOptions = [{ type: "select", id: "reasoning_effort", options: [{ value: "low" }, { value: "high" }] }];
    return out({ id: m.id, result: { sessionId, configOptions, models: { currentModelId: "big", availableModels: [{ modelId: "cheap", name: "Cheap", _meta: { copilotUsage: "0.33x" } }, { modelId: "big", name: "Big", _meta: { copilotUsage: "3x" } }] } } });
  }
  if (m.method === "session/set_model") { models.set(m.params.sessionId, m.params.modelId); return out({ id: m.id, result: {} }); }
  if (m.method === "session/set_config_option") { efforts.set(m.params.sessionId, m.params.value); return out({ id: m.id, result: {} }); }
  if (m.method === "session/prompt") {
    const sid = m.params.sessionId;
    const text = m.params.prompt.find((b) => b.type === "text")?.text ?? "";
    const images = m.params.prompt.filter((b) => b.type === "image").length;
    if (text.includes("DIE")) process.exit(3);
    say(sid, "Info: Disabled tools: everything");
    let tool = null;
    if (text.includes("TOOL")) {
      const call = { toolCallId: "t1", kind: "execute", title: "Run whoami", rawInput: { command: "whoami" } };
      const a = await ask("session/request_permission", { sessionId: sid, toolCall: call, options: [{ optionId: "y", kind: "allow_once" }, { optionId: "n", kind: "reject_once" }] });
      tool = a.outcome.optionId ?? a.outcome.outcome;
    }
    let mcp = null;
    const wanted = /MCP:(\w+)/.exec(text)?.[1];
    if (wanted) {
      const call = { toolCallId: "m1", kind: "other", title: wanted, rawInput: { q: "x" } };
      out({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "tool_call", ...call, title: `kepler-${wanted}`, status: "pending" } } });
      const a = await ask("session/request_permission", { sessionId: sid, toolCall: call, options: [{ optionId: "y", kind: "allow_once" }, { optionId: "n", kind: "reject_once" }] });
      mcp = { permission: a.outcome.optionId ?? a.outcome.outcome };
      const k = servers.get(sid).find((x) => x.name === "kepler");
      if (mcp.permission === "y" && k) {
        const headers = Object.fromEntries(k.headers.map((h) => [h.name, h.value]));
        const client = new Client({ name: "fake-copilot", version: "1" });
        try {
          await client.connect(new StreamableHTTPClientTransport(new URL(k.url), { requestInit: { headers } }));
          mcp.tools = (await client.listTools()).tools.map((x) => x.name);
          const r = await client.callTool({ name: wanted, arguments: {} });
          Object.assign(mcp, { result: r.content?.[0]?.text ?? null, isError: !!r.isError });
        } catch (e) { mcp.error = e.message; }
        finally { await client.close().catch(() => {}); }
      }
    }
    if (text.includes("SLOW")) await new Promise((r) => setTimeout(r, 300));
    say(sid, "draft", "m-1");
    const seen = JSON.stringify({ model: models.get(sid), pid: process.pid, args: process.argv.slice(2), home: process.env.COPILOT_HOME ?? null, cwd: process.cwd(), tool, mcp, servers: servers.get(sid).map((x) => x.name), effort: efforts.get(sid) ?? null, images, prompt: text });
    say(sid, seen.slice(0, 20), "m-2");
    say(sid, seen.slice(20), "m-2");
    return out({ id: m.id, result: { stopReason: "end_turn", usage: { inputTokens: 100, cachedReadTokens: 40, cachedWriteTokens: 10, outputTokens: 5 } } });
  }
  if (m.id != null) out({ id: m.id, error: { code: -32601, message: "no" } });
});
