// Whether a new version is out (core/updates.js): asked once a day at most, never when switched off or on a build server,
// and nothing goes along that tells one Kepler from another.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { NEWEST_URL, lookForUpdate, updateState } from "../../core/updates.js";
import { isNewer } from "../../core/version.js";

const warned = [];
mock.method(console, "warn", (m) => warned.push(m));
const ON = { updates: { check: true } }, OFF = { updates: { check: false } };
let day = Date.parse("2026-12-28T09:00:00Z");
const DAY = 86_400_000;
const asked = [];
const look = (answer, { cfg = ON, ci = false } = {}) => lookForUpdate({ cfg, ci, now: () => day, get: async (url, opts) => { asked.push({ url, opts }); if (answer instanceof Error) throw answer; return new Response(JSON.stringify(answer.body ?? {}), { status: answer.status ?? 200 }); } });
const says = (version) => ({ body: { version } });

test("asked once a day, with nothing that tells who asks", async () => {
  assert.deepEqual(updateState({ have: "0.10.0", cfg: ON, git: true }), { on: true, tell: false, have: "0.10.0", newer: null, url: null, lookedAt: null, error: null, git: true, install: null });
  await look(says("0.11.0"), { cfg: {} });
  assert.deepEqual([asked.length, updateState({ cfg: {} }).tell, updateState({ cfg: OFF }).tell], [0, true, false], "nothing before the owner was told");
  await look(says("0.11.0"), { cfg: OFF });
  await look(says("0.11.0"), { ci: true });
  assert.equal(asked.length, 0, "switched off, or a build server");
  await look(says("0.11.0"));
  day += DAY / 4;
  await look(says("0.12.0"));
  assert.equal(asked.length, 1, "once a day, however often it starts");
  assert.equal(asked[0].url, NEWEST_URL);
  assert.deepEqual([Object.keys(asked[0].opts).sort(), asked[0].opts.headers], [["headers", "signal"], { "User-Agent": "Kepler" }]);
  const s = updateState({ have: "0.10.0", cfg: ON });
  assert.deepEqual([s.newer, s.url], ["0.11.0", "https://github.com/trading-programmer/kepler/releases/tag/v0.11.0"]);
  assert.equal(updateState({ have: "0.11.0", cfg: ON }).newer, null, "this is the newest");
  assert.equal(updateState({ have: "0.12.0", cfg: ON }).newer, null, "a developer's is ahead of it");
  assert.equal(updateState({ have: "0.10.0", cfg: OFF }).newer, null, "switched off, it says nothing");
});

test("no way to GitHub is said once and tried again within the hour; an answer that does not do counts for the day", async () => {
  day += DAY;
  const offline = Object.assign(new Error("fetch failed"), { cause: { code: "ENOTFOUND" } });
  await look(offline);
  await look(offline);
  assert.equal(warned.length, 1);
  assert.deepEqual(updateState({ cfg: ON }).error, { why: "ENOTFOUND", again: "in an hour" });
  const before = asked.length, seen = updateState({ cfg: ON }).lookedAt;
  for (let i = 0; i < 5; i++) await look(offline);
  assert.equal(asked.length, before + 1, "three times a day at most");
  assert.equal(updateState({ cfg: ON }).error.again, "tomorrow");
  assert.equal(updateState({ cfg: ON }).lookedAt, seen, "only a look that brought an answer counts as one");
  day += DAY;
  assert.equal(updateState({ have: "0.10.0", cfg: ON }).newer, "0.11.0", "what was known stays");
  const n = asked.length;
  await look({ status: 404 });
  await look(says("0.12.0"));
  assert.equal(asked.length, n + 1);
  assert.deepEqual([updateState({ cfg: ON }).error, updateState({ cfg: ON }).lookedAt], [{ why: "GitHub answered 404", again: "tomorrow" }, seen]);
  day += DAY;
  await look(says("<b>1</b>"));
  assert.match(updateState({ cfg: ON }).error.why, /names no version/);
  day += DAY;
  await look(says("0.12.0"));
  assert.deepEqual([updateState({ have: "0.10.0", cfg: ON }).newer, updateState({ cfg: ON }).error], ["0.12.0", null]);
});

test("versions are compared as numbers", () => {
  assert.deepEqual([isNewer("0.10.0", "0.9.0"), isNewer("0.9.0", "0.10.0"), isNewer("1.0.0", "0.99.9"), isNewer("0.10.0", "0.10.0")], [true, false, true, false]);
});

test("one the installer brought says the line that brings it up to date", () => {
  assert.equal(updateState({ cfg: ON, install: "irm https://example.org/install.ps1 | iex" }).install, "irm https://example.org/install.ps1 | iex");
  assert.equal(updateState({ cfg: ON }).install, null, "a checkout has none");
});
