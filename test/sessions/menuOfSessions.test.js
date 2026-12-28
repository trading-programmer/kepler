// The overview on Kepler One (assistant/one/menu.js): all sessions, who waits first, and the words that bring it back.
import { test } from "node:test";
import assert from "node:assert/strict";
import { menuHtml, menuWanted } from "../../assistant/one/menu.js";
import { createOpener } from "../../assistant/one/open.js";
import { createWaiting } from "../../assistant/one/waiting.js";

const now = Date.parse("2026-12-26T18:00:00Z"), s = (title, status, o = {}) => ({ id: `id-${title}`, title, kepler: null, status, since: "2026-12-26T17:50:00Z", at: "2026-12-26T17:00:00Z", asks: null, last: null, said: null, ...o });

test("who waits, who has answered, who works, who is through, and the ones asleep in a line", () => {
  const html = menuHtml([s("Old", "asleep"), s("Idle", "idle", { last: "All **done** <here>." }), s("Busy", "working", { kepler: "Den", said: "make the lamps dim" }), s("News", "idle", { last: "Green." }), s("Waits", "idle", { asks: "Which one?", last: "x" })], { done: new Set(["id-News"]), me: "Office", now });
  assert.deepEqual([...html.matchAll(/class="m (\w+)"><b>(\w+)</g)].map((m) => [m[2], m[1]]), [["Waits", "asks"], ["News", "done"], ["Busy", "working"], ["Idle", "idle"]]);
  assert.match(html, /<b>Waits<\/b><u>Office<\/u><em>waits for your answer<\/em><p>Which one\?<\/p>/);
  assert.match(html, /<b>Busy<\/b><u>Den<\/u><em>at work for 10 min<\/em><p>make the lamps dim<\/p>/);
  assert.match(html, /<p>All done here\.<\/p>/);
  assert.match(html, /<p class="sleeps"><b>Asleep<\/b> Old<\/p>$/);
  assert.doesNotMatch(menuHtml([s("One", "idle")], { me: "Office", now }), /<u>/, "one Kepler alone is not named");
  assert.deepEqual([menuHtml([]), menuHtml([s("Old", "asleep")], { now })].map((h) => /No session is open/.test(h)), [true, true]);
  assert.match(menuHtml([s("Waits", "idle", { asks: "Run npm test?", rights: true })], { now }), /<em>waits for your permission<\/em>/);
});

test("the words that bring it back, also out of a session, and nothing is said", async () => {
  const de = (t) => menuWanted(t, { language: "de", name: "Jarvis" });
  for (const t of ["Übersicht", "Zurück zur Übersicht", "Jarvis, Hauptmenü bitte", "Zeig mir alle Sessions", "Geh ins Hauptmenü", "Welche Sessions laufen gerade?", "Übersicht aller Sessions", "Übersicht über alle Sessions", "Haupt-Menü", "Übersicht, bitte", "Meine Sessions", "Öffne die Übersicht", "Ich habe gesagt, gehe ins Hauptmenü.", "Kids help menu.", "Main menu", "Overview"]) assert.equal(de(t), true, t);
  for (const t of ["Zurück", "Öffne Session Übersicht Küche", "Gib mir eine Übersicht über die Kosten", "Die Sessions sind gut", "Zeig mir das Menü der Kantine", "Was für eine Übersicht?", "Welche Übersicht?", "Gibt es da eine Übersicht?", "Öffne das Menü", "Öffne die Startseite", "Die Übersicht ist gut", "Alle Sessions beenden"]) assert.equal(de(t), false, t);
  assert.deepEqual(["overview", "show me all sessions", "back to the main menu", "which sessions are running", "an overview of the costs", "open the menu", "what overview"].map((t) => menuWanted(t)), [true, true, true, true, false, false, false]);
  const left = [], opens = createOpener({ talks: { leave: (p) => left.push(p) }, keplers: () => [{ id: null, name: "Office" }], language: () => "de", name: () => "" });
  assert.deepEqual([await opens("room:1", "Übersicht"), left], [{ reply: "", line: null, home: true }, ["room:1"]]);
  assert.equal((await opens("room:1", "Charles, Hauptmenü.")).home, true);
});

test("told when it is different, with who has answered", async () => {
  const got = [];
  let all = [s("A", "working")];
  const w = createWaiting({ list: async () => all, current: async () => null, tell: (m) => got.push(m), menu: (list, done) => `${list.length} ${[...done]}`, lookMs: 5 });
  w.start();
  await new Promise((r) => setTimeout(r, 25));
  all = [s("A", "idle")];
  await new Promise((r) => setTimeout(r, 25));
  w.stop();
  assert.deepEqual(got.filter((m) => m.type === "menu").map((m) => m.html), ["1 ", "1 id-A"]);
});

test("on the overview a name alone opens a session, and back is back at the assistant; elsewhere neither", async () => {
  const all = [{ id: "a", title: "Kepler" }, { id: "b", title: "Kepler" }, { id: "c", title: "Garden: plans for spring" }], asked = [];
  let there = all;
  const talks = { leave() {}, leaves: (t) => (/^zurück$/i.test(t) ? "" : null), before: () => null, open: async (place, o) => { asked.push(o); return null; } };
  const opens = createOpener({ talks, keplers: () => [{ id: null, name: "Office" }, { id: "k2", name: "Den" }], language: () => "de", name: () => "Jarvis", listed: () => there });
  for (const [said, title, kepler] of [["Kepler", "Kepler"], ["Jarvis, Kepler auf Den", "Kepler", "k2"], ["Öffne Kepler", "Kepler"], ["Zeig mir Kepler, bitte", "Kepler"], ["Session Kepler", "Kepler"], ["Geh zu Garden", "Garden"], ["Mach mal den Garden auf", "Garden"]]) {
    asked.length = 0;
    await opens("room:1", said);
    assert.deepEqual(asked, [{ title, ...(kepler && { kepler }), whole: ["a", "b", "c"] }], said);
  }
  there = [...all, { id: "d", title: "Hafen Main" }, { id: "e", title: "Jarvis" }];
  asked.length = 0;
  for (const t of ["Nein", "Jarvis", "Kepla"]) assert.equal(await opens("room:1", t), null, t);
  assert.deepEqual(asked, [], "one word alone has to stand in a name just so, and the assistant's own is a call");
  await opens("room:1", "Öffne Kepla");
  assert.equal(asked[0].title, "Kepla", "with a verb it may be misheard");
  there = all;
  assert.deepEqual(await opens("room:1", "Zurück"), { reply: "", line: null, start: true });
  asked.length = 0;
  await opens("room:1", "Wie viele Leute kommen eigentlich morgen zum Essen vorbei?");
  there = null;
  for (const t of ["Kepler", "Zeig mir Kepler", "Zurück"]) assert.equal(await opens("room:1", t), null, t);
  assert.deepEqual(asked, [], "a whole sentence is no name, and without the overview a name alone is said to the assistant");
});
