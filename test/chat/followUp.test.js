// assistant/followUp.js — whether a spoken answer waits for the owner's reply: a question at its end at once, the rest
// as the model reads its last sentences.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createFollowUp } from "../../assistant/followUp.js";

function fake(reply) {
  const asked = [];
  const llm = async (args) => { asked.push(args); return { json: typeof reply === "boolean" ? { reply } : null, text: String(reply) }; };
  return { asked, expectsReply: createFollowUp({ llm, model: () => "fast-model" }) };
}

test("a question at the end waits for a reply at once, without asking a model", async () => {
  const f = fake(false);
  assert.equal(await f.expectsReply("Moved it to Thursday. Shall I tell the others?"), true);
  assert.equal(await f.expectsReply("Soll ich das so machen?“ "), true);
  assert.equal(f.asked.length, 0);
});

test("without a question mark the model reads the answer's last three sentences", async () => {
  const f = fake(true);
  assert.equal(await f.expectsReply("One. Two. Three. Four. Tell me which one you want."), true);
  assert.equal(f.asked[0].question, "Three. Four. Tell me which one you want.");
  assert.equal(f.asked[0].model, "fast-model");
  assert.equal(await fake(false).expectsReply("Done, the meeting is on Thursday."), false);
});

test("nothing said waits for nothing; a model answer without the verdict is an error", async () => {
  assert.equal(await fake(true).expectsReply("  "), false);
  await assert.rejects(fake("maybe").expectsReply("It is done."), /no \{"reply": true\|false\}/);
});
