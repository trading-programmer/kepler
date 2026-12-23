// A session tab's session on GitHub Copilot (assistant/sessionAcp.js through assistant/sessionHost.js): what the agent streams
// becomes the items a Claude session's messages do, its permission requests the owner's questions or his mode's answers,
// and its effort the model's own config option. The agent is a fake here: the test plays its turns.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createSessionHost } from "../../assistant/sessionHost.js";

// Fixtures with Windows paths (backslashes, drive letters): a backslash is no separator elsewhere.
const windowsPaths = { skip: process.platform !== "win32" && "its fixtures are Windows paths" };

process.env.ANTHROPIC_API_KEY ??= "test-key"; // core/llm.js claudeEnv needs one; no test reaches the API

const EFFORT = (levels, current = "medium") => ({ id: "reasoning_effort", type: "select", currentValue: current, options: levels.map((value) => ({ value })) });
const MODES = { currentModeId: "x#agent", availableModes: [{ id: "x#agent" }, { id: "x#plan" }, { id: "x#autopilot" }] };

// The agent: its models (one without an effort, as Claude Haiku 4.5 on Copilot), and turns the test plays through
// onTurn(agent, prompt) — updates and permission requests, as Copilot sends them.
// listed: what its session/list answers; store: where the host keeps its sessions over a restart.
function fakeHost(onTurn, { listed = [], store } = {}) {
  const agents = [];
  class Agent {
    constructor(def, opts) { Object.assign(this, { def, opts, sent: [], calls: [] }); agents.push(this); }
    async start() { return {}; }
    async newSession() {
      this.models = { currentModelId: "sonnet", availableModels: [{ modelId: "sonnet", name: "Claude Sonnet 5.5", _meta: { copilotUsage: "1x" } }, { modelId: "haiku", name: "Claude Haiku 4.5", _meta: { copilotUsage: "0.33x" } }] };
      this.modes = structuredClone(MODES);
      this.configOptions = [EFFORT(["low", "medium", "high"])];
      return "cs-1";
    }
    // A session Copilot keeps on disk: its history replayed as updates, then the same models and modes.
    async loadSession(id) {
      this.loaded = id;
      this.update({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "Write a.txt" } });
      this.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } });
      await this.newSession();
      return id;
    }
    async listSessions() { this.calls.push(["list"]); return listed; }
    update(u) { this.opts.onUpdate(u); }
    ask(toolCall, options = [{ optionId: "y", kind: "allow_once" }, { optionId: "a", kind: "allow_always" }, { optionId: "n", kind: "reject_once" }]) { return this.opts.onPermission(toolCall, options); }
    async prompt(sessionId, prompt) { this.sent.push(prompt); return onTurn(this, prompt); }
    async setModel(sessionId, modelId) {
      this.calls.push(["model", modelId]);
      this.update({ sessionUpdate: "config_option_update", configOptions: modelId === "haiku" ? [] : [EFFORT(["low", "medium", "high"])] });
    }
    async setMode(sessionId, modeId) { this.calls.push(["mode", modeId]); }
    async setConfig(sessionId, id, value) { this.calls.push(["config", id, value]); }
    requestsPerPrompt() { return this.models.currentModelId === "haiku" ? 0.33 : 1; }
    cancel() { this.calls.push(["cancel"]); }
    close() { this.closed = true; }
  }
  return { agents, host: createSessionHost({ Agent, store }) };
}
function client() {
  const events = [];
  return {
    events,
    write(chunk) { const m = /^event: (\w+)\ndata: (.*)\n\n$/s.exec(chunk); if (m) events.push({ event: m[1], data: JSON.parse(m[2]) }); },
    end() {},
    items: () => { const by = new Map(); for (const e of events) if (e.event === "item") by.set(e.data.id, e.data); return [...by.values()]; },
    meta: () => { const e = events.filter((x) => x.event === "meta" || x.event === "snapshot").at(-1); return e?.event === "snapshot" ? e.data.meta : e?.data; },
  };
}
const watch = (t, host, key) => { const c = client(); t.after(host.attach(key, c)); return c; };
const settle = () => new Promise((r) => setTimeout(r, 20));

test("a Copilot session streams like a Claude one: text in pieces, an edit merged across its updates with its diff, the turn's premium requests", async (t) => {
  const { host, agents } = fakeHost(async (a) => {
    a.update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Writing it." } });
    a.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "On " } });
    a.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "it." } });
    a.update({ sessionUpdate: "tool_call", toolCallId: "t1", title: "Create file", kind: "edit", status: "pending", rawInput: { path: "a.txt", file_text: "hi" }, locations: [{ path: "a.txt" }] });
    // The completion carries only its status and output (the merge lost the title and kind once, 2026-10-30).
    a.update({ sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed", content: [{ type: "diff", path: "a.txt", oldText: "", newText: "hi" }], rawOutput: { content: "Created a.txt" } });
    return { stopReason: "end_turn" };
  });
  const meta = await host.start({ cwd: process.cwd(), provider: "copilot" });
  assert.equal(meta.provider, "copilot");
  assert.deepEqual(meta.modeChoices.map((m) => m.value), ["default", "acceptEdits", "plan", "bypassPermissions", "autopilot"]);
  assert.deepEqual(meta.models.map((m) => [m.value, m.description]), [["sonnet", "Claude Sonnet 5.5 · 1x premium requests per prompt"], ["haiku", "Claude Haiku 4.5 · 0.33x premium requests per prompt"]]);
  const tab = watch(t, host, meta.key);
  host.send(meta.key, "Write a.txt");
  await settle();
  assert.deepEqual(agents[0].sent[0], [{ type: "text", text: "Write a.txt" }]);
  const items = tab.items();
  assert.deepEqual(items.map((i) => i.kind), ["user", "thinking", "text", "tool", "result"]);
  assert.equal(items[2].text, "On it.");
  assert.deepEqual(tab.events.filter((e) => e.event === "delta").map((e) => e.data.text), ["Writing it.", "On ", "it."]);
  const tool = items[3];
  assert.deepEqual([tool.name, tool.state, tool.input, tool.result], ["Edit", "done", { file_path: "a.txt", old_string: "", new_string: "hi" }, "Created a.txt"]);
  assert.equal(tab.meta().requests, 1);
  assert.equal(tab.meta().status, "idle");
});

test("its permission requests: Bypass and Autopilot allow, Edits the edits; else they wait as the owner's question — Always, and a deny whose words follow", async (t) => {
  const answers = [];
  const { host, agents } = fakeHost(async (a, prompt) => {
    if (prompt[0].text === "go") {
      answers.push(await a.ask({ toolCallId: "e1", title: "Edit file", kind: "edit", rawInput: { path: "a.txt" } }));
      answers.push(await a.ask({ toolCallId: "x1", title: "Run", kind: "execute", rawInput: { command: "npm test" } }));
    }
    return { stopReason: "end_turn" };
  });
  const meta = await host.start({ cwd: process.cwd(), provider: "copilot", permissionMode: "acceptEdits" });
  const tab = watch(t, host, meta.key);
  host.send(meta.key, "go");
  await settle();
  const ask = tab.items().find((i) => i.kind === "ask");
  assert.deepEqual([ask.tool, ask.input, ask.canAlways, tab.meta().status], ["Bash", { command: "npm test", description: "Run" }, true, "waiting"]);
  assert.deepEqual(answers, ["allow_once"]); // the edit, by Edits
  host.answer(meta.key, ask.id, { allow: false, message: "Run npm run test:unit instead" });
  await settle();
  assert.deepEqual(answers, ["allow_once", "reject_once"]);
  assert.deepEqual(agents[0].sent[1], [{ type: "text", text: "Run npm run test:unit instead" }]);

  await host.setMode(meta.key, "bypassPermissions");
  host.send(meta.key, "go");
  await settle();
  assert.deepEqual(answers.slice(2), ["allow_once", "allow_once"]);
  await host.setMode(meta.key, "plan");
  assert.deepEqual(agents[0].calls.filter(([c]) => c === "mode").map(([, m]) => m), ["x#agent", "x#plan"].slice(1)); // agent was current
  await assert.rejects(host.setMode(meta.key, "auto"), (e) => e.status === 400);
});

test("the effort is the model's own config option: Haiku offers none, a switch brings the new model's levels, a level it lacks is refused", async (t) => {
  const { host, agents } = fakeHost(async () => ({ stopReason: "end_turn" }));
  const meta = await host.start({ cwd: process.cwd(), provider: "copilot", effort: "high" });
  assert.deepEqual(agents[0].calls, [["config", "reasoning_effort", "high"]]);
  assert.equal(meta.effort, "high");
  const tab = watch(t, host, meta.key);
  await host.setModel(meta.key, "haiku");
  const haiku = tab.meta().models.find((m) => m.value === "haiku");
  assert.deepEqual([tab.meta().modelChoice, haiku.efforts, tab.meta().effort], ["haiku", [], null]);
  await assert.rejects(host.setEffort(meta.key, "low"), (e) => e.status === 400);
  await host.setModel(meta.key, "sonnet");
  await host.setEffort(meta.key, "low");
  assert.deepEqual(agents[0].calls.at(-1), ["config", "reasoning_effort", "low"]);
});

test("a message sent while a turn runs waits for it; an interrupt cancels the turn and drops what waits", async (t) => {
  let release;
  const { host, agents } = fakeHost((a, prompt) => prompt[0].text === "slow" ? new Promise((r) => { release = () => r({ stopReason: "cancelled" }); }) : { stopReason: "end_turn" });
  const meta = await host.start({ cwd: process.cwd(), provider: "copilot" });
  watch(t, host, meta.key);
  host.send(meta.key, "slow");
  host.send(meta.key, "next");
  await settle();
  assert.equal(agents[0].sent.length, 1);
  await host.interrupt(meta.key);
  release();
  await settle();
  assert.deepEqual(agents[0].calls.at(-1), ["cancel"]);
  assert.equal(agents[0].sent.length, 1); // "next" was dropped with the interrupt
});

test("a Copilot session runs no background tasks: a move there is refused", async () => {
  const { host } = fakeHost(async () => ({ stopReason: "end_turn" }));
  const meta = await host.start({ cwd: process.cwd(), provider: "copilot" });
  await assert.rejects(host.background(meta.key, "t1"), (e) => e.status === 400 && /runs no background tasks/.test(e.message));
});

test("a Copilot session loaded again: its history replayed without times (ACP carries none), what follows stamped as it comes", async (t) => {
  const { host } = fakeHost(async (a) => { a.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Again." } }); return { stopReason: "end_turn" }; });
  const meta = await host.start({ cwd: process.cwd(), provider: "copilot", resume: "cs-1" });
  const tab = watch(t, host, meta.key);
  const replayed = tab.events.find((e) => e.event === "snapshot").data.items;
  assert.deepEqual(replayed.map((i) => [i.kind, i.text, i.at]), [["user", "Write a.txt", null], ["text", "Done.", null]]);
  host.send(meta.key, "Once more");
  await settle();
  const fresh = tab.items().filter((i) => !replayed.some((r) => r.id === i.id));
  assert.deepEqual(fresh.map((i) => i.kind), ["user", "text", "result"]);
  assert.ok(fresh.every((i) => Date.now() - Date.parse(i.at) < 5000));
});

test("with the voice on a Copilot answer is written to be heard too: the rule comes with the message, and never shows in the chat", async (t) => {
  const { host, agents } = fakeHost(async (a) => { a.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Green." } }); return { stopReason: "end_turn" }; });
  const meta = await host.start({ cwd: process.cwd(), provider: "copilot" });
  const tab = watch(t, host, meta.key), texts = () => tab.items().filter((i) => i.kind === "text");
  host.send(meta.key, "Quiet one");
  host.setVoice(meta.key, "talk", "pc");
  host.send(meta.key, "How is the build?", { client: "pc" }); // waits for the quiet one's turn, which stays quiet
  await settle();
  assert.deepEqual(agents[0].sent.map((p) => p.length), [1, 2]);
  assert.match(agents[0].sent[1][0].text, /^<heard>[^]*a line with nothing but ---[^]*<\/heard>$/);
  assert.equal(agents[0].sent[1][1].text, "How is the build?");
  assert.deepEqual(texts().map((i) => !!i.heard), [false, true]);
  assert.deepEqual(await Array.fromAsync(host.writtenOf(meta.key, texts()[1].id)), [{ text: "Green.", ended: true }]);
  assert.deepEqual(tab.items().filter((i) => i.kind === "user").map((i) => i.text), ["Quiet one", "How is the build?"]);
  // Its history handed back, the note in a piece of its own or before their words.
  for (const pieces of [[agents[0].sent[1][0].text, "How is it?"], [`${agents[0].sent[1][0].text}\nHow is it?`]]) {
    agents[0].update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Hm" } });
    for (const text of pieces) agents[0].update({ sessionUpdate: "user_message_chunk", content: { type: "text", text } });
    assert.equal(tab.items().at(-1).text, "How is it?");
  }
});

test("a Copilot reply streaming when a tab attaches: the text so far in its snapshot, then the rest as deltas", async (t) => {
  let more;
  const { host } = fakeHost(async (a) => {
    a.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "On " } });
    await new Promise((r) => { more = r; });
    a.update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "it." } });
    return { stopReason: "end_turn" };
  });
  const meta = await host.start({ cwd: process.cwd(), provider: "copilot" });
  host.send(meta.key, "Go");
  await settle();
  const tab = watch(t, host, meta.key);
  const text = tab.events.find((e) => e.event === "snapshot").data.items.find((i) => i.kind === "text");
  assert.deepEqual([text.text, text.streaming], ["On ", true]);
  more();
  await settle();
  assert.deepEqual(tab.events.filter((e) => e.event === "delta").map((e) => e.data.text), ["it."]);
  assert.equal(tab.items().find((i) => i.kind === "text").text, "On it.");
});

test("a Copilot session Kepler ran is kept over a restart: dormant in the next host, woken on Copilot's own session as it ran, its name kept", async (t) => {
  let saved = [];
  const store = { load: () => saved, save: (list) => { saved = JSON.parse(JSON.stringify(list)); } };
  const first = fakeHost(async () => ({ stopReason: "end_turn" }), { store });
  const meta = await first.host.start({ cwd: process.cwd(), provider: "copilot", model: "haiku", permissionMode: "plan" });
  await first.host.rename(meta.key, "Copilot router fix");
  first.host.send(meta.key, "Write a.txt");
  await settle();
  assert.deepEqual(saved.map(({ startedAt, lastAt, ...k }) => k), [
    { sessionId: "cs-1", provider: "copilot", cwd: process.cwd(), repo: null, title: "Copilot router fix", model: "haiku", effort: null, permissionMode: "plan" },
  ]);

  // Kepler restarts: the next host knows it; a wake loads Copilot's session (its history replayed) on its model and mode.
  const second = fakeHost(async () => ({ stopReason: "end_turn" }), { store });
  assert.deepEqual(second.host.dormant().map((k) => [k.sessionId, k.provider]), [["cs-1", "copilot"]]);
  const woken = await second.host.wake("cs-1");
  const a = second.agents[0];
  assert.equal(a.loaded, "cs-1");
  assert.deepEqual([woken.provider, woken.title, woken.modelChoice, woken.permissionMode], ["copilot", "Copilot router fix", "haiku", "plan"]);
  assert.deepEqual(a.calls.filter(([c]) => c === "model" || c === "mode"), [["model", "haiku"], ["mode", "x#plan"]]);
  const tab = watch(t, second.host, woken.key);
  assert.deepEqual(tab.events.find((e) => e.event === "snapshot").data.items.map((i) => [i.kind, i.text]), [["user", "Write a.txt"], ["text", "Done."]]);
  assert.deepEqual(second.host.dormant(), []);
});

test("Copilot's own sessions for Open Session…: its list less Kepler's runs and probes, newest first as it lists them, read once a minute", windowsPaths, async () => {
  const runs = `${process.cwd()}/data/worktrees/6249d7a6`, probe = `${process.env.TEMP ?? "C:/Temp"}/scratchpad/probe-cwd`;
  const listed = [
    { sessionId: "c1", cwd: "c:\\Git\\Morgan\\Kepler", title: "Hi Copilot, das ist ein Test", updatedAt: "2026-10-30T18:57:09.669Z" },
    { sessionId: "c2", cwd: probe, title: "Reply with exactly: PONG", updatedAt: "2026-10-30T18:12:25.482Z" },
    { sessionId: "c3", cwd: runs, title: "## Workspace\n\nYou are working in a disposable git worktree", updatedAt: "2026-10-21T11:51:33.363Z" },
    { sessionId: "c4", cwd: "C:/code/infra-worker", title: "## Your brief (CLAUDE.local.md in your worktree)\n\n# Worker", updatedAt: "2026-10-09T11:49:02.802Z" },
  ];
  const { host, agents } = fakeHost(async () => ({ stopReason: "end_turn" }), { listed });
  const recent = await host.recentAcp("copilot");
  assert.deepEqual(recent.map((r) => [r.sessionId, r.provider, r.title, r.lastModified]), [
    ["c1", "copilot", "Hi Copilot, das ist ein Test", Date.parse("2026-10-30T18:57:09.669Z")],
    ["c4", "copilot", "Your brief (CLAUDE.local.md in your worktree)", Date.parse("2026-10-09T11:49:02.802Z")], // a worker's: the owner's
  ]);
  assert.ok(agents[0].closed); // the look's agent ends with it: no session opened, none left running
  assert.deepEqual(agents[0].calls, [["list"]]);
  await host.recentAcp("copilot");
  assert.equal(agents.length, 1); // within the minute: the last look
  await assert.rejects(host.recentAcp("claude"), (e) => e.status === 400);
});

test("Copilot's look is one for every caller at once, and one that hangs is stopped after a few seconds with why", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { host, agents } = fakeHost(async () => ({ stopReason: "end_turn" }));
  // Its session/list never answers; stopping the agent fails what waits on it (AcpAgent.close).
  const hang = () => { const a = agents.at(-1); a.listSessions = () => new Promise((_, reject) => { a.stop = reject; }); a.close = () => { a.closed = true; a.stop?.(new Error("copilot was stopped")); }; };
  const first = host.recentAcp("copilot");
  hang();
  const second = host.recentAcp("copilot"); // Open Session… and the folder picker at once
  await new Promise((r) => setImmediate(r));
  assert.equal(agents.length, 1);
  t.mock.timers.tick(10_000);
  for (const p of [first, second]) await assert.rejects(p, (e) => e.status === 504 && /did not list its sessions within \d+ s/.test(e.message));
  assert.ok(agents[0].closed); // its process killed, not left behind
  // The next look starts afresh.
  const third = host.recentAcp("copilot");
  assert.equal(agents.length, 2);
  assert.deepEqual(await third, []);
});
