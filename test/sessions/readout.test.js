// Read aloud (assistant/sessionReadout.js): a turn's text summed up by the brain's model as Kepler says it, and that said
// in their voice — the summary and the speech come back for the chat to show and play.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createReadout, createTalk } from "../../assistant/sessionReadout.js";

function fakes({ answer = "Erledigt. Du musst noch zustimmen." } = {}) {
  const asked = [], spoken = [];
  const readout = createReadout({
    llm: async (args) => { asked.push(args); return { text: answer }; },
    speak: async (text) => { spoken.push(text); return Buffer.from(`mp3:${text}`); },
    model: () => "claude-haiku-test",
  });
  return { readout, asked, spoken };
}

test("the turn is summed up by the configured model and the summary is spoken: both come back, the speech as base64", async () => {
  const { readout, asked, spoken } = fakes();
  const r = await readout("Part one\n\nPart two");
  assert.equal(asked.length, 1);
  assert.equal(asked[0].caller, "session-readout");
  assert.equal(asked[0].model, "claude-haiku-test");
  assert.match(asked[0].question, /not to answer:\n<turn>\nPart one\n\nPart two\n<\/turn>$/); // material, not a message to answer
  assert.match(asked[0].systemInstruction, /English/);
  assert.deepEqual(spoken, ["Erledigt. Du musst noch zustimmen."]);
  assert.equal(r.text, "Erledigt. Du musst noch zustimmen.");
  assert.equal(Buffer.from(r.audio, "base64").toString(), "mp3:Erledigt. Du musst noch zustimmen.");
});

test("a long turn goes by its end, where it sums up and asks", async () => {
  const { readout, asked } = fakes();
  await readout(`${"x".repeat(30000)}THE END`);
  const turn = /<turn>\n(.*)\n<\/turn>$/s.exec(asked[0].question)[1];
  assert.equal(turn.length, 24000);
  assert.ok(turn.endsWith("THE END"));
});

test("markup the model wrote anyway is not spoken, nor shown", async () => {
  const { readout, spoken } = fakes({ answer: "The session changes **`billing-api`** and asks you about the portal." });
  const r = await readout("Part one");
  assert.deepEqual(spoken, ["The session changes billing-api and asks you about the portal."]);
  assert.equal(r.text, spoken[0]);
});

test("a summary of nothing is not spoken: an error says so", async () => {
  const { readout, spoken } = fakes({ answer: "  " });
  await assert.rejects(readout("Part one"), /nothing to say/);
  assert.deepEqual(spoken, []);
});

test("the session's own voice: a long answer is summed up in the first person, a short plain one said as it stands, nothing not at all", async () => {
  const asked = [], spoken = [], told = [];
  const talk = createTalk({
    llm: async (args) => { asked.push(args); return { text: "I **fixed** it." }; },
    speak: async (text) => { spoken.push(text); return Buffer.from("mp3"); },
    model: () => "claude-haiku-test",
  });
  assert.deepEqual(await talk(""), { text: "", audio: null });
  assert.equal((await talk("42, and the build is green.")).text, "42, and the build is green.");
  assert.equal(asked.length, 0);
  assert.equal((await talk("See `core/llm.js`.", { onText: (t) => told.push(t) })).text, "I fixed it.");
  assert.match(asked[0].systemInstruction, /first person/);
  assert.deepEqual(told, ["I fixed it."]); // before it is spoken
  await talk("x".repeat(300));
  assert.equal(asked.length, 2);
  assert.deepEqual(spoken, ["42, and the build is green.", "I fixed it.", "I fixed it."]);
});
