// "Open session web-app", said to Kepler One (assistant/one/open.js, sessionList.js nearest): which one is meant, on whichever Kepler.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createOpener, sessionWanted, switchWanted } from "../../assistant/one/open.js";
import { nearest } from "../../assistant/sessionList.js";
import { createSessionTalk } from "../../assistant/sessionTalk.js";

const de = (t) => sessionWanted(t, { language: "de", name: "Jarvis", names: ["Lena", "Juliette"] }), en = (t) => sessionWanted(t, { language: "en", name: "Nova", names: ["Den"] });

test("what opens a session, and what only speaks of one", () => {
  for (const [said, title, kepler = null] of [["Öffne Session Kepler", "Kepler"], ["Jarvis, öffne mal bitte die Session Hafen Main.", "Hafen Main"], ["Zeig mir die Session Kamera", "Kamera"], ["Geh mal zur Session Spotify", "Spotify"], ["Wechsel in die Session Kepler auf Lena", "Kepler", "Lena"],
    ["Kannst du bitte die Session Kepler von Juliette öffnen?", "Kepler", "Juliette"], ["Öffne Session Kepler auf Juliett", "Kepler", "Juliette"], ["Öffne Session Kepler Lina", "Kepler", "Lena"], ["Session Kamera öffnen, bitte", "Kamera"], ["Mach die Session Hafen auf", "Hafen"]]) assert.deepEqual(de(said), { title, kepler }, said);
  for (const [said, title, kepler = null] of [["Wechsel zu Hafen Main", "Hafen Main"], ["Geh mal rüber zu Kepler Lena", "Kepler", "Lena"], ["Kannst du mal zu Kamera wechseln?", "Kamera"], ["Spring bitte zu Spotify", "Spotify"]]) assert.deepEqual(de(said), { title, kepler, whole: true }, said);
  for (const said of ["Was macht die Session Kepler?", "Session Kepler", "Öffne Kepler One", "Die Session war gut", "Sag der Session Kepler, sie soll warten", "Zeig mir das Wetter", "Zeig in der Session die Kamera", "Wechsle auf Main", "Geh in den Bug", "Auf Main gehen"]) assert.equal(de(said), null, said);
  assert.deepEqual([en("Open session web-app, please"), en("Nova, show me the billing session"), en("switch to session web-app on Den"), en("What is session web-app at?")], [{ title: "web-app", kepler: null }, { title: "billing", kepler: null }, { title: "web-app", kepler: "Den" }, null]);
});

test("a name only nearly right finds the one it is near to, and none where two could be meant", () => {
  const all = ["Hafen Main", "Hafen: Vorlagen nach Wetteranalyse", "Kepler", "Kamera", "Spotify", "Jarvis Radio Plan"].map((title) => ({ title, repo: title.startsWith("Hafen") ? "Hafen" : "Kepler" }));
  const one = (want) => nearest(all, want).map((s) => s.title);
  for (const [want, title] of [["Hafen Mein", "Hafen Main"], ["Vorlagen Wetteranalyse", "Hafen: Vorlagen nach Wetteranalyse"], ["Vorlage mit der Wetteranalyse", "Hafen: Vorlagen nach Wetteranalyse"], ["Camera", "Kamera"], ["Kameras", "Kamera"], ["Spotifei", "Spotify"], ["Radio Plann", "Jarvis Radio Plan"], ["Kepla", "Kepler"], ["Capler", "Kepler"]]) assert.deepEqual(one(want), [title], want);
  const many = ["Kepler", "Kepler Voice", "Kepler Eyes", "Kepler Night Worker"].map((title) => ({ title, repo: "Kepler" }));
  for (const [want, title] of [["Kepla", "Kepler"], ["Capler", "Kepler"], ["Keppler", "Kepler"], ["Kepler Vois", "Kepler Voice"], ["Night Worker", "Kepler Night Worker"]]) assert.deepEqual(nearest(many, want).map((s) => s.title), [title], want);
  for (const want of ["Hafen", "Steuererklärung", "die", ""]) assert.deepEqual(one(want), [], want);
});

const hostOf = (titles) => ({ list: () => titles.map((t) => ({ key: t, sessionId: `id-${t}`, title: t, repo: "app", status: "idle" })), dormant: () => [], asksOf: () => [], itemsAfter: () => [], onChange: () => () => {}, setAway() {} });
function setUp({ here = ["Kepler", "Hafen Main"], there = ["Kepler", "Kamera"] } = {}) {
  const den = createSessionTalk({ host: hostOf(there), consult: async () => ({}), log: { info() {}, warn() {} } }), kept = [];
  const talks = createSessionTalk({
    host: hostOf(here), consult: async () => ({}), log: { info() {}, warn() {} }, store: { get: () => null, set: (l) => kept.push(l) },
    net: () => ({ all: () => [{ id: "k2", name: "Lena", connected: true }], call: async (id, does, input) => (does === "sessions" ? { sessions: there.map((t) => ({ id: `id-${t}`, title: t, repo: "app", status: "working", at: null })) } : den.serve[does]?.(input) ?? {}), stream: () => { throw new Error("no line"); } }),
  });
  return { talks, kept, opens: createOpener({ talks, keplers: () => [{ id: null, name: "Juliette" }, { id: "k2", name: "Lena" }], language: () => "de", name: () => "Jarvis" }) };
}

test("it is there at once, wherever it runs, until back, another one or the screen's end", async () => {
  const { talks, kept, opens } = setUp();
  assert.equal(await opens("room:1", "Wie spät ist es?"), null);
  assert.deepEqual(await opens("room:1", "Öffne Session Kamera"), { reply: "Kamera, still at work.", line: { title: "Kamera", kepler: { id: "k2", name: "Lena" }, lasting: true } });
  assert.deepEqual([talks.through("room:1", { fresh: true }).title, (await talks.look("room:1")).kepler], ["Kamera", "Lena"], "called by its name, the assistant is not meant any more");
  assert.equal((await opens("room:1", "Öffne die Session Hafen Mein")).reply, "Hafen Main.");
  assert.equal(talks.through("room:1").title, "Hafen Main");
  assert.deepEqual(kept.filter(Boolean), [], "a restart closes the screen, and with it the session");
  talks.screenOff();
  assert.equal(talks.through("room:1"), null);
  assert.equal(await opens("room:1", "Öffne Session Steuererklärung"), null, "the assistant looks for it, or asks");
});

test("without the word session it has to be all of its name, or one whose name stands on the screen", async () => {
  const { talks } = setUp({ here: ["Hafen Main", "Kepler Night Worker"], there: ["Kamera"] }), names = [];
  const opens = createOpener({ talks, keplers: () => [{ id: null, name: "Juliette" }, { id: "k2", name: "Lena" }], language: () => "de", name: () => "Jarvis", named: () => names });
  for (const said of ["Geh zu Main", "Geh zum Worker", "Wechsel zum nächsten Punkt"]) assert.equal(await opens("room:1", said), null, said);
  assert.equal((await opens("room:1", "Wechsel zu Hafen Mein")).reply, "Hafen Main.");
  names.push({ id: "id-Kepler Night Worker", title: "Kepler Night Worker" });
  assert.equal((await opens("room:1", "Wechsel zum Night Worker")).reply, "Kepler Night Worker.");
  talks.screenOff();
});

test("the same name on both: asked which, and the Kepler's name alone is the answer", async () => {
  const { talks, opens } = setUp(), r = await opens("room:1", "Öffne Session Kepler");
  assert.deepEqual(r, { reply: "Kepler is there on Juliette and on Lena. Which one?", line: null });
  assert.equal((await opens("room:1", "Die auf Lena")).line.kepler.name, "Lena");
  assert.equal((await opens("room:1", "Öffne Session Kepler auf Juliette")).line.kepler, null);
  await opens("room:1", "Öffne Session Kepler");
  assert.equal(await opens("room:1", "Ach, lass mal"), null);
  assert.equal(await opens("room:1", "Lena"), null, "asked no longer");
  talks.screenOff();
});

test("a line put through for good by hand waits for the big screen, and holds again after it; so does one asked for while that is open", async () => {
  const { talks, kept, opens } = setUp({ here: ["Kepler", "Hafen Main"], there: ["Kamera", "Kepler"] });
  talks.spokenAt("room:1");
  assert.equal((await talks.connect("Kepler on Lena", { lasting: true })).session, '"Kepler" on "Lena"', "the Kepler named with it");
  assert.equal((await opens("room:1", "Öffne Session Hafen Main")).reply, "Hafen Main.");
  assert.equal(kept.at(-1).title, "Kepler", "a restart now would bring that one back");
  talks.screenOff();
  assert.deepEqual([talks.through("room:1").title, talks.through("room:1").kepler.name], ["Kepler", "Lena"]);
  talks.hangUp();
  assert.equal(kept.at(-1), null);
  talks.screenOff();
  assert.equal(talks.through("room:1"), null, "ended by hand it stays ended");
  await talks.connect("Kepler on Lena", { lasting: true });
  await opens("room:1", "Öffne Session Hafen Main");
  talks.hangUp();
  talks.screenOff();
  assert.deepEqual([talks.through("room:1"), kept.at(-1)], [null, null], "back, said to the one on the screen, is back from both");
});

test("switch, and nothing more: to the one that stands there, to the one before, or asked which", async () => {
  for (const t of ["Wechsel", "Wechsel Session", "Wechsle bitte", "Jarvis, wechsel mal", "Session wechseln", "Wechsel zur nächsten Session", "Nächste Session", "Zur anderen Session"]) assert.equal(switchWanted(t, { language: "de", name: "Jarvis" }), true, t);
  for (const t of ["Wechsel zu Kamera", "Wechsel den Branch", "Der Wechsel war gut", "Die nächste Session wird lang"]) assert.equal(switchWanted(t, { language: "de" }), false, t);
  assert.deepEqual(["switch", "next session please", "switch the branch"].map((t) => switchWanted(t)), [true, true, false]);

  const { talks } = setUp({ here: ["Hafen Main", "Kepler"], there: ["Kamera"] });
  let names = [];
  const opens = createOpener({ talks, keplers: () => [{ id: null, name: "Juliette" }, { id: "k2", name: "Lena" }], language: () => "de", name: () => "Jarvis", named: () => names });
  assert.equal((await opens("room:1", "Wechsel")).reply, "Nobody is waiting right now.");
  names = [{ id: "id-Kamera", title: "Kamera" }];
  assert.equal((await opens("room:1", "Wechsel")).line.title, "Kamera");
  names = [{ id: "id-Hafen Main", title: "Hafen Main" }];
  assert.equal((await opens("room:1", "Wechsel Session")).line.title, "Hafen Main");
  names = [];
  assert.equal((await opens("room:1", "Wechsel")).line.title, "Kamera", "nobody waits: back to the one before");
  names = [{ id: "id-Hafen Main", title: "Hafen Main" }, { id: "id-Kepler", title: "Kepler" }];
  assert.equal((await opens("room:1", "Wechsel")).reply, "Which one: Hafen Main or Kepler?");
  assert.equal((await opens("room:1", "Hafen")).line.title, "Hafen Main");
  await opens("room:1", "Wechsel");
  assert.equal(await opens("room:1", "Was gibt es Neues?"), null);
  talks.screenOff();
});

test("closed by a word, also out of a session, which does not get it for an order", async () => {
  const of = (language, name) => createOpener({ talks: { leave() {}, leaves: () => null, before: () => null, open: async () => null }, keplers: () => [{ id: null, name: "Lena" }], language: () => language, name: () => name });
  const de = of("de", "Jarvis"), en = of("en", "Nova");
  for (const t of ["Kepler One beenden.", "Jarvis, beende bitte Kepler One", "Mach Kepler One aus", "Kepler One bitte schließen", "Job Kepler One beenden", "Close Kepler One", "Kannst du Kepler One beenden?", "Könntest du Kepler One beenden?", "Kannst du mal Kepler One beenden?"]) assert.deepEqual(await de("room:1", t), { reply: "", line: null, close: true }, t);
  for (const t of ["Kepler One", "Mach Kepler One", "Kepler One beenden dauert zu lange", "Soll ich Kepler One beenden?", "Kepler One beenden?", "Wieso Kepler One aus?", "Wenn Kepler One aus", "Teste Kepler One beenden", "Schließ das Bild"]) assert.equal((await de("room:1", t))?.close, undefined, t);
  assert.equal((await en("room:1", "Nova, close Kepler One, please")).close, true);
});
