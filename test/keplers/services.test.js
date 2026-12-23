import test from "node:test";
import assert from "node:assert/strict";
import { createServices } from "../../assistant/keplers/services.js";
import db, { nextPendingVoiceMessage } from "../../core/db.js";

const from = { id: "home-id", name: "Home" }, signal = new AbortController().signal, log = { warn() {}, error() {} };
const setup = (over = {}) => {
  const seen = { asked: [], kept: [], told: [], sent: [], noted: [] };
  const s = createServices({
    log, remember: (chatId, e) => seen.kept.push({ chatId, ...e }), notify: async (m) => { seen.told.push(m); }, note: (n) => seen.noted.push(n),
    call: async (...a) => { seen.sent.push(a); }, answer: async (q, ctx) => { seen.asked.push({ q, ctx }); return { text: "42 builds", toolDetails: [] }; },
    work: async (q, ctx) => { seen.asked.push({ q, ctx }); return { text: "started", via: "session" }; }, ...over,
  });
  return { s, seen };
};

test("a question is answered by reading only, in a chat of its own per Kepler", async () => {
  const { s, seen } = setup();
  assert.deepEqual(await s.ask({ text: "how many builds?" }, { from, signal }), { text: "42 builds" });
  const { q, ctx } = seen.asked[0];
  assert.match(q, /other Kepler, "Home"[\s\S]*how many builds\?$/);
  assert.deepEqual(ctx, { chatId: "dashboard:kepler:home-id", senderName: "Alex", readOnly: true });
  assert.deepEqual([seen.kept[0].chatId, seen.kept[0].question, seen.kept[0].reply], ["dashboard:kepler:home-id", "how many builds?", "42 builds"]);
  await assert.rejects(s.ask({ text: "  " }, { from }), /no text/);
  await assert.rejects(s.ask({ text: "x".repeat(9000) }, { from }), /too long/);
});

test("called by its name in a room of the other's: said as in a room here, its events go back as they come", async () => {
  const bodies = [], parts = [];
  const { s } = setup({ listen: async function* (body) { bodies.push(body); yield { type: "text", text: "Two builds." }; yield { type: "done" }; } });
  await s.spoken({ text: "how many builds?", place: "room:1", fresh: true }, { from, signal, part: (p) => parts.push(p) });
  assert.deepEqual(bodies, [{ text: "how many builds?", chatId: "dashboard:owner", quiet: "1", place: "home-id:room:1", fresh: "1" }]);
  assert.deepEqual(parts, [{ type: "text", text: "Two builds." }, { type: "done" }]);
  await assert.rejects(s.spoken({ text: " " }, { from, signal, part() {} }), /no text/);
});

test("work goes into the owner's own conversation here, but its report is no message in their chat", async () => {
  const { s, seen } = setup();
  assert.deepEqual(await s.act({ text: "start the build" }, { from, signal }), { text: "started" });
  assert.deepEqual(seen.asked[0].ctx, { chatId: "dashboard:owner", senderName: "Alex", direct: true });
  assert.deepEqual([seen.kept[0].chatId, seen.kept[0].question], ["dashboard:kepler:home-id", "start the build"]);
  assert.deepEqual(seen.noted, [{ kepler: "Home", about: "start the build", text: "started" }]);
  assert.deepEqual(seen.told, []);
});

test("what takes longer than the other waits for follows as a message, or is noted here when it does not get through", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const lost of [false, true]) {
    let finish;
    const sent = [], { s, seen } = setup({ answer: () => new Promise((r) => { finish = r; }), call: async (...a) => { if (lost) throw new Error("away"); sent.push(a); } });
    const first = s.ask({ text: "a long one", waitMs: 1000 }, { from, signal });
    t.mock.timers.tick(1000);
    assert.deepEqual(await first, { running: true });
    finish({ text: "found it" });
    for (let i = 0; i < 20; i++) await Promise.resolve();
    if (lost) assert.deepEqual([seen.told, seen.noted], [[], [{ kepler: "Home", about: "a long one", text: "found it" }]]);
    else assert.deepEqual(sent, [["home-id", "tell", { text: "found it", asked: "a long one" }]]);
  }
});

test("the line breaks while it is at it: the outcome follows as a message all the same", async () => {
  let finish;
  const stop = new AbortController(), { s, seen } = setup({ work: () => new Promise((r) => { finish = r; }) });
  s.act({ text: "start the build" }, { from, signal: stop.signal });
  stop.abort();
  finish({ text: "started" });
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(seen.sent, [["home-id", "tell", { text: "started", asked: "start the build" }]]);
});

test("a message is passed on with who it is from", async () => {
  const { s, seen } = setup();
  await s.tell({ text: "lunch at one" }, { from });
  assert.deepEqual(seen.told, ["Home: lunch at one"]);
});

test("the owner's word from another Kepler is in the chat and never read out, however long or urgent", async () => {
  const s = createServices({ log, call: async () => {} }), long = "word ".repeat(400).trim();
  await s.tell({ text: long }, { from });
  const row = db.prepare("SELECT message, route, severity, triggerSource, audioPath, dispatchedAt FROM proactive_messages ORDER BY id DESC LIMIT 1").get();
  assert.ok(row.dispatchedAt);
  assert.deepEqual({ ...row, dispatchedAt: null }, { message: `Home: ${long}`, route: "chat", severity: "low", triggerSource: "kepler:Home", audioPath: null, dispatchedAt: null });
  assert.equal(nextPendingVoiceMessage(), null);
});

test("the voice goes out piece by piece, never through a third Kepler, and ends when nobody listens", async () => {
  const asked = [], parts = [], stop = new AbortController();
  const { s } = setup({ speak: async function* (w) { asked.push(w); yield Buffer.from("a"); yield Buffer.from("b"); stop.abort(); yield Buffer.from("c"); } });
  await s.voice({ text: "hello", turn: "t1", voice: "tony" }, { signal: stop.signal, part: (p) => parts.push(Buffer.from(p, "base64").toString()), from });
  assert.deepEqual(asked, [{ text: "hello", own: true, quiet: true, turn: "home-id:t1", speaker: "tony" }]);
  assert.deepEqual(parts, ["a", "b"]);
});
