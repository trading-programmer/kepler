// VS Code's Problems for Kepler's Claude sessions (assistant/ide.js): the getDiagnostics tool asks every connected VS Code
// window through its own channel (assistant/orbitChannel.js, page "ide") — an answer with an id, 5 s at most —, says so
// plainly when no window is there or none answered, and is registered for a Claude session only, allowed without a
// question.
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { createChannels } from "../../assistant/orbitChannel.js";
import { createIde, diagnosticsAnswer, targetOf, MAX_PROBLEMS, IDE_TOOLS } from "../../assistant/ide.js";
import { createSessionHost } from "../../assistant/sessionHost.js";

// Fixtures with Windows paths (backslashes, drive letters): a backslash is no separator elsewhere.
const windowsPaths = { skip: process.platform !== "win32" && "its fixtures are Windows paths" };

process.env.ANTHROPIC_API_KEY ??= "test-key"; // core/llm.js claudeEnv needs one; no test reaches the API

// Kepler's channels with only VS Code windows behind them; a window: its channel and what reached it.
function windows(hub) {
  const channels = createChannels({ createHost: ({ ui }) => hub.connect({ ui }), graceMs: 50 });
  let n = 0;
  function open() {
    const id = `vscode-window-${++n}`, got = [];
    channels.attach(id, "ide", { send: (event, data) => got.push({ event, ...data }), end() {} });
    channels.post(id, [{ type: "host:visible", visible: true }, { type: "ide:focus", focused: true }]);
    const asked = () => got.filter((g) => g.type === "host:diagnostics");
    return { id, got, asked, reply: (rid, value) => channels.post(id, [{ type: "host:reply", rid, value }]), bye: () => channels.post(id, [{ type: "host:bye" }]) };
  }
  return { open };
}
const until = async (pred) => { for (let i = 0; i < 100 && !pred(); i++) await new Promise((r) => setTimeout(r, 5)); assert.ok(pred()); };
const problem = (file, line, severity, message) => ({ file, line, column: 1, severity, message, source: "ts", code: 2322 });

test("the windows are asked by id and their answers merged: errors first, the doubles of two windows on one folder once", async () => {
  const hub = createIde({ timeoutMs: 1000 }), w = windows(hub);
  const a = w.open(), b = w.open();
  const pending = diagnosticsAnswer(hub, "src/a.ts", "C:/Git/app");
  await until(() => a.asked().length && b.asked().length);
  assert.equal(a.asked()[0].path, path.resolve("C:/Git/app", "src/a.ts"));
  assert.ok(a.asked()[0].rid > 0);
  a.reply(a.asked()[0].rid, [problem("C:\\Git\\app\\src\\a.ts", 9, 1, "unused"), problem("C:\\Git\\app\\src\\a.ts", 3, 0, "Type 'string' is not assignable")]);
  b.reply(b.asked()[0].rid, [problem("C:\\Git\\app\\src\\a.ts", 3, 0, "Type 'string' is not assignable")]);
  const lines = (await pending).split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((p) => [p.line, p.severity, p.message]), [[3, "Error", "Type 'string' is not assignable"], [9, "Warning", "unused"]]);
  a.bye();
  b.bye();
});

test("no answer within the timeout: the tool says VS Code did not answer, and the late answer is dropped", async () => {
  const hub = createIde({ timeoutMs: 40 }), w = windows(hub);
  const a = w.open();
  const text = await diagnosticsAnswer(hub, undefined, "C:/Git/app");
  assert.equal(text, "VS Code did not answer within 0.04 s (1 window asked).");
  assert.deepEqual(a.asked().map((m) => Object.keys(m).filter((k) => k !== "event" && k !== "type" && k !== "rid")), [[]], "every file: no uri, no path");
  a.reply(a.asked()[0].rid, [problem("C:\\x.ts", 1, 0, "late")]); // nobody waits for it any more
  // One window answering is enough; the silent other one does not hold it past the timeout.
  const b = w.open();
  const pending = diagnosticsAnswer(hub, "file:///c%3A/x.ts", "C:/Git/app");
  await until(() => b.asked().length);
  assert.equal(b.asked()[0].uri, "file:///c%3A/x.ts");
  b.reply(b.asked()[0].rid, []);
  assert.equal(await pending, "VS Code reports no problems in file:///c%3A/x.ts.");
  a.bye();
  b.bye();
});

test("no VS Code window connected: said plainly; a window whose stream dropped counts as none", async () => {
  const hub = createIde({ timeoutMs: 40 });
  assert.equal(await diagnosticsAnswer(hub, undefined, "C:/"), "No VS Code window is connected to Kepler, so there are no diagnostics to read.");
  const channels = createChannels({ createHost: ({ ui }) => hub.connect({ ui }), graceMs: 50 });
  const sink = { send() {}, end() {} };
  channels.attach("w", "ide", sink);
  channels.post("w", [{ type: "host:visible", visible: true }]);
  assert.equal(hub.connected(), 1);
  channels.detach("w", sink);
  assert.equal(hub.connected(), 0);
  assert.match(await diagnosticsAnswer(hub, undefined, "C:/"), /^No VS Code window/);
});

test("what uri names: every file, a VS Code URI, or a path — a relative one in the session's folder; a drive letter is no scheme", windowsPaths, () => {
  assert.deepEqual(targetOf(undefined, "C:/Git/app"), {});
  assert.deepEqual(targetOf("file:///c%3A/Git/app/a.ts", "C:/Git/app"), { uri: "file:///c%3A/Git/app/a.ts" });
  assert.deepEqual(targetOf("C:\\Git\\app\\a.ts", "C:/elsewhere"), { path: path.resolve("C:\\Git\\app\\a.ts") });
  assert.deepEqual(targetOf("a.ts", "C:/Git/app"), { path: path.resolve("C:/Git/app", "a.ts") });
});

test("a flood of problems is cut at the cap, errors first, and says how many more there are", async () => {
  const many = Array.from({ length: MAX_PROBLEMS + 5 }, (_, i) => problem("C:\\a.ts", i + 1, i < 3 ? 0 : 2, `p${i}`));
  const hub = { diagnostics: async () => ({ windows: 1, answered: 1, problems: many, timeoutMs: 5000 }) };
  const lines = (await diagnosticsAnswer(hub, undefined, "C:/")).split("\n");
  assert.equal(lines.length, MAX_PROBLEMS + 1);
  assert.deepEqual(lines.slice(0, 3).map((l) => JSON.parse(l).severity), ["Error", "Error", "Error"]);
  assert.match(lines.at(-1), /^… 5 more/);
});

test("getDiagnostics is registered for a Claude session only — an in-process server, its tool allowed without a question", async () => {
  const queries = [];
  const query = ({ options }) => {
    const q = { options, setPermissionMode: async () => {}, supportedModels: async () => [], supportedCommands: async () => [], close() {}, async *[Symbol.asyncIterator]() {} };
    queries.push(q);
    return q;
  };
  class Agent { // Copilot (ACP): what a session there is started with
    constructor(def, opts) { Agent.made.push(opts); }
    async start() { return {}; }
    async newSession() { Object.assign(this, { models: { currentModelId: "m", availableModels: [] }, modes: { currentModeId: "x#agent", availableModes: [] }, configOptions: [] }); return "cs-1"; }
    close() {}
  }
  Agent.made = [];
  const host = createSessionHost({ query, Agent, store: { load: () => [], save() {} } });
  await host.start({ cwd: process.cwd() });
  const o = queries[0].options;
  assert.equal(o.mcpServers["kepler-ide"].type, "sdk");
  assert.equal(o.mcpServers["kepler-ide"].name, "kepler-ide");
  // Allowed in canUseTool, not as a bare allowedTools entry (the SDK warned at each start that it shadowed canUseTool).
  assert.equal(o.allowedTools, undefined);
  assert.deepEqual(IDE_TOOLS, ["mcp__kepler-ide__getDiagnostics"]);
  assert.deepEqual(await o.canUseTool("mcp__kepler-ide__getDiagnostics", { uri: "a.js" }, { signal: new AbortController().signal }), { behavior: "allow", updatedInput: { uri: "a.js" } });
  await host.start({ cwd: process.cwd(), provider: "copilot" });
  assert.equal(queries.length, 1, "a Copilot session runs no SDK query");
  assert.equal(Agent.made.length, 1);
  assert.ok(!JSON.stringify(Agent.made[0].mcp ?? null).includes("kepler-ide"), "nor gets the server");
});
