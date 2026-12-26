// Where the owner is (plugins/whereabouts): the phone's last word, and nothing before it.
import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import Database from "better-sqlite3";
import { fileURLToPath } from "node:url";
import { buildContext } from "../../assistant/chatAgent.js";
import { createServices } from "../../assistant/keplers/services.js";
import { DASHBOARD_CHAT } from "../../assistant/memory.js";
import { activatePlugins, contributions, discoverPlugins } from "../../core/plugins.js";
import activate, { next, said } from "../../plugins/whereabouts/server.js";

const clock = (iso) => iso.slice(11, 16), at = (t) => `2026-12-25T${t}:00.000Z`, now = Date.parse(at("18:10"));
const tell = (w) => said(w, { owner: "Alex", clock, now });

test("at home or out since when; the same word again keeps the since", () => {
  const home = next(null, { at: at("17:00"), home: true }), still = next(home, { at: at("18:00"), home: true }), out = next(still, { at: at("18:05"), home: false });
  assert.deepEqual([home.since, still.since, out.since], [at("17:00"), at("17:00"), at("18:05")]);
  assert.match(tell(still), /^Alex's phone, at 18:00: at home since 17:00\./);
  assert.match(tell(out), /out since 18:05/);
});

test("the place only where it was given; an old word says so; no word, no line", () => {
  const exact = next(null, { at: at("18:00"), home: null, lat: 50.94131, lon: 6.95812, accuracy: 24.4, place: "Domkloster 4, Köln" });
  assert.match(tell(exact), /the place is Domkloster 4, Köln \(50\.9413, 6\.9581, within 24 m\)/);
  assert.doesNotMatch(tell(next(null, { at: at("18:00"), home: false })), /the place/);
  assert.match(tell(next(null, { at: at("15:00"), home: false })), /last heard of at 15:00, so maybe no longer true/);
  assert.equal(tell(null), null);
  assert.equal(tell(next(null, { at: at("18:00"), home: null })), null);
});

async function plugin(t) {
  const db = new Database(":memory:"), app = express();
  let line = null;
  app.use(express.json());
  await activate({ migrate: async (_, sql) => db.exec(sql), db: async () => db, identity: { timezone: () => "UTC", ownerFirstName: () => "Alex" }, chatContext: (fn) => { line = fn; }, router: (fn) => fn(app) });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  t.after(() => server.close());
  const send = async (method, body) => { const r = await fetch(`http://127.0.0.1:${server.address().port}/here`, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); return [r.status, await r.json()]; };
  return { db, send, line: () => line({}) };
}

test("one word is kept, the newest; switched off it is forgotten", async (t) => {
  const { db, send, line } = await plugin(t), late = new Date().toISOString(), early = new Date(Date.now() - 60_000).toISOString();
  assert.equal(line(), null);
  assert.deepEqual(await send("POST", { at: late, home: true }), [200, { ok: true }]);
  await send("POST", { at: early, home: false }); // sent before it, arrived after it
  assert.match(line(), /at home since/);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM whereabouts").get().n, 1);
  assert.deepEqual(await send("DELETE"), [200, { ok: true }]);
  assert.equal(line(), null);
});

test("another Kepler that asks here is not told where the owner is: what it may know their phone tells it itself", async () => {
  for (const p of discoverPlugins({ builtinDir: fileURLToPath(new URL("../../plugins", import.meta.url)), installedDir: "none", pluginDirs: [] })) if (p.manifest.id !== "whereabouts") p.state = "disabled";
  await activatePlugins();
  let post;
  contributions("routes").find((r) => r.plugin === "whereabouts").fn({ post: (_, fn) => { post = fn; }, delete() {} });
  post({ body: { at: new Date().toISOString(), home: false, lat: 50.94131, lon: 6.95812, place: "Domkloster 4, Köln" } }, { json() {} });
  const prompt = async (question, ctx) => (await buildContext(question, ctx)).fullPrompt;
  assert.match(await prompt("where am I?", { chatId: DASHBOARD_CHAT }), /Domkloster 4/, "the owner here");
  let there = null;
  const services = createServices({ log: { warn() {}, error() {} }, call: async () => {}, remember() {}, notify() {}, note() {}, answer: async (question, ctx) => { there = await prompt(question, ctx); return { text: "I may not say.", toolDetails: [] }; } });
  await services.ask({ text: "Where is Alex right now?" }, { from: { id: "work-id", name: "Work" }, signal: new AbortController().signal });
  assert.ok(there, "its question was put together");
  assert.doesNotMatch(there, /Domkloster|50\.9413|out since/);
});

test("a day without a word, and the last one is gone", async (t) => {
  const { db, send, line } = await plugin(t);
  await send("POST", { at: new Date(Date.now() - 25 * 3_600_000).toISOString(), home: true, lat: 50, lon: 6 });
  assert.equal(line(), null);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM whereabouts").get().n, 0);
});

test("what is no word is refused", async (t) => {
  const { send, line } = await plugin(t), now = new Date().toISOString();
  for (const bad of [{}, { at: "yesterday", home: true }, { at: now, home: true, lat: 50 }, { at: now, home: null, lat: 150, lon: 6 }, { at: now, home: true, note: "x" }]) assert.equal((await send("POST", bad))[0], 400, JSON.stringify(bad));
  assert.equal(line(), null);
});
