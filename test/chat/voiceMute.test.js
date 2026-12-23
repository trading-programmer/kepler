// A spoken answer muted from the phone (api/chat.js POST /voice/mute): the rest comes as text, nothing more is
// synthesized (a muted answer reaches no TTS, so this test reaches no OpenAI).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import createChatRouter from "../../api/chat.js";

let release;
const gate = new Promise((r) => { release = r; });
const app = express();
app.use(express.json());
app.use("/api", createChatRouter({
  cfg: {},
  ask: async (question, ctx) => {
    await gate;
    ctx.onTextDelta("The first sentence is here. The second one follows it. ");
    return { text: "", toolsUsed: [], toolDetails: [] };
  },
}));
const server = app.listen(0);
after(() => server.close());
const base = () => `http://127.0.0.1:${server.address().port}/api`;
const mute = (turnId) => fetch(`${base()}/voice/mute`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ turnId }) });

test("muted, the rest of the answer comes as text and no audio", async () => {
  const res = await fetch(`${base()}/voice/ask-stream`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "Tell me about sailing in the Baltic", chatId: "test:mute" }) });
  const events = [];
  let rest = "";
  for await (const chunk of res.body) {
    rest += Buffer.from(chunk).toString();
    let nl;
    while ((nl = rest.indexOf("\n")) >= 0) {
      const ev = JSON.parse(rest.slice(0, nl));
      rest = rest.slice(nl + 1);
      events.push(ev);
      if (ev.type === "turn") {
        assert.equal((await mute(ev.id)).status, 200);
        release();
      }
    }
  }
  assert.equal(events[0].type, "turn");
  assert.deepEqual(events.filter((e) => e.type === "audio"), []);
  assert.match(events.filter((e) => e.type === "text").map((e) => e.text).join(" "), /The first sentence is here\. The second one follows it\./);
  assert.equal(events.at(-1).type, "done");
  assert.equal((await mute(events[0].id)).status, 404, "over: no answer under way with it");
});

test("asked quiet, the answer comes as text from the start", async () => {
  const res = await fetch(`${base()}/voice/ask-stream`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "Tell me about sailing in the Baltic", chatId: "test:quiet", quiet: true }) });
  const events = (await res.text()).trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(events.filter((e) => e.type === "audio"), []);
  assert.match(events.filter((e) => e.type === "text").map((e) => e.text).join(" "), /The first sentence is here\./);
});

test("what the session says while it works is out at once, however short, and not again with the answer", async () => {
  let heard;
  const out = new Promise((r) => { heard = r; });
  const app = express();
  app.use(express.json());
  app.use("/api", createChatRouter({
    cfg: {},
    ask: async (question, ctx) => {
      ctx.onTextDelta("Good question, that one takes a look. ");
      ctx.onTextDelta("One moment");
      ctx.onSaid();
      const waited = await Promise.race([out.then(() => "out"), new Promise((r) => setTimeout(r, 2000, "still held back"))]);
      ctx.onTextDelta(`\n\nIt was ${waited}.`);
      return { text: `Good question, that one takes a look.\n\nOne moment\n\nIt was ${waited}.`, toolsUsed: [], toolDetails: [] };
    },
  }));
  const own = app.listen(0);
  try {
    const res = await fetch(`http://127.0.0.1:${own.address().port}/api/voice/ask-stream`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "Can it tell two names apart in the Baltic", chatId: "test:said", quiet: true }) });
    let all = "";
    for await (const chunk of res.body) {
      all += Buffer.from(chunk).toString();
      if (all.includes("One moment")) heard();
    }
    const events = all.trim().split("\n").map((l) => JSON.parse(l));
    assert.deepEqual(events.filter((e) => e.type === "text").map((e) => e.text), ["Good question, that one takes a look.", "One moment", "It was out."]);
  } finally { own.close(); }
});

test("put through to a session: the stream names it and its voice, says all it says, and the talk goes on; nothing of it is the assistant's", async () => {
  const app = express(), kept = [];
  const { sessionTalk } = await import("../../assistant/sessionTalk.js"), { through } = sessionTalk;
  sessionTalk.through = (place) => (place === "room:1" ? { title: "Lights" } : null);
  app.use(express.json());
  app.use("/api", createChatRouter({
    cfg: {}, remember: (...a) => kept.push(a),
    ask: async (question, ctx) => {
      ctx.onLine({ session: "Lights", kepler: null, speaker: "clara" });
      ctx.onTextDelta(`At ${ctx.place}, called ${ctx.fresh}. `);
      return { text: "x", toolsUsed: [], toolDetails: [], via: "through", more: false };
    },
  }));
  const own = app.listen(0);
  try {
    const res = await fetch(`http://127.0.0.1:${own.address().port}/api/voice/ask-stream`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "Tell me about sailing in the Baltic", chatId: "dashboard:owner", quiet: "1", place: "room:1", fresh: "1" }) });
    const events = (await res.text()).trim().split("\n").map((l) => JSON.parse(l)), of = (type) => events.filter((e) => e.type === type);
    assert.deepEqual(of("through"), [{ type: "through", session: "Lights", kepler: null, speaker: "clara" }]);
    assert.deepEqual(of("connected"), [{ type: "connected", session: "Lights", kepler: null, lasting: false }]);
    assert.deepEqual([of("text")[0].text, of("expects_reply")[0].reply, kept], ["At room:1, called true.", true, []]);
  } finally { own.close(); sessionTalk.through = through; }
});
