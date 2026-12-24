// The front desk's warm process (assistant/chatAgent.js frontDeskSetup): it is taken only when the turn wants exactly what
// it was started with, so nothing that changes from turn to turn may be in it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { getConfig } from "../../core/config.js";
import { fastModel } from "../../core/llm.js";
import { appendChatMemory, DASHBOARD_CHAT } from "../../assistant/memory.js";
import { buildContext, frontDeskSetup, spokenCtx, warmKeyOf } from "../../assistant/chatAgent.js";
import { MCP_FACTORIES, frontDeskTools } from "../../assistant/tools/index.js";

const setup = async (question, ctx) => {
  const c = await buildContext(question, { chatId: DASHBOARD_CHAT, senderName: "Alex", frontDesk: true, skipMemory: true, ...ctx });
  return { ...frontDeskSetup(c.staticPrompt), context: c.dynamicContext };
};

test("a later question runs with what the process was warmed with; the time and the talk so far come with the question", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-24T09:42:00Z") });
  const { context: first, ...warmed } = await setup("warmup", { voice: true });
  appendChatMemory(DASHBOARD_CHAT, { ts: new Date().toISOString(), question: "Is the blue door open?", reply: "It is shut." });
  t.mock.timers.setTime(Date.parse("2026-12-25T18:05:00Z"));
  // Named after a repo or not: the front desk has no work prompt.
  const { context: later, ...wanted } = await setup("And the web-app?", { voice: true, workRepo: "web-app" });
  assert.deepEqual(wanted, warmed);
  assert.notEqual(later, first);
  assert.match(later, /blue door/);
  assert.doesNotMatch(warmed.systemInstruction, /Current date\/time/);
  assert.match(warmed.systemInstruction, /=== FRONT DESK ===/);
  assert.equal(warmed.model, fastModel(getConfig()));
  assert.deepEqual(warmed.allowedTools, frontDeskTools().map((x) => `mcp__kepler__${x.name}`));
});

test("spoken and typed each have their own, and neither is the voice's or the dashboard's", () => {
  const owner = { chatId: DASHBOARD_CHAT };
  assert.equal(warmKeyOf({ ...owner, frontDesk: true, voice: true, workRepo: "web-app" }), "frontVoice");
  assert.equal(warmKeyOf({ ...owner, frontDesk: true }), "front");
  assert.equal(warmKeyOf({ ...owner, voice: true }), "voice");
  assert.equal(warmKeyOf({ ...owner, voice: true, talk: true, workRepo: "web-app" }), "talk");
  assert.equal(warmKeyOf({ ...owner, voice: true, workRepo: "web-app" }), null);
  assert.equal(warmKeyOf(owner), "dashboard");
  assert.equal(warmKeyOf({ chatId: "19:abc@unq.gbl.spaces" }), null);
  for (const key of ["frontVoice", "front"]) assert.equal(typeof MCP_FACTORIES[key], "function", key);
});

test("the front desk does not look up which repo a spoken question is about: it has no use for it, and that may take seconds", () => {
  const asked = [], repoOf = (q) => { asked.push(q); return "web-app"; }, owner = { chatId: DASHBOARD_CHAT, voice: true };
  const desk = { ...owner, frontDesk: true };
  assert.equal(spokenCtx("How is the web-app?", desk, repoOf), desk);
  assert.deepEqual(asked, []);
  assert.deepEqual(spokenCtx("How is the web-app?", owner, repoOf), { ...owner, workRepo: "web-app", talk: false });
  assert.deepEqual(spokenCtx("How is the web-app?", { chatId: DASHBOARD_CHAT }, repoOf), { chatId: DASHBOARD_CHAT }, "typed");
  assert.equal(asked.length, 1);
});
