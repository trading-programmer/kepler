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
