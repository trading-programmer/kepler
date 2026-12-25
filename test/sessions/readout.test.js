// Read aloud (assistant/sessionReadout.js): a turn's text summed up by the brain's model as Kepler says it, and that said
// in their voice — the summary and the speech come back for the chat to show and play.
import { test } from "node:test";
import assert from "node:assert/strict";
import { heardPart } from "../../assistant/heardAnswer.js";
import { createReadout, createTalk, sentencesOf } from "../../assistant/sessionReadout.js";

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

test("the session's own voice: a long answer is summed up in the first person and spoken as it is written, a short plain one said as it stands, nothing not at all", async () => {
  const asked = [], spoken = [], told = [];
  let write, finish;
  const { talk } = createTalk({
    ask: (args) => { asked.push(args); write = args.onDelta; return new Promise((r) => { finish = r; }); },
    speak: async function* (text) { spoken.push(text); yield Buffer.from("mp3"); },
  });
  assert.deepEqual(await Array.fromAsync(talk("")), []);
  assert.deepEqual(await Array.fromAsync(talk("42, and the build is green.")), [{ text: "42, and the build is green.", audio: "bXAz" }]);
  assert.equal(asked.length, 0);
  const said = talk("See `core/llm.js`.", { onText: (t) => told.push(t) });
  const first = said.next();
  write("I **fixed** the build and all tests");
  write(" are green. Shall I");
  assert.equal((await first).value.text, "I fixed the build and all tests are green."); // the second is not written yet
  assert.match(asked[0].systemInstruction, /first person/);
  finish("I **fixed** the build and all tests are green. Shall I push it?");
  assert.equal((await said.next()).value.text, "Shall I push it?");
  assert.equal((await said.next()).done, true);
  assert.equal(told.at(-1), "I fixed the build and all tests are green. Shall I push it?");
  const none = talk("x".repeat(300)).next();
  finish("  ");
  await assert.rejects(none, /nothing to say/i);
});

test("an answer written to be heard is spoken while it is written, word for word, up to the line", async () => {
  const spoken = [], told = [];
  let next;
  const written = (async function* () { for (;;) { const w = await new Promise((r) => { next = r; }); yield w; if (w.ended) return; } })();
  const { asWritten } = createTalk({ ask: () => assert.fail("nothing is summed up"), speak: async function* (text) { spoken.push(text); yield Buffer.from("mp3"); } });
  const said = asWritten(written, { onText: (t) => told.push(t) });
  const first = said.next();
  await new Promise(setImmediate);
  next({ text: "The **build** is green again, Alex. I bl", ended: false });
  assert.equal((await first).value.text, "The build is green again, Alex.");
  const second = said.next();
  await new Promise(setImmediate);
  next({ text: "The **build** is green again, Alex. I blame the builder, not the tests.\n\n---\n| test | ms |", ended: false });
  assert.equal((await second).value.text, "I blame the builder, not the tests.");
  assert.equal((await said.next()).done, true); // the rest is only read: no waiting for its end
  assert.equal(told.at(-1), "The build is green again, Alex. I blame the builder, not the tests.");
  const long = `The build is green. ${"It took a while, as builds do. ".repeat(12)}I blame the builder.`;
  assert.equal((await Array.fromAsync(asWritten([{ text: long, ended: true }]))).map((p) => p.text).join(" "), long);
});

test("a voice heard while it speaks gets two short sentences, then what is written by then as one paragraph, all of one turn", async () => {
  const spoken = [], turns = new Set();
  const { asWritten } = createTalk({ ask: () => assert.fail("nothing is summed up"), speak: async function* (text, { turn }) { spoken.push(text); turns.add(turn); yield Buffer.from("a"); yield Buffer.from("b"); }, inPieces: () => true });
  const s = (n) => `This is sentence number ${n}, and it goes on a little.`, many = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => s(from + i)).join(" ");
  const text = `${many(1, 3)}\n- a point without its full stop\n- ${many(4, 16)}`;
  const said = await Array.fromAsync(asWritten([{ text, ended: true }]));
  assert.equal(spoken[0], many(1, 2));
  assert.ok(spoken[1].startsWith(`${s(3)} a point without its full stop. ${s(4)}`));
  assert.ok(spoken.length === 3 && spoken.every((p) => p.length <= 650), String(spoken.map((p) => p.length)));
  assert.deepEqual(said.map((p) => !!p.text), [true, false, true, false, true, false]);
  assert.equal(turns.size, 1);
});

test("the paragraph waits until what is heard is nearly over, and goes then with what is there, the writer still at it", async () => {
  const wav = (ms) => { const n = 48 * ms, h = Buffer.alloc(44 + n); h.write("RIFF"); h.write("WAVEfmt ", 8); h.writeUInt32LE(16, 16); h.writeUInt32LE(48000, 28); h.write("data", 36); h.writeUInt32LE(n, 40); return h; };
  const spoken = [], t0 = Date.now();
  const { asWritten } = createTalk({ ask: () => assert.fail("nothing is summed up"), speak: async function* (text) { spoken.push([text, Date.now() - t0]); yield wav(4300); }, inPieces: () => true });
  const s = (n) => `This is sentence number ${n}, and it goes on a little.`;
  const written = (async function* () {
    yield { text: `${s(1)} ${s(2)} ${s(3)} Th`, ended: false };
    await new Promise((r) => setTimeout(r, 60));
    yield { text: `${s(1)} ${s(2)} ${s(3)} ${s(4)} Th`, ended: false };
    await new Promise(() => {}); // stalls
  })();
  const it = asWritten(written);
  await it.next();
  await it.next();
  assert.deepEqual(spoken.map(([t]) => t), [`${s(1)} ${s(2)}`, `${s(3)} ${s(4)}`]);
  assert.ok(spoken[1][1] - spoken[0][1] >= 250, "4.3 s to hear, asked for 4 s before their end");
});

test("a voice heard while it speaks begins with more than a short sentence: it would be over before the next is there", async () => {
  const go = async (inPieces, texts) => { const spoken = []; const { asWritten } = createTalk({ ask: () => assert.fail("nothing is summed up"), speak: async function* (text) { spoken.push(text); yield Buffer.alloc(44); }, inPieces: () => inPieces }); await Array.fromAsync(asWritten((async function* () { yield* texts; })())); return spoken; };
  const one = "That is a rather short one.", two = "The second is there a moment later, and it is a good deal longer than the first.", three = "And a third.";
  const texts = [{ text: `${one} The`, ended: false }, { text: `${one} ${two} An`, ended: false }, { text: `${one} ${two} ${three}`, ended: true }];
  assert.equal((await go(true, texts))[0], `${one} ${two}`);
  assert.deepEqual(await go(true, [{ text: one, ended: true }]), [one]); // all there is
  assert.equal((await go(false, texts))[0], one); // sentence by sentence: at once
});

test("what is heard: the words above the line, no code and no table; a line in code is none", () => {
  assert.deepEqual(heardPart("Done.\n\n---\n\nsrc/app.js"), { text: "Done.\n\n", over: true });
  assert.deepEqual(heardPart("Done."), { text: "Done.", over: false });
  assert.equal(heardPart("Look:\n```yaml\n---\na: 1\n```\n| a | b |\n|---|---|\nThat is all.").text.replace(/\s+/g, " "), "Look: That is all.");
  assert.deepEqual(heardPart("Look:\n```yaml\n---\na"), { text: "Look:\n", over: false }); // still being written
});

test("it is spoken sentence by sentence, a short one with the next, none cut at an abbreviation or a date", () => {
  assert.deepEqual(sentencesOf("Ja. Der Build ist grün und alle Tests laufen. Soll ich ihn jetzt pushen?"), ["Ja. Der Build ist grün und alle Tests laufen.", "Soll ich ihn jetzt pushen?"]);
  assert.deepEqual(sentencesOf("Das geht z. B. am 3. Januar noch ganz gut."), ["Das geht z. B. am 3. Januar noch ganz gut."]);
  assert.deepEqual(sentencesOf("Fertig."), ["Fertig."]);
  assert.deepEqual(sentencesOf("Der erste Weg ist der schnelle\nDer zweite ist der sichere"), ["Der erste Weg ist der schnelle", "Der zweite ist der sichere"]);
  assert.deepEqual(sentencesOf(""), []);
});
