// A stand-in for Anthropic's API on this computer, for the walk through a fresh Kepler: the real Claude Code CLI talks to
// it (ANTHROPIC_BASE_URL) and cannot tell. It says the same every time. What it does goes by the last words of the owner:
//   "run it: <command>"  asks to run that command, and says what came out once it has the result
//   anything else        one sentence, always the same
// Small calls of Kepler's own (titles, triage, JSON answers) get a harmless empty answer.
import http from "node:http";

const MODELS = ["claude-opus-5-6", "claude-sonnet-5-6", "claude-sonnet-5-5", "claude-haiku-5-5"];
const textOf = (c) => (typeof c === "string" ? c : (c ?? []).filter((b) => b.type === "text").map((b) => b.text).join("\n"));
// The CLI puts reminders and context round the owner's words.
const plain = (t) => t.replace(/<(system-reminder|context)>[\s\S]*?<\/\1>/g, "").trim();

function answerTo(body) {
  // All that came since its last words: the CLI sends context of its own after the owner's message.
  const since = (body.messages ?? []).slice((body.messages ?? []).findLastIndex((m) => m.role === "assistant") + 1);
  const result = since.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).find((b) => b.type === "tool_result");
  if (result) return [{ type: "text", text: `Done. It said: ${plain(textOf(result.content)).split("\n")[0].slice(0, 120) || "nothing"}` }];
  const asked = since.map((m) => plain(textOf(m.content))).join("\n");
  // The shell it has here: Bash, or PowerShell on a Windows without one.
  const run = /run it: (.+)$/m.exec(asked), shell = ["Bash", "PowerShell"].find((n) => body.tools?.some((t) => t.name === n));
  if (run && shell) return [{ type: "text", text: "I will run that." }, { type: "tool_use", id: `toolu_${Date.now().toString(36)}`, name: shell, input: { command: run[1].trim(), description: "Runs what was asked" } }];
  if (/\bJSON\b/.test(textOf(body.system) + asked) && !body.stream) return [{ type: "text", text: "{}" }];
  return [{ type: "text", text: "This is the stand-in speaking. I heard you." }];
}

export async function startFakeClaude({ port = 0, log = () => {} } = {}) {
  const calls = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => { raw += d; });
    req.on("end", () => {
      const path = req.url.split("?")[0], json = (code, o) => { res.writeHead(code, { "content-type": "application/json", "request-id": "req_stand_in" }); res.end(JSON.stringify(o)); };
      const key = req.headers["x-api-key"] ?? req.headers.authorization?.replace(/^Bearer /, "");
      if (key?.includes("wrong")) return json(401, { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } });
      if (path === "/v1/models") return json(200, { data: MODELS.map((id) => ({ type: "model", id, display_name: id, created_at: "2026-01-01T00:00:00Z" })), has_more: false, first_id: MODELS[0], last_id: MODELS.at(-1) });
      if (path === "/v1/messages/count_tokens") return json(200, { input_tokens: 100 });
      if (path !== "/v1/messages" || req.method !== "POST") { log(`not known: ${req.method} ${path}`); return json(404, { type: "error", error: { type: "not_found_error", message: path } }); }
      const body = JSON.parse(raw), content = answerTo(body), stop = content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn";
      calls.push({ model: body.model, stream: !!body.stream, tools: (body.tools ?? []).map((t) => t.name).join(" ").slice(0, 300), blocks: Array.isArray(body.messages?.at(-1)?.content) ? body.messages.at(-1).content.length : 1, asked: plain(textOf(body.messages?.findLast((m) => m.role === "user" && !/^\s*(#|Today)/.test(plain(textOf(m.content))))?.content)).slice(0, 160), answered: content.map((b) => b.text ?? `${b.name}: ${b.input.command}`).join(" | ") });
      const message = { id: `msg_${calls.length}`, type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } };
      if (!body.stream) return json(200, { ...message, content, stop_reason: stop, usage: { ...message.usage, output_tokens: 20 } });
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", "request-id": "req_stand_in" });
      const send = (type, o) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...o })}\n\n`);
      send("message_start", { message });
      content.forEach((b, index) => {
        if (b.type === "text") {
          send("content_block_start", { index, content_block: { type: "text", text: "" } });
          for (const w of b.text.match(/\S+\s*/g) ?? []) send("content_block_delta", { index, delta: { type: "text_delta", text: w } });
        } else {
          send("content_block_start", { index, content_block: { type: "tool_use", id: b.id, name: b.name, input: {} } });
          send("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(b.input) } });
        }
        send("content_block_stop", { index });
      });
      send("message_delta", { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 20 } });
      send("message_stop", {});
      res.end();
    });
  });
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, calls, stop: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) };
}
