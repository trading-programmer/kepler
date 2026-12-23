// The orbit's chat bar on api/chat.js: /ask-deep with pasted screenshots (a message of pictures alone
// too) and /speak, a reply read aloud. askKepler, the chat's memory and the voice are the test's own — no turn reaches
// data/memory.json, no speech OpenAI.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import createChatRouter, { speakable } from "../../api/chat.js";
import { insertProactiveMessage } from "../../core/db.js";

const asked = [], kept = [], spoken = [], speakOpts = [];
const app = express();
app.use(express.json({ limit: "32mb" }));
app.use("/api", createChatRouter({
  cfg: {},
  ask: async (question, ctx) => {
    asked.push({ question, ctx });
    ctx.onToolCall("mcp__work-atlassian__jira_search", { query: "project = ACME" });
    ctx.onTextDelta("Three ");
    ctx.onTextDelta("offen.");
    return { text: "Three open.", toolsUsed: ["jira_search"], toolDetails: [], deep: false };
  },
  remember: (chatId, entry) => kept.push({ chatId, ...entry }),
  speak: async (text, opts) => { spoken.push(text); speakOpts.push(opts); return Buffer.from(`mp3:${text}`); },
}));
const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
after(() => server.close());
const base = `http://127.0.0.1:${server.address().port}/api`;
const post = (path, body) => fetch(`${base}/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const lines = async (res) => (await res.text()).trim().split("\n").map((l) => JSON.parse(l));
const PNG = { type: "image/png", data: Buffer.from("png").toString("base64"), name: "screenshot-1.png" };

test("a question with a screenshot: the picture reaches askKepler, the stream says each step, the turn is kept with a note of it", async () => {
  asked.length = kept.length = 0;
  const res = await post("ask-deep", { sentence: "  Why red?  ", chatId: "dashboard:owner", senderName: "Alex", images: [PNG] });
  assert.equal(res.status, 200);
  assert.deepEqual((await lines(res)).map((l) => l.type), ["tool", "delta", "delta", "answer"]);
  assert.equal(asked[0].question, "Why red?");
  assert.deepEqual(asked[0].ctx.images, [{ contentType: "image/png", base64: PNG.data }]);
  assert.equal(kept[0].chatId, "dashboard:owner");
  assert.equal(kept[0].question, "Why red? [+1 image]");
  assert.equal(kept[0].reply, "Three open.");
});

test("pictures alone ask about them; a message of nothing at all is refused", async () => {
  asked.length = kept.length = 0;
  const res = await post("ask-deep", { sentence: "", chatId: "dashboard:owner", images: [PNG, PNG] });
  assert.equal(res.status, 200);
  assert.equal((await lines(res)).at(-1).type, "answer");
  assert.equal(asked[0].question, "(Bild zur Analyse)");
  assert.equal(asked[0].ctx.images.length, 2);
  assert.equal(kept[0].question, "(Bild zur Analyse) [+2 images]");
  assert.equal((await post("ask-deep", { sentence: " ", chatId: "dashboard:owner", images: [] })).status, 400);
  assert.equal(asked.length, 1);
});

test("a text alone carries no images; more than six, or no picture, are refused before Kepler is asked", async () => {
  asked.length = 0;
  await lines(await post("ask-deep", { sentence: "Hallo", chatId: "dashboard:owner" }));
  assert.equal(asked[0].ctx.images, undefined);
  asked.length = 0;
  const seven = await post("ask-deep", { sentence: "x", chatId: "dashboard:owner", images: Array(7).fill(PNG) });
  assert.equal(seven.status, 400);
  assert.match((await seven.json()).error, /at most 6/);
  const pdf = await post("ask-deep", { sentence: "x", chatId: "dashboard:owner", images: [{ type: "application/pdf", data: "eA==" }] });
  assert.equal(pdf.status, 400);
  assert.match((await pdf.json()).error, /not a picture/);
  assert.equal((await post("ask-deep", { sentence: "x", chatId: "teams:19:abc", images: [PNG] })).status, 403);
  assert.equal(asked.length, 0);
});

test("/speak: the reply's words in Kepler's voice, base64; no words, no speech", async () => {
  spoken.length = 0;
  const res = await post("speak", { text: "## Stand\n\n- **PROJ-1** in `Review`\n- [PR](https://x/1) offen" });
  assert.equal(res.status, 200);
  assert.deepEqual(spoken, ["Stand\n\nPROJ-1 in Review\nPR offen"]);
  assert.equal(Buffer.from((await res.json()).audio, "base64").toString(), "mp3:Stand\n\nPROJ-1 in Review\nPR offen");
  assert.equal((await post("speak", { text: "```js\nx()\n```" })).status, 400);
  assert.equal(spoken.length, 1);
});

test("where the owner asks goes along with the question: this computer, or the phone as the orbit's host or the app names it", async () => {
  asked.length = speakOpts.length = 0;
  for (const origin of [undefined, "pc", "phone"]) await lines(await post("ask-deep", { sentence: "Hi", chatId: "dashboard:owner", origin }));
  await lines(await post("voice/ask-stream", { text: "Tell me about sales", chatId: "dashboard:owner", origin: "phone", quiet: true }));
  assert.deepEqual(asked.map((a) => a.ctx.origin), ["pc", "pc", "phone", "phone"]);
  await post("speak", { text: "Done." });
  await post("speak", { text: "Done.", origin: "phone" });
  assert.deepEqual(speakOpts, [{ markState: true }, { markState: false }], "read out on the phone, no mouth moves at the PC");
});

test("the phone's feed says where the work a notice reports was ordered", async () => {
  insertProactiveMessage({ severity: "high", triggerSource: "operator", message: "“KQL retry” is done.", route: "phone", origin: "phone", dispatchedAt: new Date().toISOString() });
  insertProactiveMessage({ severity: "low", triggerSource: "git", message: "PR #4 is ready.", route: "phone", dispatchedAt: new Date().toISOString() });
  const rows = await (await fetch(`${base}/chat/proactive-since`)).json();
  assert.deepEqual(rows.map((m) => [m.message, m.origin]).sort(), [["PR #4 is ready.", undefined], ["“KQL retry” is done.", "phone"]]);
});

test("speakable: code and table rules go, a long reply ends at a sentence before the limit", () => {
  assert.equal(speakable("Vorher\n```\ncode\n```\nNachher"), "Vorher\n\nNachher");
  assert.equal(speakable("| a | b |\n|---|---|\n| 1 | 2 |"), "a b\n\n1 2");
  const long = speakable(`${"Ein Satz hier. ".repeat(400)}`);
  assert.ok(long.length <= 4000);
  assert.ok(long.endsWith("."));
});
