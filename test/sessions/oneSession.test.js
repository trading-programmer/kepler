// The session the owner is put through to, on Kepler One (assistant/one/session.js): told when it changes, its question as such.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createSessionView } from "../../assistant/one/session.js";
import { createTalk } from "../../assistant/one/talk.js";

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const base = { id: "s", title: "Lights", kepler: "Den", status: "working", since: new Date(Date.now() - 4 * 60_000 - 5000).toISOString(), doing: "Run the tests", said: "Both are **done**.", ask: null };

test("told once, and again only when something is different; closed, nothing more", async () => {
  const got = [], asked = [];
  let now = null, place = "room:1";
  const view = createSessionView({ look: async (p) => { assert.equal(p, "room:1"); return now; }, place: () => place, tell: (m) => got.push(m.session), asks: (q) => asked.push(q), lookMs: 5 });
  view.start();
  await tick();
  assert.deepEqual(got, [], "nobody is no news");
  now = base;
  await tick();
  assert.deepEqual(got, [{ id: "s", title: "Lights", kepler: "Den", state: "at work for 4 min", at: "working", doing: "Run the tests", ask: null, html: "<p>Both are <strong>done</strong>.</p>" }]);
  now = { ...base, ask: { id: "q", questions: [{ question: "Which *hub*, <b>the old</b> one?", options: [{ label: "Hue", description: "it is there" }, { label: "Zigbee", description: null }] }] } };
  await tick();
  assert.deepEqual([got[1].at, got[1].state, got[1].doing], ["asks", "waits for your answer", null]);
  assert.equal(got[1].ask.html, '<div class="card"><h4>Which hub, bthe old/b one?</h4>\n<ol><li><strong>Hue</strong>: it is there</li><li><strong>Zigbee</strong></li></ol></div>');
  assert.equal(asked.at(-1).text, "Which *hub*, <b>the old</b> one?");
  now = { ...base, ask: { id: "p", rights: "Run npm test?" } };
  await tick();
  assert.match(got[2].ask.html, /Run npm test\?/);
  assert.match(got[2].ask.must, /Say: yes, I allow that/);
  now = { id: "s", title: "Lights", kepler: "Den", away: true };
  await tick();
  assert.deepEqual([got[3].state, got[3].html], ["cannot be reached right now", null]);
  place = null;
  await tick();
  assert.equal(got[4], null, "put back to the assistant");
  place = "room:1";
  now = { ...base, title: "Doors" };
  await view.now();
  assert.equal(got.pop().title, "Doors", "opened: seen now, not at the next look");
  view.stop();
  await view.now();
  place = "room:1";
  now = base;
  await tick();
  assert.equal(got.length, 5);
  assert.equal(asked.at(-1), null);
});

test("a session's question in its answer stands there as the question, what it said before it above", () => {
  const got = [], talk = createTalk({ tell: (m) => got.push(m), mic: () => ({ place: "room:1" }), speaker: () => "screen", on: () => true });
  talk.asks({ text: "Which hub?", html: "<h4>card</h4>" });
  talk.answer("room:1", "Two would do. Which  hub? (Hue, Zigbee)");
  assert.deepEqual(got.at(-1), { type: "answer", html: "<p>Two would do.</p>\n<h4>card</h4>", written: true });
  talk.answer("room:1", "Something else.");
  assert.equal(got.at(-1).html, "<p>Something else.</p>");
});

test("what a session said last is read on by voice, too, before anything was asked", () => {
  const got = [], talk = createTalk({ tell: (m) => got.push(m), mic: () => ({ place: "room:1" }), speaker: () => "screen", on: () => true });
  assert.equal(talk.readsOn("room:1", "scroll down a bit"), false, "nothing stands there: it is the session's to hear");
  talk.lies(true);
  assert.equal(talk.readsOn("room:1", "scroll down a bit"), true);
  talk.heard("room:1", "how far are you");
  assert.equal(talk.readsOn("room:1", "scroll down a bit"), true);
  talk.lies(false);
  assert.equal(talk.readsOn("room:1", "how about down"), false);
  assert.deepEqual(got.map((m) => m.type), ["scroll", "heard", "scroll"]);
});
