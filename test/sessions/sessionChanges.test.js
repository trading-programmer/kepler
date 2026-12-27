// What a session changed, by reason (assistant/sessionChanges.js): the words before a call, one change told once over the
// checkouts of a repository, the check after it, the lines counted once.
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { titleOf, checkOf, whyOf, whyOfFile, changesOf, count } from "../../assistant/sessionChanges.js";

const APP = path.resolve("/src/app"), LIVE = path.resolve("/src/live"), common = () => "/src/app/.git";
const file = (p, a, b, adds = 1, dels = 0) => ({ path: p, from: null, status: a ? (b ? "M" : "D") : "A", a, b, adds, dels });
const step = (id, key, root, files, made) => ({ id, at: `2026-12-27T10:0${id.slice(1)}:00.000Z`, why: key && { key, words: `Words of ${key}.`, label: `does ${id}`, item: id }, repos: [{ root, files, ...(made && { made: made.map(([subject, at], i) => ({ sha: `${id}${i}`, subject, at })) }) }] });
const bash = (id, command, result = "", state = "done") => ({ id, kind: "tool", name: "Bash", input: { command }, state, result });

test("a reason is the last sentences of the last paragraph, as many as fit a line, without the colon that led on", () => {
  assert.equal(titleOf("Found it.\n\nThe handle is named like the button. I give it a name of its own:"), "The handle is named like the button. I give it a name of its own.");
  assert.equal(titleOf("**Done**, see `a.js`"), "Done, see a.js");
  assert.equal(titleOf(`${"A long sentence that goes on and on without any end in sight ".repeat(3).trim()}. Now the fix.`), "Now the fix.");
  assert.equal(titleOf("z. B. am 24.12. geht das. Ich bau es um."), "z. B. am 24.12. geht das. Ich bau es um.");
  assert.equal(titleOf("x".repeat(400)).length, 170);
  assert.equal(titleOf("```js\ncode\n```"), "");
  assert.equal(titleOf(null), "");
});

test("a check counts the tests its output names, whatever a pipe made of its exit code", () => {
  const tests = (r, state) => { const c = checkOf(bash("b", "node --import ./setup.mjs --test x.test.js | tail", r, state)); return [c.ok, c.tests]; };
  assert.deepEqual(tests("# pass 21\n# fail 0\n# pass 8\n# fail 0"), [true, 29]);
  assert.deepEqual(tests("ℹ pass 3\nℹ fail 2"), [false, 2]);
  assert.deepEqual(tests("", "error"), [false, null]);
  assert.deepEqual([checkOf(bash("b", "npx vitest run", "Tests  2 failed | 5 passed")).ok, checkOf(bash("b", "dotnet test", "Failed:     0, Passed:    12")).tests], [false, 12]);
  assert.equal(checkOf(bash("b", "ls test")), null);
  assert.equal(checkOf(bash("b", "npm test", "", "running")), null);
});

test("why a call changes something: the words it follows, back to the last message; a sub-agent's call its task; the edit that named a file", () => {
  const items = [
    { id: "u1", kind: "user", text: "Fix it" }, { id: "t1", kind: "text", text: "I look." }, { id: "e0", kind: "tool", name: "Edit", state: "done", input: { file_path: path.join(APP, "a.js") } },
    { id: "u2", kind: "user", text: "And this" }, bash("b1", "sed -i s/a/b/ x\nmore"), { id: "t2", kind: "text", text: " " },
    { id: "g1", kind: "tool", name: "Agent", input: { description: "Write the tests" }, agent: { calls: [{ id: "c9", name: "Write", file: path.join(APP, "t.js") }] } },
  ];
  assert.deepEqual(whyOf(items, "e0"), { key: "t1", words: "I look.", label: "Edit a.js", item: "e0" });
  assert.deepEqual(whyOf(items, "b1"), { key: "after:u2", words: "", label: "sed -i s/a/b/ x", item: "b1" });
  assert.deepEqual(whyOf(items, "c9"), { key: "g1", words: "Write the tests", label: "Write the tests", item: "g1" });
  assert.equal(whyOf(items, "nope"), null);
  assert.equal(whyOfFile(items, "u1", APP, path.join(APP, "a.js")).item, "e0");
  assert.equal(whyOfFile(items, "u1", APP, path.join(APP, "t.js")).item, "g1");
  assert.equal(whyOfFile(items, "u2", APP, path.join(APP, "a.js")), null, "of an earlier round");
});

test("steps under the same words are one change, a file several of them touched one file; undone, it is none", () => {
  const { groups } = changesOf({ steps: [
    step("s1", "k1", APP, [file("a.js", "1", "2"), file("b.js", null, "5", 9)]), step("s2", "k1", APP, [file("a.js", "2", "3")]),
    step("s3", "k2", APP, [file("c.js", "7", "8")]), step("s4", "k2", APP, [file("c.js", "8", "7")]),
  ] });
  assert.deepEqual(groups.map((g) => [g.title, g.steps.map((x) => x.label), g.files.map((f) => [f.path, f.a, f.b, f.adds])]), [["Words of k1.", ["does s1", "does s2"], [["a.js", "1", "3", null], ["b.js", null, "5", 9]]]]);
});

test("the same change in another checkout is told once: a commit picked over, a file copied; what differs there is a change of its own", () => {
  const { groups } = changesOf({ common, steps: [
    step("s1", "k1", APP, [file("a.js", "1", "2")]), step("s2", "k1", APP, [], [["Fix a", 5]]),
    step("s3", "k2", LIVE, [file("a.js", "x1", "x2")], [["Fix a", 5]]),
    step("s4", "k3", APP, [file("b.js", "3", "4")]), step("s5", "k3", LIVE, [file("b.js", "3", "4"), file("only.js", null, "9")]),
  ] });
  assert.deepEqual(groups.map((g) => [g.id, g.files.map((f) => [f.path, f.repo, f.also]), g.commits.map((c) => c.subject)]), [
    ["k1", [["a.js", "app", ["live"]]], ["Fix a"]], ["k3", [["b.js", "app", ["live"]], ["only.js", "live", []]], []],
  ]);
});

test("committed and picked over in one command: the change is the one of the checkout it was made in", () => {
  const both = step("s2", "k1", LIVE, [file("a.js", "x1", "x2")], [["Fix a", 5]]);
  both.repos.push({ root: APP, files: [], made: [{ sha: "s29", subject: "Fix a", at: 5 }] });
  const { groups } = changesOf({ common, steps: [step("s1", "k1", APP, [file("a.js", "1", "2")]), both] });
  assert.deepEqual(groups.map((g) => [g.files.map((f) => [f.path, f.repo, f.also]), g.commits.map((c) => [c.sha, c.repo])]), [[[["a.js", "app", ["live"]]], [["s29", "app"]]]]);
});

test("a commit written anew stands once, as it is now: an amend by its time alone, two of one second by their words", () => {
  const { groups } = changesOf({ steps: [step("s1", "k1", APP, [file("a.js", "1", "2")], [["Fix a", 5], ["Fix b", 5], ["Fix c", 9]]), step("s2", "k2", APP, [file("b.js", "1", "2")], [["Fix b", 5], ["Fix c, better said", 9], ["New", 12]])] });
  assert.deepEqual(groups.map((g) => g.commits.map((c) => [c.sha, c.subject])), [[["s10", "Fix a"], ["s20", "Fix b"], ["s21", "Fix c, better said"]], [["s22", "New"]]]);
});

test("nobody's changes are a list of their own; a file outside a repo belongs to its step, a throwaway one to none", () => {
  const loose = (p) => ({ ...file(p, null, "1"), path: path.resolve(p) });
  const got = changesOf({ steps: [{ id: null, at: "x", why: null, repos: [{ root: APP, files: [file("theirs.js", null, "1")] }] }, { ...step("s1", "k1", APP, []), repos: [], loose: [loose("/home/me/notes.md")] }, { ...step("s2", "k2", APP, []), repos: [], loose: [loose("/tmp/x/try.mjs")] }] });
  assert.deepEqual([got.groups.map((g) => g.files.map((f) => [f.root, path.basename(f.path)])), got.others.map((f) => f.path)], [[[[null, "notes.md"]]], ["theirs.js"]]);
});

test("a change's check is the first that went well after it, before the turn ended; else the last that did not; once the turn ended, the one kept with it", () => {
  const steps = [step("s1", "k1", APP, [file("a.js", "1", "2")]), step("s2", "k2", APP, [file("b.js", "1", "2")]), { ...step("s9", "k0", APP, [file("c.js", "1", "2")]), check: { id: "gone", ok: true, tests: 3, command: "npm test" } },
    { ...step("s8", "k8", APP, [file("d.js", "1", "2")]), check: null }];
  const items = [{ id: "u", kind: "user", text: "go" }, bash("s1", "patch"), bash("c1", "npm test", "# pass 1\n# fail 1"), bash("c2", "npm test", "# pass 2\n# fail 0"), { id: "r", kind: "result" }, bash("s2", "patch && npm run build", "", "error"), { id: "r2", kind: "result" }, bash("s8", "patch"), bash("c3", "npm test", "# pass 9\n# fail 0")];
  assert.deepEqual(changesOf({ steps, items }).groups.map((g) => [g.id, g.check?.id, g.check?.ok, g.check?.tests ?? null]), [["k1", "c2", true, 2], ["k2", "s2", false, null], ["k0", "gone", true, 3], ["k8", undefined, undefined, null]]);
});

test("a file that holds secrets by its name is marked, and its lines are not counted", async () => {
  const read = changesOf({ steps: [step("s1", "k1", APP, [file("conf/.env", "1", "2", null, null)]), step("s2", "k1", APP, [file("conf/.env", "2", "3", null, null)])] });
  const total = await count(read, () => assert.fail("nothing to count"));
  assert.deepEqual([read.groups[0].files[0].secret, total.files.map((f) => [f.path, f.secret, f.adds])], [true, [["conf/.env", true, null]]]);
});

test("the lines are counted once: a file changed twice from its first state to its last, one put back not at all", async () => {
  const asked = [], read = changesOf({ steps: [
    step("s1", "k1", APP, [file("a.js", "1", "2", 5, 1), file("b.js", "1", "2", 7)]), step("s2", "k1", APP, [file("a.js", "2", "3", 5)]),
    step("s3", "k2", APP, [file("a.js", "3", "4", 5), file("b.js", "2", "1", 0, 7), { ...file("d.js", "6", "7", 1, 1), from: "c.js", status: "R" }]),
  ] });
  const total = await count(read, async (root, list) => { asked.push([root, list]); return list.map(([a, b]) => ({ adds: Number(b) * 10, dels: Number(a) })); });
  assert.deepEqual(asked, [[APP, [["1", "3"], ["1", "4"]]]]);
  assert.deepEqual([read.groups[0].files[0].adds, total.files.map((f) => [f.path, f.adds, f.dels]), total.adds, total.dels], [30, [["a.js", 40, 1], ["d.js", 1, 1]], 41, 2]);
});
