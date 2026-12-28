// What the assistant has of the owner's sessions in a talk: which there are, a question to one, a word passed on, and the
// owner put through to one — here and on their other Kepler. The hosts are made up; what a session says is played by hand.
import test from "node:test";
import assert from "node:assert/strict";
import { askAssistant } from "../../assistant/assistantConversation.js";
import { DASHBOARD_CHAT } from "../../assistant/memory.js";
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
      if (event === "item" && s.hush) d.hush = s.hush;
      if (event === "item") { const i = s.items.findIndex((x) => x.id === d.id); if (i < 0) s.items.push(d); else s.items[i] = d; if (d.kind === "result") s.status = "idle"; }
      for (const f of [...watch]) f(s.key, event, d);
    },
    list: () => all, dormant: () => dorm.filter((d) => !all.includes(d)), asksOf: (key) => of(key).asks, inBackground: () => false,
    setAway: (key, on) => { Object.assign(of(key), { away: on, hush: on ? "all" : null }); },
    wake: async (id) => { const s = dorm.find((x) => x.sessionId === id); all.push(s); return s; },
    onChange: (f) => { watch.add(f); return () => watch.delete(f); }, watching: () => watch.size,
    itemsAfter: (key, id) => { const { items } = of(key); return items.slice(id ? items.findIndex((i) => i.id === id) + 1 : 0); },
    send(key, text, o) { const s = of(key), id = `p${host.sent.length}`; host.sent.push({ to: s.title, text, ...o }); s.hush = o.from?.kepler ? "text" : o.voice || (s.away && !o.client) ? "all" : null; s.items.push({ id, kind: "user", text, ...(o.from && { from: o.from }), ...((o.voice === "elsewhere" || (s.away && !o.client)) && { elsewhere: true }) }); s.status = "working"; return id; },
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
  await assert.rejects(talk.connect("lights"), /for a talk in a room/);
  talk.spokenAt("room:1");
  assert.deepEqual(await talk.connect("lights"), { session: '"Lights"', asks: null, lasting: false });
  assert.equal(talk.through("room:2"), null);
  assert.equal(talk.through("room:1").title, "Lights");
  for (const words of ["zurück", "Job zurück.", "Okay, zurück zu Jarvis.", "leg auf", "back", "hang up."]) assert.equal(talk.leaves(words), "", words);
  for (const words of ["Zurück zum Thema Licht, was meinst du?", "back up the config", "und jetzt?", "Commit zurück", "Switch back to main", "Job Leitung beenden"]) assert.equal(talk.leaves(words), null, words);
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

test("put through in a room only: on the phone, at the PC and in VS Code what is said is the assistant's, whatever line is open", async () => {
  const host = fakeHost(["Lights"]);
  let kept = { place: null, id: "id-Lights", title: "Lights", kepler: null, lasting: true };
  const talk = talkOf(host, { store: { get: () => kept, set: (l) => { kept = l; } } });
  const ask = (text, o) => askAssistant(text, { chatId: DASHBOARD_CHAT, voice: true, ...o }, { talks: talk, enabled: false, ask: async () => ({ text: "Sunny.", toolsUsed: [], toolDetails: [] }) });
  talk.resume(); // one that was opened on the phone or at the PC, when that still went
  assert.equal((await ask("how is the weather?", { origin: "phone" })).text, "Sunny.");
  for (const o of [{ origin: "phone" }, { origin: "pc" }, { origin: "pc", place: "k2:" }]) {
    await ask("put me through to the lights for good", o);
    await assert.rejects(talk.connect("lights", { lasting: true }), /in a room/, JSON.stringify(o));
    assert.equal((await ask("how is the weather?", o)).text, "Sunny.");
  }
  assert.deepEqual(host.sent, [], "nothing reached the session");
  for (const place of ["room:1", "k2:room:1"]) {
    await ask("put me through to the lights for good", { place });
    await talk.connect("lights", { lasting: true });
    assert.equal((await ask("how is the weather?", { origin: "phone" })).text, "Sunny.");
    assert.deepEqual([host.sent.length, talk.through(place)?.title], [0, "Lights"], "and the room's line stays");
    talk.hangUp();
  }
});

test("put through: what is said goes to it as typed, its spoken words come as it writes them", async () => {
  const host = fakeHost(["Lights"]), followed = [], taken = [], heard = [], lines = [];
  host.all[0].speaker = "clara";
  host.all[0].items.push({ id: "old", kind: "text", text: "from before", streaming: true });
  const talk = talkOf(host, { follow: (j) => followed.push(j), taken: (k) => taken.push(k) });
  talk.spokenAt("room:1");
  await talk.connect("lights");
  const said = talk.say(talk.through("room:1"), "how far are you?", { onLine: (l) => lines.push(l), onText: (x) => heard.push(x), onSaid: () => heard.push("|") });
  await tick();
  assert.deepEqual([host.sent[0].text, host.sent[0].voice, host.sent[0].from, host.sent[0].context], ["how far are you?", "elsewhere", undefined, undefined]);
  host.say("Lights", "item", { id: "old", kind: "text", text: "from before, its end" }); // the answer to something else
  host.say("Lights", "item", { id: "t", kind: "text", text: "", streaming: true, heard: true });
  for (const text of ["Two of ", "three lamps.\n", "\n-", "--\n", "| lamp | state |"]) host.say("Lights", "delta", { id: "t", text });
  host.say("Lights", "item", { id: "t", kind: "text", heard: true, text: "Two of three lamps.\n\n---\n| lamp | state |" });
  host.say("Lights", "item", { id: "r", kind: "result", ok: true });
  assert.deepEqual(await said, { text: "Two of three lamps.", more: false });
  assert.equal(heard.join("").replace(/\s+/g, " ").trim(), "Two of three lamps. |");
  assert.deepEqual([lines, taken, followed], [[{ session: "Lights", kepler: null, speaker: "clara", lasting: false }], ["k-Lights"], []]);
  assert.equal(host.watching(), 0);
});

test("put through: it says something and works on, or nothing at all; a question of its own ends the round", async () => {
  const host = fakeHost(["Lights"]), followed = [], talk = talkOf(host, { follow: (j) => followed.push([j.task, j.origin]) });
  talk.spokenAt("room:1");
  await talk.connect("lights");
  const on = talk.say(talk.through("room:1"), "build it", { origin: "phone" });
  await tick();
  host.say("Lights", "item", { id: "s", kind: "text", said: true, text: "I start." });
  assert.deepEqual(await on, { text: "I start.", more: true });
  const mute = await talk.say(talk.through("room:1"), "still there?");
  assert.equal(mute.more, true);
  assert.match(mute.text, /\p{L}/u);
  assert.deepEqual(followed, [["build it", "phone"], ["still there?", undefined]], "its end is told where it was ordered");
  const asks = talk.say(talk.through("room:1"), "which one?");
  await tick();
  host.all[0].asks.push({ title: "Which hub?" });
  host.say("Lights", "item", { id: "q", kind: "ask", state: "open", title: "Which hub?" });
  assert.deepEqual(await asks, { text: "Which hub?", more: false });
});

test("a session on the other Kepler: asked, told and talked to there, in the voice it has there", async () => {
  const far = fakeHost(["Dot"]), there = talkOf(far), calls = [];
  far.all[0].speaker = "kepler:me:mia";
  const net = {
    all: () => [{ id: "s", name: "Study", connected: true }, { id: "off", name: "Attic", connected: false }],
    call: async (id, does, input) => { calls.push(does); return does === "sessions" ? { sessions: sessionsOf(far) } : there.serve[does](input, {}); },
    async* stream(id, does, input) {
      const box = []; let over = null;
      there.serve[does](input, { part: (p) => box.push(p) }).then((r) => { over = r; });
      while (!over || box.length) { if (box.length) yield box.shift(); else await tick(1); }
      return over;
    },
  };
  const talk = talkOf(fakeHost(["Lights"]), { net: () => net, me: () => "me" });
  assert.match(await talk.block(), /- "Dot" on "Study" in app, idle/);
  assert.deepEqual(await talk.tell("dot", "listen for three names"), { session: '"Dot" on "Study"', was: "idle" });
  assert.equal(far.sent[0].text, "listen for three names");
  talk.spokenAt("room:1");
  await talk.connect("dot");
  const lines = [], said = talk.say(talk.through("room:1"), "does it work?", { onLine: (l) => lines.push(l) });
  await tick(20);
  far.say("Dot", "item", { id: "t", kind: "text", heard: true, text: "It does." });
  far.say("Dot", "item", { id: "r", kind: "result", ok: true });
  assert.deepEqual(await said, { text: "It does.", more: false });
  assert.deepEqual(lines, [{ session: "Dot", kepler: "Study", speaker: "mia", lasting: false }], "it borrows its voice from here");
  assert.deepEqual([...new Set(calls)], ["sessions", "sessionTell"]);
});

test("put through for good: the name does not end it, what it says on its own is spoken there, typed at a page it is not", async (t) => {
  const host = fakeHost(["Lights"]), said = [], notices = [];
  let kept = null, there = true;
  const talk = talkOf(host, { store: { get: () => kept, set: (l) => { kept = l; } }, notice: (x) => notices.push(x) });
  t.after(() => talk.hangUp());
  talk.carry("room:1", async (w) => { if (there) said.push(w); return there; });
  talk.spokenAt("room:1");
  await talk.connect("lights", { lasting: true });
  assert.deepEqual([kept, host.all[0].away], [{ place: "room:1", id: "id-Lights", title: "Lights", kepler: null, lasting: true }, true]);
  assert.equal(talk.through("room:1", { fresh: true }).title, "Lights");
  assert.equal(talk.leaves("beende die Verbindung"), "");
  // A round: it says something and works on. Nothing is reported by the way: it will say so itself.
  const round = talk.say(talk.through("room:1"), "build it");
  await tick();
  host.say("Lights", "item", { id: "s1", kind: "text", said: true, text: "I start." });
  assert.deepEqual(await round, { text: "I start.", more: true });
  await tick();
  assert.deepEqual(said, [], "said in the round already");
  host.say("Lights", "item", { id: "t1", kind: "text", heard: true, streaming: true, text: "It" });
  host.say("Lights", "item", { id: "t1", kind: "text", heard: true, text: "It is built.\n\n---\nlog" });
  await tick();
  assert.deepEqual(said, [{ session: "Lights", kepler: null, speaker: null, text: "It is built." }]);
  // Nobody there who could say it: the owner is told another way.
  there = false;
  host.say("Lights", "item", { id: "t2", kind: "text", heard: true, text: "And tested." });
  await tick();
  assert.deepEqual(notices, ["Lights: And tested."]);
  // Typed at its page: answered there.
  host.send("k-Lights", "typed", { client: "pc" });
  host.say("Lights", "item", { id: "t3", kind: "text", heard: true, text: "Read this." });
  await tick();
  assert.deepEqual([said.length, notices.length], [1, 1]);
  // Another Kepler's session asks: its answer is not the owner's, what is said to them on purpose is.
  host.send("k-Lights", "is it green?", { from: { kepler: "Work", session: "Builds" } });
  there = true;
  host.say("Lights", "item", { id: "t4", kind: "text", heard: true, text: "Green, colleague." });
  host.say("Lights", "item", { id: "s2", kind: "text", said: true, text: "For you: done." });
  await tick();
  assert.deepEqual(said.slice(1).map((w) => w.text), ["For you: done."]);
  // Something for the assistant in between ends nothing; "back" does.
  talk.hangUp("how late is it?");
  assert.ok(talk.through("room:1"));
  talk.hangUp();
  await tick();
  assert.deepEqual([talk.through("room:1"), kept, host.all[0].away, host.watching()], [null, null, false, 0]);
});

test("put through for good: over a restart, and past a moment without the other Kepler, but not for ever", async () => {
  const far = fakeHost(["Dot"]), there = talkOf(far), line = { place: "room:1", id: "id-Dot", title: "Dot", kepler: { id: "s", name: "Study" }, lasting: true }, said = [];
  let on = false, kept = line;
  const net = {
    all: () => [{ id: "s", name: "Study", connected: on }],
    call: async (id, does, input) => (does === "sessions" ? { sessions: sessionsOf(far) } : there.serve[does](input, {})),
    async* stream(id, does, input) {
      if (!on) throw new Error("not connected");
      const box = [], stop = new AbortController(); let over = false;
      there.serve[does](input, { part: (p) => box.push(p), signal: stop.signal }).then(() => { over = true; });
      try { while (!over && on) { if (box.length) yield box.shift(); else await tick(1); } if (!on) throw new Error("the line closed"); } finally { stop.abort(); }
    },
  };
  const talk = talkOf(fakeHost([]), { net: () => net, store: { get: () => kept, set: (l) => { kept = l; } }, times: { answer: 200, after: 40, silent: 60, tick: 5, retry: 5, down: 150 } });
  talk.carry("room:1", async (w) => { said.push(w); return true; });
  talk.resume();
  assert.equal(talk.through("room:1").title, "Dot");
  await tick(20);
  assert.match(talk.failed(new Error("Study is not connected")), /hold the line|Leitung/);
  assert.ok(talk.through("room:1"), "a moment only");
  on = true;
  await tick(30);
  assert.equal(far.all[0].away, true);
  far.send("k-Dot", "go on", { from: "kepler" });
  far.say("Dot", "item", { id: "t", kind: "text", heard: true, text: "I am back." });
  await tick(20);
  assert.deepEqual(said, [{ session: "Dot", kepler: "Study", speaker: "kepler:s", text: "I am back." }]);
  on = false;
  await tick(250);
  assert.deepEqual([talk.through("room:1"), kept], [null, null], "not reached for long");
});

test("what a screen beside the talk shows of the session put through to: here at once, on the other Kepler asked for now and then", async () => {
  const host = fakeHost(["Lights"]), [s] = host.all;
  const talk = talkOf(host);
  assert.equal(await talk.look("room:1"), null, "nobody");
  talk.spokenAt("room:1");
  await talk.connect("lights");
  assert.equal(await talk.look("room:2"), null, "another room");
  Object.assign(s, { status: "working", since: "2026-12-26T10:00:00.000Z" });
  s.items.push({ id: "t", kind: "text", text: "Both are **done**." }, { id: "u", kind: "tool", state: "running", name: "Bash", input: { description: "Run the tests" } });
  assert.deepEqual(await talk.look("room:1"), { id: "id-Lights", title: "Lights", kepler: null, status: "working", since: "2026-12-26T10:00:00.000Z", doing: "Run the tests", said: "Both are **done**.", show: null, ask: null, rights: [] });
  s.asks.push({ id: "q", tool: "AskUserQuestion", input: { questions: [{ question: "Which hub?", options: [{ label: "Hue", description: "the old one" }, { label: "Zigbee" }] }] } });
  assert.deepEqual((await talk.look("room:1")).ask, { id: "q", questions: [{ question: "Which hub?", options: [{ label: "Hue", description: "the old one" }, { label: "Zigbee", description: null }] }] });
  s.asks[0] = { id: "p", tool: "Bash", title: "Run npm test?" };
  assert.deepEqual((await talk.look("room:1")).ask, { id: "p", rights: "Run npm test?", why: null, wants: { kind: "command", tool: "Bash", text: "", change: null, more: null, cut: false } });
  host.all.length = 0;
  assert.deepEqual(await talk.look("room:1"), { away: true, id: "id-Lights", title: "Lights", kepler: null }, "gone, and still told by its name");

  const there = talkOf(fakeHost(["Door"])), asked = [];
  let up = true, t = Date.now();
  const other = { id: "k2", name: "Den", connected: true }, near = talkOf(fakeHost([]), {
    now: () => t, net: () => ({ all: () => [other], call: async (id, does, input) => { asked.push(does); if (!up) throw new Error("not connected"); return does === "sessions" ? { sessions: [{ id: "id-Door", title: "Door", repo: "app", status: "idle", at: null }] } : there.serve[does](input); } }),
  });
  near.spokenAt("room:1");
  await near.connect("door");
  asked.length = 0;
  const seen = await near.look("room:1");
  assert.deepEqual([seen.title, seen.kepler, seen.status], ["Door", "Den", "idle"]);
  await near.look("room:1");
  assert.deepEqual(asked, ["sessionGlance"], "not at every look");
  up = false;
  t += 3000;
  assert.deepEqual(await near.look("room:1"), { away: true, id: "id-Door", title: "Door", kepler: "Den" });
  near.hangUp();
  assert.equal(await near.look("room:1"), null);
});

test("all of them for the screen: the other Kepler's as they were while it is out of reach", async () => {
  let up = true, t = Date.now();
  const other = { id: "k2", name: "Den", get connected() { return up; } };
  const talk = talkOf(fakeHost(["Lights"]), { now: () => t, net: () => ({ all: () => [other], call: async () => ({ sessions: [{ id: "d", title: "Door", status: "idle", asks: "Which?" }] }) }) });
  assert.deepEqual((await talk.overview()).map((s) => [s.title, s.kepler]), [["Lights", null], ["Door", "Den"]]);
  up = false;
  t += 60_000;
  assert.equal((await talk.overview()).length, 2);
  t += 11 * 60_000;
  assert.equal((await talk.overview()).length, 1);
});
