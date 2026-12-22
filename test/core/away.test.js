// The owner away from work (core/away.js): a time with an end that ends by itself, what gets through meanwhile, and the
// first edition after it covering all of it.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { getConfig, useConfigInMemory } from "../../core/config.js";
import { awayNow, awayNote, awayRule, dayError, setAway, wasAway } from "../../core/away.js";
import { awaySince, editionSince } from "../../assistant/edition.js";
import { SETTINGS } from "../../core/settingsSchema.js";
import tools from "../../assistant/tools/assistant.js";
import { insertRound, updateRound, getRound, readRounds } from "../../brain/modules/onCall/store.js";
import { deliver } from "../../brain/modules/onCall/alert.js";

const at = (iso) => new Date(iso);
beforeEach(() => useConfigInMemory({ ...structuredClone(getConfig()), away: undefined, identity: { ownerName: "Sam Rivera", assistantName: "Nova", language: "en", timezone: "Europe/Berlin" } }));

test("away from its first day to the day before they are back, in the owner's zone; then it is over by itself", () => {
  getConfig().away = { from: "2026-12-19", back: "2027-01-04" };
  assert.equal(awayNow(at("2026-12-18T22:59:00Z")), null);
  assert.deepEqual(awayNow(at("2026-12-18T23:00:00Z")), { from: "2026-12-19", back: "2027-01-04" }, "midnight in Berlin");
  assert.ok(awayNow(at("2027-01-03T22:59:00Z")));
  assert.equal(awayNow(at("2027-01-03T23:00:00Z")), null);
  assert.deepEqual([wasAway(at("2027-01-03T22:59:00Z")), wasAway(at("2027-01-03T23:00:00Z"))?.back], [null, "2027-01-04"]);
  assert.equal(awayNote(at("2026-12-22T10:00:00Z")), "Sam is away from work since Saturday, 19 December 2026 and back on Monday, 04 January 2027.");
  assert.match(awayRule(at("2026-12-22T10:00:00Z")), /turned to Sam personally and it plainly cannot wait/);
  assert.equal(awayRule(at("2027-01-04T10:00:00Z")), "");
});

test("said in the chat: from today unless given, a day that is none or not ahead is refused, null ends it", async () => {
  const now = at("2026-12-22T10:00:00Z");
  assert.deepEqual(setAway({ back: "2027-01-04" }, now), { from: "2026-12-22", back: "2027-01-04" });
  assert.deepEqual(getConfig().away, { from: "2026-12-22", back: "2027-01-04" });
  assert.throws(() => setAway({ back: "2026-12-22" }, now), /not after the first day away/);
  assert.throws(() => setAway({ from: "2026-12-01", back: "2026-12-20" }, now), /2026-12-20 is not ahead/);
  assert.throws(() => setAway({ back: "4 January" }, now), /"4 January" is not a day/);
  assert.equal(dayError("2026-02-30"), "is not a day (like 2027-01-04)");
  assert.deepEqual(setAway({ back: null }, at("2026-12-30T10:00:00Z")), { from: "2026-12-22", back: "2026-12-30" }, "back early: the page for the time so far");
  assert.equal(awayNow(at("2026-12-30T10:00:00Z")), null);
  assert.ok(wasAway(at("2026-12-30T10:00:00Z")));
  setAway({ from: "2027-02-01", back: "2027-02-10" }, now);
  const tool = tools.find((t) => t.name === "setAway");
  assert.equal(tool.ownerOnly, true);
  assert.match(await tool.handler({ back: null }), /not away any more\.$/);
  assert.equal(getConfig().away, undefined, "one that had not begun leaves nothing to cover");
});

test("in the settings the day back needs the first day, and to be after it", () => {
  const check = SETTINGS.find((s) => s.path === "away.back").check;
  const as = (value, from) => check(value, () => from);
  assert.deepEqual([as(null, null), as("2027-01-04", "2026-12-19")], [null, null]);
  assert.match(as("2027-01-04", null), /first day away too/);
  assert.match(as("2026-12-19", "2026-12-19"), /after Away from/);
  assert.match(as("soon", "2026-12-19"), /not a day/);
});

test("the first edition after it covers the whole time, though one came out every day; the next one is a normal one", () => {
  getConfig().away = { from: "2026-12-19", back: "2027-01-04" };
  const times = ["2026-12-31T07:30:00.000Z", "2026-12-22T07:30:00.000Z", "2026-12-18T07:30:00.000Z", "2026-12-17T07:30:00.000Z"];
  const back = at("2027-01-04T07:30:00Z");
  assert.equal(awaySince(at("2026-12-28T07:30:00Z"), times.slice(1)), null, "still away: day by day as ever");
  assert.equal(editionSince(back, times), "2026-12-18T07:30:00.000Z", "since the last one before the holiday");
  assert.equal(editionSince(back, ["2027-01-04T07:30:00.000Z", ...times]), "2026-12-18T07:30:00.000Z", "written again the same day");
  assert.equal(editionSince(at("2027-01-05T07:30:00Z"), ["2027-01-04T07:30:00.000Z", ...times]), "2027-01-04T07:30:00.000Z");
  getConfig().away.from = "2026-11-02";
  assert.equal(editionSince(back, times), "2026-12-05T07:30:00.000Z", "at most 30 days: what the chats are kept for");
});

test("the watchdog while they are away: an incident it is sure of gets through, the rest is kept for that edition", async () => {
  const round = (v) => { const id = insertRound({ kind: "outlier", trigger: {}, runId: null }); updateRound(id, { verdictJson: JSON.stringify({ alert: true, title: "T", message: "M", check: "", scope: null, evidence: [], ...v }), state: "held" }); return getRound(id); };
  const day = 86_400_000, iso = (d) => new Date(Date.now() + d * day).toISOString().slice(0, 10), sent = [];
  const go = (r) => deliver(r, { isMuted: async () => false, push: async (m) => { sent.push(m); } });
  getConfig().away = { from: iso(-3), back: iso(5) };
  const sure = round({ kind: "incident", confidence: "high" }), unsure = round({ kind: "incident", confidence: "medium" }), notice = round({ kind: "notice", confidence: "high" });
  assert.deepEqual([await go(sure), await go(unsure), await go(notice)], [true, false, false]);
  assert.deepEqual([sure, unsure, notice].map((r) => getRound(r.id).state), ["alerted", "kept", "kept"]);
  assert.equal(sent.length, 1);
  getConfig().away = { from: iso(-8), back: iso(-1) };
  assert.equal(readRounds({ state: "held" }).length, 0, "nothing comes after them once they are back");
  assert.equal(await go(round({ kind: "notice", confidence: "medium" })), true);
});
