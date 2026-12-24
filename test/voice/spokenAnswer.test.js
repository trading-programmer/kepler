// The assistant's answer said while it is written (assistant/spokenAnswer.js) and what of it api/chat.js sends: the first
// sound before the sentence is through, in the order it was written, up to the first list.
import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { getConfig } from "../../core/config.js";
import createChatRouter from "../../api/chat.js";
import { createSpokenAnswer } from "../../assistant/spokenAnswer.js";
import { spokenSoFar, writtenHint } from "../../assistant/spokenPart.js";

getConfig().identity = { ownerName: "Alex Morgan", assistantName: "Kepler", language: "en", timezone: "UTC" };
const asIs = (text) => ({ text, over: false });

test("a piece is out while the voice still speaks the sentence; the text and about how long it takes come with the first", async () => {
  let more;
  const rest = new Promise((r) => { more = r; }), out = [], turns = [];
  const answer = createSpokenAnswer({
    turn: "t1", heard: asIs, inPieces: () => true, onText: assert.fail, onError: assert.fail, onAudio: (a) => out.push(a),
    speak: async function* ({ text, turn, speaker }) { turns.push([turn, speaker]); yield Buffer.from("a"); await rest; yield Buffer.from("b"); },
  });
  answer.write("The build is green again, Alex. And");
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(out, [{ audio: Buffer.from("a").toString("base64"), text: "The build is green again, Alex.", ms: 31 * 65 }]);
  more();
  answer.write(" the tests are, too.");
  await answer.done();
  assert.deepEqual(out.map((a) => a.text), ["The build is green again, Alex.", "", "And the tests are, too.", ""]);
  assert.deepEqual(turns, [["t1", undefined], ["t1", undefined]]);
});

test("what is there is said before a step, each text in its turn; one that fails leaves the next", async () => {
  const out = [], failed = [];
  const answer = createSpokenAnswer({
    turn: "t", heard: asIs, inPieces: () => false, onText: assert.fail, onError: (e) => failed.push(e.message), onAudio: (a) => out.push([a.text, a.ms]),
    speak: async function* ({ text }) { if (text.startsWith("Broken")) throw new Error("no voice"); yield Buffer.from("a"); },
  });
  answer.write("  \n");
  answer.write("One moment");
  answer.pause();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(out, [["One moment", undefined]], "no sentence ends there");
  answer.say("Broken it is, this one here.");
  answer.write("It was the **cache**.");
  await answer.done();
  assert.deepEqual(out, [["One moment", undefined], ["It was the cache.", undefined]]);
  assert.deepEqual(failed, ["no voice"]);
});

test("cut off, nothing more is made of the sentence, and the rest comes as text", async () => {
  let muted = false, made = 0;
  const out = [], texts = [];
  const answer = createSpokenAnswer({
    turn: "t", heard: asIs, unspoken: () => muted, inPieces: () => true, onText: (t) => texts.push(t), onError: assert.fail, onAudio: () => { out.push(1); muted = true; },
    speak: async function* () { for (;;) { made++; yield Buffer.from("a"); } },
  });
  answer.say("The first sentence is here for you. The second one follows it now.");
  await answer.done();
  assert.deepEqual([out.length, made, texts], [1, 2, ["The second one follows it now."]]);
});

test("still being written, a list and what announces it are never begun; a date and prose are", () => {
  const spoken = (text) => spokenSoFar(text, false).spoken;
  assert.equal(spoken("Easy. You need three things:"), "Easy. ");
  assert.equal(spoken("Easy. You need three things:\n\n1"), "Easy. ");
  assert.equal(spoken("Easy.\n- pot"), "Easy.\n");
  assert.deepEqual(spokenSoFar("Easy. You need three things:\n- potatoes\n", false), { spoken: "Easy. ", written: true });
  assert.equal(spoken("Easy.\n1. Octo"), "Easy.\n");
  assert.equal(spoken("Easy.\n1. October it is.\nAnd"), "Easy.\n1. October it is.\nAnd");
  assert.equal(spoken("You need three things: a pot"), "You need three things: a pot");
  assert.equal(spokenSoFar("You need three things:", true).spoken, "You need three things:");
});

test("the stream: a voice's pieces one after the other, then the hint instead of the list", async (t) => {
  const app = express();
  app.use(express.json());
  app.use("/api", createChatRouter({
    cfg: {}, remember() {}, inPieces: () => true, speakParts: async function* () { yield Buffer.from("a"); yield Buffer.from("b"); },
    ask: async (q, ctx) => { for (const w of "That is quick to make for the two of you. You need these things:\n\n- potatoes\n- onions\n".split(/(?<= )/)) { ctx.onTextDelta(w); await new Promise(setImmediate); } return { text: "x", toolsUsed: [], toolDetails: [] }; },
  }));
  const server = app.listen(0);
  t.after(() => server.close());
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/voice/ask-stream`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "How do I make a potato hash?", chatId: "test:pieces" }) });
  const events = (await res.text()).trim().split("\n").map((l) => JSON.parse(l)), audio = events.filter((e) => e.type === "audio");
  assert.deepEqual(audio.map((e) => [e.seq, e.text]), [[1, "That is quick to make for the two of you."], [2, ""], [3, writtenHint()], [4, ""]]);
  assert.ok(audio[0].ms > 0 && !("ms" in audio[1]));
  assert.equal(events.filter((e) => e.type === "latency" && e.stage === "firstAudio").length, 1);
});
