import test, { beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { getConfig } from "../../core/config.js";
import { useKeplers } from "../../assistant/keplers/current.js";
import { _forgetForTests, borrowable } from "../../assistant/keplers/voice.js";
import { speakers, speaksInPieces, synthesize, synthesizeParts } from "../../assistant/tts.js";
import { _useLocalTtsForTests } from "../../assistant/ttsLocal.js";
import { wavFromPcm } from "../../assistant/sttLocal.js";

const wav = (n) => Buffer.from(wavFromPcm(new Float32Array(n).fill(0.1), 24000));
const mine = wav(5), theirs = [wav(10), wav(20)];
let said, other;
beforeEach(() => {
  _forgetForTests();
  said = [];
  other = { connected: true, asked: [], play: async function* () { yield* theirs.map((b) => b.toString("base64")); } };
  _useLocalTtsForTests({ parts: async function* ({ text }) { said.push(text); yield mine; }, synthesize: async ({ text }) => { said.push(text); return mine; }, inPieces: () => false, problem: () => null, choices: () => [{ id: "small", label: "Small", language: "de" }] });
  useKeplers({
    all: () => [{ id: "work-id", name: "Work", connected: other.connected, about: { speaks: true, pieces: true, voices: [{ id: "tony", label: "Tony", language: "de" }] } }],
    stream: (id, does, input, opts) => { other.asked.push({ id, does, input, opts }); return other.play(input); },
  });
  getConfig().voice = { tts: { provider: "local", localVoice: "small", kepler: "work-id:tony" } };
});
afterEach(() => { delete getConfig().voice; useKeplers(null); _useLocalTtsForTests(null); });
const pieces = (what) => Array.fromAsync(synthesizeParts(what));

test("the other Kepler speaks, piece by piece or as one", async () => {
  assert.deepEqual(await pieces({ text: "hello", turn: "a" }), theirs);
  const { opts, ...asked } = other.asked[0];
  assert.deepEqual(asked, { id: "work-id", does: "voice", input: { text: "hello", voice: "tony", turn: "a" } });
  assert.ok(opts.firstMs <= 10_000);
  const one = await synthesize({ text: "hello" });
  assert.equal(one.length, 44 + 2 * 30, "both pieces in one WAV");
  assert.equal(speaksInPieces(), true);
  assert.deepEqual(said, []);
  assert.deepEqual(borrowable().map((o) => o.value), ["own", "work-id", "work-id:tony"]);
});

test("not there: this one speaks, and goes on with that answer in its own voice", async () => {
  other.connected = false;
  assert.deepEqual(await pieces({ text: "one", turn: "a" }), [mine]);
  assert.equal(speaksInPieces(), false);
  other.connected = true;
  assert.deepEqual(await pieces({ text: "two", turn: "a" }), [mine], "the same answer keeps its voice");
  assert.deepEqual(await pieces({ text: "three", turn: "b" }), theirs, "the next one has the other's");
  assert.deepEqual(said, ["one", "two"]);
});

test("it fails before the first sound: nothing is lost, and it is left alone for a while", async () => {
  other.play = async function* () { throw new Error("no answer within 8 s"); };
  assert.deepEqual(await pieces({ text: "one", turn: "a" }), [mine]);
  assert.deepEqual(await synthesize({ text: "two" }), mine);
  assert.equal(other.asked.length, 1);
  assert.deepEqual(said, ["one", "two"]);
});

test("an answer it speaks already is waited for longer than its first text", async () => {
  await pieces({ text: "one", turn: "a" });
  await pieces({ text: "two", turn: "a" });
  await pieces({ text: "three", turn: "b" });
  assert.deepEqual(other.asked.map((a) => a.opts.firstMs), [4_000, 12_000, 4_000]);
});

test("it breaks off in a sentence: no second voice says it again; as one sound this one says all of it", async () => {
  other.play = async function* () { yield theirs[0].toString("base64"); throw new Error("the line closed"); };
  assert.deepEqual(await pieces({ text: "one", turn: "a" }), [theirs[0]]);
  assert.deepEqual(said, []);
  assert.deepEqual(await pieces({ text: "and on", turn: "a" }), [mine], "the rest of the answer in its own voice");
  said = [];
  _forgetForTests();
  assert.deepEqual(await synthesize({ text: "two" }), mine);
});

test("nobody listens any more: the other one stops", async () => {
  let ended = false;
  other.play = async function* () { try { for (;;) yield theirs[0].toString("base64"); } finally { ended = true; } };
  for await (const _ of synthesizeParts({ text: "one", turn: "a" })) break;
  assert.equal(ended, true);
});

test("a session's own voice, a voice lent to another, and no voice at all stay here", async () => {
  assert.deepEqual(await pieces({ text: "one", speaker: "small" }), [mine]);
  assert.deepEqual(await pieces({ text: "two", own: true, quiet: true }), [mine]);
  getConfig().voice.tts.provider = "none";
  await assert.rejects(synthesize({ text: "three" }), /Speech output is off/);
  getConfig().voice.tts = { provider: "local", localVoice: "small" };
  assert.deepEqual(await pieces({ text: "four" }), [mine]);
  assert.equal(other.asked.length, 0);
});

test("one session has another Kepler's voice while this one speaks for the rest, and the other way round", async () => {
  getConfig().voice.tts.kepler = "own";
  const lent = speakers().voices.at(-1);
  assert.deepEqual(lent, { id: "kepler:work-id:tony", label: "Tony (Work)", language: "de" });
  assert.deepEqual(speakers({ own: true }).voices.map((v) => v.id), ["small"], "what is lent is not lent on");
  assert.deepEqual(await pieces({ text: "hello", speaker: lent.id }), theirs);
  assert.equal(speaksInPieces(lent.id), true);
  assert.deepEqual(await pieces({ text: "and the rest" }), [mine]);
  getConfig().voice.tts.kepler = "work-id:tony";
  assert.equal(speakers().standard, "Work: Tony");
  assert.deepEqual(await pieces({ text: "in my own", speaker: "small" }), [mine]);
  other.connected = false;
  assert.deepEqual(await pieces({ text: "away", speaker: lent.id }), [mine]);
});
