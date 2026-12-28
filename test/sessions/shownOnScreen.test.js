// The last picture or film on Kepler One (assistant/one/shows.js), whose file it is and how it comes over from the other Kepler
// (assistant/sessionShow.js), and what the owner says about it.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createShows, orderIn, orderOf } from "../../assistant/one/shows.js";
import { afterCall } from "../../assistant/one/shown.js";
import { shownFile, shownOf } from "../../assistant/sessionList.js";
import { bring, pieceOf, showHere } from "../../assistant/sessionShow.js";

const soon = (ms = 5) => new Promise((r) => { setTimeout(r, ms); });
const user = (text, o = {}) => ({ id: text, kind: "user", text, ...o }), shot = (id, file = `${id}.png`) => ({ id, kind: "tool", shot: file });
const film = (id, ...media) => ({ id, kind: "tool", media });

test("the last one a session showed, and whether it is still what the owner talks about", () => {
  assert.equal(shownOf([user("hi"), { id: "x", kind: "tool" }]), null);
  assert.deepEqual(shownOf([user("one"), shot("a"), shot("b")]), { id: "b", kind: "image", name: "", fresh: true });
  assert.deepEqual(shownOf([shot("a"), film("f", { kind: "audio", name: "Voice", file: "v.mp3" }, { kind: "video", name: "Cut 1", file: "1.mp4" }, { kind: "video", name: "Cut 2", file: "2.mp4" }), user("nice")]), { id: "f/2", kind: "video", name: "Cut 2", fresh: true });
  assert.equal(shownOf([shot("a"), film("f", { kind: "audio", name: "Voice", file: "v.mp3" })]).id, "a", "a sound is nothing to look at");
  // A picture it looked at itself counts, too: what it works on stands there, not what it showed an hour ago.
  const read = (id, file, state = "done") => ({ id, kind: "tool", name: "Read", state, input: { file_path: file } });
  assert.deepEqual(shownOf([shot("a"), read("r", "C:\\work\\frame 12.JPG"), read("t", "notes.md"), read("later", "next.png", "running")]), { id: "r", kind: "image", name: "", fresh: true, looked: true });
  const cut = film("f", { kind: "video", name: "Cut", file: "c.mp4" });
  assert.deepEqual([[user("make it"), cut, read("r", "x.png")], [cut, user("nice, go on"), read("r", "x.png")], [user("make it"), cut, shot("a")]].map((l) => shownOf(l).id), ["f/0", "r", "a"], "a film just shown stays until the owner says something else");
  assert.equal(shownOf([read("r", "x.png"), shot("a")]).id, "a");
  assert.equal(shownOf([shot("a"), user("nice"), user("from another session", { from: "Den" }), user("and now something else")]).fresh, false);
});

test("what is said about it: without its name only what can mean nothing else", () => {
  const de = (t, o = {}) => orderOf(t, { language: "de", name: "Jarvis", kind: "video", ...o }), en = (t, o = {}) => orderOf(t, { kind: "video", ...o });
  for (const t of ["Video starten", "Starte das Video", "Jarvis, spiel den Film ab", "Mach das Video an", "Kannst du das Video abspielen?", "Play", "Video ab"]) assert.equal(de(t), "play", t);
  for (const t of ["Video stoppen", "Video Stopp", "Halt das Video an", "Video pausieren", "Pause das Video bitte"]) assert.equal(de(t, { state: "playing" }), "pause", t);
  assert.deepEqual(["Stopp", "Pause", "Anhalten"].map((t) => [de(t, { state: "playing" }), de(t)]), [["pause", null], ["pause", null], ["pause", null]]);
  assert.deepEqual([de("Video weiter", { state: "paused" }), de("Weiter", { state: "paused", halted: true }), de("Weiter", { state: "paused" }), de("Weiter"), de("Starten")], ["play", "play", null, null, null]);
  assert.deepEqual([de("Video von vorne", { state: "playing" }), de("Spiel den Film nochmal von Anfang an")], ["again", "again"]);
  assert.deepEqual([de("Bild weg", { kind: "image" }), de("Bild ausblenden", { kind: "image" }), de("Blende das Video aus"), de("Mach das Bild weg", { kind: "image" })], ["hide", "hide", "hide", null]);
  assert.deepEqual([de("Zeig das Bild nochmal", { kind: "image", there: false }), de("Zeig mir das Video wieder", { there: false }), de("Video starten", { there: false }), de("Zeig mir das Bild", { kind: "image" })], ["show", "show", null, null]);
  for (const t of ["Starte den Videocall mit Ben", "Wie lang ist das Video?", "Schneid das Video kürzer", "Das Video ist gut", "Mach das Bild etwas heller", "Los", "Ist das Video fertig?"]) for (const kind of ["video", "image"]) assert.equal(de(t, { kind }), null, t);
  assert.deepEqual([en("play the video"), en("stop", { state: "playing" }), en("continue the video", { state: "paused" }), en("play it from the beginning"), en("play the video from the beginning"), en("make the video shorter"), en("hide the video")], ["play", "pause", "play", null, "again", null, "hide"]);
});

test("an order in German that was written down in English counts as well", () => {
  const de = (t, o = {}) => orderIn(t, { language: "de", name: "Jarvis", kind: "video", ...o });
  assert.deepEqual([de("Video playing."), de("Video stop.", { state: "playing" }), de("Picture large", { kind: "image" }), de("Video starten"), de("Go back", { big: true })], ["play", "pause", "big", "play", "small"]);
  for (const t of ["Video", "The video is playing in the wrong format", "Schneid das Video kürzer"]) assert.equal(de(t), null, t);
});

test("what is left of the name before a short order does not matter, a word that means something does", () => {
  assert.deepEqual(["Job zurück.", "Java, Video starten", "Charles Hauptmenü"].map(afterCall), ["zurück.", "Video starten", "Hauptmenü"]);
  for (const t of ["Zurück", "Nicht zurück", "Roll zurück", "Wie zurück?", "Push hoch", "Alles zurück", "Commit zurück", "Schritt zurück", "Rebase zurück", "Version hoch", "Neues Video starten", "Docker down", "Fahr runter", "Lösche alle Sessions", "Erstelle Übersicht", "Server stopp", "Kannst du bitte wieder ganz zurück", ""]) assert.equal(afterCall(t), null, t);
});

test("as large as the screen, and back beside the words without leaving the session; what may be work for the session is not taken", () => {
  const de = (t, o = {}) => orderOf(t, { language: "de", name: "Jarvis", kind: "image", ...o }), en = (t, o = {}) => orderOf(t, { kind: "video", ...o });
  for (const t of ["Bild groß", "Mach das Bild groß", "Bild im Vollbild", "Vollbild", "Jarvis, mach das Bild bitte groß", "Zeig mir das Bild groß", "Zeig das Bild auf dem ganzen Schirm"]) assert.equal(de(t), "big", t);
  for (const t of ["Zurück", "Klein", "Wieder klein", "Bild klein", "Mach das Bild wieder klein", "Vollbild aus", "Geh zurück"]) assert.equal(de(t, { big: true }), "small", t);
  for (const big of [false, true]) for (const t of ["Groß", "Mach das groß", "Mach das Bild größer", "Mach das kleiner", "Mach den Knopf größer", "Mach das Bild weg"]) assert.equal(de(t, { big }), null, t);
  assert.deepEqual([de("Zurück"), de("Klein"), de("Bild weg", { big: true })], [null, null, "hide"], "beside the words, back leaves the session");
  assert.deepEqual([en("video large"), en("full screen"), en("back", { big: true }), en("back"), en("play the video", { big: true }), en("make the button bigger")], ["big", "big", "small", null, "play", null]);
});

test("only the last one stands there, a film waits, and it goes with its session", async () => {
  let t = 0, asks = false;
  const told = [], done = [], shows = createShows({ tell: (m) => told.push(m), language: () => "en", name: () => "Nova", asked: () => asks, clock: () => t, log: { warn: (m) => told.push(m) } });
  const get = (file) => async () => ({ file, type: "image/png", done: () => done.push(file) }), a = { id: "a", kind: "image", name: "", fresh: true };
  shows.from("s1", { ...a, id: "old", fresh: false }, get("old.png"));
  await soon();
  assert.deepEqual([told, shows.order("play the video")], [[], null], "an old one is not brought up again by itself");
  assert.deepEqual(shows.order("show the picture"), { rests: false });
  await soon();
  assert.deepEqual([told.at(-1).show.kind, shows.file(told.at(-1).show.key).file], ["image", "old.png"]);
  const first = told.at(-1).show.key;
  shows.from("s1", a, get("a.png"));
  shows.from("s1", { id: "f/0", kind: "video", name: "Cut", fresh: true }, get("f.mp4"));
  await soon();
  const { key } = told.at(-1).show;
  assert.deepEqual([shows.file(first), shows.file(key).file, done], [null, "f.mp4", ["old.png", "a.png"]], "one overtaken on its way never stands there");
  for (let i = 0; i < 3; i++) shows.from("s1", { id: "f/0", kind: "video", name: "Cut", fresh: false }, get("again.mp4"));
  assert.equal(shows.file(key).file, "f.mp4", "it stays while the talk goes on");
  assert.deepEqual([shows.order("play the video"), told.at(-1)], [{ rests: true }, { type: "film", to: "play" }]);
  shows.is(key, "playing");
  shows.from("s1", { id: "r", kind: "image", name: "", fresh: true, looked: true }, get("r.png"));
  assert.equal(shows.file(key).file, "f.mp4", "what the session only looks at does not end the film the owner watches");
  assert.deepEqual([shows.halt(), told.at(-1), shows.order("stop")], [true, { type: "film", to: "pause" }, { rests: false }]);
  shows.is(key, "paused");
  assert.equal(shows.halt(), false);
  t += 30_000;
  asks = true;
  assert.equal(shows.order("go on"), null, "the session waits for an answer: that is one");
  asks = false;
  assert.deepEqual(shows.order("go on"), { rests: true });
  shows.is(key, "playing");
  shows.is(key, "paused");
  assert.equal(shows.order("go on"), null, "something else had stopped it");
  shows.order("pause the video");
  t += 61_000;
  assert.equal(shows.order("go on"), null, "too long ago");
  shows.again();
  assert.deepEqual(told.at(-1).show, { key, kind: "video", name: "Cut" }, "for a page loaded anew");
  shows.from("s2", null, null);
  assert.deepEqual([told.at(-1), shows.file(key), shows.order("show the video")], [{ type: "show", show: null }, null, null]);
});

test("its file: only what the session itself showed, whole also from the other Kepler", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "show-")), file = path.join(dir, "a.png"), bytes = Buffer.alloc(5 * 1024 * 1024 + 7, 3), into = path.join(dir, "in");
  fs.writeFileSync(file, bytes);
  let items = [shot("z", file), shot("a", file), { id: "r", kind: "tool", input: { file_path: file } }];
  const host = { list: () => [{ key: "k", sessionId: "s", status: "idle" }, { key: "o", sessionId: "own", status: "idle", owner: true }], itemsAfter: () => items };
  assert.deepEqual([shownFile(host, "s", "a"), showHere(host, { id: "s", show: "a" }).type], [file, "image/png"]);
  for (const show of ["r", "z", "nothing", "a/0", "../a.png"]) assert.throws(() => showHere(host, { id: "s", show }), /not kept any more/, show);
  for (const id of ["other", "own"]) assert.throws(() => showHere(host, { id, show: "a" }), /not kept any more/, "the assistant's own conversation is nobody's");
  const were = items;
  items = [shot("a", file), { id: "r", kind: "tool", name: "Read", state: "done", input: { file_path: file } }];
  assert.equal(showHere(host, { id: "s", show: "r" }).file, file, "one it looked at");
  assert.throws(() => showHere(host, { id: "s", show: "a" }), /not kept any more/);
  items = were;
  let asked = 0;
  const got = await bring((at) => { asked++; return pieceOf(host, { id: "s", show: "a", at }); }, { dir: into });
  assert.deepEqual([got.type, asked, fs.readFileSync(got.file).equals(bytes)], ["image/png", 3, true]);
  await got.done();
  await assert.rejects(bring(async (at) => { if (at) throw new Error("the line is down"); return pieceOf(host, { id: "s", show: "a" }); }, { dir: into }), /line is down/);
  await assert.rejects(bring(async () => ({ type: "text/html", size: 3, data: "YWJj" }), { dir: into }), /neither a picture nor a film/);
  let wanted = 2;
  await assert.rejects(bring((at) => pieceOf(host, { id: "s", show: "a", at }), { dir: into, still: () => --wanted > 0 }), /another one stands there/);
  await assert.rejects(bring((at) => pieceOf(host, { id: "s", show: "a", at }), { dir: into, most: 1000 }), /too large/);
  assert.deepEqual(fs.readdirSync(into), [], "nothing half is left");
  items = [...items, film("f", { kind: "video", file: path.join(dir, "gone.mp4") })];
  for (const show of ["a", "f/0"]) assert.throws(() => showHere(host, { id: "s", show }), /not kept any more/, "an older one, and one whose file is gone");
  items = items.slice(0, -1);
  await assert.rejects(pieceOf(host, { id: "s", show: "a", at: -1 }), /number of bytes/);
  fs.rmSync(dir, { recursive: true, force: true });
});
