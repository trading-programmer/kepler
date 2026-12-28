// Kepler One led from the phone or the PC (api/chat.js with assistant/one/talk.js): the answer is heard out of the big screen,
// and the device that asked gets as long a silence in its place.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import createChatRouter from "../../api/chat.js";
import { playMs, silence } from "../../assistant/audioFile.js";
import { createOne, _useOneForTests } from "../../assistant/one/index.js";
import { shown, wayOf } from "../../assistant/one/shown.js";
import bigScreenTools from "../../assistant/tools/one.js";

let speaker = "screen", mic = "kepler:phone", plays = true; // plays: the page says at once that it was heard
const run = { page: null }, got = [], sound = silence(1500).map((b, i) => (i < 44 ? b : 1));
const one = createOne({
  providers: () => [{ key: "tv", list: async () => [{ id: "1", name: "TV" }], open: async (id, r) => { run.key = /one\/([^/]+)/.exec(r.url())[1]; }, close: async () => {} }], chosen: () => "tv:1", missing: () => null, leaveMs: 10,
  ears: () => [{ key: "kepler", list: async () => [{ id: "phone", name: "Phone", place: "phone" }, { id: "pc", name: "PC", place: "pc" }] }], chosenMic: () => mic, speaker: () => speaker, log: { log() {}, warn() {} },
});
_useOneForTests(one);
const app = express();
app.use(express.json());
app.use("/api", createChatRouter({
  cfg: {}, remember: () => {}, inPieces: () => false, speakParts: async function* () { yield Buffer.from(sound); },
  ask: async (question, ctx) => { ctx.onTextDelta("It is noon, and it is raining."); return { text: "It is noon, and it is raining.", toolsUsed: [], toolDetails: [] }; },
}));
const server = app.listen(0);
after(async () => { await one.close(); _useOneForTests(null); server.close(); });
const soon = (ms = 20) => new Promise((r) => setTimeout(r, ms));
async function ask(origin = "phone") {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/voice/ask-stream`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "How late is it over there", chatId: "test:big", origin }) });
  return (await res.text()).trim().split("\n").map((l) => JSON.parse(l)).filter((e) => e.type === "audio").map((e) => Buffer.from(e.base64, "base64"));
}

test("asked from the microphone picked: words and voice on the screen, silence as long as it on the device", async () => {
  await one.open();
  await soon();
  one.join(run.key, (m) => { got.push(m); if (plays && m.type === "voiceEnd") one.said(run.key, { what: "played", turn: m.turn, page: "p" }); }, "p");
  for (const what of ["open", "shown"]) one.said(run.key, { what, page: "p" });
  const [there] = await ask();
  assert.deepEqual([playMs(there), there.subarray(44).every((b) => b === 0)], [1500, true]);
  assert.deepEqual(got.map((m) => m.type === "at" ? m.state : m.type), ["heard", "thinking", "speaking", "voice", "answer", "voiceEnd", "idle"], "quiet again once it was heard");
  assert.equal(got[0].text, "How late is it over there");
  assert.deepEqual([got[3].file === Buffer.from(sound).toString("base64"), got[3].words], [true, "It is noon, and it is raining."]);
  assert.deepEqual([got[4].html, got[4].written], ["<p>It is noon, and it is raining.</p>", false]);
});

test("asked from elsewhere, or with the device as the speaker, it speaks itself", async () => {
  got.length = 0;
  assert.ok((await ask("pc"))[0].equals(Buffer.from(sound)));
  assert.deepEqual(got, [], "another device's talk is none of the screen's");
  speaker = "mic";
  assert.ok((await ask())[0].equals(Buffer.from(sound)));
  assert.deepEqual(got.map((m) => m.type), ["heard", "at", "says", "at", "answer", "at"], "its words stand on the screen all the same");
  speaker = "screen";
});

test("asked again while the last answer is still heard: that one is over", async () => {
  plays = false;
  const first = ask();
  await soon(300);
  got.length = 0;
  plays = true;
  await ask();
  assert.equal(got[0].type, "hush");
  await first;
});

test("stopped on the device in the middle, it is quiet on the screen, too", async () => {
  plays = false;
  got.length = 0;
  const cut = new AbortController(), asked = fetch(`http://127.0.0.1:${server.address().port}/api/voice/ask-stream`, { method: "POST", signal: cut.signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "How late is it over there", chatId: "test:big", origin: "phone" }) }).then((r) => r.text()).catch(() => null);
  await soon(400);
  assert.equal(got.some((m) => m.type === "hush"), false);
  cut.abort();
  await asked;
  await soon(50);
  assert.equal(got.filter((m) => m.type === "hush").length, 1);
  plays = true;
});

test("an answer to be read from a sofa: tables and lists, a link as its words, an address as its site, nothing to click or to run", () => {
  const { html, written } = shown("Two of them.\n\n| | A | B |\n|---|---|---|\n| price | 1 | **2** |\n\n- see [the test](https://example.com/x)\n- https://www.example.org/a/long/one\n\n---\n\n```\n| no | table |\nhttps://example.com/kept\n```\n<img src=x onerror=alert(1)>");
  assert.match(html, /<table><tr><th><\/th><th>A<\/th><th>B<\/th><\/tr><tr><td>price<\/td><td>1<\/td><td><strong>2<\/strong><\/td><\/tr><\/table>/);
  assert.match(html, /<li>see the test<\/li><li>example\.org<\/li>/);
  assert.match(html, /<hr>\n<pre><code>\| no \| table \|\nhttps:\/\/example\.com\/kept<\/code><\/pre>/);
  assert.doesNotMatch(html, /<a |<img/);
  assert.deepEqual([written, shown("Only words.").written, shown("").html], [true, false, ""]);
});

test("further down: moved at once, without a model; the answer stays", async () => {
  await ask();
  got.length = 0;
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/voice/ask-stream`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "Scroll down a bit further, please.", chatId: "test:big", origin: "phone" }) });
  const events = (await res.text()).trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual([events.find((e) => e.type === "reply_text").text, events.some((e) => e.type === "audio")], ["", false]);
  assert.deepEqual(got.filter((m) => !["hush", "at"].includes(m.type)), [{ type: "scroll", to: "down" }]);
const de = { down: ["weiter runter", "noch ein bisschen nach unten", "Jarvis, weiter runter", "Mach mal weiter runter", "Scroll runter, danke", "Kannst du mal runterscrollen?", "Lies weiter", "Noch weiter"], up: ["wieder hoch"], top: ["ganz nach oben", "zum Anfang", "hoch zum Anfang"], end: ["Zum Ende", "ganz nach unten"], null: ["weiter", "runter mit dem Preis", "nach oben und unten", "Danke", "Mach das weiter so", "Ende", "Mach noch weiter", "Mach mal runter", "Mach Schluss"] };
  for (const [way, all] of Object.entries(de)) for (const t of all) assert.equal(String(wayOf(t, "de", "Jarvis")), way, t);
  assert.deepEqual(["Top!", "Start", "read on, please", "all the way down", "back to the top"].map((t) => wayOf(t, "en")), [null, null, "down", "end", "top"]);
});

test("help: what one can say lies over it, without a model and nothing said; back, or talking on, and it is gone", async () => {
  const says = async (text) => { got.length = 0; const res = await fetch(`http://127.0.0.1:${server.address().port}/api/voice/ask-stream`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text, chatId: "test:big", origin: "phone" }) }); return (await res.text()).trim().split("\n").map((l) => JSON.parse(l)); };
  const events = await says("Help");
  assert.deepEqual([got.filter((m) => m.type !== "at").map((m) => m.type), events.some((e) => e.type === "audio"), events.find((e) => e.type === "expects_reply").reply], [["help"], false, true], "the microphone stays open");
  assert.match(got.find((m) => m.type === "help").html, /<b>Main menu<\/b>/);
  await says("Back");
  assert.deepEqual(got.filter((m) => m.type !== "at"), [{ type: "help", html: null }]);
  await says("Back");
  assert.equal(got.some((m) => m.type === "help"), false, "from then on it means what it always does");
  await says("Help");
  one.said(run.key, { what: "help", on: false, page: "p" }); // the page took it away, the owner talked on
  await says("Back");
  assert.equal(got.some((m) => m.type === "help"), false);
  assert.equal(one.helpOrder("pc", "Help"), false, "only where the screen is led from");
});

test("a session opened by its name: said and shown at once, without a model, and the talk goes on with it", async () => {
  const asked = [], app = express();
  app.use(express.json());
  app.use("/api", createChatRouter({
    cfg: {}, remember: () => {}, inPieces: () => false, speakParts: async function* () { yield Buffer.from(sound); }, ask: async (q) => { asked.push(q); return { text: "", toolsUsed: [], toolDetails: [] }; },
    opens: async (place, text) => (place === "phone" && /session/.test(text) ? { reply: "web-app.", line: { title: "web-app", kepler: { id: "k", name: "Den" }, lasting: true } } : null),
  }));
  const own = app.listen(0);
  got.length = 0;
  try {
    const res = await fetch(`http://127.0.0.1:${own.address().port}/api/voice/ask-stream`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "Open session web-app", chatId: "dashboard:owner", origin: "phone" }) });
    const events = (await res.text()).trim().split("\n").map((l) => JSON.parse(l));
    assert.deepEqual([asked.length, events.find((e) => e.type === "reply_text").text, events.find((e) => e.type === "expects_reply").reply], [0, "web-app.", true]);
    assert.deepEqual(events.find((e) => e.type === "connected"), { type: "connected", session: "web-app", kepler: "Den", lasting: true });
    assert.equal(got.find((m) => m.type === "voice").words, "web-app.");
  } finally { own.close(); }
});

test("closed in the middle of the answer: the device says it, from the sentence that was heard", async () => {
  plays = false;
  const answer = ask();
  await soon(300);
  await one.close();
  const pieces = await answer;
  assert.deepEqual([pieces.length, pieces[0].subarray(44).every((b) => b === 0), pieces[1].equals(Buffer.from(sound))], [2, true, true]);
  plays = true;
  await one.open();
  await soon();
  one.join(run.key, (m) => got.push(m), "p");
  for (const what of ["open", "shown"]) one.said(run.key, { what, page: "p" });
});

test("read on by voice, only while it is open", async () => {
  const [tool] = bigScreenTools;
  assert.match(await tool.handler({ action: "down" }), /no answer on it/);
  one.talk.answer("phone", "Some words.");
  got.length = 0;
  assert.match(await tool.handler({ action: "down" }), /they see it/);
  assert.deepEqual(got, [{ type: "scroll", to: "down" }]);
  await one.close();
  await assert.rejects(tool.handler({ action: "down" }), /not open/);
});
