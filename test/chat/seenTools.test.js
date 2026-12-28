// What the owner sees happen needs no word in a room (api/chat.js, a tool's `seen`): the light goes on, nothing is said.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import createChatRouter from "../../api/chat.js";
import { frontDeskSetup } from "../../assistant/chatAgent.js";
import { executeAgentTool } from "../../assistant/tools/index.js";
import { discoverPlugins, activatePlugins, _resetPluginsForTests } from "../../core/plugins.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "seen-")), said = [];
let turn = null, server = null;
before(async () => {
  const lamp = path.join(dir, "lamp");
  fs.mkdirSync(lamp);
  fs.writeFileSync(path.join(lamp, "plugin.json"), JSON.stringify({ id: "lamp", name: "Lamp", version: "1.0.0", description: "A lamp.", author: "test", category: "system", defaultEnabled: true, server: "server.js" }));
  fs.writeFileSync(path.join(lamp, "server.js"), `export default function activate(ctx) {
    ctx.tool({ name: "switchLamp", description: "d", schema: {}, fastLane: true, seen: ({ andMore }) => !andMore, handler: async ({ broken }) => { if (broken) throw new Error("no power"); return "on"; } });
    ctx.tool({ name: "readLamp", description: "d", schema: {}, fastLane: true, handler: async () => "on, 70 %" });
  }`);
  discoverPlugins({ builtinDir: dir, installedDir: path.join(dir, "none") });
  await activatePlugins();
  const app = express();
  app.use(express.json());
  app.use("/api", createChatRouter({
    cfg: {}, remember: () => {}, ask: (question, ctx) => turn(ctx), inPieces: () => false,
    speakParts: async function* ({ text }) { await new Promise((r) => setTimeout(r, 40)); said.push(text); yield Buffer.from("RIFF"); },
  }));
  server = app.listen(0);
});
after(() => { server.close(); _resetPluginsForTests(); fs.rmSync(dir, { recursive: true, force: true }); });

// A turn that calls these tools, [name, args], and says its words; → what of it is sound.
async function heard(tools, { place = "room:1", before: first = "", words = "The lamp is on. It has 70 percent.", prefix = "mcp__kepler__", handedOver = false } = {}) {
  turn = async (ctx) => {
    if (first) ctx.onTextDelta(first);
    if (handedOver) { ctx.onSaid(); await new Promise((r) => setTimeout(r, 100)); } // the session thinks
    for (const [name, args = {}] of tools) { ctx.onToolCall(prefix + name, args); await executeAgentTool({ name, args }); }
    ctx.onTextDelta(words);
    return { text: first + words, toolsUsed: tools.map(([n]) => n), toolDetails: [] };
  };
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/voice/ask-stream`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "Switch the lamp on over there", chatId: "test:seen", ...(place && { place }) }) });
  const events = (await res.text()).trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(events.at(-1).type, "done");
  return { sound: events.filter((e) => e.type === "audio" || e.type === "text").map((e) => e.text).join(" "), reply: events.find((e) => e.type === "reply_text").text, expects: events.find((e) => e.type === "expects_reply")?.reply };
}

test("switched in a room: not a word, no bridge either, and nobody waits for a reply; the chat has the answer", async () => {
  const r = await heard([["switchLamp"]], { before: "One moment." });
  assert.deepEqual(r, { sound: "", reply: "One moment.The lamp is on. It has 70 percent.", expects: false });
  assert.equal((await heard([["switchLamp"], ["switchLamp"]])).sound, "", "two lamps");
  assert.equal((await heard([["switchLamp"]], { place: "k1:room:1", prefix: "" })).sound, "", "in a room of the other Kepler's");
});

test("handed over first, the bridge is out before the light is on; the rest stays quiet", async () => {
  const words = "The lamp is on.";
  assert.equal((await heard([["switchLamp"]], { before: "One moment.", words, handedOver: true })).sound, "One moment.");
});

test("it did not work, they asked for more, they asked how it is, or they are not in a room: said as ever", async () => {
  const all = "The lamp is on. It has 70 percent. Or not?", words = all;
  assert.equal((await heard([["switchLamp", { broken: true }]], { words })).sound, all);
  assert.equal((await heard([["switchLamp"], ["switchLamp", { broken: true }]], { words })).sound, all, "one of two");
  assert.equal((await heard([["switchLamp", { andMore: true }]], { words })).sound, all);
  assert.equal((await heard([["readLamp"]], { words })).sound, all);
  assert.equal((await heard([["switchLamp"], ["readLamp"]], { words })).sound, all);
  assert.equal((await heard([], { words })).sound, all);
  assert.equal((await heard([["switchLamp"]], { words, place: null })).sound, all);
});

test("the front desk knows it may do that itself, at once", () => {
  assert.match(frontDeskSetup("x").systemInstruction, /- what (?:\w+, )*switchLamp can do: call it at once, without a word before it/);
});
