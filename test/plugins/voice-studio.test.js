// The Voice studio (plugins/voice-studio): which seconds of a recording make an example, who is who in it, and a project's
// way from the recording to a voice of Kepler's. The models are stand-ins: a frame's first sample says who speaks.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { VAD_FRAME, pcmFromWav, wavFromPcm } from "../../assistant/sttLocal.js";
import { createEar, languageOf, peopleOf, phrasesOf, stretchesOf } from "../../plugins/voice-studio/lib/listen.js";
import { createStudio } from "../../plugins/voice-studio/lib/studio.js";
import { HIGH, exampleOf, levelled, lower } from "../../plugins/voice-studio/lib/sound.js";

const FRAME_S = VAD_FRAME / 16_000, frames = (s) => Math.round(s / FRAME_S);
// [seconds, loudness] pairs as 48 kHz samples: a buzz that loud, 0 a pause with a little of the room.
const sound = (...parts) => {
  const out = [];
  for (const [s, level] of parts) for (let i = 0, n = frames(s) * VAD_FRAME * 3; i < n; i++) out.push((i % 300 < 150 ? 1 : -1) * (level || 0.0005));
  return Float32Array.from(out);
};
const LOW = 0.1, HIGH_ONE = 0.3; // two people, told apart by how loud they are
const loudOf = (x) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
const ear = (over = {}) => createEar({
  vad: () => ({ speech: (f) => loudOf(f) > 0.02 }), words: async () => "Das ist ein ganzer Satz, und er ist lang genug.",
  embed: async (x) => (loudOf(x) > 0.2 ? [1, 0] : [0, 1]), voiceOnly: async (x) => x, ...over,
});

test("phrases from pause to pause, a long one cut where it is quietest; stretches as long as an example", () => {
  const speech = [...Array(frames(5)).fill(true), ...Array(frames(1)).fill(false), ...Array(frames(12)).fill(true)], loud = speech.map((s) => (s ? -20 : -60));
  const quiet = frames(6) + frames(5);
  loud[quiet] = -40;
  const phrases = phrasesOf(speech, loud);
  assert.deepEqual(phrases.map((p) => p.cut), [false, true, true]);
  assert.equal(phrases[1].to, quiet);
  const found = stretchesOf(phrases, speech, loud);
  assert.ok(found.length >= 3 && found.every((c) => c.seconds >= 3.6 && c.seconds <= 8.5));
  assert.ok(found.find((c) => c.from === 0).score > found.find((c) => c.from === quiet).score, "a whole phrase before a cut one");
});

test("short sentences far apart are put together, but not across a minute", () => {
  const talk = (gap) => { const speech = []; for (let i = 0; i < 3; i++) speech.push(...Array(frames(2)).fill(true), ...Array(frames(gap)).fill(false)); const loud = speech.map((s) => (s ? -20 : -60)); return stretchesOf(phrasesOf(speech, loud), speech, loud); };
  assert.ok(talk(2).some((c) => c.of?.length === 2));
  assert.deepEqual(talk(20), []);
});

test("who is who: alike stretches are one person, the one who talks most first, an extra's one word nobody", () => {
  const s = (voice, seconds, clean = 30) => ({ voice, seconds, clean }), A = [1, 0], B = [0, 1], C = [-1, 0];
  assert.deepEqual(peopleOf([s(A, 4), s(B, 6), s(B, 6), s([0.9, 0.43], 5), s(C, 4)]).map((p) => p.seconds), [12, 9]);
  assert.equal(peopleOf([s(A, 4)]).length, 1);
});

test("the language by its small words", () => assert.deepEqual([languageOf("Das ist ja nicht zu glauben"), languageOf("It is what it is and that was it")], ["de", "en"]));

test("an example is as loud as Kepler's voices and begins and ends in silence", () => {
  const x = levelled(sound([1, 0.01], [1, 0.02]));
  assert.ok(Math.abs(loudOf(x) - 0.5) < 0.01);
  assert.ok(Math.abs(x[0]) < 0.001 && Math.abs(x.at(-1)) < 0.001);
  const example = exampleOf(x);
  assert.ok(example.length - x.length > 0.3 * HIGH && example.subarray(x.length).every((v) => v === 0), "and a moment of silence after it");
  assert.equal(lower(new Float32Array(48_000)).length, 16_000);
});

test("nobody talks, or hardly: said in plain words", async () => {
  await assert.rejects(ear().scan(sound([10, 0])), (e) => e.plain && /nobody talking/.test(e.message));
  await assert.rejects(ear().scan(sound([2, LOW], [10, 0])), /only 2 seconds/);
});

test("two people: each heard on their own; the picked one's places with their words, twice where there is music under them", async () => {
  const high = sound([5, LOW], [1.5, 0], [6, HIGH_ONE], [1.5, 0], [5, LOW], [1.5, 0], [7, HIGH_ONE], [1, 0]);
  const e = ear(), found = await e.scan(high);
  assert.deepEqual(found.people.map((p) => [p.id, p.seconds]), [["p1", 13], ["p2", 10]]);
  const r = await e.choose(high, found, "p1");
  assert.deepEqual([r.language, r.clips.map((c) => c.id)], ["de", ["c1", "c2"]]);
  assert.ok(r.clips.every((c) => c.words.endsWith(".") && c.to - c.from > 5));
  // Not clean, and half of it goes with the music.
  const noisy = { stretches: found.stretches.map((c) => ({ ...c, clean: 15 })) };
  assert.deepEqual((await ear({ voiceOnly: async (x) => x.map((v) => v / 2) }).choose(high, noisy, "p2")).clips.map((c) => [c.id, !!c.apart]), [["c1", false], ["c1v", true], ["c2", false], ["c2v", true]]);
  assert.deepEqual((await ear().choose(high, noisy, "p2")).clips.map((c) => c.id), ["c1", "c2"], "nothing to take out");
  await assert.rejects(ear({ words: async () => "la la" }).choose(high, found, "p1"), /cannot make out the words/);
});

// ── a project ──
function setup(t, { people = 1, engine = {}, tell, now, looksMs } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-studio-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const said = [], denoiser = path.join(root, "denoiser.onnx"), sample = new Float32Array(4800).fill(0.2), log = { error() {} };
  fs.writeFileSync(denoiser, "model");
  const clip = (id, more) => ({ id, from: 0, to: 6, words: `Worte ${id}.`, is: null, ...more, sound: sample });
  const make = () => createStudio({
    dir: path.join(root, "projects"), voices: path.join(root, "voices"), denoiser: () => denoiser, log, tell, now, looksMs,
    cleaner: { clean: async (wav) => wav }, decode: async (_, to) => fs.writeFileSync(to, wavFromPcm(sample, HIGH)),
    ear: {
      scan: async () => ({ said: 30, stretches: [{ who: "p1" }], people: Array.from({ length: people }, (_, i) => ({ id: `p${i + 1}`, seconds: 20 - i, sound: sample })) }),
      choose: async (_, scan, who) => ({ language: "de", notes: [], whose: sample, clips: [clip(`c1`, { is: who }), clip("c1v", { apart: true })] }),
    },
    engine: () => ({ absent: () => null, async* parts(text, turn, voice) { said.push({ text, ...voice }); yield wavFromPcm(sample, HIGH); }, ...engine }),
  });
  return { root, make, said };
}
const settled = async (studio, id) => { for (let i = 0; i < 200 && studio.shown(id).takes.some((t) => ["waiting", "speaking"].includes(t.state)); i++) await new Promise((r) => setTimeout(r, 5)); return studio.shown(id); };

test("from the recording to a voice of Kepler's, and out again", async (t) => {
  const { root, make, said } = setup(t), studio = make();
  assert.throws(() => studio.open({ name: "x", consent: false }), (e) => e.status === 400);
  const { id, upload } = studio.open({ name: "me.m4a", consent: true });
  fs.writeFileSync(upload, "recording");
  await studio.listen(id);
  const s = await settled(studio, id);
  assert.deepEqual([s.step, s.takes.map((x) => [x.clip, x.state]), fs.existsSync(upload)], ["pick", [["c1", "ready"], ["c1v", "ready"]], false]);
  assert.match(said[0].text, /angeschaut/);
  studio.again(id, { clip: "c1v", pace: 0.93, guide: 9, clean: true, text: " Hallo. " });
  await settled(studio, id);
  assert.deepEqual([said[2].text, said[2].pace, said[2].guide, said[2].words, path.basename(said[2].sound)], ["Hallo.", 0.93, 3, "Worte c1v.", "c1v.wav"]);
  assert.throws(() => studio.again(id, { clip: "../c1" }), (e) => e.status === 400);
  const take = studio.shown(id).takes[2].id;
  assert.throws(() => studio.keep(id, { take, name: "  !? " }), /Give your voice a name/);
  assert.equal(studio.keep(id, { take, name: "Jörg Süß" }).step, "done");
  const at = path.join(root, "voices", "joerg-suess-studio"), live = JSON.parse(fs.readFileSync(path.join(at, "live.json"), "utf8"));
  assert.deepEqual([live.label, live.language, live.words, live.pace, live.guide, live.clean], ["Jörg Süß", "de", "Worte c1v.", 0.93, 3, "denoiser.onnx"]);
  for (const f of [live.sound, live.whose, live.clean]) assert.ok(fs.existsSync(path.join(at, f)), f);
  assert.match(live.consent.said, /my own voice/);
  assert.throws(() => studio.keep(id, { take, name: "Jörg Süß" }), (e) => e.status === 409);
  assert.equal(studio.undo(id).step, "pick");
  assert.equal(fs.existsSync(at), false);
  studio.drop(id);
  assert.throws(() => studio.shown(id), (e) => e.status === 404);
  assert.deepEqual(fs.readdirSync(path.join(root, "projects")), []);
});

test("several people: the owner picks, and may pick another", async (t) => {
  const { make } = setup(t, { people: 2 }), studio = make(), { id } = studio.open({ name: "film", consent: true });
  await studio.listen(id);
  assert.deepEqual([studio.shown(id).step, studio.shown(id).people.length], ["who", 2]);
  await assert.rejects(studio.pick(id, "p9"), (e) => e.status === 400);
  await studio.pick(id, "p2");
  assert.deepEqual([(await settled(studio, id)).step, studio.shown(id).clips[0].is], ["pick", "p2"]);
  await studio.pick(id, "p1");
  assert.deepEqual([(await settled(studio, id)).clips[0].is, studio.shown(id).takes.length], ["p1", 2]);
});

test("a restart: a version still to be spoken is, an old project goes; one that fails says so", async (t) => {
  let hang = true;
  const { root, make } = setup(t, { engine: { async* parts(text) { if (hang) await new Promise(() => {}); if (text === "break") throw new Error("no memory"); yield wavFromPcm(new Float32Array(480).fill(0.1), HIGH); } } });
  const before = make(), { id } = before.open({ name: "me", consent: true });
  await before.listen(id);
  assert.equal(before.shown(id).takes.every((x) => x.state !== "ready"), true);
  hang = false;
  const old = path.join(root, "projects", "0123456789abcdef"), other = path.join(root, "projects", "mine");
  fs.mkdirSync(old);
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(old, "project.json"), JSON.stringify({ at: "2026-01-01T00:00:00Z", step: "pick", takes: [] }));
  const after = make();
  after.restore();
  assert.deepEqual([fs.existsSync(old), fs.existsSync(other)], [false, true], "only projects");
  assert.deepEqual((await settled(after, id)).takes.map((x) => x.state), ["ready", "ready"]);
  after.again(id, { clip: "c1", text: "break" });
  assert.deepEqual([(await settled(after, id)).takes[2].state, after.shown(id).takes[2].error], ["failed", "This one did not work out."]);
  assert.equal(pcmFromWav(fs.readFileSync(path.join(after.folder(id), `${after.shown(id).takes[0].id}.wav`))).sampleRate, HIGH);
});

test("begun on the phone: listed there while it is made, and the owner called once, when it is their turn and nobody looks", async (t) => {
  let clock = 1_000_000;
  const calls = [], { make } = setup(t, { now: () => clock, tell: (s, call) => calls.push([s.step, call]) }), studio = make();
  const { id } = studio.open({ name: "me", consent: true, from: "phone" }), pc = studio.open({ name: "at the computer", consent: true });
  studio.call(id, "  Anna ");
  await studio.listen(id);
  assert.deepEqual(studio.making().map((m) => [m.id, m.called, m.step, m.of]), [[id, "Anna", "pick", 2]], "the computer's own are not in the phone's list");
  await settled(studio, id);
  assert.deepEqual(calls.filter(([, call]) => call), [["pick", true]]);
  assert.deepEqual(studio.making()[0], { id, called: "Anna", step: "pick", ready: 2, of: 2, turn: true, unseen: true });
  assert.equal(studio.look(id).unseen, false);
  studio.again(id, { clip: "c1" });
  await settled(studio, id);
  assert.equal(calls.filter(([, call]) => call).length, 1, "a version the owner asked for calls nobody");
  studio.keep(id, { take: studio.shown(id).takes[0].id, name: "Anna" });
  assert.deepEqual(studio.making(), []);
  studio.drop(pc.id);
  const seen = studio.open({ name: "again", consent: true, from: "phone" });
  studio.look(seen.id);
  clock += 1000;
  await studio.listen(seen.id);
  await settled(studio, seen.id);
  assert.deepEqual([studio.making()[0].turn, studio.making()[0].unseen], [true, false], "someone looks at it");
});

test("a restart while it listens: it listens again; while the one picked is prepared: that goes on", async (t) => {
  const { root, make } = setup(t, { people: 2 }), before = make(), { id, upload } = before.open({ name: "me", consent: true, from: "phone" });
  fs.writeFileSync(upload, "recording");
  before.listen(id).catch(() => {}); // cut off: only what is on the disk by now counts
  const cut = fs.readFileSync(path.join(root, "projects", id, "project.json"), "utf8");
  assert.equal(JSON.parse(cut).step, "listening");
  const until = async (studio, step) => { for (let i = 0; i < 200 && studio.shown(id).step !== step; i++) await new Promise((r) => setTimeout(r, 5)); return studio.shown(id).step; };
  assert.equal(await until(before, "who"), "who");
  fs.writeFileSync(upload, "recording");
  fs.writeFileSync(path.join(root, "projects", id, "project.json"), cut);
  const after = make();
  after.restore();
  assert.equal(await until(after, "who"), "who");
  const file = path.join(root, "projects", id, "project.json");
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), step: "listening", who: "p2" }));
  const third = make();
  third.restore();
  assert.equal(await until(third, "pick"), "pick");
  assert.equal((await settled(third, id)).clips[0].is, "p2");
});

test("not one version spoken: it failed, and says so; a person that does not work out is asked for again", async (t) => {
  let short = true;
  const calls = [], { make } = setup(t, { people: 2, tell: (s, call) => call && calls.push([s.step, !!s.note]), engine: { async* parts() { if (short) throw new Error("no memory"); yield wavFromPcm(new Float32Array(480).fill(0.2), HIGH); } } }), studio = make(), { id } = studio.open({ name: "me", consent: true, from: "phone" });
  await studio.listen(id);
  await studio.pick(id, "p1");
  await settled(studio, id);
  assert.equal(studio.shown(id).step, "failed");
  assert.match(studio.shown(id).note, /not speak a single version/);
  assert.deepEqual(calls, [["who", false], ["failed", true]]);
  short = false;
  studio.retry(id);
  assert.deepEqual([(await settled(studio, id)).step, studio.shown(id).takes.every((x) => x.state === "ready"), calls.length], ["pick", true, 3]);
  assert.throws(() => studio.retry(id), (e) => e.status === 400);
});

test("the phone locked just before it is ready: the owner is called a moment later; who still looks is not", async (t) => {
  for (const looks of [false, true]) {
    let clock = 0; // its own time: a slow computer takes longer to get there than a look counts
    const calls = [], { make } = setup(t, { looksMs: 400, now: () => ++clock, tell: (s, call) => call && calls.push(s.step) }), studio = make(), { id } = studio.open({ name: "me", consent: true, from: "phone" });
    studio.look(id);
    await studio.listen(id);
    await settled(studio, id);
    assert.deepEqual(calls, [], "it was looked at a moment ago");
    if (looks) studio.look(id);
    await new Promise((done) => setTimeout(done, 500));
    assert.deepEqual([calls, studio.making()[0].unseen], looks ? [[], false] : [["pick"], true]);
  }
});

test("one page each: without the phone's app its pages register nothing, in it the computer's do not", () => {
  const ui = (name) => fs.readFileSync(new URL(`../../plugins/voice-studio/ui/${name}`, import.meta.url), "utf8");
  const stations = (window) => { vm.runInNewContext(`${ui("studio.js")}\n${ui("phone.js")}`, { window, console: { warn() {} }, fetch: async () => { throw new Error("offline"); } }); return window.got; };
  const orbit = () => { const got = []; return { got, KeplerOrbit: { registerStation: (s) => { got.push(s); return { refresh() {} }; }, on() {} } }; };
  assert.deepEqual(stations(orbit()).map((s) => [s.title, !!s.touch]), [["Voice studio", false]]);
  const [phone, ...more] = stations({ ...orbit(), keplerApp: { record: null } });
  assert.deepEqual([phone.title, phone.touch(), more], ["Voice", null, []], "and no line of its own before the server answered");
  assert.deepEqual(stations({ got: [] }), [], "nor outside the orbit");
});
