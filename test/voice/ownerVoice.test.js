// Only the owner's voice (assistant/ownerVoice.js): the print made of their talking, and the gate that lets their speech
// through. The model is a fake: a voice is the level of its samples.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createOwnerVoice, createOwnerGate, speechOf } from "../../assistant/ownerVoice.js";

const FRAME = 512, MS = 32, ME = 0.5, TV = 0.2, QUIET = 0;
const tick = () => new Promise((r) => setImmediate(r));
const speech = (ms, level) => new Float32Array(Math.round(ms / MS) * FRAME).fill(level);
const vectorOf = (samples) => { const me = samples.filter((x) => x === ME).length / samples.length; return [me, 1 - me]; };

function voice(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-owner-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const opts = { file: path.join(dir, "owner-voice.json"), model: { status: () => ({ state: "ready" }) }, vad: () => ({ speech: (f) => f[0] !== QUIET }), embedder: { embed: async (s) => vectorOf(s), release() {} } };
  return { make: () => createOwnerVoice(opts), file: opts.file };
}

test("the owner talks for a while: their print is kept, only they pass, off and forgotten on their word", async (t) => {
  const { make, file } = voice(t), v = make();
  assert.equal(v.on(), false);
  await assert.rejects(v.set(true), (e) => e.status === 409);
  await assert.rejects(v.learn(speech(5000, ME), "phone"), (e) => e.status === 422 && /Too little speech/.test(e.message));
  assert.equal(v.on(), false);
  const s = await v.learn(speech(15_000, ME), "phone");
  assert.deepEqual([s.on, s.learned], [true, ["phone"]]);
  assert.equal(await v.owns(speech(1280, ME), 1280), true);
  assert.equal(await v.owns(speech(1280, TV), 1280), false);
  assert.deepEqual([await v.owns(speech(320, ME), 320), await v.owns(speech(320, TV), 320)], [true, false], "a short word by how loud it is");
  assert.equal(make().on(), true, "kept over a restart");
  assert.equal((await v.set(false)).on, false);
  assert.deepEqual((await v.forget()).learned, []);
  assert.equal(fs.existsSync(file), false);
});

test("a voice from farther off has to be more alike than one near the microphone", async (t) => {
  const { file } = voice(t);
  fs.writeFileSync(file, JSON.stringify({ on: true, prints: { phone: { print: [1, 0], least: 0.38, level: -17 } } }));
  const at = (x) => createOwnerVoice({ file, model: {}, embedder: { embed: async () => [x, Math.sqrt(1 - x * x)] } });
  const near = speech(1280, 0.15), far = speech(1280, 0.05); // -16 and -26 dB
  assert.deepEqual([await at(0.42).owns(near, 1280), await at(0.42).owns(far, 1280), await at(0.55).owns(far, 1280)], [true, false, true]);
  assert.deepEqual([await at(0.3).owns(speech(1280, 0.07), 1280, true), await at(0.2).owns(speech(1280, 0.07), 1280, true)], [true, false], "in the middle of their sentence they may get quieter, and less alike");
  assert.deepEqual([await at(0.33).owns(near, 1280), await at(0.33).owns(speech(960, 0.15), 960), await at(0.25).owns(speech(960, 0.15), 960)], [false, true, false], "a short piece is less alike");
});

test("for what only the owner may say the voice alone counts: no short word for being near, no lower bar for a brief one", async (t) => {
  const { file } = voice(t);
  fs.writeFileSync(file, JSON.stringify({ on: true, prints: { phone: { print: [1, 0], least: 0.3, level: -17 } } }));
  const at = (x) => createOwnerVoice({ file, model: {}, embedder: { embed: async () => [x, Math.sqrt(1 - x * x)] } });
  const sure = (x, ms, level = 0.15) => at(x).surely(speech(ms, level), ms);
  assert.deepEqual([await sure(0.9, 768), await sure(0.4, 960), await sure(0.4, 1600), await sure(0.5, 960), await sure(0.5, 960, 0.02)], [false, false, false, true, true]);
});

test("what the VAD adds after a word is no speech, a quieter word is", () => {
  const heard = speechOf({ speech: () => true });
  assert.deepEqual([ME, ME, 0.001, 0.001, 0.1].map((x) => heard(speech(MS, x))), [true, true, false, false, true]);
});

test("a recording of two voices is no print", async (t) => {
  const v = voice(t).make(), both = new Float32Array(FRAME * 480);
  for (let i = 0; i < both.length; i++) both[i] = Math.floor(i / (FRAME * 40)) % 2 ? ME : TV;
  await v.learn(both, "phone").then(() => assert.fail("learned"), (e) => assert.equal(e.status, 422));
});

// What comes out for pieces of [ms, level]: "me" and "tv" for speech let through, in ms.
async function through(pieces) {
  const out = [];
  const gate = createOwnerGate({ owns: async (s) => vectorOf(s)[0] > 0.5, onError: (e) => { throw e; }, out: (frame, o) => out.push({ level: frame[0], ...o }) });
  let n = 0;
  for (const [ms, level] of pieces) for (let i = 0; i < Math.round(ms / MS); i++) { gate.push(speech(MS, level), level !== QUIET, ++n); await tick(); }
  await tick();
  const ms = (level) => out.filter((f) => f.speech && f.level === Math.fround(level)).length * MS;
  return { me: ms(ME), tv: ms(TV), out, n };
}

test("the gate: the owner's speech goes through whole and in order, a short word too", async () => {
  const { me, out, n } = await through([[320, QUIET], [2560, ME], [640, QUIET], [320, ME], [2000, QUIET]]);
  assert.equal(me, 2880);
  assert.deepEqual(out.map((f) => f.tag), Array.from({ length: n }, (_, i) => i + 1));
});

test("the gate: a television is silence, for as long as it talks; the owner is heard over it, and it again is not", async () => {
  const alone = await through([[6400, TV], [640, QUIET]]);
  assert.deepEqual([alone.tv, alone.out.every((f) => f.level === QUIET)], [0, true]);
  const { me, tv } = await through([[4000, TV], [3200, ME], [5120, TV], [640, QUIET]]);
  assert.ok(me >= 2560, `${me} ms of the owner`);
  assert.ok(tv <= 1280, `${tv} ms of the television`);
});

test("the gate: after a long pause a few words are the owner's only while what they say is still to go on", async () => {
  for (const [open, heard] of [[true, 2880], [false, 2560]]) {
    let ms = 0;
    const gate = createOwnerGate({ owns: async (_, long, going) => going || long >= 1000, open: () => open, onError: (e) => { throw e; }, out: (_, o) => { if (o.speech) ms += MS; } });
    for (const [long, level] of [[2560, ME], [4000, QUIET], [320, ME], [640, QUIET]]) for (let i = 0; i < long / MS; i++) { gate.push(speech(MS, level), level !== QUIET, i); await tick(); }
    assert.equal(ms, heard, `open: ${open}`);
  }
});

test("the gate: a model that fails is told, and everyone is heard", async () => {
  const errors = [], out = [];
  const gate = createOwnerGate({ owns: async () => { throw new Error("no model"); }, onError: (e) => errors.push(e.message), out: (f, o) => out.push(o.speech) });
  for (let i = 0; i < 30; i++) { gate.push(speech(MS, ME), true, i); await tick(); }
  assert.equal(errors[0], "no model");
  assert.ok(out.length >= 25 && out.every(Boolean));
});
