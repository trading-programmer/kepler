// An answer that fails, or a turn with nothing to say, keeps no other voice waiting (assistant/floor.js, api/chat.js, api/sessions.js).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import createChatRouter from "../../api/chat.js";
import { floor } from "../../assistant/floor.js";

const app = express();
app.use(express.json());
app.use("/api", createChatRouter({ cfg: {}, ask: async () => { throw new Error("the model is not there"); } }));
const server = app.listen(0);
after(() => server.close());

test("a spoken question that fails leaves the floor", async () => {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/voice/ask-stream`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "Tell me about sailing in the Baltic", chatId: "test:error" }),
  });
  const events = (await res.text()).trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(events.at(-1), { type: "error", message: "the model is not there" });
  assert.equal(floor.free("pc"), true, "a notice may speak at once, not only after THINKS_MS");
});
