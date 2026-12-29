// The sessions Kepler drives itself (assistant/sessionHost.js): what the Agent SDK says becomes the items the session tab
// draws, the owner's messages and answers go back into the session, and a resumed session shows what was said before.
// The SDK is a fake here: a query whose messages the test emits and whose prompt stream it reads.
import { createSessionTalk } from "../../assistant/sessionTalk.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { getSessionMessages } from "@anthropic-ai/claude-agent-sdk";
import { createSessionHost, countRepos, compactionIn, commandOutputsIn, createShots, sinceCompaction, partialInput } from "../../assistant/sessionHost.js";
import { SAY_TOOL } from "../../assistant/sayTool.js";
import { createSessionLine } from "../../assistant/keplers/sessions.js";
import { createBookmarks } from "../../assistant/sessionBookmarks.js";
import { getConfig } from "../../core/config.js";

// Fixtures with Windows paths (backslashes, drive letters): a backslash is no separator elsewhere.
const windowsPaths = { skip: process.platform !== "win32" && "its fixtures are Windows paths" };

process.env.ANTHROPIC_API_KEY ??= "test-key"; // core/llm.js claudeEnv needs one; no test reaches the API

// ide: the VS Code windows (fakeIde); compactions: uuid → the numbers its transcript line holds (the host's compaction
// lookup); outputs: a command's uuid → its output as the transcript holds it (the host's commandOutputs lookup);
// bookmarks: what the owner pinned (createBookmarks); primer: Kepler's notes on a first task (assistant/sessionPrimer.js) —
// none unless a test gives its own, as with the notes switched off.
const NO_NOTES = { prime: async () => null, record() {} };
function fakeSdk(history = [], store = undefined, info = undefined, { ide = undefined, compactions = {}, outputs = {}, bookmarks = undefined, primer = NO_NOTES, park = {}, shots = undefined } = {}) {
  const queries = [];
  const query = ({ prompt, options }) => {
    const out = [];
    let wake = null, done = false;
    const q = {
      options, sent: [],
      emit(...ms) { out.push(...ms); wake?.(); },
      interrupt: async () => { q.interrupted = true; },
      setPermissionMode: async (mode) => { q.mode = mode; },
      setModel: async (model) => { q.model = model; },
      // Query.backgroundTasks: what the test sets it to answer (true, false, or an Error thrown), each call kept.
      bgCalls: [], bgAnswer: true,
      backgroundTasks: async (toolUseId) => { q.bgCalls.push(toolUseId); if (q.bgAnswer instanceof Error) throw q.bgAnswer; return q.bgAnswer; },
      supportedModels: async () => [
        { value: "fable", displayName: "Fable", description: "Fable 5.1 · Most capable", resolvedModel: "claude-fable-5-1", supportsEffort: true, supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"] },
        { value: "haiku", displayName: "Haiku", description: "Haiku 4.5 · Fastest", resolvedModel: "claude-haiku-4-5" },
      ],
      // As CLI 2.1.317 lists them, its own plumbing among them.
      supportedCommands: async () => {
        q.commandAsks = (q.commandAsks ?? 0) + 1;
        return [
          { name: "compact", description: "Free up context by summarizing the conversation so far", argumentHint: "<optional custom summarization instructions>", builtin: true },
          { name: "usage", description: "Show session cost, plan usage, and what's contributing to your limits", argumentHint: "", aliases: ["cost", "stats"], builtin: true },
          { name: "__remote-workflow", description: "", argumentHint: "", builtin: true },
          { name: "focus", description: "Focus on a specific repo", argumentHint: "<repo>" },
        ];
      },
      close() { done = true; wake?.(); },
      async *[Symbol.asyncIterator]() {
        for (;;) {
          if (out.length) { yield out.shift(); continue; }
          if (done) return;
          await new Promise((r) => { wake = () => { wake = null; r(); }; });
        }
      },
    };
    (async () => { for await (const m of prompt) q.sent.push(m); })();
    queries.push(q);
    return q;
  };
  const renames = [];
  const lookups = []; // [what, session id, the folder looked in]
  return {
    queries, renames, lookups,
    host: createSessionHost({
      query, store, bookmarks, shots, renameSession: async (...a) => { renames.push(a); },
      getSessionMessages: async (id, o) => { lookups.push(["messages", id, o?.dir]); return history; },
      getSessionInfo: async (id, o) => { lookups.push(["info", id, o?.dir]); return info; },
      ide,
      compaction: async (id, uuid) => { lookups.push(["compaction", id, uuid]); return compactions[uuid] ?? null; },
      commandOutputs: async (id, uuids) => { lookups.push(["outputs", id, uuids]); return new Map(uuids.filter((u) => outputs[u]).map((u) => [u, outputs[u]])); },
      primer,
      ...park,
    }),
  };
}

// A tab's stream: the events the host writes to it.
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
// A tab following the session until the test ends (its keepalive ping would hold the process open).
const watch = (t, host, key) => { const c = client(); t.after(host.attach(key, c)); return c; };
const tick = () => new Promise((r) => setImmediate(r));
const pick = (o, ...keys) => Object.fromEntries(keys.map((k) => [k, o?.[k]]));

test("a streamed reply becomes one text item, its pieces on the way; the turn's result leaves the session ready with its cost", async (t) => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  const tab = watch(t, host, meta.key);
  host.send(meta.key, "Hi there");
  await tick();
  const q = queries[0];
  assert.deepEqual(q.sent[0].message, { role: "user", content: "Hi there" });
  assert.deepEqual(q.sent[0].origin, { kind: "human" }); // typed by a human, for the CLI's trust gates
  assert.equal(tab.meta().status, "working");
  assert.equal(tab.meta().title, "Hi there");

  q.emit(
    { type: "system", subtype: "init", session_id: "s-1", model: "claude-opus-5-5", permissionMode: "auto", mcp_servers: [] },
    { type: "stream_event", parent_tool_use_id: null, event: { type: "message_start", message: { id: "m1" } } },
    { type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } },
    { type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hel" } } },
    { type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "lo" } } },
    { type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_stop", index: 0 } },
    // The whole message after its stream: drawn already, not again.
    { type: "assistant", uuid: "u1", parent_tool_use_id: null, message: { id: "m1", content: [{ type: "text", text: "Hello" }] } },
    { type: "result", uuid: "r1", subtype: "success", is_error: false, duration_ms: 1200, total_cost_usd: 0.42 },
  );
  await tick();
  assert.deepEqual(tab.events.filter((e) => e.event === "delta").map((e) => e.data.text), ["Hel", "lo"]);
  const texts = tab.items().filter((i) => i.kind === "text");
  assert.equal(texts.length, 1);
  assert.equal(texts[0].text, "Hello");
  assert.ok(!texts[0].streaming);
  assert.deepEqual(tab.items().map((i) => i.kind), ["user", "text", "result"]);
  assert.equal(tab.meta().status, "idle");
  assert.equal(tab.meta().sessionId, "s-1");
  assert.equal(tab.meta().costUsd, 0.42);
});

test("a tool call is found by its id when its result comes; a sub-agent's own messages stay out", async (t) => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  const tab = watch(t, host, meta.key);
  host.send(meta.key, "List the files");
  await tick();
  queries[0].emit(
    { type: "assistant", uuid: "u1", parent_tool_use_id: null, message: { id: "m1", content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }] } },
    { type: "assistant", uuid: "u2", parent_tool_use_id: "task-1", message: { id: "m9", content: [{ type: "text", text: "a sub-agent talking to itself" }] } },
    { type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: "a.js\nb.js" }] }] } },
  );
  await tick();
  const tools = tab.items().filter((i) => i.kind === "tool");
  assert.equal(tools.length, 1);
  assert.equal(tools[0].state, "done");
  assert.equal(tools[0].result, "a.js\nb.js");
  assert.ok(!tab.items().some((i) => i.text === "a sub-agent talking to itself"));
});

test("a sub-agent's progress rides on its Agent call: its tool calls by kind, the SDK's summaries and usage, its end", async (t) => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  assert.equal(queries[0].options.agentProgressSummaries, true);
  const tab = watch(t, host, meta.key);
  host.send(meta.key, "Research reactions");
  await tick();
  const sub = (type, content) => ({ type, parent_tool_use_id: "ag1", message: { id: "m9", content } });
  queries[0].emit(
    { type: "assistant", uuid: "u1", parent_tool_use_id: null, message: { id: "m1", content: [{ type: "tool_use", id: "ag1", name: "Agent", input: { description: "Research Graph reactions", subagent_type: "general-purpose", prompt: "…" } }] } },
    { type: "system", subtype: "task_started", task_id: "k1", tool_use_id: "ag1", description: "Research Graph reactions", subagent_type: "general-purpose" },
    sub("assistant", [{ type: "tool_use", id: "c1", name: "WebFetch", input: { url: "https://learn.microsoft.com/graph/api/chatmessage-setreaction" } }, { type: "tool_use", id: "c2", name: "Read", input: { file_path: "C:/code/Kepler/teams/teams.js" } }]),
    sub("user", [{ type: "tool_result", tool_use_id: "c1", content: "the page" }]),
    { type: "system", subtype: "task_progress", task_id: "k1", description: "Research Graph reactions", usage: { total_tokens: 41000, tool_uses: 2, duration_ms: 90000 }, last_tool_name: "Read", summary: "Reading the setReaction reference" },
    { type: "system", subtype: "task_progress", task_id: "k1", description: "Research Graph reactions", usage: { total_tokens: 52000, tool_uses: 2, duration_ms: 120000 }, summary: "Reading the setReaction reference" },
  );
  await tick();
  let call = tab.items().find((i) => i.id === "ag1");
  assert.equal(call.agent.state, "running");
  assert.equal(call.agent.type, "general-purpose");
  assert.deepEqual(call.agent.calls.map((c) => [c.kind, c.label, c.state]), [["web", "learn.microsoft.com", "done"], ["read", "teams.js", "running"]]);
  assert.deepEqual(call.agent.kinds, { web: 1, read: 1 });
  assert.deepEqual(call.agent.touched, ["teams.js", "learn.microsoft.com"]);
  assert.equal(call.agent.tokens, 52000);
  assert.deepEqual(call.agent.story.map((x) => x.text), ["Reading the setReaction reference"]); // the same line twice is one
  assert.ok(!tab.items().some((i) => i.id === "c1" || i.id === "c2")); // its calls are no items of the chat
  const card = host.overview().find((o) => o.key === meta.key);
  assert.equal(card.agents.running, 1);
  assert.equal(card.tail, "Agent · Reading the setReaction reference");

  // A foreground agent ends with its call's result.
  queries[0].emit({ type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "ag1", content: "setReaction needs ChatMessage.Send" }] } });
  await tick();
  call = tab.items().find((i) => i.id === "ag1");
  assert.equal(call.agent.state, "done");
  assert.equal(call.agent.calls[1].state, "stopped");
  assert.equal(host.overview().find((o) => o.key === meta.key).agents, null);
});

test("a sub-agent in the background goes on after its call answered, until its task says it ended", async (t) => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  const tab = watch(t, host, meta.key);
  host.send(meta.key, "Look around in the background");
  await tick();
  queries[0].emit(
    { type: "assistant", uuid: "u1", parent_tool_use_id: null, message: { id: "m1", content: [{ type: "tool_use", id: "ag2", name: "Agent", input: { description: "Map the seats", run_in_background: true } }] } },
    { type: "system", subtype: "task_started", task_id: "k2", tool_use_id: "ag2", description: "Map the seats", is_backgrounded: true },
    { type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "ag2", content: "Running in the background" }] } },
  );
  await tick();
  assert.equal(tab.items().find((i) => i.id === "ag2").agent.state, "running");
  assert.equal(host.inBackground(meta.key), true, "what a job of the operator's waits for");
  queries[0].emit({ type: "system", subtype: "task_notification", task_id: "k2", status: "completed", summary: "Seats live in the webview state", output_file: "x", usage: { total_tokens: 9000, tool_uses: 14, duration_ms: 300000 } });
  await tick();
  const a = tab.items().find((i) => i.id === "ag2").agent;
  assert.equal(a.state, "done");
  assert.equal(host.inBackground(meta.key), false);
  assert.equal(a.result, "Seats live in the webview state");
  assert.equal(a.toolUses, 14);
});

test("a command that became a task goes to the background on the owner's word: its call answers, the row runs on until the task ends", async (t) => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  const tab = watch(t, host, meta.key);
  host.send(meta.key, "Wait for the build");
  await tick();
  const q = queries[0];
  q.emit({ type: "assistant", uuid: "u1", parent_tool_use_id: null, message: { id: "m1", content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "npm run build", description: "Build" } }] } });
  await tick();
  // Not a task yet (the CLI makes a foreground command one after some seconds): the SDK's false is said, not swallowed.
  q.bgAnswer = false;
  await assert.rejects(host.background(meta.key, "t1"), (e) => e.status === 409 && /not made it one yet/.test(e.message));
  assert.deepEqual(q.bgCalls, ["t1"]);

  q.emit({ type: "system", subtype: "task_started", task_id: "b1", tool_use_id: "t1", description: "Build", is_backgrounded: false, task_type: "local_bash" });
  await tick();
  assert.deepEqual(pick(tab.items().find((i) => i.id === "t1").task, "id", "background", "state"), { id: "b1", background: false, state: "running" });
  q.bgAnswer = true;
  await host.background(meta.key, "t1");
  assert.deepEqual(q.bgCalls, ["t1", "t1"]);
  q.emit(
    { type: "system", subtype: "task_updated", task_id: "b1", patch: { is_backgrounded: true } },
    { type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "Command was manually backgrounded by user with ID: b1. Output is being written to: C:/t/b1.output" }] } },
  );
  await tick();
  let row = tab.items().find((i) => i.id === "t1");
  assert.deepEqual([row.state, row.task.background, row.task.state], ["done", true, "running"]); // the call answered, the command runs on
  q.emit({ type: "system", subtype: "task_notification", task_id: "b1", tool_use_id: "t1", status: "completed", output_file: "C:/t/b1.output", summary: "Background command \"Build\" completed (exit code 0)" });
  await tick();
  row = tab.items().find((i) => i.id === "t1");
  assert.deepEqual(pick(row.task, "state", "summary", "outputFile"), { state: "done", summary: "Background command \"Build\" completed (exit code 0)", outputFile: "C:/t/b1.output" });
});

test("a command that became a task and ends in the foreground ends its task with its result; one its result says runs on in the background does not", async (t) => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  const tab = watch(t, host, meta.key);
  host.send(meta.key, "Build and test");
  await tick();
  const q = queries[0];
  q.emit(
    { type: "assistant", uuid: "u1", parent_tool_use_id: null, message: { id: "m1", content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "npm run build" } }] } },
    { type: "system", subtype: "task_started", task_id: "b1", tool_use_id: "t1", is_backgrounded: false, task_type: "local_bash" },
    // No task_updated or task_notification after it: the call's result is its end.
    { type: "user", parent_tool_use_id: null, tool_use_result: { stdout: "built", stderr: "", interrupted: false }, message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "built" }] } },
  );
  await tick();
  assert.deepEqual(pick(tab.items().find((i) => i.id === "t1").task, "state", "background"), { state: "done", background: false });
  await assert.rejects(host.background(meta.key), (e) => e.status === 409 && /Nothing runs in the foreground/.test(e.message)); // no Ctrl+B for it
  assert.deepEqual(q.bgCalls, []);

  // Its timeout moved it to the background: the result says so (backgroundTaskId) before any task_updated does.
  q.emit(
    { type: "assistant", uuid: "u2", parent_tool_use_id: null, message: { id: "m2", content: [{ type: "tool_use", id: "t2", name: "Bash", input: { command: "npm test" } }] } },
    { type: "system", subtype: "task_started", task_id: "b2", tool_use_id: "t2", is_backgrounded: false, task_type: "local_bash" },
    { type: "user", parent_tool_use_id: null, tool_use_result: { stdout: "", stderr: "", interrupted: false, backgroundTaskId: "b2", timedOutAfterMs: 120000 }, message: { content: [{ type: "tool_result", tool_use_id: "t2", content: "Command did not complete within its 120s timeout and was moved to the background (ID: b2)." }] } },
  );
  await tick();
  assert.deepEqual(pick(tab.items().find((i) => i.id === "t2").task, "state", "background"), { state: "running", background: true });
  q.emit({ type: "system", subtype: "task_notification", task_id: "b2", tool_use_id: "t2", status: "completed", summary: "Background command completed (exit code 0)" });
  await tick();
  assert.equal(tab.items().find((i) => i.id === "t2").task.state, "done");
});

test("a task's end in a status this host does not know leaves it ended and readable, not undefined", async (t) => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  const tab = watch(t, host, meta.key);
  host.send(meta.key, "Watch the logs");
  await tick();
  queries[0].emit(
    { type: "assistant", uuid: "u1", parent_tool_use_id: null, message: { id: "m1", content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "tail -f x.log", run_in_background: true } }] } },
    { type: "system", subtype: "task_started", task_id: "b1", tool_use_id: "t1", is_backgrounded: true, task_type: "local_bash" },
    { type: "user", parent_tool_use_id: null, tool_use_result: { stdout: "", stderr: "", interrupted: false, backgroundTaskId: "b1" }, message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "Command running in background with ID: b1" }] } },
    { type: "system", subtype: "task_notification", task_id: "b1", tool_use_id: "t1", status: "orphaned", summary: "The worker restarted" },
  );
  await tick();
  assert.deepEqual(pick(tab.items().find((i) => i.id === "t1").task, "state", "summary"), { state: "stopped", summary: "The worker restarted" });
});

test("to the background without a call: every foreground task — nothing there is said so, a throw too; a sub-agent's own command stays out", async (t) => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  const tab = watch(t, host, meta.key);
  host.send(meta.key, "Research");
  await tick();
  const q = queries[0];
  // The SDK answers true without an id when nothing runs in the foreground (measured): the host says so itself.
  await assert.rejects(host.background(meta.key), (e) => e.status === 409 && /Nothing runs in the foreground/.test(e.message));
  assert.deepEqual(q.bgCalls, []);
  q.emit(
    { type: "assistant", uuid: "u1", parent_tool_use_id: null, message: { id: "m1", content: [{ type: "tool_use", id: "ag1", name: "Agent", input: { description: "Map the seats", prompt: "…" } }] } },
    { type: "system", subtype: "task_started", task_id: "a1", tool_use_id: "ag1", description: "Map the seats", is_backgrounded: false, task_type: "local_agent" },
    // Its own Bash, a task too: its call is no item of the chat.
    { type: "system", subtype: "task_started", task_id: "b9", tool_use_id: "sub-call", description: "ls", is_backgrounded: false, task_type: "local_bash" },
  );
  await tick();
  await host.background(meta.key);
  assert.deepEqual(q.bgCalls, [undefined]); // Ctrl+B: all of them
  q.emit(
    { type: "system", subtype: "task_updated", task_id: "a1", patch: { is_backgrounded: true } },
    { type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "ag1", content: "Async agent launched successfully." }] } },
  );
  await tick();
  const a = tab.items().find((i) => i.id === "ag1").agent;
  assert.deepEqual([a.background, a.state], [true, "running"]);
  assert.ok(!tab.items().some((i) => i.id === "sub-call"));
  // Background tasks off for the session: the SDK throws, the tab hears why.
  q.bgAnswer = new Error("Background tasks are disabled (CLAUDE_CODE_DISABLE_BACKGROUND_TASKS)");
  await assert.rejects(host.background(meta.key, "ag1"), (e) => e.status === 409 && /moved nothing to the background: Background tasks are disabled/.test(e.message));
});

// The CLI's word that a request answers these messages (measured on 2.1.355).
const requesting = (...ids) => ({ type: "system", subtype: "status", status: "requesting", user_message_uuids: ids });
const lsCall = (id) => ({ type: "assistant", uuid: `u-${id}`, parent_tool_use_id: null, message: { id: `m-${id}`, content: [{ type: "tool_use", id, name: "Bash", input: { command: "npm run build" } }] } });

test("a message sent mid-turn: what runs in the foreground goes to the background, and the message waits only until a request takes it in", async (t) => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  const tab = watch(t, host, meta.key);
  host.send(meta.key, "Build it");
  await tick();
  const q = queries[0];
  q.emit(requesting(q.sent[0].uuid), lsCall("t1"), { type: "system", subtype: "task_started", task_id: "b1", tool_use_id: "t1", is_backgrounded: false, task_type: "local_bash" });
  await tick();
  assert.deepEqual(q.bgCalls, []); // nobody waits: the build stays in the foreground
  const id = host.send(meta.key, "And what is 6*7?");
  await tick();
  assert.deepEqual(q.bgCalls, ["t1"]);
  assert.equal(q.sent[1].uuid, id);
  assert.equal(tab.items().find((i) => i.id === id).queued, true);
  q.emit(requesting(q.sent[0].uuid, id));
  await tick();
  assert.equal(tab.items().find((i) => i.id === id).queued, false);
  // Taken in: the next command stays in the foreground.
  q.emit(lsCall("t2"), { type: "system", subtype: "task_started", task_id: "b2", tool_use_id: "t2", is_backgrounded: false, task_type: "local_bash" });
  await tick();
  assert.deepEqual(q.bgCalls, ["t1"]);
});

test("a command that is no task yet goes to the background as soon as it is one; moved nowhere, the chat says the message waits", async (t) => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  const tab = watch(t, host, meta.key);
  host.send(meta.key, "Build it");
  await tick();
  const q = queries[0];
  q.emit(requesting(q.sent[0].uuid), lsCall("t1"));
  await tick();
  host.send(meta.key, "Wait");
  await tick();
  assert.deepEqual(q.bgCalls, []);
  q.bgAnswer = new Error("Background tasks are disabled");
  q.emit({ type: "system", subtype: "task_started", task_id: "b1", tool_use_id: "t1", is_backgrounded: false, task_type: "local_bash" });
  await tick();
  assert.deepEqual(q.bgCalls, ["t1"]);
  assert.ok(tab.items().some((i) => i.kind === "note" && /waits for the running step: Background tasks are disabled/.test(i.text)));
});

test("a message into the turn's last words begins a round of its own, under its own words", async (t) => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  const tab = watch(t, host, meta.key);
  host.send(meta.key, "First");
  await tick();
  const q = queries[0];
  q.emit(requesting(q.sent[0].uuid));
  await tick();
  const id = host.send(meta.key, "Second");
  q.emit({ type: "result", subtype: "success", uuid: "r1", is_error: false, user_message_uuids: [q.sent[0].uuid] });
  await tick();
  assert.equal(tab.items().find((i) => i.id === id).queued, true);
  q.emit(requesting(id), { type: "stream_event", parent_tool_use_id: null, event: { type: "message_start", message: { id: "m9" } } });
  await tick();
  assert.equal(tab.meta().status, "working");
  assert.equal(tab.items().find((i) => i.id === id).queued, false);
});

test("words sent while Claude asks something are the answer; a permission question keeps its buttons", async (t) => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  const tab = watch(t, host, meta.key);
  host.send(meta.key, "Plan it");
  await tick();
  const ask = queries[0].options.canUseTool, signal = new AbortController().signal;
  const questions = [{ question: "Which one?", options: [{ label: "A" }, { label: "B" }] }, { question: "When?", options: [{ label: "Now" }] }];
  const first = ask("AskUserQuestion", { questions }, { requestId: "q1", toolUseID: "t1", signal });
  await tick();
  host.send(meta.key, "B, and tomorrow");
  assert.deepEqual((await first).updatedInput.answers, { "Which one?": "B, and tomorrow", "When?": "(see the answer to the first question)" });
  assert.equal(queries[0].sent.length, 1);
  const plan = ask("ExitPlanMode", { plan: "1. …" }, { requestId: "q2", toolUseID: "t2", signal });
  await tick();
  host.send(meta.key, "Leave step 2 out");
  assert.deepEqual(await plan, { behavior: "deny", message: "Leave step 2 out" });
  ask("Bash", { command: "rm -rf build" }, { requestId: "q3", toolUseID: "t3", signal });
  await tick();
  host.send(meta.key, "Hm");
  await tick();
  assert.equal(tab.items().find((i) => i.id === "q3").state, "open");
  assert.equal(queries[0].sent.length, 2);
});

test("a session's voice: only the chat it was switched on in or a message came from last speaks, kept with the session", async (t) => {
  const saved = [];
  const { host, queries } = fakeSdk([], { load: () => [], save: (l) => saved.push(l) });
  const meta = await host.start({ cwd: process.cwd() });
  const tab = watch(t, host, meta.key);
  assert.equal(tab.meta().voice, null);
  host.send(meta.key, "Hi", { client: "pc" });
  assert.equal(tab.meta().voiceAt, null); // off: nobody speaks
  queries[0].emit({ type: "system", subtype: "init", session_id: "s-voice" });
  await tick();
  host.setVoice(meta.key, "talk", "pc");
  assert.deepEqual([tab.meta().voice, tab.meta().voiceAt], ["talk", "pc"]);
  assert.equal(saved.at(-1).find((k) => k.sessionId === "s-voice").voice, "talk");
  host.send(meta.key, "From the couch", { client: "phone" });
  assert.equal(tab.meta().voiceAt, "phone");
  host.setVoice(meta.key, "hands", "pc");
  host.setVoice(meta.key, "talk"); // another session took the microphone: it goes on speaking where it did
  assert.deepEqual([tab.meta().voice, tab.meta().voiceAt], ["talk", "pc"]);
  assert.throws(() => host.setVoice(meta.key, "loud", "pc"), /no such voice mode/);
  // Kepler starts again: the voice is on where it was, on the phone when that was the phone.
  host.setVoice(meta.key, "talk", "phone");
  const second = fakeSdk([], { load: () => saved.at(-1), save() {} }), woken = await second.host.wake("s-voice");
  assert.deepEqual([woken.voice, woken.voiceAt], ["talk", "phone"]);
});

test("what is said aloud: a turn without what was said already, a question with the words before it and its choices", async (t) => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  const tab = watch(t, host, meta.key);
  host.send(meta.key, "Go");
  await tick();
  const q = queries[0], text = (id, words) => ({ type: "assistant", uuid: `u-${id}`, parent_tool_use_id: null, message: { id, content: [{ type: "text", text: words }] } });
  q.emit(text("m1", "The answer is 42."), text("m2", "And the build is done."), { type: "result", subtype: "success", uuid: "r1", is_error: false });
  await tick();
  const [one, two] = tab.items().filter((i) => i.kind === "text");
  assert.equal(host.spokenOf(meta.key, one.id), "The answer is 42.");
  assert.equal(host.spokenOf(meta.key, "r1"), "The answer is 42.\n\nAnd the build is done.");
  assert.equal(host.spokenOf(meta.key, "r1", one.id), "And the build is done.");
  assert.equal(host.spokenOf(meta.key, "r1", two.id), "");
  host.send(meta.key, "Next");
  q.emit(text("m3", "Two ways."));
  await tick();
  q.options.canUseTool("AskUserQuestion", { questions: [{ question: "Which one?", options: [{ label: "A" }, { label: "B" }] }] }, { requestId: "q1", toolUseID: "t1", signal: new AbortController().signal });
  await tick();
  assert.match(host.spokenOf(meta.key, "q1"), /^Two ways\.\n\nQuestions[^]*Which one\?\n- A\n- B$/);
  assert.doesNotMatch(host.spokenOf(meta.key, "q1", tab.items().find((i) => i.text === "Two ways.").id), /Two ways/);
});

test("with the voice on a message asks for an answer to be heard, and that is followed while it is written", async (t) => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  const tab = watch(t, host, meta.key), q = queries[0];
  const ev = (event) => ({ type: "stream_event", parent_tool_use_id: null, event });
  const begin = (id) => [ev({ type: "message_start", message: { id } }), ev({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } })];
  const more = (text) => ev({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } });
  const result = (uuid) => ({ type: "result", subtype: "success", uuid, is_error: false });
  const text = () => tab.events.filter((e) => e.event === "item" && e.data.kind === "text").at(-1).data;
  assert.match(q.options.systemPrompt.append, /A message with <heard>/);

  host.send(meta.key, "Quiet one");
  await tick();
  assert.equal(q.sent.at(-1).message.content, "Quiet one");
  q.emit(...begin("m0"), more("Read me."), ev({ type: "content_block_stop", index: 0 }), result("r0"));
  await tick();
  assert.equal(host.saidAsWritten(meta.key, "m0:0"), false);

  host.setVoice(meta.key, "talk", "pc");
  host.send(meta.key, "How is the build?", { client: "pc" });
  await tick();
  const [note, words] = q.sent.at(-1).message.content.map((b) => b.text);
  assert.match(note, /^<heard>The answer to this message is spoken aloud\. If you need any tool for it, say comes with the very first call[^]*<\/heard>$/);
  assert.equal(words, "How is the build?");
  assert.equal(tab.items().findLast((i) => i.kind === "user").text, "How is the build?");
  q.emit(...begin("m1"), more("Green"));
  await tick();
  assert.deepEqual([text().id, text().streaming, text().heard], ["m1:0", true, true]);
  assert.equal(host.saidAsWritten(meta.key, "m1:0"), true);
  const written = host.writtenOf(meta.key, "m1:0");
  assert.deepEqual((await written.next()).value, { text: "Green", ended: false });
  const next = written.next();
  q.emit(more(" again."));
  assert.deepEqual((await next).value, { text: "Green again.", ended: false });
  const last = written.next();
  q.emit(ev({ type: "content_block_stop", index: 0 }), result("r1"));
  assert.deepEqual((await last).value, { text: "Green again.", ended: true });
  assert.equal((await written.next()).done, true);
  assert.equal(text().heard, true); // whole, too

  // Cut off in the middle of it: what was written ends there.
  host.send(meta.key, "And now?", { client: "pc" });
  q.emit(...begin("m2"), more("Well"));
  await tick();
  const cut = host.writtenOf(meta.key, "m2:0");
  await cut.next();
  const end = cut.next();
  q.emit(result("r2"));
  assert.deepEqual((await end).value, { text: "Well", ended: true });
});

test("put through to it from elsewhere: written to be heard though its own voice is off, and marked, so no page speaks it", async (t) => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  const tab = watch(t, host, meta.key), q = queries[0], sent = () => tab.items().findLast((i) => i.kind === "user");
  host.send(meta.key, "How far?", { voice: "elsewhere" });
  await tick();
  assert.match(q.sent.at(-1).message.content[0].text, /^<heard>/);
  assert.equal(sent().elsewhere, true);
  q.emit({ type: "result", subtype: "success", uuid: "r1", is_error: false });
  await tick();
  // The assistant asks it, its own voice on: nobody hears the answer.
  host.setVoice(meta.key, "talk", "pc");
  host.send(meta.key, "Which hub?", { from: "kepler", voice: "none" });
  await tick();
  assert.equal(q.sent.at(-1).message.content, "Which hub?");
  assert.equal(sent().elsewhere, true);
  q.emit({ type: "result", subtype: "success", uuid: "r2", is_error: false });
  await tick();
  // Into a turn the owner listens to here: the rest of it stays theirs.
  host.send(meta.key, "Build it", { client: "pc" });
  host.send(meta.key, "Which hub?", { from: "kepler", voice: "none" });
  await tick();
  assert.equal(sent().elsewhere, undefined);
  q.emit({ type: "result", subtype: "success", uuid: "r3", is_error: false });
  await tick();
  // Put through for good: what reaches it on its own is answered there too, what is typed at a page is not.
  host.setVoice(meta.key, null);
  host.setAway(meta.key, true);
  host.send(meta.key, "Started again.", { from: "kepler" });
  await tick();
  assert.match(q.sent.at(-1).message.content[0].text, /^<heard>/);
  assert.equal(sent().elsewhere, true);
  q.emit({ type: "result", subtype: "success", uuid: "r4", is_error: false });
  await tick();
  host.send(meta.key, "Typed", { client: "pc" });
  host.send(meta.key, "From a colleague", { from: { kepler: "Work", session: "Builds" } });
  await tick();
  assert.deepEqual(tab.items().filter((i) => i.kind === "user").slice(-2).map((i) => i.elsewhere), [undefined, undefined]);
  // Open on the big screen, they hear it there wherever they typed it; a colleague's session is still none of theirs.
  q.emit({ type: "result", subtype: "success", uuid: "r5", is_error: false });
  await tick();
  host.setAway(meta.key, "screen");
  host.send(meta.key, "Typed on the phone", { client: "phone" });
  await tick();
  assert.equal(sent().elsewhere, true);
  q.emit({ type: "result", subtype: "success", uuid: "r6", is_error: false });
  await tick();
  // They go out and switch the voice on on the phone: it speaks there, and the screen is silent until they speak at it again.
  host.setVoice(meta.key, "talk", "phone");
  host.send(meta.key, "Typed on the way", { client: "phone" });
  await tick();
  assert.equal(sent().elsewhere, undefined);
  q.emit({ type: "assistant", message: { id: "m9", content: [{ type: "text", text: "For the phone." }] } }, { type: "result", subtype: "success", uuid: "r7", is_error: false });
  await tick();
  assert.equal(tab.items().find((i) => i.text === "For the phone.").hush, undefined);
  host.setAway(meta.key, "screen");
  host.send(meta.key, "Said at the screen", { voice: "elsewhere" });
  await tick();
  assert.equal(sent().elsewhere, true);
  host.send(meta.key, "From a colleague again", { from: { kepler: "Work", session: "Builds" } });
  await tick();
  assert.equal(sent().elsewhere, undefined);
});

test("the voice comes back to the big screen once the phone is switched off again, also in the middle of its work", async (t) => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  const tab = watch(t, host, meta.key), q = queries[0], says = async (id, text) => { q.emit({ type: "assistant", message: { id, content: [{ type: "text", text }] } }); await tick(); return tab.items().find((i) => i.text === text).hush; };
  const { sessionId } = host.list().find((s) => s.key === meta.key) ?? {};
  const talks = createSessionTalk({ host, consult: async () => ({}), log: { info() {}, warn() {} } }), over = new AbortController();
  q.emit({ type: "system", subtype: "init", session_id: sessionId ?? "s-screen" });
  await tick();
  talks.serve.sessionWatch({ id: host.list().find((s) => s.key === meta.key).sessionId, screen: true }, { part() {}, signal: over.signal });
  host.send(meta.key, "Build it", { client: "phone" });
  await tick();
  assert.equal(await says("m1", "On the screen."), "all");
  host.setVoice(meta.key, "talk", "phone");
  assert.equal(await says("m2", "In the kitchen."), undefined);
  host.setVoice(meta.key, null);
  assert.equal(await says("m3", "On the screen again."), "all", "its work goes on, and they are back in front of the screen");
  // What another Kepler's session is told in between stays that one's, however the voice moves.
  host.send(meta.key, "And yours?", { from: { kepler: "Work", session: "Builds" } });
  await tick();
  const forHer = await says("m5", "For the colleague.");
  host.setVoice(meta.key, "talk", "phone");
  host.setVoice(meta.key, null);
  assert.deepEqual([forHer, await says("m6", "For her as well.")], ["text", "text"]);
  // The line's end is told before the line is cut: nothing may bring it back in between.
  host.setVoice(meta.key, "talk", "phone");
  await talks.serve.sessionWatch({ id: host.list().find((s) => s.key === meta.key).sessionId, off: true });
  host.setVoice(meta.key, null);
  assert.equal(host.list().find((s) => s.key === meta.key).away ?? false, false);
  over.abort();
  await tick();
  host.setVoice(meta.key, "talk", "phone");
  host.setVoice(meta.key, null);
  q.emit({ type: "result", subtype: "success", uuid: "r-screen", is_error: false });
  await tick();
  host.send(meta.key, "And now?", { client: "phone" });
  await tick();
  assert.equal(await says("m4", "Closed meanwhile."), undefined, "no screen any more: nothing to come back to");
});

test("opened on the big screen while the phone has the voice: switched off there, the rest of its work is heard at the screen", async (t) => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  const tab = watch(t, host, meta.key), q = queries[0], says = async (id, text) => { q.emit({ type: "assistant", message: { id, content: [{ type: "text", text }] } }); await tick(); return tab.items().find((i) => i.text === text).hush; };
  const talks = createSessionTalk({ host, consult: async () => ({}), log: { info() {}, warn() {} } }), over = new AbortController();
  q.emit({ type: "system", subtype: "init", session_id: "s-late" });
  await tick();
  host.setVoice(meta.key, "talk", "phone");
  host.send(meta.key, "Build it", { client: "phone" });
  await tick();
  talks.serve.sessionWatch({ id: host.list().find((s) => s.key === meta.key).sessionId, screen: true }, { part() {}, signal: over.signal });
  assert.equal(await says("m1", "On the phone."), undefined);
  host.setVoice(meta.key, null);
  assert.equal(await says("m2", "On the screen."), "all");
  over.abort();
});

test("each item says who hears it: another Kepler's session gets the words of a turn it wrote into, what is said on purpose is the owner's", async (t) => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  const tab = watch(t, host, meta.key), q = queries[0];
  const text = (id, words) => ({ type: "assistant", message: { id, content: [{ type: "text", text: words }] } });
  const result = (uuid) => ({ type: "result", subtype: "success", uuid, is_error: false });
  const hush = (words) => tab.items().find((i) => i.text === words || i.id === words).hush;
  host.setVoice(meta.key, "talk", "pc");
  host.send(meta.key, "Go on", { client: "pc" });
  await tick();
  q.emit(text("m1", "Yours."));
  await tick();
  const asked = host.send(meta.key, "Is it green?", { from: { kepler: "Work", session: "Builds" } });
  await tick();
  q.emit({ type: "assistant", message: { id: "m2", content: [{ type: "tool_use", id: "s1", name: SAY_TOOL, input: { text: "It is done." } }] } }, { ...text("m3", "Green, colleague."), user_message_uuids: [asked] }, result("r1"));
  await tick();
  assert.deepEqual([hush("Yours."), hush("Green, colleague."), hush("r1"), hush("It is done.")], [undefined, "text", "text", "text"]);
  // What it takes on by itself afterwards is the owner's again.
  q.emit(text("m4", "The tests are through."), result("r2"));
  await tick();
  assert.equal(hush("The tests are through."), undefined);
  host.send(meta.key, "How far?", { voice: "elsewhere" });
  await tick();
  q.emit(text("m5", "Halfway."), result("r3"));
  await tick();
  assert.equal(hush("Halfway."), "all");
});

test("what was said while no page asked for its sound goes with the next snapshot, once, and not when it is old or for others", async (t) => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  const q = queries[0], said = (id, text) => ({ type: "assistant", message: { id: `m-${id}`, content: [{ type: "tool_use", id, name: SAY_TOOL, input: { text } }] } });
  const missed = () => { const out = [], res = { write: (x) => out.push(x) }; host.attach(meta.key, res)(); return JSON.parse(out[0].split("data: ")[1]).unsaid; };
  host.setVoice(meta.key, "talk", "phone");
  host.send(meta.key, "Started again.", { from: "kepler" });
  await tick();
  q.emit(said("s1", "I am back."), said("s2", "All is well."));
  await tick();
  assert.deepEqual(missed(), ["s1", "s2"]);
  host.speaking(meta.key, "s1");
  assert.deepEqual(missed(), ["s2"]);
  host.send(meta.key, "I heard you", { client: "phone" });
  assert.equal(missed(), undefined, "they are here");
  host.send(meta.key, "Quietly", { voice: "elsewhere" });
  await tick();
  q.emit(said("s3", "There."));
  await tick();
  assert.equal(missed(), undefined, "heard elsewhere");
});

test("a question waits for the owner: Always allow hands back the CLI's suggested rule, a deny carries his words, an interrupt drops it", async (t) => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  const tab = watch(t, host, meta.key);
  const ask = queries[0].options.canUseTool;
  const rule = [{ type: "addRules", rules: [{ toolName: "Write" }], behavior: "allow", destination: "session" }];

  const first = ask("Write", { file_path: "a.txt", content: "hi" }, { requestId: "q1", toolUseID: "t1", suggestions: rule, signal: new AbortController().signal });
  await tick();
  assert.equal(tab.meta().status, "waiting");
  assert.equal(tab.items().find((i) => i.id === "q1").canAlways, true);
  host.answer(meta.key, "q1", { allow: true, always: true });
  assert.deepEqual(await first, { behavior: "allow", updatedInput: { file_path: "a.txt", content: "hi" }, updatedPermissions: rule });

  const second = ask("Bash", { command: "rm -rf build" }, { requestId: "q2", toolUseID: "t2", signal: new AbortController().signal });
  host.answer(meta.key, "q2", { allow: false, message: "Clean with npm run clean instead" });
  assert.deepEqual(await second, { behavior: "deny", message: "Clean with npm run clean instead" });
  assert.equal(tab.items().find((i) => i.id === "q2").state, "denied");

  const ctrl = new AbortController();
  const third = ask("Bash", { command: "sleep 9" }, { requestId: "q3", toolUseID: "t3", signal: ctrl.signal });
  ctrl.abort();
  assert.equal((await third).behavior, "deny");
  assert.equal(tab.items().find((i) => i.id === "q3").state, "dropped");
  assert.throws(() => host.answer(meta.key, "q3", { allow: true }), /no longer open/);
});

test("AskUserQuestion: the owner's choices come back as the tool's answers", async () => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  const questions = [{ question: "Which store?", header: "Store", multiSelect: false, options: [{ label: "Vault", description: "" }, { label: "App Config", description: "" }] }];
  const pending = queries[0].options.canUseTool("AskUserQuestion", { questions }, { requestId: "q1", toolUseID: "t1", signal: new AbortController().signal });
  host.answer(meta.key, "q1", { answers: { "Which store?": "Vault" } });
  assert.deepEqual(await pending, { behavior: "allow", updatedInput: { questions, answers: { "Which store?": "Vault" } } });
});

test("Kepler driving a session for the owner: his message and his answer are marked as his, his rules reach Claude unseen", async () => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  const id = host.send(meta.key, "Add a retry", { from: "kepler", context: "(Do not push.)" });
  await tick();
  assert.equal(queries[0].sent[0].message.content, "Add a retry\n\n(Do not push.)");
  assert.deepEqual(host.itemsAfter(meta.key, null).map((i) => [i.id, i.text, i.from]), [[id, "Add a retry", "kepler"]]);
  const questions = [{ question: "Which store?", options: [{ label: "Vault" }] }];
  queries[0].options.canUseTool("AskUserQuestion", { questions }, { requestId: "q1", toolUseID: "t1", signal: new AbortController().signal });
  assert.deepEqual(host.asksOf(meta.key).map((a) => a.id), ["q1"]);
  host.answer(meta.key, "q1", { answers: { "Which store?": "Vault" }, from: "kepler" });
  assert.deepEqual(host.asksOf(meta.key), []);
  assert.deepEqual(host.itemsAfter(meta.key, id).map((i) => [i.id, i.state, i.from]), [["q1", "allowed", "kepler"]]);
});

test("the assistant's own session stays its own under its own name, however it is woken; one of the owner's keeps theirs", async () => {
  const kept = [{ sessionId: "s-own", provider: "claude", cwd: process.cwd(), title: "Is the build green?", owner: true, lastAt: new Date().toISOString() }];
  const { host } = fakeSdk([{ type: "user", uuid: "h1", parent_tool_use_id: null, message: { role: "user", content: "Is the build green?" } }], { load: () => kept, save() {} });
  const woken = await host.wake("s-own");
  assert.deepEqual([woken.title, woken.owner], ["Kepler", true], "not its first prompt");
  await assert.rejects(host.rename(woken.key, "Login work"), /keeps its name/);
  host.close(woken.key, { keep: true });
  const { host: after } = fakeSdk([], { load: () => kept, save() {} });
  const picked = await after.start({ cwd: process.cwd(), resume: "s-own" }); // Open Session… knows nothing of whose it is
  assert.deepEqual([picked.title, picked.owner], ["Kepler", true]);
  const theirs = await after.start({ cwd: process.cwd(), title: "Login work" });
  assert.deepEqual([theirs.title, theirs.owner], ["Login work", false]);
});

test("a resumed session shows its transcript: the owner's typed prompts, every block of a split message, a tool call cut off", async (t) => {
  const { host, queries } = fakeSdk([
    { type: "user", uuid: "h1", parent_tool_use_id: null, message: { role: "user", content: "Fix the login" } },
    { type: "user", uuid: "h2", parent_tool_use_id: null, message: { role: "user", content: [{ type: "text", text: "<ide_selection>auth.ts</ide_selection>" }, { type: "text", text: "and the logout" }] } },
    { type: "user", uuid: "h3", parent_tool_use_id: null, message: { role: "user", content: "<command-name>/compact</command-name>" } },
    // One API message, split by the CLI into one transcript entry per block.
    { type: "assistant", uuid: "h4", parent_tool_use_id: null, message: { id: "m1", content: [{ type: "text", text: "Looking at it." }] } },
    { type: "assistant", uuid: "h5", parent_tool_use_id: null, message: { id: "m1", content: [{ type: "text", text: "Found it." }] } },
    { type: "assistant", uuid: "h6", parent_tool_use_id: null, message: { id: "m2", content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: "auth.ts" } }] } },
    { type: "user", uuid: "h7", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "export const login = …" }] } },
    { type: "assistant", uuid: "h8", parent_tool_use_id: null, message: { id: "m3", content: [{ type: "tool_use", id: "t2", name: "Bash", input: { command: "npm test" } }] } },
  ]);
  const meta = await host.start({ cwd: process.cwd(), resume: "s-old" });
  assert.equal(queries[0].options.resume, "s-old");
  assert.equal(meta.sessionId, "s-old");
  assert.equal(meta.title, "Fix the login");
  const tab = watch(t, host, meta.key);
  const items = tab.events.find((e) => e.event === "snapshot").data.items;
  assert.deepEqual(items.filter((i) => i.kind === "user").map((i) => i.text), ["Fix the login", "and the logout"]);
  assert.deepEqual(items.filter((i) => i.kind === "text").map((i) => i.text), ["Looking at it.", "Found it."]);
  assert.deepEqual(items.filter((i) => i.kind === "tool").map((i) => [i.name, i.state]), [["Read", "done"], ["Bash", "stopped"]]);
});

// The summary message as the CLI writes it after a compaction (live: synthetic; read back: isCompactSummary).
const SUMMARY = "This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.\n\n<system-reminder>\n<tools-used-before-summary>Bash</tools-used-before-summary>\n</system-reminder>\nSummary:\n1. Primary Request and Intent:\n   Run a wait, then say ok.";

test("a compaction is a divider: compacting, then the boundary's numbers, then the summary the CLI goes on from — as the SDK sent it live", async (t) => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  const tab = watch(t, host, meta.key);
  host.send(meta.key, "/compact");
  await tick();
  const q = queries[0];
  q.emit({ type: "system", subtype: "status", status: "compacting", uuid: "st1" });
  await tick();
  assert.deepEqual(tab.items().filter((i) => i.kind === "compaction").map((i) => [i.id, i.state]), [["compact:st1", "running"]]);
  // As measured on CLI 2.1.317: the status settles, init again, the boundary, the summary, the command's echo.
  q.emit(
    { type: "system", subtype: "status", status: null, compact_result: "success", uuid: "st2" },
    { type: "system", subtype: "init", session_id: "s-c", model: "claude-haiku-4-5", permissionMode: "default", mcp_servers: [] },
    { type: "system", subtype: "compact_boundary", uuid: "b1", compact_metadata: { trigger: "manual", pre_tokens: 36894, post_tokens: 5097, duration_ms: 16385 } },
    { type: "user", isSynthetic: true, isReplay: true, parent_tool_use_id: null, message: { role: "user", content: SUMMARY } },
    { type: "user", isReplay: true, parent_tool_use_id: null, message: { role: "user", content: "<local-command-stdout>Compacted </local-command-stdout>" } },
    { type: "result", uuid: "r1", subtype: "success", is_error: false, duration_ms: 16400, total_cost_usd: 0.04 },
  );
  await tick();
  const c = tab.items().filter((i) => i.kind === "compaction");
  assert.equal(c.length, 1); // the running divider became the compacted one
  assert.deepEqual(pick(c[0], "id", "state", "trigger", "preTokens", "postTokens", "durationMs"), { id: "compact:st1", state: "done", trigger: "manual", preTokens: 36894, postTokens: 5097, durationMs: 16385 });
  assert.equal(c[0].summary, "1. Primary Request and Intent:\n   Run a wait, then say ok.");
  assert.deepEqual(tab.items().map((i) => i.kind), ["user", "compaction", "result"]); // the summary is no prompt of the owner's

  // The CLI's own at the window's edge comes without a status first: the boundary alone makes the divider.
  q.emit({ type: "system", subtype: "compact_boundary", uuid: "b2", compact_metadata: { trigger: "auto", pre_tokens: 167000 } });
  await tick();
  assert.deepEqual(pick(tab.items().find((i) => i.id === "b2"), "kind", "state", "trigger", "preTokens"), { kind: "compaction", state: "done", trigger: "auto", preTokens: 167000 });
});

test("a compaction that fails or ends with its turn says so on its divider", async (t) => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  const tab = watch(t, host, meta.key);
  host.send(meta.key, "/compact");
  await tick();
  const q = queries[0];
  q.emit(
    { type: "system", subtype: "status", status: "compacting", uuid: "st1" },
    { type: "system", subtype: "status", status: null, compact_result: "failed", compact_error: "Not enough messages to compact.", uuid: "st2" },
  );
  await tick();
  assert.deepEqual(pick(tab.items().find((i) => i.id === "compact:st1"), "state", "error"), { state: "failed", error: "Not enough messages to compact." });
  host.send(meta.key, "/compact");
  await tick();
  q.emit({ type: "system", subtype: "status", status: "compacting", uuid: "st3" }, { type: "result", uuid: "r1", subtype: "error_during_execution", is_error: true, errors: ["Interrupted"] });
  await tick();
  assert.deepEqual(pick(tab.items().find((i) => i.id === "compact:st3"), "state", "error"), { state: "failed", error: "it ended with the turn" });
});

test("a compacted session read back starts with its divider — the numbers from its transcript's boundary line — not with the summary as the owner's prompt", async (t) => {
  const { host, lookups } = fakeSdk([
    // The SDK's chain starts at the last boundary: a bare system entry (no subtype, no numbers), then the summary.
    { type: "system", uuid: "b1", parent_tool_use_id: null, timestamp: "2026-10-29T13:48:27.965Z" },
    { type: "user", uuid: "h1", parent_tool_use_id: null, isCompactSummary: true, is_meta: true, message: { role: "user", content: SUMMARY } },
    { type: "user", uuid: "h2", parent_tool_use_id: null, message: { role: "user", content: "Go on with the release notes" } },
    { type: "system", uuid: "x1", parent_tool_use_id: null }, // another system entry (a turn's duration): nothing
    { type: "assistant", uuid: "h3", parent_tool_use_id: null, message: { id: "m1", content: [{ type: "text", text: "On it." }] } },
  ], undefined, undefined, { compactions: { b1: { trigger: "auto", preTokens: 967053, postTokens: 27501, durationMs: 107812 } } });
  const meta = await host.start({ cwd: process.cwd(), resume: "s-big" });
  const items = watch(t, host, meta.key).events.find((e) => e.event === "snapshot").data.items;
  assert.deepEqual(items.map((i) => i.kind), ["compaction", "user", "text"]);
  assert.deepEqual(pick(items[0], "id", "trigger", "preTokens", "postTokens", "at"), { id: "b1", trigger: "auto", preTokens: 967053, postTokens: 27501, at: "2026-10-29T13:48:27.965Z" });
  assert.equal(items[0].summary, "1. Primary Request and Intent:\n   Run a wait, then say ok.");
  assert.equal(meta.title, "Go on with the release notes");
  assert.deepEqual(lookups.filter(([what]) => what === "compaction"), [["compaction", "s-big", "b1"]]);
});

test("a compaction's line is found in its transcript from the end, across the pieces it is read in", async (t) => {
  const file = path.join(os.tmpdir(), `kepler-compaction-${process.pid}.jsonl`);
  t.after(() => fs.rmSync(file, { force: true }));
  const line = (o) => `${JSON.stringify(o)}\n`;
  fs.writeFileSync(file, [
    line({ type: "user", uuid: "u0", message: { role: "user", content: "x".repeat(300) } }),
    line({ parentUuid: null, type: "system", subtype: "compact_boundary", uuid: "b-old", compactMetadata: { trigger: "auto", preTokens: 1005092 } }),
    line({ parentUuid: "b-old", type: "user", uuid: "u1", message: { role: "user", content: "y".repeat(500) } }),
    line({ parentUuid: null, type: "system", subtype: "compact_boundary", uuid: "b-new", compactMetadata: { trigger: "manual", preTokens: 36894, postTokens: 5097 } }),
    line({ parentUuid: "b-new", type: "user", uuid: "u2", message: { role: "user", content: "z".repeat(700) } }),
  ].join(""));
  // 64-byte pieces: every line spans several.
  assert.deepEqual(await compactionIn(file, "b-new", 64), { trigger: "manual", preTokens: 36894, postTokens: 5097 });
  assert.deepEqual(await compactionIn(file, "b-old", 64), { trigger: "auto", preTokens: 1005092 });
  assert.deepEqual(await compactionIn(file, "b-new"), { trigger: "manual", preTokens: 36894, postTokens: 5097 });
  assert.equal(await compactionIn(file, "u1", 64), null); // a line, but no boundary
  assert.equal(await compactionIn(file, "nowhere", 64), null);
});

// What a resume reads of a transcript (Acme Main's 2.1 GB ended the server on every wake, 31 MB of it
// after the last compaction). The messages a compaction keeps stand before its boundary, the summary after it.
const transcript = (file, ...entries) => fs.writeFileSync(file, entries.map((o) => (typeof o === "string" ? o : `${JSON.stringify(o)}\n`)).join(""));
const said = (uuid, parentUuid, text, role = "user") => ({ parentUuid, type: role, uuid, sessionId: SESSION, timestamp: "2026-11-04T10:00:00.000Z", message: { role, content: text } });
const SESSION = "11111111-2222-4333-8444-555555555555";
const keeping = (uuid, anchorUuid, uuids) => ({
  parentUuid: null, type: "system", subtype: "compact_boundary", uuid, sessionId: SESSION, timestamp: "2026-11-04T10:00:00.000Z",
  compactMetadata: { trigger: "auto", preservedSegment: { headUuid: uuids[0], anchorUuid, tailUuid: uuids.at(-1) }, preservedMessages: { uuids, anchorUuid } },
});
const longSession = () => [
  said("u0", null, "x".repeat(300)),
  { parentUuid: null, type: "system", subtype: "compact_boundary", uuid: "b-old", sessionId: SESSION, compactMetadata: { trigger: "auto" } },
  said("u1", "b-old", "y".repeat(500)),
  said("kept1", "u1", "kept question"),
  said("kept2", "kept1", "kept answer", "assistant"),
  keeping("b-new", "sum", ["kept1", "kept2"]),
  { ...said("sum", "b-new", "the summary"), isCompactSummary: true },
  said("u2", "sum", "z".repeat(700)),
  { type: "attachment", uuid: "a1", parentUuid: "u2", attachment: { subtype: "compact_boundary" } }, // no boundary: an attachment
  said("u3", "u2", "the last answer", "assistant"),
];

test("a resume reads a transcript from its last compaction on, the messages it kept first, across the pieces it is read in", async (t) => {
  const file = path.join(os.tmpdir(), `kepler-resume-${process.pid}.jsonl`);
  t.after(() => fs.rmSync(file, { force: true }));
  const uuids = async (piece) => (await sinceCompaction(file, piece)).map((l) => l.uuid);
  transcript(file, ...longSession());
  const want = ["kept1", "kept2", "b-new", "sum", "u2", "a1", "u3"];
  assert.deepEqual(await uuids(64), want); // 64-byte pieces: every line spans several
  assert.deepEqual(await uuids(), want);
  // A compaction that kept nothing: from its boundary. None at all: the whole transcript.
  transcript(file, said("u0", null, "old"), { parentUuid: null, type: "system", subtype: "compact_boundary", uuid: "b1", compactMetadata: { trigger: "manual" } }, said("u1", "b1", "new"));
  assert.deepEqual(await uuids(64), ["b1", "u1"]);
  transcript(file, said("u0", null, "first"), said("u1", "u0", "second", "assistant"));
  assert.deepEqual(await uuids(64), ["u0", "u1"]);
  // A session killed in the middle of a line: that line is left out, as the SDK leaves it out.
  transcript(file, said("u0", null, "whole"), '{"parentUuid":"u0","type":"assist');
  assert.deepEqual(await uuids(64), ["u0"]);
});

test("the SDK builds the same conversation from what a resume reads: boundary, summary, the kept messages, what came after", async (t) => {
  const file = path.join(os.tmpdir(), `kepler-resume-sdk-${process.pid}.jsonl`);
  t.after(() => fs.rmSync(file, { force: true }));
  transcript(file, ...longSession());
  const history = await getSessionMessages(SESSION, { includeSystemMessages: true, sessionStore: { load: async () => sinceCompaction(file) } });
  assert.deepEqual(history.map((m) => m.uuid), ["b-new", "sum", "kept1", "kept2", "u2", "u3"]);
});

test("every item carries its wall-clock time: stamped as it comes, the transcript entry's when read back; an update keeps the first", async (t) => {
  const { host, queries } = fakeSdk([
    { type: "user", uuid: "h1", parent_tool_use_id: null, timestamp: "2026-11-02T17:42:05.000Z", message: { role: "user", content: "Why does the card lose its seat?" } },
    { type: "assistant", uuid: "h2", parent_tool_use_id: null, timestamp: "2026-11-02T17:42:14.000Z", message: { id: "m1", content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: "orbit.js" } }] } },
    { type: "user", uuid: "h3", parent_tool_use_id: null, timestamp: "2026-11-02T17:42:15.000Z", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "…" }] } },
    { type: "assistant", uuid: "h4", parent_tool_use_id: null, timestamp: "2026-11-02T17:44:02.000Z", message: { id: "m2", content: [{ type: "text", text: "The seats are never saved." }] } },
  ]);
  const meta = await host.start({ cwd: process.cwd(), resume: "s-seats" });
  const tab = watch(t, host, meta.key);
  const read = tab.events.find((e) => e.event === "snapshot").data.items;
  assert.deepEqual(read.map((i) => [i.kind, i.at]), [
    ["user", "2026-11-02T17:42:05.000Z"], ["tool", "2026-11-02T17:42:14.000Z"], ["text", "2026-11-02T17:44:02.000Z"], // the tool's result kept its call's
  ]);

  const before = Date.now();
  host.send(meta.key, "Save them");
  await tick();
  const ev = (event) => ({ type: "stream_event", parent_tool_use_id: null, event });
  queries[0].emit(
    ev({ type: "message_start", message: { id: "m3" } }),
    ev({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
    ev({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "On it." } }),
    ev({ type: "content_block_stop", index: 0 }),
    { type: "assistant", uuid: "u5", parent_tool_use_id: null, message: { id: "m4", content: [{ type: "tool_use", id: "t2", name: "Edit", input: { file_path: "orbit.js" } }] } },
  );
  await tick();
  const live = tab.items().filter((i) => !read.some((r) => r.id === i.id));
  assert.deepEqual(live.map((i) => i.kind), ["user", "text", "tool"]);
  for (const i of live) assert.ok(Date.parse(i.at) >= before && Date.parse(i.at) <= Date.now(), `${i.kind} stamped now: ${i.at}`);
  const called = live.find((i) => i.id === "t2").at;
  await new Promise((r) => setTimeout(r, 5));
  queries[0].emit({ type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "t2", content: "ok" }] } });
  await tick();
  assert.deepEqual([tab.items().find((i) => i.id === "t2").state, tab.items().find((i) => i.id === "t2").at], ["done", called]);
});

test("a pin holds over a restart and a resume: his prompt and Claude's reply are read back under the ids they had live", async (t) => {
  const marks = createBookmarks({ file: null });
  const first = fakeSdk([], undefined, undefined, { bookmarks: marks });
  const meta = await first.host.start({ cwd: process.cwd() });
  const tab = watch(t, first.host, meta.key);
  const asked = first.host.send(meta.key, "Why does the card lose its seat?");
  await tick();
  assert.equal(first.queries[0].sent[0].uuid, asked); // the CLI keeps it as the transcript entry's uuid
  const ev = (event) => ({ type: "stream_event", parent_tool_use_id: null, event });
  first.queries[0].emit(
    { type: "system", subtype: "init", session_id: "s-pin", model: "m", mcp_servers: [] },
    ev({ type: "message_start", message: { id: "m1" } }),
    ev({ type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } }),
    ev({ type: "content_block_stop", index: 0 }),
    { type: "assistant", uuid: "u1", parent_tool_use_id: null, message: { id: "m1", content: [{ type: "thinking", thinking: "" }] } },
    ev({ type: "content_block_start", index: 1, content_block: { type: "text", text: "" } }),
    ev({ type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "## The seats\nThey are never saved." } }),
  );
  await tick();
  assert.throws(() => first.host.pin(meta.key, "m1:1", true), { status: 409 }); // still being written
  first.queries[0].emit(
    ev({ type: "content_block_stop", index: 1 }),
    { type: "assistant", uuid: "u2", parent_tool_use_id: null, message: { id: "m1", content: [{ type: "text", text: "## The seats\nThey are never saved." }] } },
    { type: "assistant", uuid: "u3", parent_tool_use_id: null, message: { id: "m1", content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: "orbit.js" } }] } },
  );
  await tick();
  first.host.pin(meta.key, asked, true);
  const pins = first.host.pin(meta.key, "m1:1", true);
  assert.deepEqual(pins.map((p) => [p.id, p.kind, p.text]), [[asked, "user", "Why does the card lose its seat?"], ["m1:1", "text", "The seats"]]);
  assert.deepEqual(tab.events.filter((e) => e.event === "bookmarks").at(-1).data, pins); // every tab on it hears the list
  assert.throws(() => first.host.pin(meta.key, "t1", true), { status: 400 }); // a tool call is no bookmark

  // Kepler restarts; the tab resumes the session: the transcript as the CLI wrote it — one entry per block.
  const second = fakeSdk([
    { type: "user", uuid: asked, parent_tool_use_id: null, timestamp: "2026-11-03T09:12:40.000Z", message: { role: "user", content: "Why does the card lose its seat?" } },
    { type: "assistant", uuid: "u1", parent_tool_use_id: null, timestamp: "2026-11-03T09:12:44.000Z", message: { id: "m1", content: [{ type: "thinking", thinking: "" }] } },
    { type: "assistant", uuid: "u2", parent_tool_use_id: null, timestamp: "2026-11-03T09:12:50.000Z", message: { id: "m1", content: [{ type: "text", text: "## The seats\nThey are never saved." }] } },
    { type: "assistant", uuid: "u3", parent_tool_use_id: null, timestamp: "2026-11-03T09:12:51.000Z", message: { id: "m1", content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: "orbit.js" } }] } },
  ], undefined, undefined, { bookmarks: marks });
  const resumed = await second.host.start({ cwd: process.cwd(), resume: "s-pin" });
  const snap = watch(t, second.host, resumed.key).events.find((e) => e.event === "snapshot").data;
  assert.deepEqual(snap.bookmarks.map((p) => p.id), [asked, "m1:1"]);
  for (const p of snap.bookmarks) assert.ok(snap.items.some((i) => i.id === p.id && i.kind === p.kind), `${p.id} is in the chat again`);
  assert.deepEqual(second.host.pin(resumed.key, asked, false).map((p) => p.id), ["m1:1"]);
  assert.deepEqual(second.host.pinsOf(resumed.key).map((p) => p.id), ["m1:1"]);
});

test("a second thinking block of a reply is what Claude says before its tool call: text, live and read back", async (t) => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  const tab = watch(t, host, meta.key);
  host.send(meta.key, "What second model?");
  const ev = (event) => ({ type: "stream_event", parent_tool_use_id: null, event });
  const block = (index, text) => [ev({ type: "content_block_start", index, content_block: { type: "thinking", thinking: "" } }), ev({ type: "content_block_delta", index, delta: { type: "thinking_delta", thinking: text } }), ev({ type: "content_block_stop", index })];
  const entries = [["u1", { type: "thinking", thinking: "Hm" }], ["u2", { type: "thinking", thinking: "A faster one." }], ["u3", { type: "tool_use", id: "t1", name: "Read", input: {} }]]
    .map(([uuid, b]) => ({ type: "assistant", uuid, parent_tool_use_id: null, timestamp: "2026-12-22T21:12:27.000Z", message: { id: "m1", content: [b] } }));
  queries[0].emit({ type: "system", subtype: "init", session_id: "s-said", model: "m", mcp_servers: [] }, ev({ type: "message_start", message: { id: "m1" } }), ...block(0, "Hm"), entries[0], ...block(1, "A faster one."), entries[1], entries[2]);
  await tick();
  const last = new Map(tab.events.filter((e) => e.event === "item").map((e) => [e.data.id, e.data]));
  assert.deepEqual(["m1:0", "m1:1"].map((id) => [last.get(id).kind, last.get(id).text]), [["thinking", "Hm"], ["text", "A faster one."]]);

  const second = fakeSdk(entries);
  const resumed = await second.host.start({ cwd: process.cwd(), resume: "s-said" });
  const snap = watch(t, second.host, resumed.key).events.find((e) => e.event === "snapshot").data;
  assert.deepEqual(snap.items.filter((i) => i.kind !== "tool").map((i) => [i.kind, i.text]), [["thinking", "Hm"], ["text", "A faster one."]]);
});

test("what Claude says through its say tool is text, word for word, live and read back; no tool row, no question", async (t) => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  const tab = watch(t, host, meta.key);
  host.send(meta.key, "How far are you?");
  const name = "mcp__kepler-chat__say", text = "Half way: the \"slow\" test is next.";
  const ev = (event) => ({ type: "stream_event", parent_tool_use_id: null, event });
  const entries = [
    { type: "assistant", uuid: "u1", parent_tool_use_id: null, message: { id: "m1", content: [{ type: "tool_use", id: "t1", name, input: { text } }] } },
    { type: "user", uuid: "u2", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "Said." }] } },
  ];
  queries[0].emit({ type: "system", subtype: "init", session_id: "s-say", model: "m", mcp_servers: [] }, ev({ type: "message_start", message: { id: "m1" } }),
    ev({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "t1", name } }),
    ev({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify({ text }).slice(0, 18) } }), ...entries);
  await tick();
  const items = tab.events.filter((e) => e.event === "item" && e.data.id === "t1").map((e) => [e.data.kind, e.data.text, !!e.data.streaming]);
  assert.deepEqual([items[0], items.at(-1)], [["text", "", true], ["text", text, false]]);
  assert.ok(items.every(([kind]) => kind === "text"));
  assert.equal((await queries[0].options.canUseTool(name, { text }, {})).behavior, "allow");
  assert.match(queries[0].options.systemPrompt.append, /goes through say/);
  assert.deepEqual([host.spokenOf(meta.key, "t1"), host.saidAsWritten(meta.key, "t1")], [text, true]);

  const second = fakeSdk(entries);
  const resumed = await second.host.start({ cwd: process.cwd(), resume: "s-say" });
  const snap = watch(t, second.host, resumed.key).events.find((e) => e.event === "snapshot").data;
  assert.deepEqual(snap.items.map((i) => [i.kind, i.text]), [["text", text]]);
});

test("a pin needs the session's transcript: before its first message it is refused", async () => {
  const { host } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  const id = host.send(meta.key, "Hi");
  assert.throws(() => host.pin(meta.key, id, true), { status: 409 });
  assert.deepEqual(host.pinsOf(meta.key), []);
});

test("live, a compaction's divider and a command moved to the background keep the time they came through every update", async (t) => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  const tab = watch(t, host, meta.key);
  host.send(meta.key, "/compact");
  await tick();
  const q = queries[0];
  q.emit({ type: "system", subtype: "status", status: "compacting", uuid: "st1" });
  await tick();
  const came = tab.items().find((i) => i.id === "compact:st1").at;
  await new Promise((r) => setTimeout(r, 5));
  q.emit(
    { type: "system", subtype: "compact_boundary", uuid: "b1", compact_metadata: { trigger: "manual", pre_tokens: 36894, post_tokens: 5097 } },
    { type: "user", isSynthetic: true, parent_tool_use_id: null, message: { role: "user", content: SUMMARY } },
    { type: "assistant", uuid: "u1", parent_tool_use_id: null, message: { id: "m1", content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "npm test" } }] } },
  );
  await tick();
  assert.deepEqual(pick(tab.items().find((i) => i.id === "compact:st1"), "state", "at"), { state: "done", at: came });
  const called = tab.items().find((i) => i.id === "t1").at;
  await new Promise((r) => setTimeout(r, 5));
  q.emit(
    { type: "system", subtype: "task_started", task_id: "b1", tool_use_id: "t1", is_backgrounded: false, task_type: "local_bash" },
    { type: "system", subtype: "task_updated", task_id: "b1", patch: { is_backgrounded: true } },
    { type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "Command was manually backgrounded" }] } },
    { type: "system", subtype: "task_notification", task_id: "b1", tool_use_id: "t1", status: "completed", summary: "done" },
  );
  await tick();
  const row = tab.items().find((i) => i.id === "t1");
  assert.deepEqual([row.task.state, row.at], ["done", called]);
});

test("a compacted session resumed: the divider first, his prompt without the editor's block under the id it had live, his command as typed, and the pins on both hold", async (t) => {
  const marks = createBookmarks({ file: null });
  const file = path.resolve("assistant", "sessionHost.js");
  const first = fakeSdk([], undefined, undefined, { bookmarks: marks });
  const meta = await first.host.start({ cwd: process.cwd() });
  const asked = first.host.send(meta.key, "Why?", { ide: { path: file, selection: { startLine: 1, endLine: 2, text: "ab" } } });
  await tick();
  const sent = first.queries[0].sent[0];
  assert.equal(sent.uuid, asked);
  first.queries[0].emit(
    { type: "system", subtype: "init", session_id: "s-all", model: "m", mcp_servers: [] },
    { type: "assistant", uuid: "u1", parent_tool_use_id: null, message: { id: "m1", content: [{ type: "text", text: "Because." }] } },
  );
  await tick();
  first.host.pin(meta.key, asked, true);
  first.host.pin(meta.key, "m1:0", true);

  // The transcript after a /compact and a /context, as the CLI wrote it: read from the boundary on.
  const second = fakeSdk([
    { type: "system", uuid: "b1", parent_tool_use_id: null, timestamp: "2026-11-03T10:00:00.000Z" },
    { type: "user", uuid: "h0", parent_tool_use_id: null, isCompactSummary: true, timestamp: "2026-11-03T10:00:01.000Z", message: { role: "user", content: SUMMARY } },
    { type: "user", uuid: asked, parent_tool_use_id: null, timestamp: "2026-11-03T10:01:00.000Z", message: { role: "user", content: sent.message.content } },
    { type: "assistant", uuid: "u1", parent_tool_use_id: null, timestamp: "2026-11-03T10:01:05.000Z", message: { id: "m1", content: [{ type: "text", text: "Because." }] } },
    { type: "user", uuid: "c1", parent_tool_use_id: null, timestamp: "2026-11-03T10:02:00.000Z", message: { role: "user", content: "<command-name>/context</command-name>\n            <command-message>context</command-message>\n            <command-args></command-args>" } },
  ], undefined, undefined, { bookmarks: marks, compactions: { b1: { trigger: "manual", preTokens: 36894, postTokens: 5097 } } });
  const resumed = await second.host.start({ cwd: process.cwd(), resume: "s-all" });
  const snap = watch(t, second.host, resumed.key).events.find((e) => e.event === "snapshot").data;
  assert.deepEqual(snap.items.map((i) => [i.kind, i.id, i.text, i.at]), [
    ["compaction", "b1", undefined, "2026-11-03T10:00:00.000Z"],
    ["user", asked, "Why?", "2026-11-03T10:01:00.000Z"],
    ["text", "m1:0", "Because.", "2026-11-03T10:01:05.000Z"],
    ["user", "c1", "/context", "2026-11-03T10:02:00.000Z"],
  ]);
  assert.deepEqual(pick(snap.items[0], "preTokens", "postTokens"), { preTokens: 36894, postTokens: 5097 });
  assert.deepEqual(snap.bookmarks.map((p) => p.id), [asked, "m1:0"]);
  assert.equal(resumed.title, "Why?");
});

test("the effort a session starts on goes to the CLI; a change applies to this session only, an unknown level is refused", async (t) => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd(), effort: "xhigh" });
  assert.equal(queries[0].options.effort, "xhigh");
  assert.equal(meta.effort, "xhigh");
  const tab = watch(t, host, meta.key);
  queries[0].applyFlagSettings = async (settings) => { queries[0].flags = settings; };
  await host.setEffort(meta.key, "max");
  assert.deepEqual(queries[0].flags, { effortLevel: "max" }); // the flag layer: their settings files stay untouched
  assert.equal(tab.meta().effort, "max");
  await assert.rejects(host.setEffort(meta.key, "turbo"), (e) => e.status === 400);
  await assert.rejects(host.start({ cwd: process.cwd(), effort: "turbo" }), (e) => e.status === 400);
});

test("a session carries the owner's settings and MCP servers, unless sessions.userConfig is off: then only the repository's", async () => {
  const { host, queries } = fakeSdk();
  await host.start({ cwd: process.cwd() });
  assert.deepEqual(queries[0].options.settingSources, ["user", "project", "local"]);
  assert.equal(queries[0].options.strictMcpConfig, undefined);
  const cfg = getConfig();
  cfg.sessions = { ...(cfg.sessions ?? {}), userConfig: false };
  try {
    await host.start({ cwd: process.cwd() });
    assert.deepEqual(queries[1].options.settingSources, ["project", "local"]);
    assert.equal(queries[1].options.strictMcpConfig, true, "no ~/.claude.json servers, no claude.ai connectors");
    assert.equal(queries[1].options.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY, "1", "no auto memory of the owner's projects");
    assert.equal(queries[0].options.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY, undefined);
    assert.equal(queries[0].options.env.CLAUDE_CODE_ARTIFACT, "1", "the CLI's Artifact tools, off for SDK hosts by default");
    assert.equal(queries[1].options.env.CLAUDE_CODE_ARTIFACT, "0", "no claude.ai artifacts in demo mode, whatever Kepler's own environment holds");
  } finally {
    delete cfg.sessions.userConfig;
  }
});

test("a walk through a change can be switched off: a session started then has no tool for it, hears nothing of it and says so to its chat", async () => {
  const { host, queries } = fakeSdk(), cfg = getConfig();
  const of = async (n) => { const meta = await host.start({ cwd: process.cwd() }), o = queries[n].options; return [meta.walks, /walkThrough/.test(o.systemPrompt.append), Object.keys(o.mcpServers["kepler-view"].instance._registeredTools).includes("walkThrough")]; };
  assert.deepEqual(await of(0), [true, true, true]);
  cfg.sessions = { ...(cfg.sessions ?? {}), walkThrough: false };
  try { assert.deepEqual(await of(1), [false, false, false]); } finally { delete cfg.sessions.walkThrough; }
});

test("the tab gets the account's models with the efforts each supports, and a switch goes to the CLI; the mode comes after the start", async (t) => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd(), model: "fable", permissionMode: "bypassPermissions" });
  const q = queries[0];
  // As an option, Bypass made the SDK warn on every session that canUseTool is shadowed.
  assert.equal(q.options.permissionMode, undefined);
  assert.equal(q.mode, "bypassPermissions");
  assert.equal(q.options.model, "fable");
  const tab = watch(t, host, meta.key);
  await tick();
  assert.deepEqual(tab.meta().models.map((m) => [m.value, m.efforts.length]), [["fable", 5], ["haiku", 0]]);
  await host.setModel(meta.key, "haiku");
  assert.equal(q.model, "haiku");
  assert.equal(tab.meta().modelChoice, "haiku");
  await assert.rejects(host.setModel(meta.key, "gpt-9"), (e) => e.status === 400);
});

test("a pasted screenshot goes as an image block before the text, the tab keeps only its thumbnail; an attached file goes by path", async (t) => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  const tab = watch(t, host, meta.key);
  const file = `${process.cwd()}/package.json`;
  const shot = { mediaType: "image/png", data: Buffer.from("png bytes").toString("base64"), thumb: "data:image/jpeg;base64,AAAA" };
  host.send(meta.key, "What is this?", { images: [shot], files: [file] });
  await tick();
  assert.deepEqual(queries[0].sent[0].message.content, [
    { type: "image", source: { type: "base64", media_type: "image/png", data: shot.data } },
    { type: "text", text: `What is this?\n\nAttached files:\n- ${file}` },
  ]);
  const item = tab.items().find((i) => i.kind === "user");
  assert.deepEqual([item.thumbs, item.files, item.data], [[shot.thumb], [file], undefined]); // no full image in the tab's stream

  host.send(meta.key, "", { files: [file] }); // a file alone, no words
  await tick();
  assert.equal(queries[0].sent[1].message.content, `Attached files:\n- ${file}`);

  assert.throws(() => host.send(meta.key, "x", { images: [{ ...shot, mediaType: "image/tiff" }] }), (e) => e.status === 400);
  assert.throws(() => host.send(meta.key, "x", { images: [{ ...shot, data: Buffer.alloc(6 * 1024 * 1024).toString("base64") }] }), /5 MB/);
  assert.throws(() => host.send(meta.key, "x", { files: ["C:/no/such/file.pdf"] }), (e) => e.status === 400);
});

test("a rename goes into Claude Code's transcript — one given before the first message once the transcript exists", async (t) => {
  const { host, queries, renames } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  const tab = watch(t, host, meta.key);
  await host.rename(meta.key, "  NAV-LINK   router fix ");
  assert.equal(tab.meta().title, "NAV-LINK router fix");
  assert.deepEqual(renames, []); // no session id yet: no transcript to write to
  queries[0].emit({ type: "system", subtype: "init", session_id: "s-9", model: "m", mcp_servers: [] });
  await tick();
  assert.deepEqual(renames, [["s-9", "NAV-LINK router fix", { dir: process.cwd() }]]);
  await host.rename(meta.key, "Router fix, take two");
  assert.deepEqual(renames.at(-1), ["s-9", "Router fix, take two", { dir: process.cwd() }]);
  host.send(meta.key, "go on");
  assert.equal(tab.meta().title, "Router fix, take two"); // a message does not rename it back
  await assert.rejects(host.rename(meta.key, "   "), (e) => e.status === 400);
});

test("the orbit's card of a session: what it asks while it waits, the tool it runs while it works, else what it said last", async () => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  const card = () => host.overview().find((o) => o.key === meta.key);
  host.send(meta.key, "Run the tests");
  await tick();
  queries[0].emit({ type: "assistant", uuid: "u1", parent_tool_use_id: null, message: { id: "m1", content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "npm test", description: "Run the suite" } }] } });
  await tick();
  assert.deepEqual([card().status, card().tail, card().ask], ["working", "Bash · Run the suite", null]);
  assert.equal(card().doing, "Runs the suite"); // told of it, for its light on the orbit
  assert.equal(card().models, undefined); // the card goes without the picker's lists
  const pending = queries[0].options.canUseTool("Write", { file_path: "C:/x/notes.md", content: "x" }, { requestId: "q1", toolUseID: "t2", title: "Claude wants to write notes.md", signal: new AbortController().signal });
  assert.deepEqual([card().status, card().tail, card().ask], ["waiting", "Claude wants to write notes.md", { id: "q1", tool: "Write", question: "Claude wants to write notes.md", says: "It wants to write notes.md.", detail: "C:/x/notes.md\n+ x", options: ["Allow", "Deny"] }]);
  // A second one meanwhile: the card stays with the first, the one an answer by voice goes to (assistant/tools/sessions.js).
  const second = queries[0].options.canUseTool("Bash", { command: "npm test" }, { requestId: "q1b", toolUseID: "t3", signal: new AbortController().signal });
  assert.deepEqual([card().ask.id, host.asksOf(meta.key)[0].id], ["q1", "q1"]);
  host.answer(meta.key, "q1", { allow: true });
  await pending;
  assert.deepEqual([card().ask.id, card().ask.detail], ["q1b", "npm test"]);
  host.answer(meta.key, "q1b", { allow: true });
  await second;
  // One question with a few answers: the card has them all, and the question whole, as its answer names it.
  const long = `Which one? ${"Think of the old ones, too. ".repeat(9)}`.trim(), ask = (questions, id) => queries[0].options.canUseTool("AskUserQuestion", { questions }, { requestId: id, toolUseID: id, signal: new AbortController().signal });
  const one = ask([{ question: long, options: [{ label: "Both" }, { label: "The new one" }] }], "q2");
  assert.deepEqual([card().ask.choices, card().ask.asked === long, card().ask.options, card().ask.says], [["Both", "The new one"], true, null, null]);
  host.answer(meta.key, "q2", { answers: { [long]: "Both" } });
  await one;
  const several = ask([{ question: "Which?", multiSelect: true, options: [{ label: "A" }] }], "q3");
  assert.equal(card().ask.choices, undefined, "more than one to pick, or more than one question: the chat asks");
  host.answer(meta.key, "q3", { answers: { "Which?": "A" } });
  await several;
  queries[0].emit(
    { type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] } },
    { type: "assistant", uuid: "u2", parent_tool_use_id: null, message: { id: "m2", content: [{ type: "text", text: "All 398 tests pass.\nNothing else changed." }] } },
    { type: "result", uuid: "r1", subtype: "success", is_error: false, duration_ms: 10, total_cost_usd: 0.1 },
  );
  await tick();
  assert.deepEqual([card().status, card().tail], ["idle", "All 398 tests pass. Nothing else changed."]);
  let changes = 0;
  const off = host.onChange(() => { changes++; });
  host.send(meta.key, "Thanks");
  off();
  host.send(meta.key, "Again");
  assert.ok(changes > 0);
  const seen = changes;
  host.send(meta.key, "Once more");
  assert.equal(changes, seen); // unsubscribed
});

test("a session starts only in a folder that exists, and one Claude session is driven here once", async () => {
  const { host } = fakeSdk();
  await assert.rejects(host.start({ cwd: "C:/no/such/folder/anywhere" }), (e) => e.status === 400);
  await host.start({ cwd: process.cwd(), resume: "s-1" });
  await assert.rejects(host.start({ cwd: process.cwd(), resume: "s-1" }), (e) => e.status === 409);
  assert.equal(host.hosts("s-1"), true);
});

test("a session with Chrome runs the CLI with --chrome, says so in its meta, and wakes with it again; an ACP agent drives none", async () => {
  let saved = [];
  const store = { load: () => saved, save: (list) => { saved = JSON.parse(JSON.stringify(list)); } };
  const first = fakeSdk([], store);
  const meta = await first.host.start({ cwd: process.cwd(), chrome: true });
  assert.deepEqual(first.queries[0].options.extraArgs, { "thinking-display": "summarized", chrome: null });
  assert.match(first.queries[0].options.systemPrompt.append, /submit only on their explicit go/); // their browser, their word
  assert.equal(meta.chrome, true);
  first.host.send(meta.key, "Go through the questionnaire");
  await tick();
  first.queries[0].emit({ type: "system", subtype: "init", session_id: "s-c", model: "claude-fable-5-1", permissionMode: "default", mcp_servers: [] });
  await tick();
  assert.equal(saved[0].chrome, true);

  const second = fakeSdk([], store, { sessionId: "s-c", lastModified: 0 });
  const woken = await second.host.wake("s-c");
  assert.deepEqual([second.queries[0].options.extraArgs, woken.chrome], [{ "thinking-display": "summarized", chrome: null }, true]);

  // Without it: no browser flag (the thinking display only), no browser rule, nothing kept.
  const plain = fakeSdk();
  const m = await plain.host.start({ cwd: process.cwd() });
  assert.deepEqual([plain.queries[0].options.extraArgs, m.chrome], [{ "thinking-display": "summarized" }, false]);
  assert.doesNotMatch(plain.queries[0].options.systemPrompt.append, /explicit go/);
  await assert.rejects(plain.host.start({ cwd: process.cwd(), provider: "copilot", chrome: true }), { status: 400 });
});

test("a Chrome step's and a page's picture are kept as files the step names, all of them; other tools' images are not taken", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-shots-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { host, queries } = fakeSdk([], undefined, undefined, { shots: createShots(dir) });
  const meta = await host.start({ cwd: process.cwd(), chrome: true });
  const tab = watch(t, host, meta.key);
  host.send(meta.key, "Look at the page");
  await tick();
  const png = (n) => ({ type: "image", source: { type: "base64", media_type: "image/png", data: `AAA${n}` } });
  for (let n = 1; n <= 7; n++) {
    const name = n % 2 ? "mcp__claude-in-chrome__computer" : "mcp__kepler-view__pageShot";
    queries[0].emit(
      { type: "assistant", uuid: `a${n}`, parent_tool_use_id: null, message: { id: `m${n}`, content: [{ type: "tool_use", id: `c${n}`, name, input: { action: "screenshot" } }] } },
      { type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: `c${n}`, content: [{ type: "text", text: "Took a screenshot" }, png(n)] }] } },
    );
  }
  queries[0].emit(
    { type: "assistant", uuid: "a8", parent_tool_use_id: null, message: { id: "m8", content: [{ type: "tool_use", id: "r8", name: "mcp__other__look", input: {} }] } },
    { type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "r8", content: [png(8)] }] } },
  );
  await tick();
  const tool = (id) => tab.items().find((i) => i.id === id);
  for (let n = 1; n <= 7; n++) {
    const { shot } = tool(`c${n}`);
    assert.deepEqual([path.basename(shot), path.relative(dir, shot).split(path.sep).length], [`c${n}.png`, 2]);
    assert.equal(fs.readFileSync(shot, "base64"), `AAA${n}`);
  }
  assert.equal(tool("c4").result, "Took a screenshot\n[image]");
  assert.equal(tool("r8").shot, undefined);
});

test("what a session gives to play is kept beside its pictures and named by the step: the file may change or go, one that is gone says so", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-shots-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const from = path.join(dir, "from"), voice = path.join(from, "Voice.WAV"), gone = path.join(from, "gone.mp4");
  fs.mkdirSync(from);
  fs.writeFileSync(voice, "first");
  const store = createShots(path.join(dir, "kept"));
  const history = [
    { type: "assistant", uuid: "a1", parent_tool_use_id: null, message: { id: "m1", content: [{ type: "tool_use", id: "p1", name: "mcp__kepler-view__showMedia", input: { files: [{ path: voice, label: "Clara" }, { path: gone }] } }] } },
    { type: "user", uuid: "u1", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "p1", content: [{ type: "text", text: "In the chat now" }] }] } },
    { type: "assistant", uuid: "a2", parent_tool_use_id: null, message: { id: "m2", content: [{ type: "tool_use", id: "p2", name: "mcp__kepler-view__showMedia", input: { files: [{ path: gone }] } }] } },
    { type: "user", uuid: "u2", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "p2", is_error: true, content: [{ type: "text", text: "no such file" }] }] } },
  ];
  const readBack = async () => {
    const { host } = fakeSdk(history, undefined, undefined, { shots: store });
    const meta = await host.start({ cwd: process.cwd(), resume: "s-media" });
    const items = () => watch(t, host, meta.key).events.find((e) => e.event === "snapshot").data.items;
    for (let n = 0; n < 50 && !items().find((i) => i.id === "p1").media; n++) await new Promise((r) => setTimeout(r, 10));
    return { host, item: (id) => items().find((i) => i.id === id) };
  };
  const { host, item } = await readBack();
  const { media } = item("p1");
  assert.deepEqual(media.map((m) => [m.name, m.kind, m.file && path.basename(m.file)]), [["Clara", "audio", "p1-1.wav"], ["gone.mp4", "video", null]]);
  assert.equal(item("p2").media, undefined, "refused: nothing to play");
  assert.deepEqual(host.mediaOf("s-media", "p1-1.wav"), { file: media[0].file, type: "audio/wav" });
  assert.equal(host.mediaOf("s-media", "p1-9.wav"), null);
  assert.equal(host.mediaOf("..", "../from/Voice.WAV"), null, "only what is kept");
  fs.writeFileSync(voice, "second");
  await readBack();
  assert.equal(fs.readFileSync(media[0].file, "utf8"), "first");
});

test("a walk through a change is kept as it was built: read back or forked it shows the same, each place spoken once; no longer kept, it says so", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-shots-")), store = createShots(dir);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const step = (path, say) => ({ path, say, side: "b", from: 1, to: 1, before: "one", after: "one\ntwo", atA: 0, atB: 0, adds: 1, dels: 0 });
  const of = await store.keepWalk({ title: "Two", repo: "code", steps: [step("a.js", "The second one was missing.")], open: "Nothing else tried.", rest: [] });
  const call = (n, title, answer, is_error) => [
    { type: "assistant", uuid: `a${n}`, parent_tool_use_id: null, message: { id: `m${n}`, content: [{ type: "tool_use", id: `w${n}`, name: "mcp__kepler-view__walkThrough", input: { title, steps: [], open: "" } }] } },
    { type: "user", uuid: `u${n}`, parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: `w${n}`, is_error, content: [{ type: "text", text: answer }] }] } }];
  const history = [...call(1, "Two", `In the chat now.\n[walk ${of}]`), ...call(2, "Gone", "In the chat now.\n[walk 0123456789ab]"), ...call(3, "Refused", "Place 1: did not change", true)];
  const readBack = async (resume) => {
    const { host } = fakeSdk(history, undefined, undefined, { shots: store }), meta = await host.start({ cwd: process.cwd(), resume });
    const items = () => watch(t, host, meta.key).events.find((e) => e.event === "snapshot").data.items;
    for (let n = 0; n < 200 && !["w1", "w2"].every((id) => items().find((i) => i.id === id).walk); n++) await new Promise((r) => setTimeout(r, 10));
    return { host, key: meta.key, walk: (id) => items().find((i) => i.id === id).walk };
  };
  const { host, key, walk } = await readBack("s-walk");
  assert.deepEqual(walk("w1"), { of, title: "Two", places: 1, seconds: 4, files: 1 });
  assert.deepEqual([walk("w2"), walk("w3")], [{ title: "Gone", gone: true }, undefined], "one refused is no walk");
  const said = [], speak = async (text) => { said.push(text); await new Promise((r) => setTimeout(r, 5)); return Buffer.from(`sound of ${text}`); };
  const [first, twice, end] = await Promise.all([host.walkVoice(key, "w1", 0, speak), host.walkVoice(key, "w1", 0, speak), host.walkVoice(key, "w1", 1, speak)]);
  assert.deepEqual([first, Buffer.from(first.audio, "base64").toString(), Buffer.from(end.audio, "base64").toString()], [twice, "sound of The second one was missing.", "sound of Nothing else tried."]);
  assert.deepEqual(said.sort(), ["Nothing else tried.", "The second one was missing."]);
  await assert.rejects(host.walkVoice(key, "w1", 2, speak), { status: 404 });
  for (const id of ["w2", "w3", "none"]) await assert.rejects(host.walkOf(key, id), { status: 404 });
  const fork = await readBack("s-its-fork");
  assert.equal((await fork.host.walkOf(fork.key, "w1")).steps[0].after, "one\ntwo");
  await fork.host.walkVoice(fork.key, "w1", 0, () => { throw new Error("spoken again"); });
});

test("a session's screenshots go two weeks after its last one", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-shots-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const png = { media_type: "image/png", data: "AAAA" };
  const [old, recent] = ["old", "recent"].map((id) => createShots(dir).keep(id, "c1", png));
  const day = 86_400_000, at = (days) => new Date(Date.now() - days * day);
  fs.utimesSync(path.dirname(old), at(15), at(15));
  fs.utimesSync(path.dirname(recent), at(13), at(13));
  createShots(dir);
  assert.deepEqual([fs.existsSync(old), fs.existsSync(recent)], [false, true]);
});

test("every Claude session has kepler-view's pageShot, allowed without a question, and is told how to show pictures", async () => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  const o = queries[0].options;
  assert.ok(o.mcpServers["kepler-view"], "its own in-process server");
  assert.deepEqual(await o.canUseTool("mcp__kepler-view__pageShot", { url: "http://localhost:3000/" }, { requestId: "q1", toolUseID: "t1", signal: new AbortController().signal }),
    { behavior: "allow", updatedInput: { url: "http://localhost:3000/" } });
  assert.match(o.systemPrompt.append, /pageShot: one picture of the page before the change and one after/);
  assert.match(o.systemPrompt.append, /```mermaid block/);
  host.close(meta.key);
});

test("a session Kepler ran is kept over a restart: dormant in the next host, woken on its transcript as it ran; End or the orbit's × forgets it", async () => {
  let saved = [];
  const store = { load: () => saved, save: (list) => { saved = JSON.parse(JSON.stringify(list)); } };
  const first = fakeSdk([], store);
  const meta = await first.host.start({ cwd: process.cwd(), model: "fable", effort: "high", permissionMode: "acceptEdits" });
  first.host.send(meta.key, "Build the orbit");
  await tick();
  first.queries[0].emit({ type: "system", subtype: "init", session_id: "s-9", model: "claude-fable-5-1", permissionMode: "acceptEdits", mcp_servers: [] });
  await tick();
  assert.deepEqual(saved.map(({ startedAt, lastAt, ...k }) => k), [
    { sessionId: "s-9", provider: "claude", cwd: process.cwd(), repo: null, title: "Build the orbit", model: "fable", effort: "high", permissionMode: "acceptEdits" },
  ]);
  assert.deepEqual(first.host.dormant(), []); // it runs

  // Kepler restarts: the next host knows it, and no process runs it.
  const second = fakeSdk([], store, { sessionId: "s-9", customTitle: "Orbit work", lastModified: 0 });
  assert.deepEqual(second.host.dormant().map((k) => k.sessionId), ["s-9"]);
  const woken = await second.host.wake("s-9");
  const q = second.queries[0];
  assert.deepEqual([q.options.resume, q.options.model, q.options.effort, q.mode], ["s-9", "fable", "high", "acceptEdits"]);
  assert.equal(woken.title, "Orbit work"); // a Claude session's name is the one Claude Code keeps
  assert.deepEqual(second.host.dormant(), []);
  await assert.rejects(second.host.wake("s-0"), { status: 404 });
  assert.throws(() => second.host.forget("s-9"), { status: 404 }); // it runs: End it instead

  // Handed to the phone: its process ends, it stays kept — dormant, to be woken on its return.
  second.host.close(woken.key, { keep: true });
  await tick();
  assert.deepEqual(second.host.dormant().map((k) => k.sessionId), ["s-9"]);
  const back = await second.host.wake("s-9");

  second.host.close(back.key);
  await tick();
  assert.deepEqual(saved, []);
  // The orbit's × on a dormant one: let go, its transcript stays.
  saved = [{ sessionId: "s-7", provider: "claude", cwd: process.cwd(), lastAt: new Date().toISOString() }];
  const third = fakeSdk([], store);
  third.host.forget("s-7");
  assert.deepEqual([saved, third.host.dormant()], [[], []]);
  // One resting longer than 30 days is let go.
  saved = [{ sessionId: "s-old", provider: "claude", cwd: process.cwd(), lastAt: new Date(Date.now() - 31 * 86_400_000).toISOString() }];
  assert.deepEqual(fakeSdk([], store).host.dormant(), []);
});

test("a session picked up runs in its own folder with its Claude Code name and history, not in the folder a card names", async (t) => {
  // The deck's folder comes from the hooks: where the session had cd'd to. Its transcript is kept under its own.
  const own = path.join(process.cwd(), "api");
  const { host, queries, lookups } = fakeSdk([], undefined, { sessionId: "s-5", customTitle: "billing main", cwd: own, lastModified: 0 });
  const meta = await host.start({ cwd: process.cwd(), resume: "s-5" });
  assert.deepEqual([meta.title, meta.cwd, queries[0].options.cwd], ["billing main", own, own]);
  assert.deepEqual(lookups, [["info", "s-5", undefined], ["messages", "s-5", own]]); // looked up in every project, read in its own
  assert.equal(watch(t, host, meta.key).meta().title, "billing main");
});

test("a session's repo is the one its transcript works in: edits count most, then reads and the paths its commands name; scratchpads and ~/.claude are no one's", windowsPaths, () => {
  const here = process.cwd(), repo = path.basename(here), line = (o) => `${JSON.stringify(o)}\n`;
  const use = (name, input) => line({ type: "assistant", message: { content: [{ type: "tool_use", id: "x", name, input }] } });
  const text = use("Edit", { file_path: path.join(here, "server.js"), old_string: "a", new_string: "b" })
    + use("Read", { file_path: path.join(here, "api", "sessions.js") })
    + use("Bash", { command: `cd ${here.replace(/\\/g, "/")} && git status` })
    + use("Write", { file_path: path.join(os.tmpdir(), "scratchpad", "x.md"), content: "" })
    + use("Edit", { file_path: path.join(os.homedir(), ".claude", "memory", "x.md"), old_string: "a", new_string: "b" });
  assert.deepEqual(countRepos(text, {}), { [repo]: 5 });
});

test("a tab that attaches while a reply streams gets the text so far in its snapshot, the next pieces as deltas", async (t) => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  host.send(meta.key, "Hi there");
  await tick();
  const q = queries[0];
  const ev = (event) => ({ type: "stream_event", parent_tool_use_id: null, event });
  q.emit(
    { type: "system", subtype: "init", session_id: "s-live", model: "claude-opus-5-5", permissionMode: "auto", mcp_servers: [] },
    ev({ type: "message_start", message: { id: "m1" } }),
    ev({ type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } }),
    ev({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Hm" } }),
    ev({ type: "content_block_stop", index: 0 }),
    ev({ type: "content_block_start", index: 1, content_block: { type: "text", text: "" } }),
    ev({ type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Hel" } }),
  );
  await tick();
  const tab = watch(t, host, meta.key); // the tab shown again mid-stream (the extension drops a hidden tab's stream)
  const snap = tab.events.find((e) => e.event === "snapshot").data.items;
  assert.deepEqual(snap.filter((i) => i.kind !== "user").map((i) => [i.kind, i.text, !!i.streaming]), [["thinking", "Hm", false], ["text", "Hel", true]]);
  q.emit(ev({ type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "lo" } }));
  await tick();
  assert.deepEqual(tab.events.filter((e) => e.event === "delta").map((e) => e.data.text), ["lo"]); // appended to "Hel": "Hello", nothing twice
  q.emit(ev({ type: "content_block_stop", index: 1 }));
  await tick();
  const late = watch(t, host, meta.key); // after the block: the item itself, whole
  assert.deepEqual(late.events.find((e) => e.event === "snapshot").data.items.filter((i) => i.kind === "text").map((i) => [i.text, !!i.streaming]), [["Hello", false]]);
});

test("a tab that has the items up to a rev gets only what came or changed after, from its first item on; a cursor the session cannot answer gets the whole", async (t) => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  host.send(meta.key, "List the files");
  await tick();
  const q = queries[0];
  q.emit(
    { type: "system", subtype: "init", session_id: "s-delta", model: "claude-opus-5-5", permissionMode: "auto", mcp_servers: [] },
    { type: "assistant", uuid: "u1", parent_tool_use_id: null, message: { id: "m1", content: [{ type: "text", text: "Looking." }] } },
    { type: "assistant", uuid: "u2", parent_tool_use_id: null, message: { id: "m2", content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }] } },
  );
  await tick();
  // What the page kept: everything so far, at the session's rev now.
  const first = watch(t, host, meta.key).events.find((e) => e.event === "snapshot").data;
  assert.equal(first.since, undefined, "the whole");
  assert.ok(first.items.every((i) => Number.isInteger(i.rev) && i.rev <= first.rev));
  const [user, said, tool] = first.items;
  // Then: the tool finishes (an item changed), a new reply streams in.
  const ev = (event) => ({ type: "stream_event", parent_tool_use_id: null, event });
  q.emit(
    { type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: "a.js" }] }] } },
    ev({ type: "message_start", message: { id: "m3" } }),
    ev({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
    ev({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Two fi" } }),
  );
  await tick();
  const back = (cursor) => { const c = client(); t.after(host.attach(meta.key, c, cursor)); return c.events.find((e) => e.event === "snapshot").data; };
  const delta = back({ since: first.rev, from: user.id });
  assert.equal(delta.since, first.rev);
  assert.deepEqual(delta.items.map((i) => [i.id, i.kind, i.text ?? i.result ?? null]), [[tool.id, "tool", "a.js"], [delta.items[1].id, "text", "Two fi"]], "the tool that finished, the reply so far");
  assert.ok(delta.rev > first.rev);
  // The page kept only the last two items (its cache): nothing before its first one comes, even if it changed.
  assert.deepEqual(back({ since: first.rev, from: tool.id }).items.map((i) => i.kind), ["tool", "text"]);
  // Up to date: nothing but the text still streaming (its text so far).
  assert.deepEqual(back({ since: delta.rev, from: null }).items.map((i) => [i.kind, i.text]), [["text", "Two fi"]]);
  // Items it holds cut (the phone's cache keeps long ones short): whole again though unchanged, in their place; one the
  // session has not, nothing.
  assert.deepEqual(back({ since: delta.rev, from: null, whole: [said.id, "not-in-it"] }).items.map((i) => [i.kind, i.text]), [["text", "Looking."], ["text", "Two fi"]]);
  // A cursor it cannot answer: an item it has not (another key's), a rev beyond its own, none at all — the whole.
  for (const cursor of [{ since: first.rev, from: "an-item-of-another-key" }, { since: delta.rev + 50, from: null }, {}]) {
    const whole = back(cursor);
    assert.equal(whole.since, undefined);
    assert.deepEqual(whole.items.map((i) => i.id), [user.id, said.id, tool.id, delta.items[1].id]);
  }
});

test("every meta change carries the session's rev: a client whose items end before it knows it lacks some", async (t) => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  const tab = watch(t, host, meta.key);
  host.send(meta.key, "Say hi");
  await tick();
  queries[0].emit(
    { type: "system", subtype: "init", session_id: "s-rev", model: "claude-opus-5-5", permissionMode: "auto", mcp_servers: [] },
    { type: "assistant", uuid: "u1", parent_tool_use_id: null, message: { id: "m1", content: [{ type: "text", text: "Hi." }] } },
    { type: "result", uuid: "r1", subtype: "success", is_error: false, duration_ms: 900, total_cost_usd: 0.01 },
  );
  await tick();
  // Each meta's rev is the rev of the last item written before it: one that went before it and got lost shows.
  let last = 0;
  for (const e of tab.events) {
    if (e.event === "snapshot") last = e.data.rev;
    if (e.event === "item") last = e.data.rev;
    if (e.event === "meta") assert.equal(e.data.rev, last, `the meta after rev ${last}`);
  }
  assert.equal(tab.meta().status, "idle");
  assert.ok(last > 1, "items came");
});

// The VS Code windows (assistant/ide.js) as a session sees them: the diffs it shows and closes; none connected: false
// (connected changes when a window comes).
function fakeIde(connected = true) {
  return { connected, shown: [], closed: [], showDiff(d) { this.shown.push(d); return this.connected; }, closeDiff(id) { this.closed.push(id); } };
}
const scratch = (t) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-sessdiff-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };

test("an edit asked for opens in VS Code's diff editor and closes there once allowed, denied or dropped; other tools open none", async (t) => {
  const ide = fakeIde(), dir = scratch(t), f = path.join(dir, "a.js");
  fs.writeFileSync(f, "let n = 1;\n");
  const { host, queries } = fakeSdk([], undefined, undefined, { ide });
  const meta = await host.start({ cwd: dir });
  const ask = queries[0].options.canUseTool;
  const first = ask("Edit", { file_path: f, old_string: "let n = 1;", new_string: "let n = 2;" }, { requestId: "q1", toolUseID: "t1", signal: new AbortController().signal });
  assert.deepEqual(ide.shown[0], { id: "q1", file: f, title: "a.js ↔ Claude's change", left: null, right: "let n = 2;\n", ask: { key: meta.key, id: "q1" } });
  host.answer(meta.key, "q1", { allow: true }); // the diff's Accept is this answer too (extension.js answerEditDiff)
  assert.equal((await first).behavior, "allow");
  assert.deepEqual(ide.closed, ["q1"]);

  const second = ask("Write", { file_path: path.join(dir, "new.md"), content: "# New\n" }, { requestId: "q2", toolUseID: "t2", signal: new AbortController().signal });
  assert.deepEqual([ide.shown[1].left, ide.shown[1].right], ["", "# New\n"]);
  host.answer(meta.key, "q2", { allow: false });
  assert.equal((await second).behavior, "deny");
  const ctrl = new AbortController();
  const third = ask("MultiEdit", { file_path: f, edits: [{ old_string: "let", new_string: "const" }] }, { requestId: "q3", toolUseID: "t3", signal: ctrl.signal });
  ctrl.abort();
  await third;
  assert.deepEqual(ide.closed, ["q1", "q2", "q3"]);

  ask("Bash", { command: "ls" }, { requestId: "q4", toolUseID: "t4", signal: new AbortController().signal });
  assert.equal(ide.shown.length, 3);
});

test("no VS Code window: the question waits in the chat alone; a file the diff cannot read costs the diff, never the question", async (t) => {
  const ide = fakeIde(false), dir = scratch(t);
  const { host, queries } = fakeSdk([], undefined, undefined, { ide });
  const meta = await host.start({ cwd: dir });
  const tab = watch(t, host, meta.key);
  const ask = queries[0].options.canUseTool;
  ask("Edit", { file_path: path.join(dir, "a.js"), old_string: "", new_string: "x" }, { requestId: "q1", toolUseID: "t1", signal: new AbortController().signal });
  host.answer(meta.key, "q1", { allow: true });
  assert.deepEqual(ide.closed, [], "nothing shown, nothing to close");
  // A folder where a file should be: reading it fails.
  ask("Edit", { file_path: dir, old_string: "a", new_string: "b" }, { requestId: "q2", toolUseID: "t2", signal: new AbortController().signal });
  assert.equal(tab.items().find((i) => i.id === "q2").state, "open");
  assert.match(tab.items().find((i) => i.kind === "note").text, /did not open/);
});

test("a question's diff opened later from the chat (Open diff) closes once it is answered or dropped, as one opened when it was asked", async (t) => {
  const ide = fakeIde(false), dir = scratch(t), f = path.join(dir, "a.js");
  fs.writeFileSync(f, "let n = 1;\n");
  const { host, queries } = fakeSdk([], undefined, undefined, { ide });
  const meta = await host.start({ cwd: dir });
  const ask = queries[0].options.canUseTool;
  const first = ask("Edit", { file_path: f, old_string: "let n = 1;", new_string: "let n = 2;" }, { requestId: "q1", toolUseID: "t1", signal: new AbortController().signal });
  ide.connected = true; // a window comes after the question was asked
  host.showDiff(meta.key, "q1");
  host.answer(meta.key, "q1", { allow: true });
  await first;
  assert.deepEqual(ide.closed, ["q1"]); // Accept and Reject on that diff would answer nothing any more

  ide.connected = false;
  const ctrl = new AbortController();
  const second = ask("Write", { file_path: path.join(dir, "b.md"), content: "# B\n" }, { requestId: "q2", toolUseID: "t2", signal: ctrl.signal });
  ide.connected = true;
  host.showDiff(meta.key, "q2");
  ctrl.abort();
  await second;
  assert.deepEqual(ide.closed, ["q1", "q2"]);
});

test("Open diff on a change made: taken back against the file now; a Write's before as the CLI reported it; no window says so", async (t) => {
  const ide = fakeIde(), dir = scratch(t), f = path.join(dir, "a.js"), w = path.join(dir, "w.txt");
  fs.writeFileSync(f, "let n = 2;\n");
  fs.writeFileSync(w, "v2\n");
  const { host, queries } = fakeSdk([], undefined, undefined, { ide });
  const meta = await host.start({ cwd: dir });
  host.send(meta.key, "Change it");
  await tick();
  queries[0].emit(
    { type: "assistant", uuid: "u1", parent_tool_use_id: null, message: { id: "m1", content: [{ type: "tool_use", id: "t1", name: "Edit", input: { file_path: f, old_string: "let n = 1;", new_string: "let n = 2;" } }, { type: "tool_use", id: "t2", name: "Write", input: { file_path: w, content: "v2\n" } }] } },
    { type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "updated" }] } },
    { type: "user", parent_tool_use_id: null, tool_use_result: { type: "update", filePath: w, content: "v2\n", originalFile: "v1\n", structuredPatch: [] }, message: { content: [{ type: "tool_result", tool_use_id: "t2", content: "updated" }] } },
  );
  await tick();
  host.showDiff(meta.key, "t1");
  assert.deepEqual([ide.shown[0].left, ide.shown[0].right, ide.shown[0].ask], ["let n = 1;\n", null, null]);
  assert.match(ide.shown[0].id, /^t1@/); // its own id each time: the file read anew
  host.showDiff(meta.key, "t2");
  assert.deepEqual([ide.shown[1].left, ide.shown[1].right], ["v1\n", "v2\n"]);
  assert.throws(() => host.showDiff(meta.key, "nope"), (e) => e.status === 404);
  // No window: the chat hears why (the bridge posts it as an error).
  const none = fakeSdk([], undefined, undefined, { ide: fakeIde(false) });
  const m2 = await none.host.start({ cwd: dir });
  const pending = none.queries[0].options.canUseTool("Edit", { file_path: f, old_string: "2", new_string: "3" }, { requestId: "q9", toolUseID: "t9", signal: new AbortController().signal });
  assert.throws(() => none.host.showDiff(m2.key, "q9"), (e) => e.status === 409 && /No VS Code window/.test(e.message));
  none.host.answer(m2.key, "q9", { allow: false });
  await pending;
});

test("a session's slash commands are asked once after its start and kept for every ask, the CLI's plumbing left out; a change mid-session replaces them and the tabs hear it", async (t) => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  const tab = watch(t, host, meta.key);
  const first = await host.commands(meta.key);
  assert.deepEqual(first.map((c) => c.name), ["compact", "usage", "focus"]);
  assert.deepEqual(first[1], { name: "usage", description: "Show session cost, plan usage, and what's contributing to your limits", argumentHint: "", aliases: ["cost", "stats"] });
  assert.equal(first[2].argumentHint, "<repo>");
  assert.deepEqual(await host.commands(meta.key), first);
  assert.equal(queries[0].commandAsks, 1); // asked at the start, not per tab
  queries[0].emit({ type: "system", subtype: "commands_changed", commands: [{ name: "deploy", description: "Ship it", argumentHint: "[stage]" }] });
  await tick();
  assert.deepEqual((await host.commands(meta.key)).map((c) => c.name), ["deploy"]);
  assert.deepEqual(tab.events.find((e) => e.event === "commands").data, { key: meta.key, commands: [{ name: "deploy", description: "Ship it", argumentHint: "[stage]", aliases: [] }] });
  await assert.rejects(host.commands("no-such-key"), (e) => e.status === 404);
});

test("a session's slash commands asked while it still starts (its mode being set) wait for the CLI's answer, never null", async () => {
  const { host } = fakeSdk();
  const starting = host.start({ cwd: process.cwd(), permissionMode: "acceptEdits" });
  const [{ key }] = host.list(); // listed already (the orbit shows it): a pane may dock it and ask
  assert.deepEqual((await host.commands(key)).map((c) => c.name), ["compact", "usage", "focus"]);
  await starting;
});

test("/compact goes to the CLI as typed: its divider while it compacts, what it saved once done, why when it failed; a local command's output shows as text", async (t) => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  const tab = watch(t, host, meta.key);
  host.send(meta.key, "/compact keep the API decisions");
  await tick();
  const q = queries[0];
  assert.equal(q.sent[0].message.content, "/compact keep the API decisions"); // the CLI expands it
  // As CLI 2.1.317 said it: compacting, done, a new init, the boundary, the summary, the replay, the result.
  q.emit(
    { type: "system", subtype: "status", status: "compacting", uuid: "st1" },
    { type: "system", subtype: "status", status: null, compact_result: "success", uuid: "st2" },
  );
  await tick();
  const dividers = () => tab.items().filter((i) => i.kind === "compaction").map((i) => pick(i, "id", "state", "trigger", "preTokens", "postTokens", "error"));
  assert.deepEqual(dividers().map((c) => [c.id, c.state]), [["compact:st1", "running"]]);
  q.emit(
    { type: "system", subtype: "init", session_id: "s-1", model: "claude-opus-5-5", permissionMode: "auto", mcp_servers: [] },
    { type: "system", subtype: "compact_boundary", uuid: "cb1", compact_metadata: { trigger: "manual", pre_tokens: 38182, post_tokens: 4675, duration_ms: 4954 } },
    { type: "user", isSynthetic: true, parent_tool_use_id: null, message: { role: "user", content: "This session is being continued from a previous conversation that ran out of context. …" } },
    { type: "user", isReplay: true, parent_tool_use_id: null, message: { role: "user", content: "<local-command-stdout>Compacted </local-command-stdout>" } },
    { type: "result", uuid: "r1", subtype: "success", is_error: false, duration_ms: 5100, total_cost_usd: 0.1 },
  );
  await tick();
  // The same divider, now done.
  assert.deepEqual(dividers(), [{ id: "compact:st1", state: "done", trigger: "manual", preTokens: 38182, postTokens: 4675, error: undefined }]);
  assert.deepEqual(tab.items().map((i) => i.kind), ["user", "compaction", "result"]); // the summary and the replay are no items
  assert.equal(tab.meta().status, "idle");

  host.send(meta.key, "/compact");
  await tick();
  q.emit(
    { type: "system", subtype: "status", status: "compacting", uuid: "st3" },
    { type: "system", subtype: "status", status: null, compact_result: "failed", compact_error: "Not enough messages to compact.", uuid: "st4" },
    { type: "system", subtype: "compact_boundary", uuid: "cb2", compact_metadata: { trigger: "auto", pre_tokens: 912000 } },
    { type: "system", subtype: "local_command_output", uuid: "lo1", content: "Session cost: $0.42" },
  );
  await tick();
  assert.deepEqual(dividers().slice(1), [
    { id: "compact:st3", state: "failed", trigger: undefined, preTokens: undefined, postTokens: undefined, error: "Not enough messages to compact." },
    { id: "cb2", state: "done", trigger: "auto", preTokens: 912000, postTokens: null, error: undefined },
  ]);
  assert.equal(tab.items().find((i) => i.id === "lo1").text, "Session cost: $0.42");
  assert.equal(tab.items().find((i) => i.id === "lo1").kind, "text");
});

test("a resumed session shows the commands the owner typed, and a compaction's summary on its divider, not as his prompt", async (t) => {
  const history = [
    { type: "system", uuid: "b0", parent_tool_use_id: null, timestamp: "2026-11-03T08:00:00.000Z" },
    { type: "user", uuid: "h0", isCompactSummary: true, message: { role: "user", content: "This session is being continued from a previous conversation that ran out of context. The summary below covers …" } },
    { type: "user", uuid: "h1", message: { role: "user", content: "<command-name>/compact</command-name>\n            <command-message>compact</command-message>\n            <command-args>keep the API decisions</command-args>" } },
    { type: "user", uuid: "h2", message: { role: "user", content: "<local-command-stdout>Compacted </local-command-stdout>" } },
    { type: "user", uuid: "h3", message: { role: "user", content: "<command-name>/context</command-name>\n            <command-message>context</command-message>\n            <command-args></command-args>" } },
  ];
  const { host } = fakeSdk(history);
  const meta = await host.start({ cwd: process.cwd(), resume: "s-old" });
  const tab = watch(t, host, meta.key);
  assert.deepEqual(tab.events[0].data.items.map((i) => [i.kind, i.id, i.text]), [["compaction", "b0", undefined], ["user", "h1", "/compact keep the API decisions"], ["user", "h3", "/context"]]);
  assert.equal(meta.title, "/compact keep the API decisions");
});

test("a local command's output is the same text item live and read back: keyed by its transcript line, so a pin on it holds", async (t) => {
  const marks = createBookmarks({ file: null });
  const first = fakeSdk([], undefined, undefined, { bookmarks: marks });
  const meta = await first.host.start({ cwd: process.cwd() });
  const tab = watch(t, first.host, meta.key);
  first.host.send(meta.key, "/context");
  await tick();
  // As CLI 2.1.317 hands it (measured 2026-11-03): an assistant message of its own, a new message id each time, the
  // uuid its transcript line's.
  first.queries[0].emit(
    { type: "system", subtype: "init", session_id: "s-lc", model: "m", mcp_servers: [] },
    { type: "assistant", uuid: "lc1", timestamp: "2026-11-03T11:00:01.000Z", local_command_source: "<local-command-stdout>## Context Usage</local-command-stdout>", parent_tool_use_id: null, message: { id: "080a16e3-2389-4c39-95ee-3d1937d38db5", content: [{ type: "text", text: "## Context Usage\n\n**Tokens:** 28.9k / 1m (3%)" }] } },
    { type: "result", uuid: "r1", subtype: "success", is_error: false, duration_ms: 30, total_cost_usd: 0 },
  );
  await tick();
  assert.deepEqual(pick(tab.items().find((i) => i.kind === "text"), "id", "text", "at"), { id: "lc1", text: "## Context Usage\n\n**Tokens:** 28.9k / 1m (3%)", at: "2026-11-03T11:00:01.000Z" });
  first.host.pin(meta.key, "lc1", true);

  // Read back: the SDK hands the output's line over bare (mid-conversation) or not at all (the session's last line);
  // the transcript has it, found by the command it answers.
  const command = (uuid, name) => ({ type: "user", uuid, parent_tool_use_id: null, timestamp: "2026-11-03T11:00:00.000Z", message: { role: "user", content: `<command-name>/${name}</command-name>\n            <command-message>${name}</command-message>\n            <command-args></command-args>` } });
  const second = fakeSdk([
    command("c1", "context"),
    { type: "system", uuid: "lc1", parent_tool_use_id: null, timestamp: "2026-11-03T11:00:01.000Z" },
    { type: "user", uuid: "h1", parent_tool_use_id: null, message: { role: "user", content: "Thanks" } },
    command("c2", "model"),
  ], undefined, undefined, { bookmarks: marks, outputs: {
    c1: { id: "lc1", text: "## Context Usage\n\n**Tokens:** 28.9k / 1m (3%)", at: "2026-11-03T11:00:01.000Z" },
    c2: { id: "lc2", text: "Current model: Fable 5", at: "2026-11-03T11:05:00.000Z" },
  } });
  const resumed = await second.host.start({ cwd: process.cwd(), resume: "s-lc" });
  const snap = watch(t, second.host, resumed.key).events.find((e) => e.event === "snapshot").data;
  assert.deepEqual(snap.items.map((i) => [i.kind, i.id, i.text]), [
    ["user", "c1", "/context"], ["text", "lc1", "## Context Usage\n\n**Tokens:** 28.9k / 1m (3%)"], ["user", "h1", "Thanks"], ["user", "c2", "/model"], ["text", "lc2", "Current model: Fable 5"],
  ]);
  assert.equal(snap.items[1].at, "2026-11-03T11:00:01.000Z");
  assert.deepEqual(snap.bookmarks.map((p) => p.id), ["lc1"]);
  assert.deepEqual(second.lookups.filter(([what]) => what === "outputs"), [["outputs", "s-lc", ["c1", "c2"]]]); // the commands only, at once
});

test("a local command's output is found in its transcript from the end by the command it answers, across the pieces it is read in", async (t) => {
  const file = path.join(os.tmpdir(), `kepler-outputs-${process.pid}.jsonl`);
  t.after(() => fs.rmSync(file, { force: true }));
  const line = (o) => `${JSON.stringify(o)}\n`;
  const command = (uuid, parentUuid, name) => line({ parentUuid, type: "user", uuid, message: { role: "user", content: `<command-name>/${name}</command-name>\n            <command-message>${name}</command-message>\n            <command-args></command-args>` } });
  // As Claude Code writes them: /model and /context answer with a system line, /clear with an empty one,
  // /compact with a user line; the owner's own words between.
  fs.writeFileSync(file, [
    line({ parentUuid: null, type: "user", uuid: "u0", message: { role: "user", content: "x".repeat(300) } }),
    command("c1", "u0", "model"),
    line({ parentUuid: "c1", type: "system", subtype: "local_command", content: "<local-command-stdout>Current model: Fable 5</local-command-stdout>", level: "info", timestamp: "2026-11-03T10:00:00.000Z", uuid: "o1" }),
    line({ parentUuid: "o1", type: "user", uuid: "u1", message: { role: "user", content: "y".repeat(500) } }),
    command("c2", "u1", "compact"),
    line({ parentUuid: "c2", type: "user", uuid: "o2", message: { role: "user", content: "<local-command-stdout>Compacted </local-command-stdout>" } }),
    command("c3", "o2", "clear"),
    line({ parentUuid: "c3", type: "system", subtype: "local_command", content: "<local-command-stdout></local-command-stdout>", level: "info", timestamp: "2026-11-03T10:01:00.000Z", uuid: "o3" }),
    command("c4", "o3", "context"),
    line({ parentUuid: "c4", type: "system", subtype: "local_command", content: "<local-command-stdout>## Context Usage\n\n" + "z".repeat(200) + "</local-command-stdout>", level: "info", timestamp: "2026-11-03T10:02:00.000Z", uuid: "o4" }),
  ].join(""));
  const want = new Map([
    ["c1", { id: "o1", text: "Current model: Fable 5", at: "2026-11-03T10:00:00.000Z" }],
    ["c4", { id: "o4", text: `## Context Usage\n\n${"z".repeat(200)}`, at: "2026-11-03T10:02:00.000Z" }],
  ]);
  // 64-byte pieces: every line spans several.
  assert.deepEqual(await commandOutputsIn(file, ["c1", "c2", "c3", "c4"], 64), want);
  assert.deepEqual(await commandOutputsIn(file, ["c1", "c2", "c3", "c4"]), want);
  assert.deepEqual(await commandOutputsIn(file, ["c2"], 64), new Map());
});

test("a skill or custom command read back shows as typed too: the transcript writes its message first, its name after", async (t) => {
  const { host } = fakeSdk([
    // As Claude Code wrote /focus (a skill) in the owner's transcripts.
    { type: "user", uuid: "h1", message: { role: "user", content: "<command-message>focus</command-message>\n<command-name>/focus</command-name>\n<command-args>web-app</command-args>" } },
    { type: "user", uuid: "h2", message: { role: "user", content: "<command-message>focus</command-message>\n<command-name>/focus</command-name>\n<command-args></command-args>" } },
  ]);
  const meta = await host.start({ cwd: process.cwd(), resume: "s-old" });
  const tab = watch(t, host, meta.key);
  assert.deepEqual(tab.events[0].data.items.map((i) => [i.kind, i.id, i.text]), [["user", "h1", "/focus web-app"], ["user", "h2", "/focus"]]);
});

test("what the editor shows goes as the panel sends it — its own block before the screenshots and the text; the chat keeps its file and lines, not its text", async (t) => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  const tab = watch(t, host, meta.key);
  const file = path.resolve("assistant", "sessionHost.js");
  host.send(meta.key, "Why the inbox?", { ide: { path: file, selection: { startLine: 23, endLine: 25, text: "function inbox() {\n  const queue = [];" } } });
  await tick();
  const q = queries[0];
  assert.deepEqual(q.sent[0].message.content, [
    { type: "text", text: `<ide_selection>The user selected the lines 23 to 25 from ${file}:\nfunction inbox() {\n  const queue = [];\n\nThis may or may not be related to the current task.</ide_selection>` },
    { type: "text", text: "Why the inbox?" },
  ]);
  const item = tab.items().find((i) => i.kind === "user");
  assert.deepEqual(item.ide, { path: file, startLine: 23, endLine: 25 }); // not its text: the stream stays small
  assert.equal(item.text, "Why the inbox?");

  const shot = { mediaType: "image/png", data: Buffer.from("png").toString("base64"), thumb: "data:image/jpeg;base64,AAAA" };
  host.send(meta.key, "And this?", { images: [shot], ide: { path: file, selection: null } });
  await tick();
  assert.deepEqual(q.sent[1].message.content.map((b) => b.type), ["text", "image", "text"]);
  assert.equal(q.sent[1].message.content[0].text, `<ide_opened_file>The user opened the file ${file} in the IDE. This may or may not be related to the current task.</ide_opened_file>`);
  assert.deepEqual(tab.items().filter((i) => i.kind === "user")[1].ide, { path: file, startLine: null, endLine: null });

  host.send(meta.key, "/compact", { ide: { path: file, selection: null } }); // a command takes it too: the CLI expands the last block
  await tick();
  assert.equal(q.sent[2].message.content.at(-1).text, "/compact");
  host.send(meta.key, "Plain"); // none: the prompt as a string, as before
  await tick();
  assert.equal(q.sent[3].message.content, "Plain");

  assert.throws(() => host.send(meta.key, "x", { ide: { path: "relative/file.ts", selection: null } }), (e) => e.status === 400);
  assert.throws(() => host.send(meta.key, "x", { ide: { path: file, selection: { startLine: 9, endLine: 3, text: "" } } }), /its lines and its text/);
  assert.throws(() => host.send(meta.key, "", { ide: { path: file, selection: null } }), /nothing to send/); // the editor alone is no message
});

test("the editor's file gone since he looked (deleted, renamed): the message goes without what the editor showed, and the chat says so", async (t) => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  const tab = watch(t, host, meta.key);
  const gone = path.join(os.tmpdir(), `kepler-gone-${process.pid}`, "auth.ts");
  const id = host.send(meta.key, "Why the retry?", { ide: { path: gone, selection: { startLine: 3, endLine: 9, text: "retry()" } } });
  await tick();
  assert.equal(queries[0].sent[0].message.content, "Why the retry?"); // the composer cleared it: it is not lost
  const items = tab.items();
  assert.deepEqual(pick(items.find((i) => i.id === id), "kind", "text", "ide"), { kind: "user", text: "Why the retry?", ide: undefined });
  assert.match(items.find((i) => i.kind === "note").text, /auth\.ts is not there any more/);
});

test("read back, the editor's block of a message is no prompt of the owner's: his words only", async (t) => {
  const history = [{ type: "user", uuid: "h1", message: { role: "user", content: [
    { type: "text", text: "<ide_selection>The user selected the lines 1 to 2 from c:/Git/x.ts:\nab\n\nThis may or may not be related to the current task.</ide_selection>" },
    { type: "text", text: "What is ab?" },
  ] } }];
  const { host } = fakeSdk(history);
  const meta = await host.start({ cwd: process.cwd(), resume: "s-old" });
  const tab = watch(t, host, meta.key);
  assert.deepEqual(tab.events[0].data.items.map((i) => [i.kind, i.text]), [["user", "What is ab?"]]);
});

// Kepler's notes on a new session's first task (assistant/sessionPrimer.js; the owner, 2026-11-17): a block of their own before
// their words, looked up once. notes(result): a fake primer that keeps what it was asked and what it recorded.
function notes(result = { block: "<kepler_notes>\nKepler's notes…\n- A fact. (chat, 2026-11-01)\n</kepler_notes>", facts: [{ id: 7, sim: 0.61 }], ms: 3, error: null }) {
  const asked = [], recorded = [];
  return { asked, recorded, result, prime: async (task, o) => { asked.push([task, o.repo]); return typeof result === "function" ? result() : result; }, record: (r) => recorded.push(r) };
}
const INIT = { type: "system", subtype: "init", session_id: "s-1", model: "claude-opus-5-5", permissionMode: "auto", mcp_servers: [] };
// The repo a folder is the session host's (countRepos counts an edit there for it): a worktree's is its main repo's.
const repoOf = (dir) => Object.keys(countRepos(`${JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id: "x", name: "Edit", input: { file_path: path.join(dir, "server.js") } }] } })}\n`, {}))[0];

test("a new session's first task goes with Kepler's notes before his words; the tab keeps his words, the record comes with the session's id", async (t) => {
  const primer = notes();
  const { host, queries } = fakeSdk([], undefined, undefined, { primer });
  const meta = await host.start({ cwd: process.cwd() });
  const tab = watch(t, host, meta.key);
  const id = host.send(meta.key, "Fix the login retry");
  await tick();
  const q = queries[0];
  assert.deepEqual(primer.asked, [["Fix the login retry", repoOf(process.cwd())]]);
  assert.ok(primer.asked[0][1], "the session's repo");
  assert.deepEqual(q.sent[0].message.content, [{ type: "text", text: primer.result.block }, { type: "text", text: "Fix the login retry" }]);
  assert.equal(q.sent[0].uuid, id);
  assert.deepEqual(tab.items().filter((i) => i.kind === "user").map((i) => i.text), ["Fix the login retry"]);
  assert.equal(tab.meta().title, "Fix the login retry");
  assert.deepEqual(primer.recorded, [], "no session id before its init");
  q.emit(INIT);
  await tick();
  assert.deepEqual(primer.recorded, [{ sessionId: "s-1", cwd: process.cwd(), task: "Fix the login retry", ...primer.result }]);

  host.send(meta.key, "And the logout");
  await tick();
  assert.equal(q.sent[1].message.content, "And the logout"); // the first task only
  assert.equal(primer.asked.length, 1);
  assert.equal(primer.recorded.length, 1);

  // A session's options are set at its start, before any task: the same as with no notes, and no other query is spawned
  // (sessions take no warm process whose options would have to match).
  const plain = fakeSdk();
  await plain.host.start({ cwd: process.cwd() });
  const sig = (o) => JSON.stringify({ ...o, mcpServers: undefined, env: undefined, canUseTool: undefined });
  assert.equal(queries.length, 1);
  assert.equal(sig(q.options), sig(plain.queries[0].options));
});

test("the notes go before the editor's block and the screenshots; nothing that bears on the task leaves the message as it was, measured all the same", async () => {
  const primer = notes();
  const { host, queries } = fakeSdk([], undefined, undefined, { primer });
  const meta = await host.start({ cwd: process.cwd() });
  const shot = { mediaType: "image/png", data: Buffer.from("png").toString("base64"), thumb: "data:image/jpeg;base64,AAAA" };
  host.send(meta.key, "What breaks here?", { images: [shot], ide: { path: path.resolve("assistant", "sessionHost.js"), selection: null } });
  await tick();
  assert.deepEqual(queries[0].sent[0].message.content.map((b) => (b.type === "text" ? b.text.slice(0, 15) : b.type)), ["<kepler_notes>\n", "<ide_opened_fil", "image", "What breaks her"]);

  const none = notes({ block: null, facts: [], ms: 4, error: null });
  const other = fakeSdk([], undefined, undefined, { primer: none });
  const m2 = await other.host.start({ cwd: process.cwd() });
  other.host.send(m2.key, "Fix the login retry");
  await tick();
  assert.equal(other.queries[0].sent[0].message.content, "Fix the login retry");
  other.queries[0].emit(INIT);
  await tick();
  assert.deepEqual(none.recorded.map((r) => [r.sessionId, r.block, r.facts]), [["s-1", null, []]]);
});

test("a resumed session gets no notes; a slash command first gets none, the first task after it does", async () => {
  const resumed = notes();
  const r = fakeSdk([{ type: "user", uuid: "h1", parent_tool_use_id: null, message: { role: "user", content: "Fix the login" } }], undefined, undefined, { primer: resumed });
  const m1 = await r.host.start({ cwd: process.cwd(), resume: "s-old" });
  r.host.send(m1.key, "Go on");
  await tick();
  assert.equal(r.queries[0].sent[0].message.content, "Go on");
  assert.deepEqual(resumed.asked, []);

  const primer = notes();
  const { host, queries } = fakeSdk([], undefined, undefined, { primer });
  const meta = await host.start({ cwd: process.cwd() });
  host.send(meta.key, "/focus billing-service");
  await tick();
  assert.equal(queries[0].sent[0].message.content, "/focus billing-service");
  host.send(meta.key, "Fix the login retry");
  await tick();
  assert.deepEqual(primer.asked.map((a) => a[0]), ["Fix the login retry"]);
  assert.equal(queries[0].sent[1].message.content[1].text, "Fix the login retry");
});

test("a message sent while the notes are looked up waits behind the first, in order; a lookup that fails says so and the task goes", async () => {
  let found;
  const primer = notes(() => new Promise((r) => { found = r; }));
  const { host, queries } = fakeSdk([], undefined, undefined, { primer });
  const meta = await host.start({ cwd: process.cwd() });
  host.send(meta.key, "Fix the login retry");
  host.send(meta.key, "and the logout");
  await tick();
  assert.deepEqual(queries[0].sent, []);
  queries[0].emit(INIT); // the init before the notes: they are recorded as they land
  await tick();
  found({ block: "<kepler_notes>\nn\n</kepler_notes>", facts: [{ id: 1, sim: 0.7 }], ms: 1800, error: null });
  await tick();
  assert.deepEqual(queries[0].sent.map((m) => (typeof m.message.content === "string" ? m.message.content : m.message.content.at(-1).text)), ["Fix the login retry", "and the logout"]);
  assert.deepEqual(primer.recorded.map((r) => [r.sessionId, r.ms]), [["s-1", 1800]]);

  const b = fakeSdk([], undefined, undefined, { primer: { prime: async () => { throw new Error("no such column"); }, record() {} } });
  const m2 = await b.host.start({ cwd: process.cwd() });
  b.host.send(m2.key, "Fix the login retry");
  await tick();
  assert.equal(b.queries[0].sent[0].message.content, "Fix the login retry");
  assert.match(b.host.itemsAfter(m2.key, null).find((i) => i.kind === "note").text, /notes on the task failed: no such column/);
});

test("read back, the notes of a session's first turn are no prompt of the owner's: his words only", async (t) => {
  const history = [{ type: "user", uuid: "h1", message: { role: "user", content: [
    { type: "text", text: "<kepler_notes>\nKepler's notes that may bear on this (as of 2026-11-17, verify before relying on them):\n- A fact. (chat, 2026-11-01)\n</kepler_notes>" },
    { type: "text", text: "Fix the login retry" },
  ] } }];
  const { host } = fakeSdk(history);
  const meta = await host.start({ cwd: process.cwd(), resume: "s-old" });
  assert.equal(meta.title, "Fix the login retry");
  const tab = watch(t, host, meta.key);
  assert.deepEqual(tab.events[0].data.items.map((i) => [i.kind, i.text]), [["user", "Fix the login retry"]]);
});

test("a session quiet for parkAfterMinutes — idle, nothing running, no tab showing it — is parked: its process ends, it stays dormant", async (t) => {
  let ahead = 0; // how far the host's clock runs ahead of the real one (the items carry real times)
  const kept = [];
  const store = { load: () => [], save: (v) => { kept.splice(0, kept.length, ...v); } };
  const { host, queries } = fakeSdk([], store, undefined, { park: { parkAfterMs: () => 30 * 60_000, now: () => Date.now() + ahead, parkEveryMs: 15 } });
  const quiet = await host.start({ cwd: process.cwd() });
  queries[0].emit({ type: "system", subtype: "init", session_id: "s-quiet", model: "m", mcp_servers: [] });
  const shown = await host.start({ cwd: process.cwd() });
  queries[1].emit({ type: "system", subtype: "init", session_id: "s-shown", model: "m", mcp_servers: [] });
  watch(t, host, shown.key); // a tab shows it: never parked
  await tick();
  ahead = 29 * 60_000;
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(host.list().length, 2, "29 min: both still run");
  ahead = 31 * 60_000;
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(host.list().map((s) => s.key), [shown.key], "the quiet one parked, the shown one runs");
  assert.deepEqual(host.dormant().map((k) => k.sessionId), ["s-quiet"]);
  assert.ok(kept.some((k) => k.sessionId === "s-quiet"), "kept for its wake");
  host.close(shown.key);
});

test("parkAfterMinutes 0 parks nothing, however long a session is quiet", async () => {
  const { host, queries } = fakeSdk([], { load: () => [], save() {} }, undefined, { park: { parkAfterMs: () => 0, now: () => Date.now() + 24 * 3600_000, parkEveryMs: 15 } });
  const meta = await host.start({ cwd: process.cwd() });
  queries[0].emit({ type: "system", subtype: "init", session_id: "s-keep", model: "m", mcp_servers: [] });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(host.list().length, 1);
  host.close(meta.key);
});

test("a turn's text for reading aloud: its replies since the turn before, named by its result; none, or no turn, is refused", async (t) => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  watch(t, host, meta.key);
  host.send(meta.key, "First");
  await tick();
  const q = queries[0];
  q.emit(
    { type: "system", subtype: "init", session_id: "s-read", model: "m", mcp_servers: [] },
    { type: "assistant", uuid: "u1", parent_tool_use_id: null, message: { id: "m1", content: [{ type: "text", text: "Looked at it." }] } },
    { type: "result", uuid: "r1", subtype: "success", is_error: false, duration_ms: 10, total_cost_usd: 0 },
  );
  await tick();
  host.send(meta.key, "Second");
  await tick();
  q.emit(
    { type: "assistant", uuid: "u2", parent_tool_use_id: null, message: { id: "m2", content: [{ type: "text", text: "Part one" }, { type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }] } },
    { type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: "a.js" }] }] } },
    { type: "assistant", uuid: "u3", parent_tool_use_id: null, message: { id: "m3", content: [{ type: "text", text: "Part two" }] } },
    { type: "result", uuid: "r2", subtype: "success", is_error: false, duration_ms: 10, total_cost_usd: 0 },
  );
  await tick();
  host.send(meta.key, "Third");
  await tick();
  q.emit({ type: "result", uuid: "r3", subtype: "success", is_error: false, duration_ms: 10, total_cost_usd: 0 });
  await tick();

  assert.equal(host.turnText(meta.key, "r1"), "Looked at it.");
  assert.equal(host.turnText(meta.key, "r2"), "Part one\n\nPart two");
  assert.throws(() => host.turnText(meta.key, "r3"), (e) => e.status === 409);
  assert.throws(() => host.turnText(meta.key, "m3"), (e) => e.status === 404);
  assert.throws(() => host.turnText(meta.key, "nope"), (e) => e.status === 404);
});

test("how full the context window is: asked of the CLI at its init and after every turn, a summary only, in the meta", async (t) => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  const tab = watch(t, host, meta.key);
  host.send(meta.key, "Hi");
  await tick();
  const q = queries[0], asked = [];
  let used = 12000;
  // As SDK 0.3.332 answers it (SDKControlGetContextUsageResponse, camelCase — not the /context report's snake_case).
  q.getContextUsage = async (opts) => { asked.push(opts); return { model: "m", totalTokens: used, maxTokens: 167000, rawMaxTokens: 200000, percentage: Math.round((used / 200000) * 100), categories: [] }; };
  q.emit({ type: "system", subtype: "init", session_id: "s-ctx", model: "m", mcp_servers: [] });
  await tick(); await tick();
  assert.deepEqual(tab.meta().context, { percent: 6, tokens: 12000, max: 200000 });
  used = 150000;
  q.emit({ type: "result", uuid: "r1", subtype: "success", is_error: false, duration_ms: 10, total_cost_usd: 0 });
  await tick(); await tick();
  assert.deepEqual(tab.meta().context, { percent: 75, tokens: 150000, max: 200000 });
  assert.deepEqual(asked, [{ detail: "summary" }, { detail: "summary" }]);
});

test("fork from a reply: the transcript up to that reply's entry goes to a new session, started here resumed on it", async (t) => {
  const forks = [];
  const forkSession = async (id, opts) => { forks.push([id, opts]); return { sessionId: "s-forked" }; };
  const { host, queries } = fakeSdk([], undefined, undefined, { park: { forkSession } });
  const meta = await host.start({ cwd: process.cwd(), model: "opus", effort: "high" });
  watch(t, host, meta.key);
  host.send(meta.key, "Plan it");
  await tick();
  const q = queries[0];
  q.emit(
    { type: "system", subtype: "init", session_id: "s-orig", model: "m", mcp_servers: [] },
    { type: "assistant", uuid: "e1", parent_tool_use_id: null, message: { id: "m1", content: [{ type: "text", text: "Option A or B?" }] } },
    { type: "assistant", uuid: "e2", parent_tool_use_id: null, message: { id: "m1", content: [{ type: "text", text: "I would take A." }] } },
    { type: "result", uuid: "r1", subtype: "success", is_error: false, duration_ms: 10, total_cost_usd: 0 },
  );
  await tick();
  await assert.rejects(host.fork(meta.key, "nope"), (e) => e.status === 404);
  const forked = await host.fork(meta.key, "m1:0");
  t.after(() => host.close(forked.key));
  assert.deepEqual(forks, [["s-orig", { dir: process.cwd(), upToMessageId: "e1", title: "Plan it (fork)" }]]);
  assert.equal(forked.sessionId, "s-forked");
  assert.notEqual(forked.key, meta.key);
  assert.equal(forked.modelChoice, "opus");
  assert.equal(forked.effort, "high");
  assert.equal(host.list().find((m) => m.key === meta.key).status, "idle"); // the original goes on
});

test("Chrome switched in a session: started again on its transcript with --chrome and its settings, under a new key; not mid-turn, not twice", async (t) => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd(), model: "opus", effort: "high" });
  host.send(meta.key, "Fill in the form");
  await tick();
  queries[0].emit({ type: "system", subtype: "init", session_id: "s-web", model: "m", mcp_servers: [] });
  await tick();
  await assert.rejects(host.setChrome(meta.key, true), (e) => e.status === 409); // a turn under way
  queries[0].emit({ type: "result", uuid: "r1", subtype: "success", is_error: false, duration_ms: 10, total_cost_usd: 0 });
  await tick();
  const on = await host.setChrome(meta.key, true);
  t.after(() => host.close(on.key));
  assert.notEqual(on.key, meta.key);
  assert.deepEqual([queries.length, queries[1].options.extraArgs, queries[1].options.resume, on.chrome, on.modelChoice, on.effort], [2, { "thinking-display": "summarized", chrome: null }, "s-web", true, "opus", "high"]);
  assert.ok(!host.list().some((m) => m.key === meta.key), "the old key is gone");
  await assert.rejects(host.setChrome(on.key, true), (e) => e.status === 409);
});

test("a plan approved as the owner edited it goes on as the plan, and its card shows it; only an approved plan can be edited", async (t) => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  const tab = watch(t, host, meta.key);
  host.send(meta.key, "Plan the refactor");
  await tick();
  const q = queries[0];
  q.emit(
    { type: "system", subtype: "init", session_id: "s-plan", model: "m", mcp_servers: [] },
    { type: "assistant", uuid: "u1", parent_tool_use_id: null, message: { id: "m1", content: [{ type: "tool_use", id: "tp", name: "ExitPlanMode", input: { plan: "1. Rename\n2. Move" } }] } },
  );
  await tick();
  const pending = q.options.canUseTool("ExitPlanMode", { plan: "1. Rename\n2. Move" }, { requestId: "a1", toolUseID: "tp", signal: new AbortController().signal });
  await tick();
  assert.throws(() => host.answer(meta.key, "a1", { allow: false, plan: "x" }), (e) => e.status === 400);
  assert.throws(() => host.answer(meta.key, "a1", { allow: true, plan: "  " }), (e) => e.status === 400);
  host.answer(meta.key, "a1", { allow: true, plan: "1. Rename\n2. Move\n3. Test" });
  assert.deepEqual(await pending, { behavior: "allow", updatedInput: { plan: "1. Rename\n2. Move\n3. Test" }, updatedPermissions: undefined });
  const items = tab.items();
  assert.equal(items.find((i) => i.id === "a1").edited, true);
  assert.equal(items.find((i) => i.id === "tp").input.plan, "1. Rename\n2. Move\n3. Test");
});

// ── the official panel's newer parts (CLI 2.1.323–2.1.335): an API retry said, a call shown while Claude writes it, one
// task stopped, a running command's output as it comes ──
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const streamed = (event) => ({ type: "stream_event", parent_tool_use_id: null, event });

test("an API retry is told to the tab until the next response starts; the working status says since when", async (t) => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  const tab = watch(t, host, meta.key);
  host.send(meta.key, "Explain the build");
  await tick();
  const q = queries[0];
  q.emit({ type: "system", subtype: "api_retry", attempt: 2, max_retries: 10, retry_delay_ms: 8000, error_status: 529, error: "overloaded", uuid: "r1", session_id: "s1" });
  await tick();
  assert.deepEqual(pick(tab.meta().retry, "attempt", "max", "delayMs", "status", "error"), { attempt: 2, max: 10, delayMs: 8000, status: 529, error: "overloaded" });
  assert.equal(tab.meta().status, "working");
  assert.ok(Date.parse(tab.meta().since) <= Date.now());
  q.emit(streamed({ type: "message_start", message: { id: "m1" } }));
  await tick();
  assert.equal(tab.meta().retry, null);
});

test("a call's input while Claude writes it: the fields a row names, as far as they go", () => {
  assert.deepEqual(partialInput('{"file_path": "C:\\\\code\\\\app.js", "content": "const a'), { file_path: "C:\\code\\app.js" });
  assert.deepEqual(partialInput('{"command": "npm run te'), { command: "npm run te" });
  assert.deepEqual(partialInput('{"command": "echo \\'), { command: "echo " }); // cut inside an escape
  assert.deepEqual(partialInput('{"description": "Build", "command": "npm'), { description: "Build", command: "npm" });
  assert.deepEqual(partialInput(""), {});
});

test("a tool call shows while Claude still writes it; the whole call replaces it, one the turn ended in is cut off", async (t) => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  const tab = watch(t, host, meta.key);
  host.send(meta.key, "Write the app");
  await tick();
  const q = queries[0];
  q.emit(
    streamed({ type: "message_start", message: { id: "m1" } }),
    streamed({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "w1", name: "Write", input: {} } }),
    streamed({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"file_path": "C:\\\\code\\\\app.js", "content": "con' } }),
  );
  await tick();
  let row = tab.items().find((i) => i.id === "w1");
  assert.deepEqual(pick(row, "kind", "name", "state"), { kind: "tool", name: "Write", state: "composing" });
  assert.equal(row.input.file_path, "C:\\code\\app.js");
  assert.ok(row.chars > 30);
  q.emit(
    streamed({ type: "content_block_stop", index: 0 }),
    { type: "assistant", uuid: "u1", parent_tool_use_id: null, message: { id: "m1", content: [{ type: "tool_use", id: "w1", name: "Write", input: { file_path: "C:\\code\\app.js", content: "const a = 1;" } }] } },
  );
  await tick();
  row = tab.items().find((i) => i.id === "w1");
  assert.deepEqual([row.state, row.input.content, row.chars, row.unwritten], ["running", "const a = 1;", undefined, undefined]);

  q.emit(
    streamed({ type: "message_start", message: { id: "m2" } }),
    streamed({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "b2", name: "Bash", input: {} } }),
    streamed({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"command": "npm te' } }),
    { type: "result", uuid: "res1", subtype: "error_during_execution", is_error: true, duration_ms: 5, total_cost_usd: 0, errors: ["interrupted"] },
  );
  await tick();
  assert.deepEqual(pick(tab.items().find((i) => i.id === "b2"), "state", "unwritten"), { state: "stopped", unwritten: true });
});

test("one running task stops on the owner's word, the turn going on: a command or a sub-agent; one not running is refused", async (t) => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  watch(t, host, meta.key);
  host.send(meta.key, "Build, and look around");
  await tick();
  const q = queries[0];
  q.stopCalls = [];
  q.stopTask = async (id) => { q.stopCalls.push(id); };
  q.emit(
    { type: "assistant", uuid: "u1", parent_tool_use_id: null, message: { id: "m1", content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "npm run build" } }, { type: "tool_use", id: "ag1", name: "Agent", input: { description: "Map the seats" } }] } },
    { type: "system", subtype: "task_started", task_id: "b1", tool_use_id: "t1", description: "Build", is_backgrounded: false, task_type: "local_bash" },
    { type: "system", subtype: "task_started", task_id: "k1", tool_use_id: "ag1", description: "Map the seats", subagent_type: "general-purpose" },
  );
  await tick();
  await host.stopTask(meta.key, "b1");
  await host.stopTask(meta.key, "k1");
  assert.deepEqual(q.stopCalls, ["b1", "k1"]);
  await assert.rejects(host.stopTask(meta.key, "nope"), (e) => e.status === 409 && /does not run/.test(e.message));
  q.stopTask = async () => { throw new Error("no such task"); };
  await assert.rejects(host.stopTask(meta.key, "b1"), (e) => e.status === 409 && /did not stop it: no such task/.test(e.message));
});

test("a running command's output shows as it comes while a tab follows, its last characters; its end drops it", async (t) => {
  const { host, queries } = fakeSdk([], undefined, undefined, { park: { liveEveryMs: 10 } });
  const meta = await host.start({ cwd: process.cwd() });
  const tab = watch(t, host, meta.key);
  host.send(meta.key, "Run the tests");
  await tick();
  const q = queries[0], asked = [];
  let out = "step 1\n";
  q.getTaskOutput = async (id) => { asked.push(id); return { output: out, total_bytes: out.length, truncated: false }; };
  q.emit(
    { type: "assistant", uuid: "u1", parent_tool_use_id: null, message: { id: "m1", content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "npm test" } }] } },
    { type: "system", subtype: "task_started", task_id: "b1", tool_use_id: "t1", description: "Tests", is_backgrounded: false, task_type: "local_bash" },
  );
  await sleep(60);
  let live = tab.items().find((i) => i.id === "t1").task.live;
  assert.equal(live.tail, "step 1\n");
  assert.ok(asked.length >= 1 && asked.every((id) => id === "b1"));
  out = "x".repeat(5000) + "done";
  await sleep(60);
  live = tab.items().find((i) => i.id === "t1").task.live;
  assert.equal(live.tail.length, 4000);
  assert.ok(live.tail.endsWith("done"));
  assert.equal(live.bytes, 5004);
  q.emit({ type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "all green" }] } });
  await sleep(40);
  const row = tab.items().find((i) => i.id === "t1");
  assert.deepEqual([row.task.state, row.task.live], ["done", undefined]);
  const n = asked.length;
  await sleep(50);
  assert.equal(asked.length, n, "no more asks once nothing runs");
});

// Its modules take the running host as the module's exports, their tests a stand-in: a function nobody exported showed at
// the first start with a job under way only, as a crash (2026-12-23, transcriptLastWords).
test("what other modules call on the running host is exported", async () => {
  const running = await import("../../assistant/sessionHost.js"), dirs = ["assistant", "assistant/keplers", "assistant/tools"];
  for (const file of dirs.flatMap((d) => fs.readdirSync(d).filter((f) => f.endsWith(".js")).map((f) => `${d}/${f}`))) {
    const source = fs.readFileSync(file, "utf8"), name = /^import \* as (\w+) from "\.{1,2}\/sessionHost\.js";/m.exec(source)?.[1];
    if (!name) continue;
    const called = [...source.matchAll(new RegExp(`(?<![\\w.])(?:host|${name})\\.(\\w+)\\(`, "g"))].map((m) => m[1]);
    assert.deepEqual([...new Set(called)].filter((f) => typeof running[f] !== "function"), [], file);
  }
});

test("a message sent into a turn's last words: what comes after it is its own answer, not the end of that turn", async (t) => {
  const { host, queries } = fakeSdk();
  const meta = await host.start({ cwd: process.cwd() });
  const words = (id, text) => ({ type: "assistant", uuid: `u-${id}`, parent_tool_use_id: null, message: { id, content: [{ type: "text", text }] } });
  const result = (uuid, ...ids) => ({ type: "result", subtype: "success", uuid, is_error: false, user_message_uuids: ids });
  const after = (id) => host.itemsAfter(meta.key, id).map((i) => i.text ?? i.kind);
  const first = host.send(meta.key, "Refactor the login");
  await tick();
  const q = queries[0];
  q.emit({ type: "system", subtype: "init", session_id: "s-1", model: "claude-fable-5-1", permissionMode: "default", mcp_servers: [] }, requesting(first));
  await tick();
  // Another Kepler's session asks while the owner's turn writes its end.
  const sent = [], line = createSessionLine({ call: async (...a) => { sent.push(a); }, host, asks: { add() {}, take() {} }, owner: () => "Alex" });
  await line.serve.session({ to: "s-1", text: "Which database do we use?", session: "s-9", title: "Docs", ask: "a1" }, { from: { id: "k2", name: "Home" } });
  const second = host.itemsAfter(meta.key, null).at(-1).id;
  q.emit(words("m1", "The login is refactored, and what I think of it is private."), result("r1", first));
  await tick();
  assert.deepEqual(after(second), [], "nothing yet: it still waits");
  assert.deepEqual(sent, []);
  q.emit(requesting(second), words("m2", "SQLite."), result("r2", second));
  await tick();
  await tick();
  assert.deepEqual(after(second), ["SQLite.", "result"]);
  assert.deepEqual(sent.map(([to, does, input]) => [to, does, input.text]), [["k2", "sessionAnswer", "SQLite."]]);
  // Taken in between two steps of a turn: what the turn says from there on answers it too.
  const third = host.send(meta.key, "Write the docs");
  await tick();
  q.emit(requesting(third), words("m3", "I start with the overview."));
  await tick();
  const fourth = host.send(meta.key, "And the index");
  q.emit(requesting(third, fourth), words("m4", "Overview and index are written."), result("r3", third, fourth));
  await tick();
  assert.deepEqual(after(fourth), ["Overview and index are written.", "result"]);
  assert.deepEqual(after(third), ["I start with the overview.", "And the index", "Overview and index are written.", "result"]);
});

test("a dormant session woken from two sides at once runs once", async () => {
  let saved = [];
  const store = { load: () => saved, save: (list) => { saved = JSON.parse(JSON.stringify(list)); } };
  const before = fakeSdk([], store), meta = await before.host.start({ cwd: process.cwd() });
  before.host.send(meta.key, "Switch the lights");
  await tick();
  before.queries[0].emit({ type: "system", subtype: "init", session_id: "s-l", model: "claude-fable-5-1", permissionMode: "default", mcp_servers: [] });
  await tick();
  // After a restart: an answer of another Kepler's wakes it, and the owner taps its card (two processes on one transcript).
  const { host, queries } = fakeSdk([], store, { sessionId: "s-l", lastModified: 0 });
  const [a, b] = await Promise.all([host.wake("s-l"), host.wake("s-l")]);
  assert.equal(a.key, b.key);
  assert.equal(queries.length, 1);
  assert.deepEqual(host.waking(), []);
  await assert.rejects(host.wake("s-0"), { status: 404 });
});
