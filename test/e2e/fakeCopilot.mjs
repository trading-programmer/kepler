// A stand-in for the Copilot CLI, for the walk through a fresh Kepler: put first in PATH as "copilot" (kepler.mjs), it
// answers what Kepler asks of it — its version, its MCP list, and over ACP a session with models, a sentence that is always
// the same, and on "run it: <command>" a command it asks permission for and then runs, as Copilot does.
import { exec } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";

const args = process.argv.slice(2), HOME = process.env.COPILOT_HOME || path.join(process.env.HOME ?? process.env.USERPROFILE, ".copilot");
if (args.includes("--version")) { console.log("1.0.129"); process.exit(0); }
if (args[0] === "mcp") {
  const file = path.join(HOME, "mcp-config.json"), c = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { mcpServers: {} };
  if (args[1] === "remove") delete c.mcpServers[args[2]];
  if (args[1] === "add") c.mcpServers[args[2]] = { type: "local", command: args[4], args: args.slice(5), tools: ["*"] };
  fs.mkdirSync(HOME, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(c, null, 2));
  process.exit(0);
}

const out = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`), waiting = new Map(), sessions = new Map();
let nextId = 1000;
const ask = (method, params) => new Promise((resolve) => { const id = ++nextId; waiting.set(id, resolve); out({ id, method, params }); });
const update = (sessionId, u) => out({ method: "session/update", params: { sessionId, update: u } });
const say = (sessionId, text) => { for (const w of text.match(/\S+\s*/g)) update(sessionId, { sessionUpdate: "agent_message_chunk", messageId: `m${nextId}`, content: { type: "text", text: w } }); };
const models = { currentModelId: "claude-sonnet-5.5", availableModels: [["claude-sonnet-5.5", "Claude Sonnet 5.5", "1x"], ["claude-haiku-4.5", "Claude Haiku 4.5", "0.33x"], ["gpt-5-mini", "GPT-5 mini", "0x"]].map(([modelId, name, copilotUsage]) => ({ modelId, name, _meta: { copilotUsage } })) };

readline.createInterface({ input: process.stdin }).on("line", async (line) => {
  const m = JSON.parse(line);
  if (m.id != null && !m.method) { waiting.get(m.id)?.(m.result); waiting.delete(m.id); return; }
  if (m.method === "initialize") return out({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: true } } } });
  if (m.method === "session/new") { const sessionId = `stand-in-${process.pid}-${sessions.size + 1}`; sessions.set(sessionId, m.params.cwd); return out({ id: m.id, result: { sessionId, models } }); }
  if (["session/load", "session/set_model", "session/set_mode", "session/set_config_option"].includes(m.method)) return out({ id: m.id, result: {} });
  if (m.method === "session/prompt") {
    const sessionId = m.params.sessionId, text = m.params.prompt.filter((b) => b.type === "text").map((b) => b.text).join("\n"), run = /run it: (.+)$/m.exec(text);
    if (run) {
      const call = { toolCallId: `t${++nextId}`, kind: "execute", title: `Run ${run[1]}`, rawInput: { command: run[1].trim() } };
      update(sessionId, { sessionUpdate: "tool_call", ...call, status: "pending" });
      const a = await ask("session/request_permission", { sessionId, toolCall: call, options: [{ optionId: "yes", kind: "allow_once", name: "Allow" }, { optionId: "no", kind: "reject_once", name: "Deny" }] });
      const allowed = a?.outcome?.optionId === "yes";
      if (allowed) await new Promise((r) => exec(call.rawInput.command, { cwd: sessions.get(sessionId) }, r));
      update(sessionId, { sessionUpdate: "tool_call_update", toolCallId: call.toolCallId, status: allowed ? "completed" : "failed" });
      say(sessionId, allowed ? "Done. It said: nothing went wrong" : "Then I leave it.");
    } else say(sessionId, /\bJSON\b/.test(text) ? "{}" : "This is the stand-in speaking. I heard you.");
    return out({ id: m.id, result: { stopReason: "end_turn", usage: { inputTokens: 100, cachedReadTokens: 0, outputTokens: 20 } } });
  }
  if (m.id != null) out({ id: m.id, error: { code: -32601, message: `the stand-in does not know ${m.method}` } });
});
