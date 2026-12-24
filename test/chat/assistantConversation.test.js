// The owner's conversation with the assistant session (assistant/assistantConversation.js): the front desk answers first
// or hands over with a bridge; pictures and "/deep" go straight to the session; everything else stays on askKepler. And
// the turn of a tool call made outside askKepler (assistant/tools/turn.js withTurn) is that call's own.
import { test } from "node:test";
import assert from "node:assert/strict";
import { askAssistant, sideAnswers } from "../../assistant/assistantConversation.js";
import { createSpokenAnswer } from "../../assistant/spokenAnswer.js";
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
      now: Date.parse("2026-12-05T14:00:00Z"),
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

test("pictures and /deep go straight to the session; other chats and a Kepler without it stay on askKepler", async () => {
  let { calls, deps } = stubs();
  await askAssistant("/deep Plan my week", { chatId: OWNER }, deps);
  await askAssistant("What is in this picture?", { chatId: OWNER, images: [{ contentType: "image/png", base64: "AAAA" }] }, deps);
  assert.deepEqual(calls.ask, []);
  assert.deepEqual(calls.turn.map((t) => [t.text, t.images.length]), [["Plan my week", 0], ["What is in this picture?", 1]]);

  ({ calls, deps } = stubs());
  await askAssistant("hi", { chatId: "19:abc@unq.gbl.spaces" }, deps);
  await askAssistant("hi", { chatId: "dashboard:call:card1", voice: true }, deps);
  await askAssistant("hi", { chatId: OWNER }, { ...deps, enabled: false });
  assert.deepEqual(calls.ask.map((c) => c.frontDesk), [false, false, false]);
  assert.equal(calls.turn.length, 0);
});

test("the phone's switch, and a follow-up to the session's answer within ten minutes, go straight to the session", async () => {
  let { calls, deps } = stubs();
  await askAssistant("Build the done-tool", { chatId: OWNER, direct: true }, deps);
  assert.deepEqual([calls.ask.length, calls.turn.length], [0, 1], "direct: no front desk");

  const at = (min, via) => ({ ts: new Date(Date.parse("2026-12-05T14:00:00Z") - min * 60_000).toISOString(), via, question: "q", reply: "r" });
  for (const [last, front] of [[at(5, "session"), false], [at(15, "session"), true], [at(5, "front"), true]]) {
    ({ calls, deps } = stubs());
    deps.memory = [at(30, "front"), last];
    await askAssistant("and then?", { chatId: OWNER }, deps);
    assert.equal(calls.ask.length, front ? 1 : 0, `last answer ${last.via}, ${last.ts}`);
  }
});

test("files go straight to the session, named with where they are kept; without the session they are refused", async () => {
  const { calls, deps } = stubs();
  const file = { name: "report.pdf", path: "C:\\data\\uploads\\2026-12-05\\x-0-report.pdf", contentType: "application/pdf", size: 52_000 };
  await askAssistant("", { chatId: OWNER, voice: true, files: [file] }, deps);
  assert.deepEqual(calls.ask, [], "no front desk for a file");
  assert.equal(calls.turn[0].text, "(see the attachments)");
  assert.match(calls.turn[0].context, /attached this file, kept on this computer — read it with your tools:\n- report\.pdf \(application\/pdf, 51 KB\): C:\\data\\uploads\\2026-12-05\\x-0-report\.pdf/);
  await assert.rejects(askAssistant("look", { chatId: OWNER, files: [file] }, { ...deps, enabled: false }), /assistant session only/);
  await assert.rejects(askAssistant("look", { chatId: "19:abc@unq.gbl.spaces", files: [file] }, deps), /assistant session only/);
});

test("a spoken turn: the front desk hears it as spoken, the bridge goes out with the hand-over, the session is told to answer aloud", async () => {
  const { calls, deps } = stubs({ handOver: true });
  const deltas = [];
  let atHandOver;
  const ask = deps.ask;
  deps.ask = async (q, ctx) => ask(q, { ...ctx, onToolCall: (n, i) => { ctx.onToolCall(n, i); atHandOver = [...deltas]; } });
  const r = await askAssistant("Is the nightly build green?", { chatId: OWNER, voice: true, onTextDelta: (t) => deltas.push(t) }, deps);
  assert.deepEqual(calls.ask, [{ q: "Is the nightly build green?", frontDesk: true, voice: true }]);
  assert.deepEqual(atHandOver, ["Moment, I'll look.", "\n\n"], "the bridge ends its paragraph at the hand-over, not after the front desk's last word");
  assert.deepEqual(deltas, ["Moment, I'll look.", "\n\n", "The build is green."]);
  assert.equal(r.via, "session");
  assert.match(calls.turn[0].context, /Spoken: \w+ said this aloud/);
});

test("what the session says while it works reaches the one who asked at once", async () => {
  const { deps } = stubs({ handOver: true });
  const out = [];
  deps.ownerTurn = async (args) => {
    args.onDelta("I'll look it up.");
    args.onSaid();
    return { text: "I'll look it up.", tools: [] };
  };
  await askAssistant("Is the nightly build green?", { chatId: OWNER, voice: true, onTextDelta: (t) => out.push(t), onSaid: () => out.push("<said>") }, deps);
  assert.deepEqual(out.slice(-2), ["I'll look it up.", "<said>"]);
});

test("the bridge is heard while the session still thinks, whether it comes before or after the hand-over", async () => {
  for (const before of [true, false]) {
    const { deps } = stubs({ handOver: true }), out = [];
    const answer = createSpokenAnswer({ turn: "t", heard: (text) => ({ text, over: false }), inPieces: () => true, onText: assert.fail, onError: assert.fail, onAudio: (a) => out.push(a.text), speak: async function* () { yield Buffer.from("a"); } });
    if (!before) deps.ask = async (q, ctx) => {
      ctx.onToolCall("mcp__kepler__handOver", { brief: "b" });
      ctx.onTextDelta("Moment, I'll look.");
      return { text: "Moment, I'll look.", toolsUsed: ["handOver"], toolDetails: [{ name: "handOver", input: { brief: "b" } }] };
    };
    deps.ownerTurn = async (args) => {
      await new Promise((r) => setTimeout(r, 30));
      assert.deepEqual(out, ["Moment, I'll look."], "nothing of the session's is there yet");
      args.onDelta("The build is green.");
      return { text: "The build is green.", tools: [] };
    };
    await askAssistant("Is the nightly build green?", { chatId: OWNER, voice: true, onTextDelta: (t) => answer.write(t), onSaid: () => answer.pause() }, deps);
    await answer.done();
    assert.deepEqual(out, ["Moment, I'll look.", "The build is green."]);
  }
});

test("side answers: only the front desk's, only since the session's last turn", () => {
  assert.equal(sideAnswers([{ ts: "2026-12-05T10:00:00Z", via: "front", question: "q", reply: "r" }], "2026-12-05T11:00:00Z"), "");
  assert.match(sideAnswers([{ ts: "2026-12-05T12:00:00Z", via: "front", question: "q", reply: "r" }], null), /- \w+: q\n {2}you: r/);
});

test("side answers carry the done-notices that went out since the session's last turn: 'is it done?' finds them", () => {
  const memory = [
    { ts: "2026-12-05T10:00:00Z", via: "notice", reply: "“Old task” is done." },
    { ts: "2026-12-05T12:00:00Z", via: "front", question: "Pause the music", reply: "Music paused." },
    { ts: "2026-12-05T12:05:00Z", via: "notice", reply: "billing main with “KQL retry” is done. The retry is in." },
    { ts: "2026-12-05T12:06:00Z", via: "session", question: "q", reply: "r" },
  ];
  const side = sideAnswers(memory, "2026-12-05T11:00:00Z");
  assert.match(side, /front desk answered these itself:\n- \w+: Pause the music\n {2}you: Music paused\.\n\nSince your last turn these reports went to \w+ in your name/);
  assert.match(side, /\n- billing main with “KQL retry” is done\. The retry is in\.$/);
  assert.doesNotMatch(side, /Old task|you: r/);
});

test("where the owner asked goes along: to the front desk and to the session it hands over to", async () => {
  const { calls, deps } = stubs({ handOver: true });
  let front;
  const ask = deps.ask;
  await askAssistant("Is the nightly build green?", { chatId: OWNER, origin: "phone" }, { ...deps, ask: (q, ctx) => { front = ctx.origin; return ask(q, ctx); } });
  assert.deepEqual([front, calls.turn[0].origin], ["phone", "phone"]);
  assert.equal(turn.origin, "pc", "a turn nobody gave is the PC's");
  assert.equal(await withTurn({ origin: "phone" }, async () => turn.origin), "phone");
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

test("put through to a session: what is said aloud goes to it, not to the assistant, until the owner is back", async () => {
  const { calls, deps } = stubs(), said = [], places = [];
  let line = { title: "Lights" };
  const talks = {
    through: (place) => (place === "room" ? line : null), leaves: (t) => (t === "back" ? "" : t.startsWith("Kepler, ") ? t.slice(8) : null),
    hangUp: () => { line = null; return "You have me again."; }, failed: (e) => { line = null; return `gone: ${e.message}`; }, spokenAt: (p) => places.push(p),
    say: async (l, text, on) => { if (text === "broken") throw new Error("not connected"); on.onLine({ session: l.title }); on.onText("Dimmed."); said.push(text); return { text: "Dimmed.", more: false }; },
  };
  const ask = (text, o = {}) => askAssistant(text, { chatId: OWNER, voice: true, place: "room", ...o }, { ...deps, talks }), lines = [];
  assert.deepEqual(await ask("dim them", { onLine: (l) => lines.push(l) , onTextDelta() {} }).then((r) => [r.text, r.via, r.more]), ["Dimmed.", "through", false]);
  assert.deepEqual([said, lines, calls.ask.length, places], [["dim them"], [{ session: "Lights" }], 0, []]);
  assert.equal((await ask("What time is it?", { place: "kitchen" })).via, "front"); // somebody else's talk goes on as ever
  assert.equal((await ask("What time is it?", { voice: false })).via, "front");
  assert.deepEqual(await ask("back").then((r) => [r.text, r.via]), ["You have me again.", "through"]);
  line = { title: "Lights" };
  assert.equal((await ask('[The owner interrupted your previous answer. Heard: "Two of"]\nback', { said: "back" })).text, "You have me again.", "said into an answer: the words count, not the note before them");
  line = { title: "Lights" };
  assert.equal((await ask("Kepler, what time is it?")).via, "front");
  assert.equal(calls.ask.at(-1).q, "what time is it?");
  line = { title: "Lights" };
  assert.equal((await ask("broken", { onLine() {}, onTextDelta() {} })).text, "gone: not connected");
});
