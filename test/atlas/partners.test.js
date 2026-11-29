// The partner rule's replay (assistant/atlas/partners.js): learned only from before the week, a
// change's partners count as right in its repo when they change after it, in another repo when
// they change alongside it (its author within a day, or under its ticket).
import { test } from "node:test";
import assert from "node:assert/strict";
import { weeks } from "../../assistant/atlas/backtest.js";
import { changes, evaluatePartners, sumPartners, timeline } from "../../assistant/atlas/partners.js";

test("the replay's weeks: 7 days each from the first test day, the last one cut at the end", () => {
  assert.deepEqual(weeks("2026-09-01", "2026-09-17"), [["2026-09-01", "2026-09-08"], ["2026-09-08", "2026-09-15"], ["2026-09-15", "2026-09-17"]]);
  assert.deepEqual(weeks("2026-09-01", "2026-09-01"), []);
});

const A = "code:X/a", B = "code:X/b", C = "code:Y/c";
const units = new Map([[A, { repo: "X", kind: "unit" }], [B, { repo: "X", kind: "unit" }], [C, { repo: "Y", kind: "unit" }]]);
const commit = (date, repo, author, nodes, tickets = []) => ({ date, repo, author, files: nodes, nodes, tickets });
const world = {
  units,
  hits: (c) => new Set(c.nodes),
  commits: [
    commit("2026-03-02T09:00:00Z", "X", "u1", [A], ["T-1"]),
    commit("2026-03-02T11:00:00Z", "Y", "u1", [C]),      // alongside, by the same author: C belongs to it
    commit("2026-03-05T10:00:00Z", "X", "u2", [A, B]),   // after, touching A: B belongs to the first change
    commit("2026-03-29T10:00:00Z", "X", "u3", [A]),      // its 14 days aren't over at `now`
  ],
};
// Before March: A and B changed together 12 times, A and C 3 times, all on one day (equal weights).
const learned = [
  ...Array.from({ length: 12 }, () => ({ date: "2026-01-10", nodes: new Set([A, B]), tickets: [], repos: new Set(["X"]), authors: new Set(["u9"]) })),
  ...Array.from({ length: 3 }, () => ({ date: "2026-01-10", nodes: new Set([A, C]), tickets: [], repos: new Set(["X", "Y"]), authors: new Set(["u9"]) })),
];

test("one author's commits in one repo a day apart are one change", () => {
  const line = timeline(world);
  assert.deepEqual(changes(line, "2026-03-01", "2026-04-01").map((c) => [c.repo, c.author, [...c.nodes]]),
    [["X", "u1", [A]], ["Y", "u1", [C]], ["X", "u2", [A, B]], ["X", "u3", [A]]]);
  assert.deepEqual(changes(line, "2026-03-03", "2026-04-01").map((c) => c.author), ["u2", "u3"]);
});

test("a partner counts in its repo when it changes after, elsewhere when it changes alongside", () => {
  const [r] = evaluatePartners(world, { units: learned, sits: [], learnSince: "2026-01-01", since: "2026-03-01", until: "2026-04-01", now: Date.parse("2026-04-01T00:00:00Z") });
  // u1 in X names B (80 %, 12 times; it changed after) and C (20 %, 3 times; u1 changed it that day); u1 in Y names A
  // (changed that day); u2 names C, which nobody changed alongside; u3's change is too young to judge.
  assert.deepEqual([r.changes, r.spoke, r.here.named, r.here.changed, r.elsewhere.named, r.elsewhere.changed], [3, 3, 1, 1, 3, 2]);
  const [sum] = sumPartners([[r]]);
  assert.deepEqual([sum.here.precision, sum.elsewhere.precision], [1, 0.667]);
  // A stricter rule in the repo names nothing there.
  const [strict] = evaluatePartners(world, { units: learned, sits: [], learnSince: "2026-01-01", since: "2026-03-01", until: "2026-04-01", now: Date.parse("2026-04-01T00:00:00Z"),
    rules: [{ here: { share: 0.3, support: 13 }, elsewhere: { share: 0.2, support: 3 } }] });
  assert.equal(strict.here.named, 0);
});
