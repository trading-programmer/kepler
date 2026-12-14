// Talk mode (assistant/talkMode.js): the owner talks a topic through by voice, away from the screen. The state and its
// pause, the tools that switch it and draw, the talk's prompt and model, and the voice stream speaking every sentence.
// The chat's memory and the voice are the test's own — no turn reaches data/memory.json, no speech OpenAI.
import { test, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import createChatRouter from "../../api/chat.js";
import { talking, setTalking, talkTurn, TALK_IDLE_MS } from "../../assistant/talkMode.js";
import { buildContext } from "../../assistant/chatAgent.js";
import { chatModel, fastModel } from "../../core/llm.js";
import { channelTools, frontDeskTools, toolRegistry } from "../../assistant/tools/index.js";

afterEach(() => setTalking(false));

test("off until turned on; a pause of TALK_IDLE_MS ends it, a spoken turn of the talk pushes the end out", () => {
  const t0 = 1_000_000;
  assert.equal(talking(t0), false);
  assert.equal(talkTurn(t0), false, "no talk: a spoken turn is an ordinary one");
  setTalking(true, t0);
  assert.equal(talking(t0 + TALK_IDLE_MS - 1), true);
  assert.equal(talkTurn(t0 + TALK_IDLE_MS - 1), true);
  assert.equal(talking(t0 + 2 * TALK_IDLE_MS - 2), true, "counted from the last spoken turn");
  assert.equal(talking(t0 + 2 * TALK_IDLE_MS), false);
  assert.equal(talking(t0), false, "ended stays ended");
  setTalking(true, t0);
  setTalking(false, t0);
  assert.equal(talking(t0), false);
  assert.throws(() => setTalking("yes"), /'on' must be true or false/);
});

test("talkMode and drawSketch are the owner's: not a colleague's, not the front desk's", async () => {
  for (const name of ["talkMode", "drawSketch"]) {
    assert.ok(channelTools({ isDashboard: true }).some((t) => t.name === name), name);
    assert.ok(!channelTools({ isDashboard: false }).some((t) => t.name === name), name);
    assert.ok(!frontDeskTools().some((t) => t.name === name), name);
  }
  setTalking(true);
  const off = await toolRegistry().find((t) => t.name === "talkMode").handler({ on: false });
  assert.equal(talking(), false);
  assert.match(off, /off/);
});

test("a talk's turn: the talk block instead of the short voice rules, the code orientation, the chat model", async () => {
  const ctx = { chatId: "dashboard:owner", senderName: "Alex", voice: true, skipMemory: true };
  const voice = await buildContext("And what about the normal ones?", ctx);
  const talk = await buildContext("And what about the normal ones?", { ...ctx, talk: true });
  assert.match(voice.staticPrompt, /=== VOICE MODE ===/);
  assert.match(voice.staticPrompt, /call talkMode with on=true/);
  assert.doesNotMatch(voice.staticPrompt, /ALEX'S CODE/, "a voice question naming no repo has no code block");
  assert.equal(voice.model, fastModel());
  assert.match(talk.staticPrompt, /=== TALK MODE ===/);
  assert.doesNotMatch(talk.staticPrompt, /=== VOICE MODE ===|Maximum 1-3 SHORT sentences/);
  assert.match(talk.staticPrompt, /ALEX'S CODE/, "every turn of a talk knows the code, a repo named or not");
  assert.match(talk.staticPrompt, /never that you have no access/);
  assert.match(talk.staticPrompt, /drawSketch/);
  assert.equal(talk.model, chatModel());
  for (const n of ["talkMode", "drawSketch", "grepRepo", "readRepoFile"]) assert.ok(talk.toolNames.includes(n), n);
});

// The voice stream asked quiet: what would be spoken comes as text events — the words the voice would say.
const list = "There are three kinds.\n\n- config files for the services\n- migrations for the database\n- seed data, loaded last\n\nThat is all of it. ";
const app = express();
app.use(express.json());
app.use("/api", createChatRouter({
  cfg: {},
  ask: async (question, ctx) => {
    ctx.onTextDelta(list);
    return { text: list.trim(), toolsUsed: [], toolDetails: [] };
  },
  remember: () => {},
}));
const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
after(() => server.close());
const said = async (chatId) => {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/voice/ask-stream`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: "Tell me about the files in the sync", chatId, quiet: true }),
  });
  return (await res.text()).trim().split("\n").map((l) => JSON.parse(l)).filter((e) => e.type === "text").map((e) => e.text).join(" ");
};

test("outside a talk the voice stops at the list; in a talk every sentence is spoken", async () => {
  const usual = await said("dashboard:owner");
  assert.match(usual, /There are three kinds\./);
  assert.doesNotMatch(usual, /config files|That is all/);
  setTalking(true);
  const talk = await said("dashboard:owner");
  assert.match(talk, /There are three kinds\./);
  assert.match(talk, /config files for the services/);
  assert.match(talk, /seed data, loaded last/);
  assert.match(talk, /That is all of it\./);
  assert.doesNotMatch(talk, /written the rest/);
  assert.doesNotMatch(await said("dashboard:call:card-1"), /config files/, "a call is no talk");
});
