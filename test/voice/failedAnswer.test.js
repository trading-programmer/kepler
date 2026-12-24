// A spoken answer that fails (api/chat.js): it keeps no other voice waiting (assistant/floor.js), and what was written before is heard.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import createChatRouter from "../../api/chat.js";
import { floor } from "../../assistant/floor.js";

const app = express();
app.use(express.json());
let words = "";
app.use("/api", createChatRouter({
  cfg: {}, ask: async (q, ctx) => { if (words) ctx.onTextDelta(words); throw new Error("the model is not there"); }, inPieces: () => false,
  speakParts: async function* () { await new Promise((r) => setTimeout(r, 40)); yield Buffer.from("RIFF"); },
}));
const server = app.listen(0);
after(() => server.close());

async function ask() {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/voice/ask-stream`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "Tell me about sailing in the Baltic", chatId: "test:error" }),
  });
  return (await res.text()).trim().split("\n").map((l) => JSON.parse(l));
}

test("a spoken question that fails leaves the floor", async () => {
  const events = await ask();
  assert.deepEqual(events.at(-1), { type: "error", message: "the model is not there" });
  assert.equal(floor.free("pc"), true, "a notice may speak at once, not only after THINKS_MS");
});

test("it fails right after a sentence: that one is still heard, then the error; nothing is written to a closed stream", async () => {
  words = "The wind comes from the west. ";
  const events = (await ask()).filter((e) => e.type !== "latency" && e.type !== "transcript" && e.type !== "turn");
  await new Promise((r) => setTimeout(r, 100)); // its sound, come too late, ended the process
  assert.deepEqual(events.map((e) => [e.type, e.text ?? e.message]), [["audio", "The wind comes from the west."], ["error", "the model is not there"]]);
});
