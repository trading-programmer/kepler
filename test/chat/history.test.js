// The dashboard chat's history in the prompt (assistant/memory.js formatHistory): its turns and what the assistant sent
// there on its own, in their order — the model sees what the owner sees. core/db.js is in memory under node --test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { getConfig } from "../../core/config.js";
import { formatHistory } from "../../assistant/memory.js";

getConfig().identity = { ownerName: "Alex Morgan", assistantName: "Kepler", language: "en", timezone: "UTC" };

const now = Date.parse("2026-09-30T08:00:00Z");
const at = (h) => new Date(now - h * 3_600_000).toISOString();

test("an on-call report the assistant sent on its own stands between the turns, marked as its own", () => {
  const turns = [{ ts: at(3), question: "Recipe for today?", reply: "Pasta." }];
  const proactive = [
    { createdAt: at(1), triggerSource: "oncall", message: "Billing latest: refunds fail twice as often with OrderNotFound" },
    { createdAt: at(30), triggerSource: "delegation", message: "yesterday's handover" },
  ];
  const h = formatHistory(turns, proactive, "Alex", now);
  assert.ok(h.indexOf("Recipe for today?") < h.indexOf("OrderNotFound")); // in their order: the report is the latest
  assert.match(h, /you \(as Kepler, on your own — oncall\): Billing latest: refunds fail/);
  assert.doesNotMatch(h, /yesterday's handover/); // older than a day
  assert.match(h, /Alex reads them as your latest words/);
});

test("the latest few, each cut short; without any, the history is as it was", () => {
  const many = Array.from({ length: 8 }, (_, i) => ({ createdAt: at(8 - i), triggerSource: "oncall", message: `report ${i} ${"x".repeat(2000)}` }));
  const h = formatHistory([], many, "Alex", now);
  assert.deepEqual([...h.matchAll(/report (\d)/g)].map((m) => m[1]), ["3", "4", "5", "6", "7"]);
  assert.ok(!h.includes("x".repeat(1501)));
  const plain = formatHistory([{ ts: at(1), question: "q", reply: "r" }], [], "Alex", now);
  assert.doesNotMatch(plain, /on your own/);
  assert.equal(formatHistory([], [], "Alex", now), "");
});

test("a done-notice in the thread is said once, as the assistant's own, though its proactive row is there too", () => {
  const report = "“KQL retry” is done. The retry is in, tests green.";
  const h = formatHistory(
    [{ ts: at(3), question: "Any news?", reply: "Not yet." }, { ts: at(1), via: "notice", reply: report }],
    [{ createdAt: at(1), triggerSource: "operator", message: report }],
    "Alex", now,
  );
  assert.equal(h.split("The retry is in").length, 2, "once");
  assert.match(h, /you \(as Kepler, on your own — the end of work you set going\): “KQL retry” is done\./);
  assert.doesNotMatch(h, /Alex: undefined/);
  assert.match(h, /Alex reads them as your latest words/);
});
