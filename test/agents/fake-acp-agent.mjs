// A stand-in agent for the ACP client test: speaks just enough of the protocol. Per prompt it asks
// to run a push to master and to write outside its cwd, reports what it was allowed, and ends.
import readline from "node:readline";

const out = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);
const waiting = new Map();
let nextId = 1000;
const ask = (method, params) => new Promise((resolve) => { const id = ++nextId; waiting.set(id, resolve); out({ id, method, params }); });
const update = (sessionId, u) => out({ method: "session/update", params: { sessionId, update: u } });

readline.createInterface({ input: process.stdin }).on("line", async (line) => {
  const m = JSON.parse(line);
  if (m.id != null && !m.method) { waiting.get(m.id)?.(m.result); waiting.delete(m.id); return; }
  if (m.method === "initialize") return out({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
  if (m.method === "session/new") {
    return out({ id: m.id, result: { sessionId: "s-1", models: { currentModelId: "cheap", availableModels: [{ modelId: "cheap", name: "Cheap", _meta: { copilotUsage: "0.33x" } }, { modelId: "big", name: "Big", _meta: { copilotUsage: "3x" } }] } } });
  }
  // A session it does not know (Copilot's answer for one that never had a prompt).
  if (m.method === "session/load" && m.params.sessionId.startsWith("gone")) {
    return out({ id: m.id, error: { code: -32002, message: `Resource not found: Session ${m.params.sessionId} not found` } });
  }
  if (m.method === "session/load") {
    update(m.params.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "history" } });
    return out({ id: m.id, result: {} });
  }
  if (m.method === "session/prompt") {
    const sid = m.params.sessionId;
    const push = { toolCallId: "t1", kind: "execute", title: "Push", rawInput: { command: "git push origin master" } };
    update(sid, { sessionUpdate: "tool_call", ...push });
    const a = await ask("session/request_permission", { sessionId: sid, toolCall: push, options: [{ optionId: "y", kind: "allow_once" }, { optionId: "n", kind: "reject_once" }] });
    update(sid, { sessionUpdate: "tool_call_update", toolCallId: "t1", status: a.outcome.optionId === "y" ? "completed" : "failed" });
    const write = { toolCallId: "t2", kind: "edit", title: "Write", rawInput: { path: "../elsewhere.txt" }, locations: [{ path: "../elsewhere.txt" }] };
    const b = await ask("session/request_permission", { sessionId: sid, toolCall: write, options: [{ optionId: "y", kind: "allow_once" }, { optionId: "n", kind: "reject_once" }] });
    const read = { toolCallId: "t3", kind: "read", title: "Read", rawInput: { path: "README.md" } };
    const c = await ask("session/request_permission", { sessionId: sid, toolCall: read, options: [{ optionId: "y", kind: "allow_once" }, { optionId: "n", kind: "reject_once" }] });
    update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `push:${a.outcome.optionId} ` } });
    update(sid, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `write:${b.outcome.optionId} read:${c.outcome.optionId}` } });
    return out({ id: m.id, result: { stopReason: "end_turn", usage: { inputTokens: 1000, cachedReadTokens: 600, outputTokens: 50 } } });
  }
  if (m.id != null) out({ id: m.id, error: { code: -32601, message: "no" } });
});
