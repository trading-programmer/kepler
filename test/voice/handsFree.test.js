// Hands-free (assistant/handsFree.js): the page's audio in, what was heard into the session. The voice detection and the
// recognition are fakes: a loud frame is speech, the texts come in the order the test gives them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHandsFree, commandOf, isEcho, isHush } from "../../assistant/handsFree.js";

const tick = () => new Promise((r) => setTimeout(r, 5));
const FRAME = 512; // 32 ms
const audio = (ms, loud) => { const b = Buffer.alloc(Math.round(ms / 32) * FRAME * 2); if (loud) for (let i = 0; i < b.length; i += 2) b.writeInt16LE(9000, i); return b; };

const EVERYONE = { on: () => false, release() {} };
const DONE = { open() {}, done: async () => true, close() {} };
async function setup(texts, { key = "k1", endMs, owner = EVERYONE, turnEnd = DONE, before = () => {} } = {}) {
  const sent = [], how = [], stopped = [], taken = [];
  const hands = createHandsFree({
    send: (key, text, client, known) => { sent.push([key, text, client]); how.push(known); }, interrupt: async (k) => { stopped.push(k); }, onTaken: (k) => taken.push(k), owner, turnEnd,
    engine: () => ({ warm: async () => {}, vad: () => ({ speech: (f) => Math.abs(f[0]) > 0.1 }) }),
    transcribe: async () => texts.shift() ?? "", pauseMs: () => 500, endMs,
  });
  before(hands);
  await hands.open(key, { id: "mic", client: "pc" });
  // ms of speech or quiet, in pieces of 128 ms as the page sends them; what happened, in order.
  const hear = async (ms, loud, opts) => {
    const events = [];
    for (let left = ms; left > 0; left -= 128) { events.push(...hands.push(key, "mic", audio(Math.min(left, 128), loud), opts).events); await tick(); }
    return events;
  };
  return { hands, hear, sent, how, stopped, taken };
}
const types = (events) => events.map((e) => e.type);

test("what the owner says goes into the session once they are quiet; a pause in it does not send, more words after it are the next message", async () => {
  const { hear, sent, how } = await setup(["Schau dir", "Schau dir den Build an", "und die Tests"]); // the whole of it again with each stretch
  assert.deepEqual(types(await hear(960, true)), ["speech"]);
  assert.deepEqual(await hear(800, false), [{ type: "text", text: "Schau dir" }]);
  await hear(960, true);
  assert.deepEqual(sent, []);
  const end = await hear(2432, false);
  assert.deepEqual(types(end), ["text", "sent"]);
  assert.deepEqual(sent, [["k1", "Schau dir den Build an", "pc"]]);
  assert.equal(await how[0].sure(), "none", "no filter: it may be anybody's voice");
  assert.ok(how[0].began <= Date.now() && how[0].began > Date.now() - 60_000);
  await hear(960, true);
  await hear(2432, false);
  assert.equal(sent[1][1].toLowerCase(), "und die tests");
});

test("a thought that is not finished waits longer for the rest, which joins it; what is finished goes as before", async () => {
  const asked = [], open = new Set(["Die müssen."]);
  const { hear, sent } = await setup(["Die müssen.", "Die müssen am Stück kommen.", "Die müssen.", "Gut."], { turnEnd: { ...DONE, done: async (t) => { asked.push(t); return !open.has(t); } } });
  await hear(960, true);
  await hear(12_800, false);
  assert.deepEqual(sent, []);
  await hear(960, true);
  await hear(2432, false);
  assert.deepEqual([asked, sent.map((s) => s[1])], [["Die müssen.", "Die müssen am Stück kommen."], ["Die müssen am Stück kommen."]]);
  await hear(960, true);
  await hear(30_500, false); // nothing more comes: it goes as it is
  assert.equal(sent[1][1], "Die müssen.");
  await hear(960, true);
  await hear(2432, false);
  assert.equal(sent[2][1], "Gut.");
});

test("each stretch is recognized with all that was said before it, a short word too; past a quarter of a minute what is there stays", async () => {
  const heard = [], sent = [];
  const hands = createHandsFree({ send: (k, t) => sent.push(t), interrupt: async () => {}, owner: EVERYONE, turnEnd: { ...DONE, done: async (t) => t.endsWith("three") },
    engine: () => ({ warm: async () => {}, vad: () => ({ speech: (f) => Math.abs(f[0]) > 0.1 }) }), pauseMs: () => 500,
    transcribe: async (samples) => { heard.push(Math.round((samples.filter((x) => x > 0.1).length / 16000) * 10) / 10); return ["one", "one two", "three"][heard.length - 1]; } });
  await hands.open("k1", { id: "mic", client: "pc" });
  for (const [ms, loud] of [[8000, true], [1024, false], [160, true], [1024, false], [9600, true], [2560, false]]) for (let left = ms; left > 0; left -= 128) { hands.push("k1", "mic", audio(Math.min(left, 128), loud)); await tick(); }
  assert.deepEqual([heard, sent], [[8, 8.2, 9.6], ["one two three"]]);
});

test("no word on whether it was all: it is waited for as long as for the rest of a thought, a failed one not at all", async () => {
  let say;
  const { hear, sent } = await setup(["Schau mal", "Schau mal", "Schau mal"], { turnEnd: { ...DONE, done: () => new Promise((resolve, reject) => { say = { resolve, reject }; }) } });
  await hear(960, true);
  await hear(3840, false);
  assert.equal(sent.length, 0);
  say.resolve(true);
  await tick();
  assert.equal(sent.length, 1, "at once, the quiet was long enough");
  await hear(960, true);
  await hear(1024, false);
  say.reject(new Error("no answer"));
  await hear(1408, false);
  assert.equal(sent.length, 2);
  await hear(960, true);
  await hear(5400, false);
  assert.equal(sent.length, 3, "never answered");
});

test("a lone command word is done at its first pause and never sent: Ruhe for the voice, Stopp for the turn", async () => {
  const { hear, sent, stopped } = await setup(["Ruhe.", "Stopp!", "Stopp den Build"]);
  await hear(480, true);
  assert.deepEqual(types(await hear(800, false)), ["text", "quiet"]);
  assert.deepEqual(stopped, []);
  await hear(480, true);
  assert.deepEqual(types(await hear(800, false)), ["text", "stop"]);
  assert.deepEqual(stopped, ["k1"]);
  await hear(960, true);
  await hear(2432, false);
  assert.deepEqual(sent.map((s) => s[1]), ["Stopp den Build"]);
});

test("while the voice plays, its own echo is not taken for the owner; other words are", async () => {
  // Each stretch is recognized a few times: who speaks, while it lasts and as it ends, and whole.
  const { hands, hear, sent } = await setup(["der Build", "ist grün", "der Build ist grün", "Wait", "Wait now", "Wait now"]);
  hands.saying("k1", "Der Build ist grün, und die Tests laufen.");
  assert.deepEqual(types(await hear(960, true, { speaking: true })), ["maybe", "echo"]);
  assert.deepEqual(types(await hear(2432, false)), ["nothing"]);
  assert.deepEqual(types(await hear(960, true, { speaking: true })), []);
  assert.deepEqual(types(await hear(2432, false)), ["speech", "text", "sent"]);
  assert.deepEqual(sent.map((s) => s[1]), ["Wait now"]);
});

test("said into the voice's echo: the echo is dropped, the words after it stop the voice and are sent", async () => {
  const { hands, hear, sent } = await setup(["der Build ist", "und die Tests", "laufen Moment mal", "Moment mal, das reicht"]);
  hands.saying("k1", "Der Build ist grün, und die Tests laufen.");
  assert.deepEqual(types(await hear(2560, true, { speaking: true })), ["maybe", "echo", "speech"]);
  await hear(2432, false);
  assert.deepEqual(sent.map((s) => s[1]), ["Moment mal, das reicht"]);
});

test("Ruhe into the voice's echo cuts it off", async () => {
  const { hands, hear, sent } = await setup(["der Build ist", "die Tests Rue"]);
  hands.saying("k1", "Der Build ist grün, und die Tests laufen.");
  const events = types([...await hear(1920, true, { speaking: true }), ...await hear(800, false)]);
  assert.deepEqual(events, ["maybe", "echo", "quiet"]);
  assert.deepEqual(sent, []);
});

test("a Ruhe misheard over the voice ends it and is not sent; a short reply is, and without the voice any word", async () => {
  const { hands, hear, sent } = await setup(["But yeah.", "But yeah.", "Okay.", "Okay.", "Yeah."]);
  hands.saying("k1", "Der Build ist grün.");
  assert.equal(types([...await hear(640, true, { speaking: true }), ...await hear(2432, false)]).at(-1), "quiet");
  assert.deepEqual(sent, []);
  await hear(640, true, { speaking: true });
  await hear(2432, false);
  await hear(640, true);
  await hear(2432, false);
  assert.deepEqual(sent.map((s) => s[1]), ["Okay.", "Yeah."]);
});

test("only the owner's voice: someone else's is nothing, over Kepler's voice the owner's stops it at once", async () => {
  let me = false;
  const owner = { on: () => true, warm: async () => {}, release() {}, owns: async () => me };
  const { hands, hear, sent } = await setup(["Wait now", "Wait now"], { owner });
  hands.saying("k1", "Der Build ist grün.");
  assert.deepEqual(types([...await hear(2560, true, { speaking: true }), ...await hear(2432, false)]), []);
  me = true;
  assert.equal(types(await hear(1280, true, { speaking: true }))[0], "speech");
  assert.equal(types(await hear(2560, false)).at(-1), "sent");
  assert.deepEqual(sent.map((s) => s[1]), ["Wait now"]);
});

test("whether it was surely the owner's voice: every piece of it by itself, each long enough to tell", async () => {
  const looked = [], owner = { on: () => true, warm: async () => {}, release() {}, owns: async () => true, surely: async (samples, ms) => { looked.push(ms); return ms >= 800 && ms < 1200; } };
  const { hear, sent, how } = await setup(["I allow that", "Allow", "Yes okay good", "Yes okay good allow", "Somebody else's sentence"], { owner });
  await hear(1024, true);
  await hear(2560, false);
  await hear(384, true);
  await hear(2560, false);
  await hear(1024, true); // the owner …
  await hear(640, false);
  await hear(512, true); // … and a word behind it: the filter lets it through with what came before
  await hear(2560, false);
  await hear(1536, true);
  await hear(2560, false);
  assert.equal(sent.length, 4);
  const known = [];
  for (const h of how) known.push(await h.sure());
  assert.deepEqual([known, looked], [[true, false, false, false], [1024, 384, 1024, 512, 1536]]);
  owner.surely = async () => { throw new Error("let go"); };
  assert.equal(await how[0].sure(), "failed");
});

test("the owner's short word over Kepler's voice cuts it off even where no word was recognized", async () => {
  const owner = { on: () => true, warm: async () => {}, release() {}, owns: async () => true };
  const { hands, hear, sent } = await setup(["", "Uh."], { owner });
  hands.saying("k1", "Der Build ist grün.");
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(types([...await hear(384, true, { speaking: true }), ...await hear(2560, false)]).filter((x) => x !== "text"), ["speech", "quiet"]);
  }
  assert.deepEqual(sent, []);
});

// 2026-12-22, 22:02: three messages in a session were the voice's own words.
test("the end of one text echoing while the next is asked for is still the voice's own", async () => {
  const { hands, hear, sent } = await setup(["die Tests laufen", "Tests laufen jetzt durch", "die Tests laufen jetzt durch"]);
  hands.saying("k1", "Der Build ist grün, und die Tests laufen jetzt durch.");
  await hear(640, true, { speaking: true });
  hands.saying("k1", "Ich melde mich.");
  await hear(320, true, { speaking: true });
  await hear(2432, false);
  assert.deepEqual(sent, []);
});

test("hands-free switched on while the voice speaks knows what it says", async () => {
  const { hear, sent } = await setup(["der Build ist", "Build ist grün", "der Build ist grün"], { before: (hands) => { hands.saying("k2", "Etwas anderes."); hands.saying("k1", "Der Build ist grün."); } });
  await hear(960, true, { speaking: true });
  await hear(2432, false);
  assert.deepEqual(sent, []);
});

test("what the voice said a while ago is no echo any more", async () => {
  let clock = 0;
  const sent = [], hands = createHandsFree({
    send: (...a) => sent.push(a), interrupt: async () => {}, owner: EVERYONE, now: () => clock, pauseMs: () => 500,
    engine: () => ({ warm: async () => {}, vad: () => ({ speech: (f) => Math.abs(f[0]) > 0.1 }) }), transcribe: async () => "Warte mit dem Build",
  });
  await hands.open("k1", { id: "mic", client: "pc" });
  hands.saying("k1", "Warte mit dem Build, sagst du.");
  hands.saying("k1", "Die Tests laufen.");
  clock += 60_000;
  const hear = async (ms, loud) => { for (let left = ms; left > 0; left -= 128) { hands.push("k1", "mic", audio(128, loud), { speaking: loud }); await tick(); } };
  await hear(960, true);
  await hear(2432, false);
  assert.deepEqual(sent.map((s) => s[1]), ["Warte mit dem Build"]);
});

test("a noise is nothing: the page's voice goes on", async () => {
  const { hear, sent } = await setup([]);
  assert.deepEqual(types([...await hear(128, true), ...await hear(2432, false)]), ["speech", "nothing"]);
  assert.deepEqual(sent, []);
});

test("one microphone: another session takes it over, the page before is told", async () => {
  const { hands, taken } = await setup([]);
  await hands.open("k2", { id: "mic2", client: "pc" });
  assert.deepEqual(taken, ["k1"]);
  assert.throws(() => hands.push("k1", "mic", audio(128, true)), (e) => e.status === 410);
  assert.equal(hands.listening(), "k2");
  hands.close("mic2");
  assert.equal(hands.listening(), null);
});

test("a short Ruhe or Stopp over the voice counts, too short for a stretch of its own", async () => {
  const { hands, hear, sent, stopped } = await setup(["Rue.", "Stopp."]);
  hands.saying("k1", "Der Build ist grün.");
  assert.deepEqual(types([...await hear(192, true, { speaking: true }), ...await hear(384, false, { speaking: true })]), ["maybe", "quiet"]);
  await hear(2432, false);
  assert.deepEqual(types([...await hear(192, true, { speaking: true }), ...await hear(2432, false)]), ["maybe", "speech", "stop"]);
  assert.deepEqual([sent, stopped], [[], ["k1"]]);
});

test("the command words, and an echo by its words", () => {
  assert.deepEqual(["Ruhe!", "stumm", "Still.", "Stop", "Stopp.", "Abbrechen", "stop it", "Ja"].map(commandOf), ["quiet", "quiet", "quiet", "stop", "stop", "stop", null, null]);
  assert.deepEqual([commandOf("Rue."), commandOf("Rue.", true), commandOf("Shop", true)], [null, "quiet", null]);
  assert.equal(isEcho("die Tests laufen", "Der Build ist grün, und die Tests laufen."), true);
  assert.equal(isEcho("die Tests bitte abbrechen", "die Tests laufen"), false);
  assert.equal(isEcho("Ihren Standort bestellen.", "Er warnt die Schiffe, damit sie ihren Standort bestimmen."), true);
  assert.deepEqual(["Yeah.", "Who uh", "Wie bitte?", "Ja, mach", "Und was kostet das", ""].map((x) => isHush(x, "de")), [true, true, false, false, false, false]);
  const said = "Eine Espressomaschine ist im Kern eine Hochdruck-Brühanlage mit Temperaturregelung. Sie presst heißes Wasser mit etwa neun Bar durch das Pulver.";
  assert.equal(isEcho("Die Spressemaschine ist intern ein Hochdruckpulanlader.", said), true);
  for (const own of ["Nein.", "Moment mal, das reicht mir.", "Und was kostet so eine Maschine?", "Wie heiß ist das Wasser?", "Nimm bitte die zweite Variante."]) assert.equal(isEcho(own, said), false, own);
});

test("whether the owner is talking is known all the while, also without a pause that would give a text", async () => {
  const { hands, hear } = await setup(["Also pass auf"]);
  assert.equal(hands.talking("k1"), false);
  await hear(960, true);
  assert.deepEqual(types(await hear(6000, true)), [], "nothing new happens");
  assert.equal(hands.talking("k1"), true);
  assert.equal(hands.talking("k2"), false);
  await hear(2432, false);
  assert.equal(hands.talking("k1"), false, "said and sent");
});
