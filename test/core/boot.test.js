// How Kepler comes up on the screen (assistant/boot.js): the start sequence's story is this Kepler's own, it goes into the
// first orbit after a start alone, and Kepler opens that orbit itself only when nobody else does.
import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { getConfig, persistConfig } from "../../core/config.js";
import { createOrbitPages } from "../../api/orbit.js";
import { bootStory, openOrbitSoon, orbitAsked, _forgetForTests } from "../../assistant/boot.js";

const saved = structuredClone(getConfig()), cfg = getConfig();
const app = express();
app.use(createOrbitPages());
const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
const at = (path, o) => fetch(`http://127.0.0.1:${server.address().port}${path}`, o);
const page = async (query = "") => (await at(`/orbit${query}`)).text();

beforeEach(() => {
  _forgetForTests();
  Object.assign(cfg, { identity: { ownerName: "Alex </script> Morgan", assistantName: "Nova", language: "en" }, setup: { completedAt: "2026-01-01T00:00:00Z" }, start: {}, silentMode: false, model: "claude-opus-5-6", voice: { tts: { provider: "openai", voice: "nova" } }, atlas: { repos: ["web", { root: "/code", repos: ["api", "infra"] }] } });
  delete cfg.llm;
});
after(() => { server.close(); persistConfig(saved); });

test("its story: names and numbers as they are, the owner greeted in their language", () => {
  const s = bootStory(new Date("2026-03-03T09:00:00"));
  assert.deepEqual([s.name, s.mind, s.voice, s.atlas, s.sound], ["Nova", { text: "Opus 5.6", unit: "Claude" }, { text: "nova", unit: "OpenAI" }, 3, true]);
  assert.match(s.version, /^\d+\.\d+\.\d+/);
  assert.ok(Number.isInteger(s.facts) && Array.isArray(s.systems));
  assert.match(s.greeting, /^\S.*, Alex\.$/);
  cfg.identity.language = "de";
  assert.equal(bootStory().lines.one, "Eine Session wartet auf dich.");
  cfg.silentMode = true;
  cfg.voice.tts.provider = "none";
  assert.deepEqual([bootStory().sound, "voice" in bootStory()], [false, false]);
  cfg.start = { sequence: false };
  assert.equal(bootStory(), null, "switched off");
});

test("the first orbit after a start gets it, dark from its first moment; once it played, none does", async () => {
  const first = await page();
  assert.match(first, /<html data-boot lang="en">/);
  assert.equal(JSON.parse(/id="bootStory">([^]*?)<\/script>/.exec(first)[1]).name, "Nova");
  assert.match(first, /<script nonce="[^"]+" src="\/media\/boot\.js">/);
  assert.match(await page(), /data-boot/, "loaded, but not played yet");
  for (const other of ["?look=1", "?transport=app"]) assert.doesNotMatch(await page(other), /data-boot|boot\.js/, other);
  assert.equal((await at("/api/orbit/boot", { method: "POST" })).status, 200);
  assert.doesNotMatch(await page(), /data-boot|boot\.js/);
});

test("the orbit is opened after a start, with somebody there, unless a browser asks for it by itself", async () => {
  let opened = 0;
  const soon = (o = {}) => openOrbitSoon({ env: {}, platform: "win32", wait: 5, atPc: async () => true, open: () => { opened++; }, ...o });
  assert.deepEqual([await soon(), opened], [true, 1]);
  assert.equal(await soon({ atPc: async () => false }), false, "nobody there");
  for (const o of [{ env: { KEPLER_AGAIN: "1" } }, { env: { KEPLER_NO_BROWSER: "1" } }, { platform: "linux" }]) assert.equal(soon(o), null, JSON.stringify(o));
  assert.equal(await soon({ platform: "linux", env: { DISPLAY: ":0" }, atPc: async () => null }), true);
  cfg.start = { openOrbit: false };
  assert.equal(soon(), null);
  cfg.start = {};
  const waiting = soon();
  orbitAsked();
  assert.deepEqual([await waiting, opened], [false, 2], "one that was open asked for its page again");
});
