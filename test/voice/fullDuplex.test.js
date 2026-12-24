// Full-duplex conversation (assistant/fullDuplex.js) and its server side (api/chat.js heard/unheard): the state
// machine, barge-in keeping only the heard part, partial transcripts, latency marks, and the interruption note
// reaching the model. Hardware is faked by the clock; the router's ask is a fake.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createConversation, cutIn, heardWords } from "../../assistant/fullDuplex.js";
import createChatRouter from "../../api/chat.js";

function clock() {
  let t = 1000;
  return { now: () => t, advance: (ms) => { t += ms; } };
}

test("a turn walks idle → listening → thinking → speaking → idle, partials replace", () => {
  const c = clock();
  const v = createConversation({ now: c.now });
  assert.equal(v.state, "idle");
  v.press();
  v.onPartial("wie wird das");
  v.onPartial("wie wird das Wetter morgen");
  assert.equal(v.partial, "wie wird das Wetter morgen");
  c.advance(1200);
  assert.equal(v.release("Wie wird das Wetter morgen?"), "Wie wird das Wetter morgen?");
  assert.equal(v.state, "thinking");
  v.onChunk("Morgen wird es sonnig.");
  c.advance(600);
  v.onPlayStart(2000);
  assert.equal(v.state, "speaking");
  c.advance(2000);
  v.onPlayDone();
  v.finish();
  assert.equal(v.state, "idle");
  const l = v.latency();
  assert.equal(l.speechToFirstAudio, 600);
  assert.equal(l.withinBudget.firstAudio, true);
});

test("an empty settle keeps the heard partial instead of dropping the turn", () => {
  const v = createConversation({ now: clock().now });
  v.press();
  v.onPartial("stopp, anders");
  assert.equal(v.release(""), "stopp, anders");
});

test("barge-in during speaking keeps the heard part and drops the queued rest from context", () => {
  const c = clock();
  const v = createConversation({ now: c.now });
  v.press();
  v.release("Erzähl mir vom Segeln");
  v.onChunk("Segeln ist Freiheit auf dem Wasser.");
  v.onChunk("Und die Ostsee ist dafür ideal.");
  v.onPlayStart(4000);
  c.advance(2000); // half of the first chunk heard
  const cut = v.bargeIn();
  assert.equal(v.state, "interrupted");
  assert.equal(cut.heard, "Segeln ist");
  assert.match(cut.unheard, /Ostsee ist dafür ideal/);
  const note = v.takeInterruptionNote();
  assert.match(note, /interrupted your previous answer/);
  assert.match(note, /do not assume the owner knows this part/);
  assert.equal(v.takeInterruptionNote(), "", "consumed once");
  assert.equal(v.latency().withinBudget.bargeInStop, true);
  v.press(); // the interrupting turn starts listening at once
  assert.equal(v.state, "listening");
});

test("barge-in while thinking hears nothing; idle barge-in is no interruption", () => {
  const v = createConversation({ now: clock().now });
  assert.equal(v.bargeIn(), null);
  v.press();
  v.release("Frage");
  const cut = v.bargeIn();
  assert.deepEqual([cut.heard, cut.unheard], ["", ""]);
  assert.match(v.takeInterruptionNote(), /before hearing any of it/);
});

test("heardWords cuts at a word boundary by playback share", () => {
  assert.equal(heardWords("one two three four", 0, 4000), "");
  assert.equal(heardWords("one two three four", 2000, 4000), "one two");
  assert.equal(heardWords("one two three four", 4000, 4000), "one two three four");
  assert.equal(heardWords("one two", 100, 0), "one two");
});

test("illegal transitions throw instead of being swallowed", () => {
  const v = createConversation({ now: clock().now });
  assert.throws(() => v.onPartial("x"), /partial transcript while idle/);
  assert.throws(() => v.release("x"), /no transition/);
  v.press();
  assert.throws(() => v.onChunk("x"), /answer chunk while listening/);
});

// The server side: heard/unheard become the interruption note in the model's question, latency stages stream.
// The stream synthesizes through assistant/tts.js itself: with a key on the machine it reached OpenAI. Empty, not
// deleted (test/setup.mjs): synthesis fails at once, offline, as on CI.
process.env.OPENAI_API_KEY = "";
process.env.ELEVENLABS_API_KEY = "";
let asked = null;
const app = express();
app.use(express.json());
app.use("/api", createChatRouter({
  cfg: {},
  ask: async (question, ctx) => {
    asked = question;
    ctx.onTextDelta("Kurz gesagt: ja, das geht. ");
    return { text: "Kurz gesagt: ja, das geht.", toolsUsed: [], toolDetails: [] };
  },
  remember: () => {},
  speak: async () => Buffer.from("mp3"),
}));
const server = app.listen(0);
after(() => server.close());

test("heard/unheard reach the model as an interruption note; latency stages stream", async () => {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/voice/ask-stream`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      text: "Und was ist mit der Ostsee?",
      chatId: "test:fullduplex",
      heard: "Segeln ist Freiheit auf dem Wasser.",
      unheard: "Die Ostsee ist dafür ideal.",
    }),
  });
  const events = (await res.text()).trim().split("\n").map((l) => JSON.parse(l));
  assert.match(asked, /interrupted your previous answer/);
  assert.match(asked, /Heard: "Segeln ist Freiheit/);
  assert.match(asked, /Not heard: "Die Ostsee/);
  assert.ok(asked.endsWith("Und was ist mit der Ostsee?"));
  const stages = events.filter((e) => e.type === "latency").map((e) => e.stage);
  // firstAudio joins them once TTS answers; no key here, so synthesis fails and no audio stage is claimed.
  assert.deepEqual(stages, ["transcript", "firstDelta"]);
  assert.equal(events.at(-1).type, "done");
});

test("F8 stops whatever sounds: an announcement beside an idle conversation, an answer with its stream", () => {
  const did = [];
  const press = (v, playing) => cutIn(v, { playing, stopPlayback: () => did.push("stop"), abortTurn: () => did.push("abort") });
  // the announcement runs past the conversation: nothing to interrupt there, but it must not talk into the open mic
  assert.equal(press(createConversation(), true), null);
  assert.deepEqual(did.splice(0), ["stop"]);
  assert.equal(press(createConversation(), false), null);
  assert.deepEqual(did.splice(0), [], "silence: nothing to stop");
  const v = createConversation();
  v.press();
  v.release("Wie wird das Wetter?");
  v.onChunk("Morgen scheint die Sonne.");
  v.onPlayStart(2000);
  assert.equal(press(v, true).unheard, "Morgen scheint die Sonne.");
  assert.deepEqual(did, ["abort", "stop"]);
});

test("a dictation that never started leaves listening through release, so the next press works", () => {
  const v = createConversation();
  v.press();
  assert.throws(() => v.finish(), /no transition/, "finish alone cannot leave listening");
  assert.equal(v.release(""), "");
  v.finish();
  assert.equal(v.state, "idle");
  v.press();
  assert.equal(v.state, "listening");
});

test("a stream the phone hung up on mid-answer still keeps the answer in the thread", async () => {
  let release, remembered;
  const gate = new Promise((r) => { release = r; });
  const kept = new Promise((r) => { remembered = r; });
  const cut = express();
  cut.use(express.json());
  cut.use("/api", createChatRouter({
    cfg: {},
    ask: async () => { await gate; return { text: "The deploy went through at 09:12.", toolsUsed: [], toolDetails: [] }; },
    remember: (chatId, entry) => remembered({ chatId, ...entry }),
    speak: async () => Buffer.from("mp3"),
  }));
  const srv = cut.listen(0);
  try {
    const ctrl = new AbortController();
    const res = await fetch(`http://127.0.0.1:${srv.address().port}/api/voice/ask-stream`, {
      method: "POST", headers: { "Content-Type": "application/json" }, signal: ctrl.signal,
      body: JSON.stringify({ text: "Did the deploy go through?", chatId: "test:hangup" }),
    });
    await res.body.getReader().read(); // the turn's id: the stream is open
    ctrl.abort(); // the phone hangs up: a barge-in, a dropped connection
    await new Promise((r) => setTimeout(r, 50));
    release();
    let timer;
    const entry = await Promise.race([kept, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("the answer was not kept")), 3000); })]);
    clearTimeout(timer);
    assert.deepEqual([entry.chatId, entry.question, entry.reply], ["test:hangup", "Did the deploy go through?", "The deploy went through at 09:12."]);
  } finally {
    srv.close();
  }
});

test("a sentence that comes in pieces is heard until its last piece is over, not only its first", () => {
  let t = 0;
  const v = createConversation({ now: () => t });
  v.press();
  v.release("How long does it take?");
  v.onChunk("It takes about ten minutes until all of it is done.");
  v.onPlayStart(3000); // what the stream said of the whole; the pieces after the first tell nothing
  t = 1500;
  const { heard, unheard } = v.bargeIn();
  assert.ok(heard.startsWith("It takes about") && unheard.endsWith("it is done."), `${heard} | ${unheard}`);
  v.press();
  v.release("And then?");
  v.onChunk("The first one.");
  v.onChunk("The second one.");
  v.onPlayStart(1000);
  v.onPlayStart(1000); // the next one starts: the one before is over
  assert.equal(v.bargeIn().heard, "The first one.");
});
