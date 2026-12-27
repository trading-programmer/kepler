// How Kepler comes up on the screen (assistant/boot.js): the start sequence's story is this Kepler's own, it goes into the
// first orbit after a start alone, and Kepler opens that orbit itself only when nobody else does.
import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { getConfig, persistConfig } from "../../core/config.js";
import { replaceCalendarWindow } from "../../core/db.js";
import { timezone } from "../../core/identity.js";
import { createOrbitPages } from "../../api/orbit.js";
import { bootStory, openOrbitSoon, orbitAsked, _forgetForTests } from "../../assistant/boot.js";
import { playSpeakers, readySpeakers, speakersSoon, startedAgain, _forgetSpeakersForTests } from "../../assistant/bootSound.js";

const saved = structuredClone(getConfig()), cfg = getConfig();
const app = express();
app.use(createOrbitPages());
const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
const at = (path, o) => fetch(`http://127.0.0.1:${server.address().port}${path}`, o);
const page = async (query = "") => (await at(`/orbit${query}`)).text();

beforeEach(() => {
  _forgetForTests();
  _forgetSpeakersForTests();
  Object.assign(cfg, { identity: { ownerName: "Alex </script> Morgan", assistantName: "Nova", language: "en" }, setup: { completedAt: "2026-01-01T00:00:00Z" }, start: {}, silentMode: true, model: "claude-opus-5-6", voice: { tts: { provider: "openai", voice: "nova" } }, atlas: { repos: ["web", { root: "/code", repos: ["api", "infra"] }] } });
  delete cfg.llm;
});
after(() => { server.close(); persistConfig(saved); });

test("its story: names and numbers as they are, the owner greeted in their language", () => {
  const s = bootStory(new Date("2026-03-03T09:00:00"));
  assert.deepEqual([s.name, s.mind, s.voice, s.atlas, s.sound], ["Nova", { text: "Opus 5.6", unit: "Claude" }, { text: "nova", unit: "OpenAI" }, 3, false], "no sound in silent mode");
  assert.match(s.version, /^\d+\.\d+\.\d+/);
  assert.ok(Number.isInteger(s.facts) && Array.isArray(s.systems));
  assert.match(s.greeting, /^\S.*, Alex\.$/);
  cfg.identity.language = "de";
  assert.equal(bootStory().lines.one, "Eine Session wartet auf dich.");
  cfg.silentMode = false;
  cfg.voice.tts.provider = "none";
  assert.deepEqual([bootStory().sound, "voice" in bootStory()], [true, false]);
  cfg.start = { sequence: false };
  assert.equal(bootStory(), null, "switched off");
});

test("it comes without its sound into a meeting and into the quiet hours", (t) => {
  cfg.silentMode = false;
  const near = (min) => new Date(Date.now() + min * 60_000).toISOString(), window = { fromIso: near(-60), toIso: near(60) };
  t.after(() => { replaceCalendarWindow({ ...window, events: [] }); delete cfg.brainProactive; });
  assert.equal(bootStory().sound, true);
  replaceCalendarWindow({ ...window, events: [{ id: "m1", subject: "Planning", startAt: near(-10), endAt: near(20), isAllDay: false, responseStatus: "accepted" }] });
  assert.equal(bootStory().sound, false, "in a meeting");
  replaceCalendarWindow({ ...window, events: [] });
  const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: timezone(), hour: "numeric", hourCycle: "h23" }).format(new Date()));
  cfg.brainProactive = { muteWindow: { startHour: hour, endHour: (hour + 2) % 24 } };
  assert.equal(bootStory().sound, false, "in the quiet hours");
});

test("the first orbit after a start gets it, dark from its first moment; once it played, none does", async () => {
  const first = await page();
  assert.match(first, /<html data-boot lang="en">/);
  assert.equal(JSON.parse(/id="bootStory">([^]*?)<\/script>/.exec(first)[1]).name, "Nova");
  assert.match(first, /<script nonce="[^"]+" src="\/media\/boot\.js">/);
  assert.match(await page(), /data-boot/, "loaded, but not played yet");
  for (const other of ["?look=1", "?transport=app"]) assert.doesNotMatch(await page(other), /data-boot|boot\.js/, other);
  cfg.voice.tts.provider = "a parrot"; // a setting that is wrong costs the sequence, not the orbit
  const plain = await at("/orbit");
  assert.equal(plain.status, 200);
  assert.doesNotMatch(await plain.text(), /data-boot/);
  cfg.voice.tts.provider = "none";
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
  _forgetForTests();
  const other = soon({ port: 8099, open: (port) => { opened = port; } });
  assert.deepEqual([await other, opened], [true, 8099], "the window is this Kepler's, not the one on the usual port");
  _forgetForTests();
  await at("/api/orbit/boot/opening", { method: "POST" }); // before the wait begins: a slow machine answers later than it lasts
  assert.equal(await soon(), false, "somebody opens one right now");
});

test("a restart through the tray counts as one of Kepler's own, an old mark no more", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "kepler-again-")), "mark"), env = {};
  startedAgain({ env, file });
  assert.deepEqual(env, {});
  fs.writeFileSync(file, "");
  startedAgain({ env, file });
  assert.deepEqual([env, fs.existsSync(file)], [{ KEPLER_AGAIN: "1" }, false]);
  const late = {};
  fs.writeFileSync(file, "");
  startedAgain({ env: late, file, now: () => Date.now() + 3_600_000 });
  assert.deepEqual([late, fs.existsSync(file)], [{}, false]);
  fs.rmSync(path.dirname(file), { recursive: true, force: true });
});

test("a browser that lets no page play gets the sound from this computer's speakers, made ready once", async () => {
  let made = 0, on = false, gone = false;
  const player = () => { made++; return { play: async () => (on = true), stop: () => { on = false; gone = true; }, gone: () => gone }; };
  assert.equal(await playSpeakers(true), false, "none is ready");
  readySpeakers(player);
  readySpeakers(player);
  const ask = async (play) => (await at("/api/orbit/boot/sound", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ play }) })).json();
  assert.deepEqual([await ask(true), on, made], [{ plays: true }, true, 1]);
  assert.deepEqual([await ask(false), on], [{ plays: false }, false]);
  readySpeakers(player);
  assert.equal(made, 2, "one that has ended is made anew");

  let early = 0;
  const soon = (env = {}) => speakersSoon({ env, ready: () => { early++; } });
  soon(); // silent mode
  cfg.silentMode = false;
  for (const env of [{ KEPLER_AGAIN: "1" }, { KEPLER_NO_BROWSER: "1" }]) soon(env);
  assert.equal(early, 0);
  soon();
  assert.equal(early, 1);
});
