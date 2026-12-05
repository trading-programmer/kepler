// The owner's conversation with the assistant session (assistant/assistantConversation.js): the front desk answers first
// or hands over with a bridge; pictures and "/deep" go straight to the session; everything else stays on askKepler. And
// the turn of a tool call made outside askKepler (assistant/tools/turn.js withTurn) is that call's own.
import { test } from "node:test";
import assert from "node:assert/strict";
import { askAssistant, sideAnswers } from "../../assistant/assistantConversation.js";
import { turn, withTurn } from "../../assistant/tools/turn.js";

const OWNER = "dashboard:owner";

function stubs({ handOver = false, frontText = "It is 14:00." } = {}) {
  const calls = { ask: [], turn: [] };
  return {
    calls,
    deps: {
      enabled: true,
      ask: async (q, ctx) => {
        calls.ask.push({ q, frontDesk: !!ctx.frontDesk, voice: !!ctx.voice });
        if (ctx.frontDesk && handOver) {
          // as the fast model did live: a sentence, the hand-over, another sentence
          ctx.onTextDelta?.("Moment, I'll look.");
          ctx.onToolCall?.("mcp__kepler__handOver", { brief: "he means the nightly build" });
          ctx.onTextDelta?.("One second, pulling up the build.");
        } else if (ctx.frontDesk) ctx.onTextDelta?.(frontText);
        return handOver
          ? { text: "Moment, I'll look.One second, pulling up the build.", toolsUsed: ["handOver"], toolDetails: [{ name: "handOver", input: { brief: "he means the nightly build" } }] }
          : { text: frontText, toolsUsed: [], toolDetails: [] };
      },
      ownerTurn: async (args) => {
        calls.turn.push(args);
        args.onDelta("The build is green.");
        args.onTool("Bash", { command: "npm test" });
        return { text: "The build is green.", tools: [{ name: "Bash", input: { command: "npm test" } }] };
      },
      turnBlocks: async () => "Current date/time: Fri 05 Dec 2026, 14:00.",
      memory: [
        { ts: "2026-12-05T12:00:00Z", via: "front", question: "Pause the music", reply: "Music paused." },
        { ts: "2026-12-05T11:00:00Z", via: "front", question: "older", reply: "before the session's last turn" },
        { ts: "2026-12-05T12:30:00Z", via: "session", question: "x", reply: "the session's own" },
      ],
      since: "2026-12-05T11:30:00Z",
    },
  };
}

test("the front desk answers what it can itself", async () => {
  const { calls, deps } = stubs();
  const deltas = [];
  const r = await askAssistant("What time is it?", { chatId: OWNER, onTextDelta: (t) => deltas.push(t) }, deps);
  assert.deepEqual([r.text, r.via], ["It is 14:00.", "front"]);
  assert.deepEqual(calls.ask, [{ q: "What time is it?", frontDesk: true, voice: false }]);
  assert.equal(calls.turn.length, 0);
  assert.deepEqual(deltas, ["It is 14:00."]);
});

test("a hand-over: the bridge first, then the session with the turn's context, the brief and what the front desk answered", async () => {
  const { calls, deps } = stubs({ handOver: true });
  const deltas = [], tools = [];
  const r = await askAssistant("Is the nightly build green?", { chatId: OWNER, onTextDelta: (t) => deltas.push(t), onToolCall: (n) => tools.push(n) }, deps);
  assert.deepEqual([r.text, r.via, r.bridge, r.deep], ["The build is green.", "session", "Moment, I'll look.", true]);
  assert.deepEqual(deltas, ["Moment, I'll look.", "\n\n", "The build is green."]);
  assert.deepEqual(tools, ["Bash"], "the hand-over is no tool for the owner's eyes");
  const { text, context } = calls.turn[0];
  assert.equal(text, "Is the nightly build green?");
  assert.match(context, /^Current date\/time: Fri 05 Dec 2026, 14:00\./);
  assert.match(context, /front desk answered these itself:\n- \w+: Pause the music\n {2}you: Music paused\./);
  assert.doesNotMatch(context, /older|the session's own/);
  assert.match(context, /handed this over with a brief: he means the nightly build/);
  assert.match(context, /already told \w+: "Moment, I'll look\."/);
});

test("pictures and /deep go straight to the session; voice, other chats and a Kepler without it stay on askKepler", async () => {
  let { calls, deps } = stubs();
  await askAssistant("/deep Plan my week", { chatId: OWNER }, deps);
  await askAssistant("What is in this picture?", { chatId: OWNER, images: [{ contentType: "image/png", base64: "AAAA" }] }, deps);
  assert.deepEqual(calls.ask, []);
  assert.deepEqual(calls.turn.map((t) => [t.text, t.images.length]), [["Plan my week", 0], ["What is in this picture?", 1]]);

  ({ calls, deps } = stubs());
  await askAssistant("hi", { chatId: OWNER, voice: true }, deps);
  await askAssistant("hi", { chatId: "19:abc@unq.gbl.spaces" }, deps);
  await askAssistant("hi", { chatId: OWNER }, { ...deps, enabled: false });
  assert.deepEqual(calls.ask.map((c) => c.frontDesk), [false, false, false]);
  assert.equal(calls.turn.length, 0);
});

test("side answers: only the front desk's, only since the session's last turn", () => {
  assert.equal(sideAnswers([{ ts: "2026-12-05T10:00:00Z", via: "front", question: "q", reply: "r" }], "2026-12-05T11:00:00Z"), "");
  assert.match(sideAnswers([{ ts: "2026-12-05T12:00:00Z", via: "front", question: "q", reply: "r" }], null), /- \w+: q\n {2}you: r/);
});

test("a call inside withTurn has its own turn; the shared one is untouched", async () => {
  turn.forOwner = false;
  turn.question = "a colleague's question";
  let seen;
  await withTurn({ forOwner: true, question: "the owner's" }, async () => {
    await new Promise((r) => setTimeout(r, 5));
    seen = [turn.forOwner, turn.question];
    turn.scope = "owner";
  });
  assert.deepEqual(seen, [true, "the owner's"]);
  assert.deepEqual([turn.forOwner, turn.question, turn.scope], [false, "a colleague's question", null]);
  turn.question = null;
});
