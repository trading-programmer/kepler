// The small voices to start with (assistant/tinyVoice.js): phonemes as their tokens, a sentence too long for the model, the
// worker's answers and its end, and what comes with Kepler for each of them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import { TINY_VOICES, SAYS, createTinyVoice, short, tokensOf } from "../../assistant/tinyVoice.js";
import { pronunciation } from "../../assistant/ttsLocal.js";

const SYMBOLS = ["<pad>", "<bos>", "<eos>", "<sp>", "<unk>", ",", ".", "a", "aɪ", "ç", "d", "ts", "t", "s", "ɔ", "v"];
const names = (r) => r.tokens.map((n) => SYMBOLS[n]).join(" ");

test("phonemes as tokens: the longest first, the stress on the one it stands before, a gap between words only", () => {
  const r = tokensOf("tsvˈaɪ  da, ˌa.", SYMBOLS);
  assert.equal(names(r), "<bos> ts v aɪ <sp> d a , a . <eos>");
  assert.deepEqual(r.stress, [0, 0, 0, 1, 0, 0, 0, 0, 2, 0, 0]);
  assert.equal(names(tokensOf("c\u0327 wɒ ɔ\u0303 ʘa,,", SYMBOLS)), "<bos> ç <sp> v ɔ <sp> ɔ <sp> a , <eos>"); // decomposed, another's name for it, nasal, unknown
  assert.equal(tokensOf(" , .", SYMBOLS), null);
});

test("a sentence too long: cut after a comma, else between two words, else where it must be", () => {
  const cut = (s, max) => short(tokensOf(s, SYMBOLS), SYMBOLS, max).map(names);
  assert.deepEqual(cut("da da", 20), ["<bos> d a <sp> d a <eos>"]);
  assert.deepEqual(cut("da, da da", 9), ["<bos> d a , <eos>", "<bos> d a <sp> d a <eos>"]);
  assert.deepEqual(cut("da da", 6), ["<bos> d a <sp> <eos>", "<bos> d a <eos>"]);
  assert.deepEqual(cut("dadada", 6), ["<bos> d a d a <eos>", "<bos> d a <eos>"]);
});

test("the worker: each answer to its question, an error said, its end told to all who wait and who ask later", async () => {
  const worker = Object.assign(new EventEmitter(), { asked: [], unref() {}, terminate() { this.emit("exit", 1); }, postMessage(m) { this.asked.push(m); } });
  const voice = createTinyVoice({ files: { voice: "v" }, speaker: "F2", fullSpeed: async () => {}, start: (data) => { worker.data = data; return worker; } });
  assert.deepEqual([worker.data.files, worker.data.speaker], [{ voice: "v" }, "F2"]);
  const ready = voice.ready(), one = voice.say(["a"]), two = voice.say(["b"]), three = voice.say(["c"]);
  assert.deepEqual(worker.asked, [{ id: 1 }, { id: 2, phonemes: ["a"] }, { id: 3, phonemes: ["b"] }, { id: 4, phonemes: ["c"] }]);
  worker.emit("message", { id: 1 });
  worker.emit("message", { id: 3, error: "no such sound" });
  worker.emit("message", { id: 2, wav: new Uint8Array([1, 2]) });
  await ready;
  assert.deepEqual([...(await one)], [1, 2]);
  await assert.rejects(two, /no such sound/);
  assert.equal(voice.ended(), null);
  voice.stop();
  await assert.rejects(three, /the small voice ended: code 1/);
  assert.match(voice.ended(), /code 1/);
  await assert.rejects(voice.say(["d"]), /the small voice ended/);
});

test("a woman and a man in German and English, each with an example here, its files flat in its folder; the words read another way are well written", () => {
  assert.deepEqual(TINY_VOICES.map((v) => `${v.language} ${v.tiny.speaker}`), ["de F2", "de M2", "en F2", "en M2"]);
  for (const v of TINY_VOICES) {
    assert.equal(fs.readFileSync(new URL(`../../assistant/voiceEngine/voices/${v.id}.flac`, import.meta.url)).toString("latin1", 0, 4), "fLaC", v.id);
    for (const f of Object.values(v.model.files)) assert.ok(!f.file.includes("/") && /^[0-9a-f]{64}$/.test(f.sha256) && f.size > 0, f.file);
  }
  for (const entry of SAYS.de) assert.ok(pronunciation(entry), entry);
});
