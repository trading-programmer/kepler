// Kepler One's open microphone on this computer (assistant/one/ear.js): what the owner said is asked, and speaking into the
// answer cuts it off.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PLACE, createEar } from "../../assistant/one/ear.js";

const soon = (ms = 10) => new Promise((r) => setTimeout(r, ms));
function setUp({ lines = [] } = {}) {
  const did = [], asked = [];
  let events = [], hands = null, release = null;
  const talk = { hush: () => did.push("hush"), at: (p, s) => { assert.equal(p, PLACE); did.push(s); }, heard: (p, t) => did.push(t) };
  const ear = createEar({
    talk, port: () => 1, log: { warn: (m) => did.push(m) },
    hands: (h) => { hands = h; return { open: async () => ({}), close: (id) => did.push(`closed ${id}`), push: () => ({ events }), saying: (k, t) => did.push(`says ${t}`) }; },
    fetch: async (url, { body, signal }) => {
      asked.push({ ...JSON.parse(body), signal });
      return { ok: true, body: (async function* () { for (const l of lines) yield Buffer.from(`${JSON.stringify(l)}\n`); await new Promise((r, no) => { release = r; signal.addEventListener("abort", () => no(Object.assign(new Error("cut"), { name: "AbortError" }))); }); })() };
    },
  });
  return { ear, did, asked, says: (t, how = { began: Date.now(), sure: async () => true }) => hands.send("one", t, undefined, how), hears: (...e) => { events = e; return ear.push("m", Buffer.alloc(2)); }, release: () => release() };
}

test("what was said is asked at its place, and what the answer says is known against its echo", async () => {
  const k = setUp({ lines: [{ type: "audio", text: "It is noon." }, { type: "audio", text: "" }, { type: "audio", text: "And it rains." }] });
  k.hears({ type: "speech" }, { type: "text", text: "how late" });
  assert.deepEqual(k.did, ["hush", "listening", "how late"]);
  k.says("how late is it");
  await soon();
  assert.deepEqual([k.asked[0].text, k.asked[0].place, k.asked[0].chatId], ["how late is it", PLACE, "dashboard:owner"]);
  assert.deepEqual(k.did.slice(-2), ["says It is noon.", "says It is noon. And it rains."]);
});

test("when it was begun and whether the voice is known go along: a permission counts by that", async () => {
  const k = setUp();
  k.says("I allow it", { began: Date.now() - 20_000, sure: async () => true });
  await soon();
  for (const known of [false, "none", "failed"]) { k.says("I allow it", { began: Date.now(), sure: async () => known }); await soon(); }
  assert.ok(k.asked[0].spoke >= 21_000 && k.asked[0].spoke < 23_000, "said long before it was taken for finished");
  assert.deepEqual(k.asked.map((a) => a.sure), ["1", "0", "none", "failed"]);
});

test("speaking into the answer, or a word for quiet, ends it", async () => {
  const k = setUp();
  k.says("tell me a story");
  await soon();
  k.hears({ type: "maybe" });
  assert.equal(k.asked[0].signal.aborted, false, "not known yet who that was");
  k.hears({ type: "speech" });
  assert.equal(k.asked[0].signal.aborted, true);
  k.says("another one");
  await soon();
  k.hears({ type: "quiet" });
  assert.deepEqual([k.asked[1].signal.aborted, k.did.at(-1)], [true, "idle"]);
});

test("Kepler One closed: its microphone is, too, and nobody waits for an answer", async () => {
  const k = setUp();
  k.ear.end();
  assert.deepEqual(k.did, [], "it was never open");
  await k.ear.open("m");
  k.says("tell me a story");
  await soon();
  k.ear.end();
  assert.deepEqual([k.did.includes("closed m"), k.asked[0].signal.aborted], [true, true]);
});
