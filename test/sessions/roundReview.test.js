// A round's review (assistant/roundReview.js): changes grouped by the session's own reason instead of by file, the
// mechanical ones told apart, what may need a look flagged, what checked each, and the order a reader should see them in.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mechanicalOf, titleOf, reviewOf } from "../../assistant/roundReview.js";

test("mechanical: whitespace or lines only moved, imports only — anything else is not", () => {
  assert.equal(mechanicalOf("a = 1;\nb = 2;\n", "a  =  1;\n\nb = 2;\n"), "whitespace or order only");
  assert.equal(mechanicalOf('import b from "b";\nimport a from "a";\nrun();\n', 'import a from "a";\nimport b from "b";\nrun();\n'), "whitespace or order only");
  assert.equal(mechanicalOf('import a from "a";\nrun();\n', 'import a from "a";\nimport { x } from "./x";\nrun();\n'), "imports only");
  assert.equal(mechanicalOf("using System;\nclass A {}\n", "using System;\nusing System.Linq;\nclass A {}\n"), "imports only");
  assert.equal(mechanicalOf("run(1);\n", "run(2);\n"), null);
  assert.equal(mechanicalOf("same\n", "same\n"), null);
  assert.equal(mechanicalOf(undefined, "x"), null);
  // the review of 2026-12-17: indentation is meaning in Python and YAML, and two statements swapped run otherwise —
  // both came back "no review needed", a security flag dropped with them
  assert.equal(mechanicalOf("def f():\n    if admin:\n        grant()\n    audit()\n", "def f():\n    if admin:\n        grant()\n        audit()\n"), null);
  assert.equal(mechanicalOf("check(user);\nsave(user);\n", "save(user);\ncheck(user);\n"), null);
  assert.equal(mechanicalOf("x = 1;   \n", "x = 1;\n"), "whitespace or order only", "trailing blanks still are");
});

test("an intent's title is the first sentence of the session's words, without the colon that led into the edit", () => {
  assert.equal(titleOf("Jetzt bekommt jeder Umfang-Eintrag in der Konfiguration seine Art:"), "Jetzt bekommt jeder Umfang-Eintrag in der Konfiguration seine Art");
  assert.equal(titleOf("The chip gets an icon slot. Then the name moves into its own span."), "The chip gets an icon slot.");
  assert.equal(titleOf("Fix the `store` check:"), "Fix the store check");
  assert.equal(titleOf(""), "");
  assert.equal(titleOf("x".repeat(150)).length, 100);
});

const files = [
  { file: "/p/config/scope.json", path: "config/scope.json", status: "M", adds: 3, dels: 1, by: "edit", steps: [{ id: "e1", why: "Every entry says what it is:" }] },
  { file: "/p/src/portal/start.ts", path: "src/portal/start.ts", status: "M", adds: 3, dels: 0, by: "edit", steps: [{ id: "e2", why: "Every entry says what it is:" }] },
  { file: "/p/src/ui/Chips.tsx", path: "src/ui/Chips.tsx", status: "M", adds: 14, dels: 6, by: "edit", steps: [{ id: "e3", why: "The chip gets an icon slot." }, { id: "e5", why: "The chip gets an icon slot." }] },
  { file: "/p/src/ui/Chips.test.tsx", path: "src/ui/Chips.test.tsx", status: "A", adds: 22, dels: 0, by: "edit", steps: [{ id: "e4", why: "A test per store:" }] },
  { file: "/p/src/ui/order.ts", path: "src/ui/order.ts", status: "M", adds: 2, dels: 2, by: "edit", steps: [{ id: "e6", why: "Sorting the imports." }] },
  { file: "/p/package-lock.json", path: "package-lock.json", status: "M", adds: 120, dels: 30, by: "other", steps: [] },
  { file: "/p/src/api/client.ts", path: "src/api/client.ts", status: "M", adds: 9, dels: 2, by: "agent", agent: "ag1", steps: [] },
];
const items = [
  { id: "e1", kind: "tool", name: "Edit" }, { id: "e2", kind: "tool", name: "Edit" }, { id: "e3", kind: "tool", name: "Edit" }, { id: "e4", kind: "tool", name: "Write" },
  { id: "t1", kind: "tool", name: "Bash", input: { command: "npm install && npm test" }, state: "error" },
  { id: "e5", kind: "tool", name: "Edit" },
  { id: "t2", kind: "tool", name: "Bash", input: { command: "npm test" }, state: "done" },
  { id: "e6", kind: "tool", name: "Edit" },
  { id: "s1", kind: "tool", name: "mcp__kepler-view__pageShot", input: { url: "http://localhost:5173/" } },
];
const diffs = new Map([["/p/src/ui/order.ts", { before: 'import b from "b";\nimport a from "a";\n', after: 'import a from "a";\nimport b from "b";\n' }]]);

test("grouped by the session's reason: edits after the same words are one intent, across files", () => {
  const r = reviewOf({ files, items, diffs, agents: new Map([["ag1", "Retry the API client on 503"]]) });
  const byTitle = new Map(r.intents.map((i) => [i.title, i]));
  assert.deepEqual(byTitle.get("Every entry says what it is").files.map((f) => f.path), ["config/scope.json", "src/portal/start.ts"]);
  assert.deepEqual(byTitle.get("The chip gets an icon slot.").steps, ["e3", "e5"]);
  assert.equal(byTitle.get("Every entry says what it is").kind, "config + logic");
  assert.equal(byTitle.get("A test per store").kind, "test");
  assert.equal(byTitle.get("Sorting the imports.").kind, "mechanical");
  assert.equal(byTitle.get("Sorting the imports.").mechanical, "whitespace or order only");
  assert.equal(byTitle.get("Retry the API client on 503").by, "agent");
  const lock = byTitle.get("package-lock.json changed without a reason given");
  assert.deepEqual([lock.kind, lock.mechanical, lock.attention], ["mechanical", "lockfile", false], "a lockfile alone is mechanical: no alarm");
  assert.match(lock.flags[0].text, /by a command or outside the session/);
});

test("what checked an intent: the last check after its last step; a check that failed first and then passed is said", () => {
  const r = reviewOf({ files, items, diffs });
  const of = (t) => r.intents.find((i) => i.title === t).evidence;
  assert.deepEqual(of("Every entry says what it is"), { check: { ok: true, command: "npm test", id: "t2" }, failedFirst: true });
  assert.deepEqual(of("The chip gets an icon slot."), { check: { ok: true, command: "npm test", id: "t2" }, failedFirst: false });
  assert.deepEqual(of("Sorting the imports."), { check: null, failedFirst: false }, "no check ran after it");
  assert.deepEqual(r.checks.map((c) => [c.id, c.ok]), [["t1", false], ["t2", true]]);
  assert.deepEqual(r.shots, [{ id: "s1", url: "http://localhost:5173/" }]);
});

test("a session's throwaway files outside the project are one group, last, no alarm — edited or not", () => {
  const scratch = [
    ...files,
    { file: String.raw`C:\Users\a\AppData\Local\Temp\claude\x\scratchpad\fix.cjs`, path: String.raw`C:\Users\a\AppData\Local\Temp\claude\x\scratchpad\fix.cjs`, status: "A", adds: 80, dels: 0, by: "edit", steps: [{ id: "w1", why: "A script for the fix." }] },
    { file: "/tmp/probe.mjs", path: "/tmp/probe.mjs", status: "A", adds: 12, dels: 0, by: "other", steps: [] },
  ];
  const r = reviewOf({ files: scratch, items, diffs });
  const last = r.intents.at(-1);
  assert.deepEqual([last.title, last.kind, last.attention, last.mechanical, last.files.length], ["2 scratch files outside the project", "scratch", false, "temporary files", 2]);
  assert.ok(!r.intents.some((i) => i.title === "A script for the fix."), "its edit's words do not make it an intent of its own");
});

test("flags and order: what needs a look first, mechanical last; approvals marked by id", () => {
  const risky = [
    ...files,
    { file: "/p/infra/main.tf", path: "infra/main.tf", status: "M", adds: 1, dels: 60, by: "edit", steps: [{ id: "e7", why: "Drop the old storage account." }] },
    { file: "/p/src/build.ts", path: "src/build.ts", status: "M", adds: 4, dels: 0, by: "other", steps: [] },
  ];
  const first = reviewOf({ files: risky, items, diffs });
  const infra = first.intents.find((i) => i.title === "Drop the old storage account.");
  assert.deepEqual(infra.flags.map((f) => f.text), ["removes 60 lines", "infrastructure or pipeline"]);
  assert.equal(infra.attention, true);
  const unexplained = first.intents.find((i) => i.by === "other");
  assert.deepEqual([unexplained.title, unexplained.attention], ["2 files changed without a reason given", true]);
  assert.deepEqual(first.intents.slice(0, 2).map((i) => i.attention), [true, true]);
  assert.equal(first.intents.at(-1).kind, "mechanical");
  const again = reviewOf({ files: risky, items, diffs, approved: [infra.id] });
  assert.equal(again.intents.find((i) => i.id === infra.id).approved, true, "the same intent keeps its id");
});
