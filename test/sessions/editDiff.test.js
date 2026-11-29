// An edit of a session's as VS Code's diff editor shows it (assistant/editDiff.js): the file now against what an edit asked
// for would leave (Edit, MultiEdit, Write, a new file), and a change made before taken back against the file now — the
// snippet alone where the file moved on.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { applyEdits, revertEdits, askDiff, changeDiff } from "../../assistant/editDiff.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-editdiff-"));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const file = (name, text) => { const f = path.join(dir, name); if (text !== undefined) fs.writeFileSync(f, text); return f; };

test("an Edit asked for: the file on disk ↔ the file with old_string replaced; Accept and Reject answer its question", () => {
  const f = file("a.js", "const a = 1;\nconst b = 2;\n");
  const d = askDiff({ id: "q1", key: "k1", tool: "Edit", input: { file_path: f, old_string: "const b = 2;", new_string: "const b = 3;" }, cwd: dir });
  assert.deepEqual(d, { id: "q1", file: f, title: "a.js ↔ Claude's change", left: null, right: "const a = 1;\nconst b = 3;\n", ask: { key: "k1", id: "q1" } });
});

test("replace_all replaces every occurrence, a plain Edit the first", () => {
  assert.equal(applyEdits("x x x", [{ old_string: "x", new_string: "y", replace_all: true }]), "y y y");
  assert.equal(applyEdits("x x x", [{ old_string: "x", new_string: "y" }]), "y x x");
});

test("a MultiEdit applies all its edits, each on the last one's result", () => {
  const f = file("b.js", "one\ntwo\nthree\n");
  const d = askDiff({ id: "q2", key: "k1", tool: "MultiEdit", input: { file_path: f, edits: [{ old_string: "one", new_string: "1" }, { old_string: "1\ntwo", new_string: "1\n2" }] }, cwd: dir });
  assert.equal(d.right, "1\n2\nthree\n");
  assert.equal(d.left, null);
});

test("a Write's content is the proposal; a new file stands against empty", () => {
  const f = file("c.md", "old text\n");
  assert.deepEqual([askDiff({ id: "q3", key: "k1", tool: "Write", input: { file_path: f, content: "new text\n" }, cwd: dir })].map((d) => [d.left, d.right]), [[null, "new text\n"]]);
  const fresh = path.join(dir, "fresh.md");
  const d = askDiff({ id: "q4", key: "k1", tool: "Write", input: { file_path: fresh, content: "# Fresh\n" }, cwd: dir });
  assert.deepEqual([d.left, d.right, d.title], ["", "# Fresh\n", "fresh.md ↔ Claude's change"]);
  // An Edit with an empty old_string creates the file the same way.
  const e = askDiff({ id: "q5", key: "k1", tool: "Edit", input: { file_path: path.join(dir, "new.js"), old_string: "", new_string: "export {};\n" }, cwd: dir });
  assert.deepEqual([e.left, e.right], ["", "export {};\n"]);
});

test("a Windows file's CRLF does not hide Claude's LF old_string, and the proposal keeps the file's line endings", () => {
  const f = file("crlf.cs", "class A\r\n{\r\n  int x;\r\n}\r\n");
  const d = askDiff({ id: "q6", key: "k1", tool: "Edit", input: { file_path: f, old_string: "{\n  int x;", new_string: "{\n  int x;\n  int y;" }, cwd: dir });
  assert.equal(d.right, "class A\r\n{\r\n  int x;\r\n  int y;\r\n}\r\n");
});

test("an old_string the file does not have shows the snippet, titled so", () => {
  const f = file("d.js", "nothing here\n");
  const d = askDiff({ id: "q7", key: "k1", tool: "Edit", input: { file_path: f, old_string: "missing", new_string: "found" }, cwd: dir });
  assert.deepEqual([d.left, d.right, d.title], ["missing", "found", "d.js ↔ Claude's change (not found in the file — the snippet)"]);
});

test("a change made before is taken back against the file now: before ↔ the file itself", () => {
  const f = file("e.js", "let n = 2;\nlater();\n"); // the edit made n 2, and the file went on
  const d = changeDiff({ id: "t1@x", tool: "Edit", input: { file_path: f, old_string: "let n = 1;", new_string: "let n = 2;" }, cwd: dir });
  assert.deepEqual([d.left, d.right, d.ask], ["let n = 1;\nlater();\n", null, null]);
  // A MultiEdit backwards, the last edit first.
  const g = file("g.js", "1\n2\nthree\n");
  assert.equal(changeDiff({ id: "t2@x", tool: "MultiEdit", input: { file_path: g, edits: [{ old_string: "one", new_string: "1" }, { old_string: "1\ntwo", new_string: "1\n2" }] }, cwd: dir }).left, "one\ntwo\nthree\n");
});

test("the file moved on — its new text gone, twice there, or deleted text with no mark — shows the snippet", () => {
  const f = file("h.js", "let n = 5;\n");
  const gone = changeDiff({ id: "t3@x", tool: "Edit", input: { file_path: f, old_string: "let n = 1;", new_string: "let n = 2;" }, cwd: dir });
  assert.deepEqual([gone.left, gone.right, gone.title], ["let n = 1;", "let n = 2;", "h.js ↔ Claude's change (the file moved on — the snippet)"]);
  assert.equal(revertEdits("a();\na();\n", [{ old_string: "b();", new_string: "a();" }]), null);
  assert.equal(revertEdits("x\n", [{ old_string: "debug();\n", new_string: "" }]), null);
  // A file no longer there: the snippet too.
  assert.equal(changeDiff({ id: "t4@x", tool: "Edit", input: { file_path: path.join(dir, "gone.js"), old_string: "a", new_string: "b" }, cwd: dir }).left, "a");
});

test("a Write made before: what the CLI reported it replaced ↔ its content; a file it created against empty; unknown, said so", () => {
  const f = file("w.txt", "v2\n");
  assert.deepEqual([changeDiff({ id: "t5@x", tool: "Write", input: { file_path: f, content: "v2\n" }, cwd: dir, original: "v1\n" })].map((d) => [d.left, d.right, d.title]), [["v1\n", "v2\n", "w.txt ↔ Claude's change"]]);
  assert.equal(changeDiff({ id: "t6@x", tool: "Write", input: { file_path: f, content: "v2\n" }, cwd: dir, original: "" }).left, "");
  const unknown = changeDiff({ id: "t7@x", tool: "Write", input: { file_path: f, content: "v2\n" }, cwd: dir });
  assert.deepEqual([unknown.left, unknown.title], ["", "w.txt ↔ Claude's change (written whole — what stood before is not known)"]);
});

test("a relative file_path is the session folder's", () => {
  file("rel.js", "a\n");
  assert.equal(askDiff({ id: "q8", key: "k1", tool: "Edit", input: { file_path: "rel.js", old_string: "a", new_string: "b" }, cwd: dir }).file, path.join(dir, "rel.js"));
});
