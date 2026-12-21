// The timers plugin (plugins/timers): what a timer may be, when it rings next, what a start does with one missed while
// Kepler was down, and a ring — a turn of its own whose answer reaches the owner unless it is NOTHING, and one its step
// budget cut off says the task was not finished instead of its half sentence.
import { test } from "node:test";
import assert from "node:assert/strict";
import { timerOf, nextOf, missedTooLong, MINUTE } from "../../plugins/timers/lib.js";
import activate from "../../plugins/timers/server.js";
import db from "../../core/db.js";
import { migrate } from "../../core/pluginDb.js";

const NOW = Date.parse("2026-12-01T21:00:00Z");
// ctx.import: one of Kepler's modules by its path from the root.
const kepler = (rel) => import(new URL(`../../${rel}`, import.meta.url));
const iso = (t) => new Date(t).toISOString();

test("a timer rings at a time, in minutes, or every some minutes with an end", () => {
  assert.deepEqual(timerOf({ inMinutes: 20, task: "remind Alex of the bins" }, NOW), { task: "remind Alex of the bins", dueAt: NOW + 20 * MINUTE, everyMs: null, untilAt: null, runsLeft: null });
  assert.equal(timerOf({ at: "2026-12-01T22:30:00+01:00", task: "look at the dashboard" }, NOW).dueAt, NOW + 30 * MINUTE);
  const hourly = timerOf({ every: 60, until: "2026-12-02T00:00:00Z", task: "look at the build" }, NOW);
  assert.deepEqual([hourly.dueAt, hourly.everyMs, hourly.untilAt], [NOW + 60 * MINUTE, 60 * MINUTE, Date.parse("2026-12-02T00:00:00Z")]);
  assert.equal(timerOf({ every: 30, times: 3, task: "check" }, NOW).runsLeft, 3);

  assert.throws(() => timerOf({ inMinutes: 5 }, NOW), /needs its task/);
  assert.throws(() => timerOf({ task: "x x x" }, NOW), /say when/);
  assert.throws(() => timerOf({ at: iso(NOW), inMinutes: 5, task: "both" }, NOW), /not both/);
  assert.throws(() => timerOf({ at: iso(NOW + 10_000), task: "too soon" }, NOW), /half a minute/);
  assert.throws(() => timerOf({ inMinutes: 8 * 24 * 60, task: "too far" }, NOW), /within a week/);
  assert.equal(timerOf({ every: 24 * 60, times: 7, task: "every night this week" }, NOW).runsLeft, 7);
  assert.throws(() => timerOf({ every: 24 * 60, times: 30, task: "every night for a month" }, NOW), /within a week/);
  assert.throws(() => timerOf({ every: 2, times: 3, task: "too often" }, NOW), /every 5 minutes/);
  assert.throws(() => timerOf({ every: 60, task: "forever" }, NOW), /ends: give until/);
  assert.throws(() => timerOf({ inMinutes: 5, times: 3, task: "once" }, NOW), /for a repeating timer/);
});

test("after a ring: the next one, rings missed are not made up one by one, and the end", () => {
  const hourly = { task: "t", dueAt: NOW, everyMs: 60 * MINUTE, untilAt: NOW + 150 * MINUTE, runsLeft: null };
  assert.equal(nextOf(hourly, NOW + MINUTE).dueAt, NOW + 60 * MINUTE);
  assert.equal(nextOf(hourly, NOW + 61 * MINUTE).dueAt, NOW + 120 * MINUTE);
  assert.equal(nextOf({ ...hourly, dueAt: NOW + 120 * MINUTE }, NOW + 121 * MINUTE), null, "past its end");
  assert.equal(nextOf({ ...hourly, untilAt: null, runsLeft: 1 }, NOW), null, "its last time");
  assert.equal(nextOf({ ...hourly, everyMs: null }, NOW), null, "once");
  assert.equal(missedTooLong({ dueAt: NOW }, NOW + 59 * MINUTE), false);
  assert.equal(missedTooLong({ dueAt: NOW }, NOW + 61 * MINUTE), true);
});

test("a timer set, listed, rung — its answer told unless NOTHING — and cancelled", async () => {
  db.exec("DROP TABLE IF EXISTS timers_entries");
  const tools = new Map(), tasks = new Map(), told = [], kept = [], asked = [];
  let context = null;
  await activate({
    migrate: (v, sql) => migrate("timers-test", v, sql),
    db: async () => db,
    identity: { timezone: () => "UTC", ownerName: () => "Alex Morgan", ownerFirstName: () => "Alex", assistantName: () => "Kepler" },
    tool: (t) => tools.set(t.name, t),
    task: (t) => tasks.set(t.name, t),
    chatContext: (fn) => { context = fn; },
    notify: async (n) => { told.push(n); },
    log: { warn: () => {}, error: () => {}, info: () => {} },
    import: kepler,
  }, {
    ask: async (prompt) => { asked.push(prompt); return { text: asked.length === 1 ? "The nightly build is green again." : "NOTHING" }; },
    remember: (chat, entry) => kept.push([chat, entry.reply]),
  });

  const set = await tools.get("timerSet").handler({ inMinutes: 1, every: 5, times: 2, task: "look at the nightly build again" });
  const id = set.match(/Timer set: (t\w+)/)[1];
  assert.match(await tools.get("timerList").handler({}), new RegExp(`${id} · next .* · every 5 min · 2 more · look at the nightly build`));
  assert.match(context(), /Your timers/);

  db.prepare("UPDATE timers_entries SET due_at = ? WHERE id = ?").run(Date.now() - 1000, id); // it rings now
  await tasks.get("clock").run();
  assert.match(asked[0], /^\/quick \[Your own timer t\w+, set .*\]\nThe task you gave yourself: look at the nightly build again\n\nAlex did not write this: you woke yourself/);
  assert.deepEqual(told, [{ text: "The nightly build is green again.", severity: "high" }]);
  assert.deepEqual(kept, [["dashboard:owner", "The nightly build is green again."]]);
  assert.match(await tools.get("timerList").handler({}), /1 more/);

  db.prepare("UPDATE timers_entries SET due_at = ? WHERE id = ?").run(Date.now() - 1000, id);
  await tasks.get("clock").run();
  assert.equal(told.length, 1, "NOTHING is not told");
  assert.equal(await tools.get("timerList").handler({}), "No timers set.", "its last time: gone");

  const other = (await tools.get("timerSet").handler({ inMinutes: 30, task: "remind Alex of the bins" })).match(/(t\w+)/)[1];
  assert.equal(await tools.get("timerCancel").handler({ id: other }), `Timer ${other} cancelled.`);
  await assert.rejects(tools.get("timerCancel").handler({ id: other }), /no timer/);
});

test("a timer cancelled while an earlier one rings does not ring", async () => {
  db.exec("DROP TABLE IF EXISTS timers_entries");
  const tools = new Map(), tasks = new Map(), asked = [];
  let second = null;
  await activate({
    migrate: (v, sql) => migrate("timers-test-cancel", v, sql),
    db: async () => db,
    identity: { timezone: () => "UTC", ownerName: () => "Alex Morgan", ownerFirstName: () => "Alex", assistantName: () => "Kepler" },
    tool: (t) => tools.set(t.name, t),
    task: (t) => tasks.set(t.name, t),
    chatContext: () => {},
    notify: async () => {},
    log: { warn: () => {}, error: () => {}, info: () => {} },
    import: kepler,
  }, {
    // the first ring's turn cancels the second timer, as the owner might in a turn queued meanwhile
    ask: async (prompt) => { asked.push(prompt); if (asked.length === 1) await tools.get("timerCancel").handler({ id: second }); return { text: "NOTHING" }; },
    remember: () => {},
  });
  const idOf = async (task) => (await tools.get("timerSet").handler({ inMinutes: 1, task })).match(/Timer set: (t\w+)/)[1];
  const first = await idOf("look at the build");
  second = await idOf("look at the deploy");
  db.prepare("UPDATE timers_entries SET due_at = ? WHERE id = ?").run(Date.now() - 2000, first);
  db.prepare("UPDATE timers_entries SET due_at = ? WHERE id = ?").run(Date.now() - 1000, second);
  await tasks.get("clock").run();
  assert.equal(asked.length, 1);
  assert.match(asked[0], /look at the build/);
});

test("a ring has a larger step budget; one its budget cut off tells that the task was not finished, never its half sentence", async () => {
  db.exec("DROP TABLE IF EXISTS timers_entries");
  const tools = new Map(), tasks = new Map(), told = [], kept = [], turns = [];
  await activate({
    migrate: (v, sql) => migrate("timers-test-cut", v, sql),
    db: async () => db,
    identity: { timezone: () => "UTC", ownerName: () => "Alex Morgan", ownerFirstName: () => "Alex", assistantName: () => "Kepler" },
    tool: (t) => tools.set(t.name, t),
    task: (t) => tasks.set(t.name, t),
    chatContext: () => {},
    notify: async (n) => { told.push(n); },
    log: { warn: () => {}, error: () => {}, info: () => {} },
    import: kepler,
  }, {
    // 2026-12-21 08:48: the salvaged words of a turn that hit its budget went out as the notice
    ask: async (prompt, ctx) => { turns.push(ctx); return { text: "Moment, ich prüfe den Git-Stand direkt", stopReason: "max-turns" }; },
    remember: (chat, entry) => kept.push(entry.reply),
  });
  const id = (await tools.get("timerSet").handler({ inMinutes: 1, task: "check whether the release branch is merged" })).match(/Timer set: (t\w+)/)[1];
  db.prepare("UPDATE timers_entries SET due_at = ? WHERE id = ?").run(Date.now() - 1000, id);
  await tasks.get("clock").run();
  assert.equal(turns[0].maxTurns, 30);
  assert.deepEqual(told, [{ text: "My timer could not finish its task: check whether the release branch is merged", severity: "high" }]);
  assert.deepEqual(kept, [told[0].text]);
});
