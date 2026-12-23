// What the assistant has of the owner's sessions in a talk: which there are, a question to one, a word passed on, and the
// owner put through to one — here and on their other Kepler. The hosts are made up; what a session says is played by hand.
import test from "node:test";
import assert from "node:assert/strict";
import { createSessionTalk } from "../../assistant/sessionTalk.js";
import { pickSession, sessionsOf } from "../../assistant/sessionList.js";

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const log = { info() {}, warn() {}, error() {} };

function fakeHost(titles, asleep = []) {
  const watch = new Set(), make = (title) => ({ key: `k-${title}`, sessionId: `id-${title}`, title, repo: "app", status: "idle", speaker: null, items: [], asks: [] });
  const all = titles.map(make), dorm = asleep.map((t) => ({ ...make(t), lastAt: new Date().toISOString() }));
  const of = (key) => all.find((s) => s.key === key);
  const host = {
    all, sent: [], say(title, event, d) {
      const s = of(`k-${title}`);
      if (event === "item") { const i = s.items.findIndex((x) => x.id === d.id); if (i < 0) s.items.push(d); else s.items[i] = d; if (d.kind === "result") s.status = "idle"; }
      for (const f of [...watch]) f(s.key, event, d);
    },
    list: () => all, dormant: () => dorm.filter((d) => !all.includes(d)), asksOf: (key) => of(key).asks, inBackground: () => false,
    wake: async (id) => { const s = dorm.find((x) => x.sessionId === id); all.push(s); return s; },
    onChange: (f) => { watch.add(f); return () => watch.delete(f); }, watching: () => watch.size,
    itemsAfter: (key, id) => { const { items } = of(key); return items.slice(id ? items.findIndex((i) => i.id === id) + 1 : 0); },
    send(key, text, o) { const s = of(key), id = `p${host.sent.length}`; host.sent.push({ to: s.title, text, ...o }); s.items.push({ id, kind: "user", text, ...(o.from && { from: o.from }) }); s.status = "working"; return id; },
  };
  return host;
}
const talkOf = (host, o = {}) => createSessionTalk({ host, consult: async () => ({ known: false, answer: "" }), log, times: { answer: 200, after: 40, silent: 60, tick: 5 }, ...o });

test("which there are: what each is at, never the assistant's own, and the one that is meant", async () => {
  const host = fakeHost(["Lights", "Me"], ["Old"]);
  host.all[1].owner = true;
  host.all[0].items.push({ id: "a", kind: "user", text: "make the\nlamps dim" }, { id: "b", kind: "user", text: "from another", from: "kepler" });
  host.all[0].asks.push({ input: { questions: [{ question: "Which hub?", options: [{ label: "Hue" }, { label: "Zigbee" }] }] } });
  const text = await talkOf(host).block();
  assert.match(text, /- "Lights" in app, idle; .* said to it last: "make the lamps dim"; it waits for an answer to: Which hub\? \(Hue, Zigbee\)/);
  assert.match(text, /- "Old" in app, asleep/);
  assert.doesNotMatch(text, /"Me"/);
  assert.equal(pickSession(sessionsOf(host), "light").title, "Lights");
  assert.throws(() => pickSession(sessionsOf(host), "door"), /no session is called "door"; there are: "Lights", "Old"/);
  assert.equal(await talkOf(fakeHost([])).block(), "");
});

test("a question: from the transcript if that answers it, else from the session itself, without a word aloud there", async () => {
  const host = fakeHost(["Lights"]), asked = [];
  let known = true;
  const talk = talkOf(host, { consult: async (key, q) => { asked.push([key, q]); return { known, answer: "Hue it is." }; } });
  assert.deepEqual(await talk.ask("lights", "which hub?"), { session: '"Lights"', answer: "Hue it is." });
  assert.deepEqual([asked, host.sent], [[["k-Lights", "which hub?"]], []]);
  known = false;
  const answer = talk.ask("lights", "can it do scenes?");
  await tick();
  assert.deepEqual([host.sent[0].text, host.sent[0].from, host.sent[0].voice], ["can it do scenes?", "kepler", "none"]);
  // In the middle of its work it answers with say, and goes on.
  host.say("Lights", "item", { id: "s1", kind: "text", said: true, streaming: true, text: "Yes, " });
  await tick();
  host.say("Lights", "item", { id: "s1", kind: "text", said: true, text: "Yes, sixteen of them." });
  assert.equal((await answer).answer, "Yes, sixteen of them.");
  // An idle one with its last words, what is only read left out.
  host.all[0].items.length = 0;
  const other = talk.ask("lights", "and colours?");
  await tick();
  host.say("Lights", "item", { id: "t1", kind: "text", text: "All of them.\n\n---\n| a | b |" });
  host.say("Lights", "item", { id: "r1", kind: "result", ok: true });
  assert.equal((await other).answer, "All of them.");
  // Nothing in time; and one that waits for the owner is not asked at all.
  assert.deepEqual(await talk.ask("lights", "x"), { session: '"Lights"', answer: "Hue it is.", late: true });
  host.all[0].asks.push({ title: "Run npm test?" });
  const before = host.sent.length;
  assert.equal((await talk.ask("lights", "x")).waits, "Run npm test?");
  assert.equal(host.sent.length, before);
  assert.equal(host.watching(), 0);
});

test("a word for its work is passed on, a sleeping session woken for it", async () => {
  const host = fakeHost([], ["Lights"]);
  assert.deepEqual(await talkOf(host).tell("lights", "take the Hue one"), { session: '"Lights"', was: "asleep" });
  assert.deepEqual([host.sent[0].text, host.sent[0].from, host.sent[0].voice], ["take the Hue one", "kepler", "none"]);
  assert.match(host.sent[0].context, /counts as if typed here/);
});

test("put through: only in a talk aloud, for the place it was said at, until they hang up or call the assistant", async () => {
  let t = 1_000_000;
  const host = fakeHost(["Lights"]), talk = talkOf(host, { now: () => t });
  await assert.rejects(talk.connect("lights"), /for a talk aloud/);
  talk.spokenAt("room:1");
  assert.deepEqual(await talk.connect("lights"), { session: '"Lights"', asks: null });
  assert.equal(talk.through("room:2"), null);
  assert.equal(talk.through("room:1").title, "Lights");
  for (const words of ["zurück", "Okay, zurück zu Jarvis.", "leg auf", "back", "hang up."]) assert.equal(talk.leaves(words), "", words);
  for (const words of ["Zurück zum Thema Licht, was meinst du?", "back up the config", "und jetzt?"]) assert.equal(talk.leaves(words), null, words);
  const { assistantName } = await import("../../core/identity.js");
  assert.equal(talk.leaves(`${assistantName()}, wie spät ist es?`), "wie spät ist es?");
  talk.hangUp();
  assert.equal(talk.through("room:1"), null);
  await talk.connect("lights");
  assert.equal(talk.through("room:1", { fresh: true }), null, "called by its name: the assistant is meant");
  assert.equal(talk.through("room:1"), null);
  await talk.connect("lights");
  t += 6 * 60_000;
  assert.equal(talk.through("room:1"), null, "nobody said anything for long");
});

test("put through: what is said goes to it as typed, its spoken words come as it writes them", async () => {
  const host = fakeHost(["Lights"]), followed = [], taken = [], heard = [], lines = [];
  host.all[0].speaker = "clara";
  host.all[0].items.push({ id: "old", kind: "text", text: "from before", streaming: true });
  const talk = talkOf(host, { follow: (j) => followed.push(j), taken: (k) => taken.push(k) });
  talk.spokenAt(null);
  await talk.connect("lights");
  const said = talk.say(talk.through(null), "how far are you?", { onLine: (l) => lines.push(l), onText: (x) => heard.push(x), onSaid: () => heard.push("|") });
  await tick();
  assert.deepEqual([host.sent[0].text, host.sent[0].voice, host.sent[0].from, host.sent[0].context], ["how far are you?", "elsewhere", undefined, undefined]);
  host.say("Lights", "item", { id: "old", kind: "text", text: "from before, its end" }); // the answer to something else
  host.say("Lights", "item", { id: "t", kind: "text", text: "", streaming: true, heard: true });
  for (const text of ["Two of ", "three lamps.\n", "\n-", "--\n", "| lamp | state |"]) host.say("Lights", "delta", { id: "t", text });
  host.say("Lights", "item", { id: "t", kind: "text", heard: true, text: "Two of three lamps.\n\n---\n| lamp | state |" });
  host.say("Lights", "item", { id: "r", kind: "result", ok: true });
  assert.deepEqual(await said, { text: "Two of three lamps.", more: false });
  assert.equal(heard.join("").replace(/\s+/g, " ").trim(), "Two of three lamps. |");
  assert.deepEqual([lines, taken, followed], [[{ session: "Lights", kepler: null, speaker: "clara" }], ["k-Lights"], []]);
  assert.equal(host.watching(), 0);
});

test("put through: it says something and works on, or nothing at all; a question of its own ends the round", async () => {
  const host = fakeHost(["Lights"]), followed = [], talk = talkOf(host, { follow: (j) => followed.push(j.task) });
  talk.spokenAt(null);
  await talk.connect("lights");
  const on = talk.say(talk.through(null), "build it");
  await tick();
  host.say("Lights", "item", { id: "s", kind: "text", said: true, text: "I start." });
  assert.deepEqual(await on, { text: "I start.", more: true });
  const mute = await talk.say(talk.through(null), "still there?");
  assert.equal(mute.more, true);
  assert.match(mute.text, /\p{L}/u);
  assert.deepEqual(followed, ["build it", "still there?"]);
  const asks = talk.say(talk.through(null), "which one?");
  await tick();
  host.all[0].asks.push({ title: "Which hub?" });
  host.say("Lights", "item", { id: "q", kind: "ask", state: "open", title: "Which hub?" });
  assert.deepEqual(await asks, { text: "Which hub?", more: false });
});

test("a session on the other Kepler: asked, told and talked to there, in the voice it has there", async () => {
  const far = fakeHost(["Dot"]), there = talkOf(far), calls = [];
  far.all[0].speaker = "kepler:me:natalie";
  const net = {
    all: () => [{ id: "s", name: "Scarlett", connected: true }, { id: "off", name: "Attic", connected: false }],
    call: async (id, does, input) => { calls.push(does); return does === "sessions" ? { sessions: sessionsOf(far) } : there.serve[does](input, {}); },
    async* stream(id, does, input) {
      const box = []; let over = null;
      there.serve[does](input, { part: (p) => box.push(p) }).then((r) => { over = r; });
      while (!over || box.length) { if (box.length) yield box.shift(); else await tick(1); }
      return over;
    },
  };
  const talk = talkOf(fakeHost(["Lights"]), { net: () => net, me: () => "me" });
  assert.match(await talk.block(), /- "Dot" on "Scarlett" in app, idle/);
  assert.deepEqual(await talk.tell("dot", "listen for three names"), { session: '"Dot" on "Scarlett"', was: "idle" });
  assert.equal(far.sent[0].text, "listen for three names");
  talk.spokenAt("phone");
  await talk.connect("dot");
  const lines = [], said = talk.say(talk.through("phone"), "does it work?", { onLine: (l) => lines.push(l) });
  await tick(20);
  far.say("Dot", "item", { id: "t", kind: "text", heard: true, text: "It does." });
  far.say("Dot", "item", { id: "r", kind: "result", ok: true });
  assert.deepEqual(await said, { text: "It does.", more: false });
  assert.deepEqual(lines, [{ session: "Dot", kepler: "Scarlett", speaker: "natalie" }], "it borrows its voice from here");
  assert.deepEqual([...new Set(calls)], ["sessions", "sessionTell"]);
});
