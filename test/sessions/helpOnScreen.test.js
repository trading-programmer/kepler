// "Help" on Kepler One (assistant/one/help.js): the words for it, what stands there where, and that each example is understood as it says.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { getConfig } from "../../core/config.js";
import { decisionOf } from "../../assistant/one/allow.js";
import { createOne } from "../../assistant/one/index.js";
import { helpHtml, helpLeft, helpOf, helpWanted } from "../../assistant/one/help.js";
import { menuWanted } from "../../assistant/one/menu.js";
import { createOpener, sessionWanted, switchWanted } from "../../assistant/one/open.js";
import { wayOf } from "../../assistant/one/shown.js";
import { orderIn } from "../../assistant/one/shows.js";
import { createSessionTalk } from "../../assistant/sessionTalk.js";

const name = "Kepler", sessions = ["Garden: plans for the whole spring", "web-app", "Lab"];
const picture = (there) => ({ kind: "image", there }), video = (there) => ({ kind: "video", there });
const PLACES = [
  { }, { menu: true, text: true }, { session: true, text: true, show: picture(true) }, { session: true, show: picture(false) }, { session: true, text: true, show: video(true) },
  { session: true, show: video(false) }, { session: true, ask: "rights", text: true, show: video(true) }, { session: true, ask: "choice", text: true, show: video(true), several: true },
].map((p) => ({ name, sessions, cuts: true, ...p }));

test("the words for it and out of it, and nothing that is work for somebody", () => {
  const de = (t) => helpWanted(t, { language: "de", name: "Jarvis" }), en = (t) => helpWanted(t, { name: "Nova" });
  for (const t of ["Hilfe", "Jarvis, Hilfe bitte.", "Zeig mir die Hilfe", "Mach mal die Hilfe auf", "Was kann ich hier alles sagen?", "Welche Befehle gibt es?", "Alle Befehle", "Handbuch", "Charles, Hilfe", "Help."]) assert.ok(de(t), t);
  for (const t of ["Help", "Nova, show me the help", "What can I say?", "Which commands are there?", "The manual, please"]) assert.ok(en(t), t);
  for (const t of ["Hilf mir mit dem Build", "Schreib die Hilfe neu", "Hilfe für die Kommandozeile", "Erste Hilfe", "Help menu", "Was kann ich tun?", "Welche Befehle hat die CLI?", "Keine Hilfe", "Ohne Hilfe", "Weitere Befehle", "Kubectl help", ""]) assert.ok(!de(t), t);
  for (const t of ["Help me with the build", "Write the help", "What can I say to them", "Open the manual test"]) assert.ok(!en(t), t);
  // In a session these may be an answer or an order to it.
  const there = (t) => helpWanted(t, { language: "de", name: "Jarvis", session: true });
  for (const t of ["Hilfe", "Hilfe bitte", "Charles, Hilfe", "Was kann ich sagen?", "Zeig mir die Hilfe", "Help.", "Jarvis, alle Befehle", "Jarvis, welche Befehle gibt es?"]) assert.ok(there(t), t);
  for (const t of ["Die Hilfe", "Das Handbuch", "Alle Befehle", "Zeig mir alle Befehle", "Öffne das Handbuch", "Welche Befehle hast du?", "Welche Befehle kann ich benutzen?"]) assert.ok(!there(t), t);
  for (const t of ["Zurück", "Job zurück", "Danke", "Hilfe weg", "Mach die Hilfe zu", "Back"]) assert.ok(helpLeft(t, { language: "de", name: "Jarvis" }), t);
  for (const t of ["Zurück zu den Tests", "Hauptmenü", "Danke, mach weiter mit dem Build"]) assert.ok(!helpLeft(t, { language: "de", name: "Jarvis" }), t);
});

test("only what works where the owner is, never more than a screen holds, and a short name in the examples", () => {
  const keys = (o) => helpOf(o).flatMap((g) => g.rows.map((r) => r.key));
  assert.deepEqual(keys(PLACES[0]), ["talk", "askone", "tell", "menu", "open", "switch", "cut", "close"]);
  assert.deepEqual(keys(PLACES[1]), ["name", "leave", "read", "open", "switch", "cut", "close"]);
  assert.deepEqual(keys({ name, session: true, ask: "rights", text: true }), ["allow", "denybut", "leave", "read", "menu", "switch", "close"], "nobody else's name to give as an example");
  for (const p of PLACES) { const all = helpOf(p); assert.ok(all.slice(0, -1).flatMap((g) => g.rows).length <= 6 && all.at(-1).rows.length <= 5 && all.length <= 3, JSON.stringify(p)); }
  assert.match(helpHtml(PLACES[0]), /<b>Open session Lab<\/b><span>opens it<\/span>/);
  assert.match(helpHtml({ ...PLACES[0], several: true, sessions: ["<b>"] }), /<b>Open session &lt;b&gt;<\/b><span>opens it, whichever computer it runs on<\/span>/);
});

test("each example is understood as it says, in both languages, and stands in the manual", async (t) => {
  t.after(() => { getConfig().identity.language = "en"; });
  const talks = createSessionTalk({ host: { list: () => [], dormant: () => [], asksOf: () => [], itemsAfter: () => [], onChange: () => () => {} }, consult: async () => ({}), log: { info() {}, warn() {} } });
  const manual = fs.readFileSync(new URL("../../docs/kepler-one.md", import.meta.url), "utf8"), tried = new Set();
  for (const language of ["en", "de"]) {
    getConfig().identity.language = language;
    const o = { language, name }, order = (kind, there, state = "still") => (s) => orderIn(s, { ...o, kind, there, state });
    const asked = [], opens = (listed) => createOpener({ talks: { leave() {}, before: () => null, leaves: () => null, open: async (place, x) => { asked.push(x.title); return null; } }, keplers: () => [{ id: null, name: "Den" }], language: () => language, name: () => name, listed: () => listed });
    const nobodys = async (s) => (await opens(null)("room:1", s)) === null && !helpWanted(s, o) && talks.leaves(s) === null && !decisionOf(s, o)?.allow;
    const IS = {
      talk: nobodys, askone: nobodys, tell: nobodys, direct: nobodys, pick: nobodys,
      menu: (s) => menuWanted(s, o), open: (s) => sessionWanted(s, o)?.title === "Lab", switch: (s) => switchWanted(s, o), close: async (s) => (await opens(null)("room:1", s))?.close === true,
      name: async (s) => { asked.length = 0; await opens([{ id: "l", title: "Lab" }])("room:1", s); return asked[0] === "Lab"; },
      leave: (s) => talks.leaves(s) === "", aside: (s) => talks.leaves(s)?.length > 3, cut: (s) => s === name,
      allow: (s, i) => decisionOf(s, o)?.allow === (i === 0), denybut: (s) => { const d = decisionOf(s, o); return d?.allow === false && d.message.length > 3; },
      read: (s, i) => wayOf(s, language, name) === ["down", "up", "top"][i],
      image: (s, i) => order("image", true)(s) === ["big", "hide"][i], video: (s, i) => order("video", true)(s) === ["big", "hide"][i], imageback: (s) => order("image", false)(s) === "show", videoback: (s) => order("video", false)(s) === "show",
      play: (s, i) => order("video", true, ["still", "playing", "paused"][i])(s) === ["play", "pause", "again"][i],
    };
    for (const { key, say } of PLACES.flatMap((p) => helpOf(p).flatMap((g) => g.rows))) for (const [i, s] of say.entries()) {
      assert.ok(await IS[key](s, i), `${language}, ${key}: ${s}`);
      tried.add(key);
      if (language === "en" && key !== "cut" && key !== "name") assert.ok(manual.includes(`"${s.replace("Lab", "web-app")}"`), `not in docs/kepler-one.md: ${s}`);
    }
    assert.deepEqual(Object.keys(IS).filter((k) => !tried.has(k)), [], "nothing left out");
    tried.clear();
  }
});

test("in a session, words that may be for it are the help's only after the name, which a room's microphone leaves out", async (t) => {
  let key = null;
  const one = createOne({
    providers: () => [{ key: "tv", list: async () => [{ id: "1", name: "TV" }], open: async (id, r) => { key = /one\/([^/]+)/.exec(r.url())[1]; }, close: async () => {} }], chosen: () => "tv:1", missing: () => null, leaveMs: 10, screenOff: async () => {}, listAll: async () => [], openAt: async () => "s1",
    lookAt: async () => ({ id: "s1", title: "Lab", kepler: null, status: "idle", since: new Date().toISOString(), doing: null, said: "Done.", ask: null }),
    ears: () => [{ key: "ears", list: async () => [{ id: "a", name: "Den", place: "room:a", ready: true }] }], chosenMic: () => null, speaker: () => "screen", log: { log() {}, warn() {} },
  });
  t.after(() => one.close());
  await one.open();
  await new Promise((r) => setTimeout(r, 20));
  one.join(key, () => {}, "p");
  for (const what of ["open", "shown"]) one.said(key, { what, page: "p" });
  await one.seeSession();
  assert.deepEqual([one.helpOrder("room:a", "Which commands are there?"), one.helpOrder("room:a", "Which commands are there?", { fresh: true }), one.helpOrder("room:a", "Help")], [false, true, true]);
});
