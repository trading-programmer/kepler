// What a session changed, its page's own arithmetic (vscode-extension/media/changes.js): the numbers as they are read, the
// files by where they are, the bars' heights, the button in the chat's head. The page itself is clicked through by the walk
// (test/e2e/walk.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import "../../vscode-extension/media/changes.js";

const { lines, districts, heights, button } = globalThis.KeplerChanges;
const file = (path, adds = 1, dels = 0, root = "/src/app", repo = "app") => ({ root, repo, path, adds, dels });
const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

test("the numbers: what came, what went, a binary; a call that only moved files says how many", () => {
  assert.deepEqual([lines(file("a", 3, 2)), lines(file("a", 3, 0)), lines(file("a", 0, 2)), lines(file("a", null)), lines(file("a", 0, 0)), lines({ files: 2, adds: 0, dels: 0 })].map(text), ["+3 −2", "+3", "−2", "binary", "", "2 files"]);
});

test("the files by their folder; by the folder on top, then by their repo, where that makes too many", () => {
  const names = (list, most) => districts(list, most).map((d) => [d.name, d.files.length]);
  const few = [file("src/a.js"), file("src/b.js"), file("test/deep/c.js"), file("README.md"), { ...file("/home/me/notes.md"), root: null, repo: null }];
  assert.deepEqual(names(few), [["src", 2], ["deep", 1], ["app", 1], ["me", 1]]);
  const many = Array.from({ length: 12 }, (_, i) => file(`src/part${i}/x.js`));
  assert.deepEqual(names([...many, file("test/a.js")]), [["src", 12], ["test", 1]]);
  assert.deepEqual(names([...Array.from({ length: 12 }, (_, i) => file(`p${i}/x.js`)), file("x/y.js", 1, 0, "/src/web", "web")]), [["app", 12], ["web", 1]]);
});

test("a bar grows with the root of its lines, so small ones still show; a few lines alone stay small; a binary has a height of its own", () => {
  const [big] = heights(file("a", 400), 400), [small, none] = heights(file("a", 4), 400);
  assert.deepEqual([big, small, none], [1, .1, 0]);
  assert.ok(heights(file("a", 1), 1)[0] < .3);
  assert.deepEqual(heights(file("a", null, null), 400), [.12, 0]);
});

test("the button says what changed, bright while it is new; nothing changed, no button", () => {
  const b = { hidden: false, innerHTML: "", classList: { on: {}, toggle(k, v) { this.on[k] = v; } } };
  button(b, null, true);
  assert.equal(b.hidden, true);
  button(b, { files: 1, adds: 3, dels: 0, fresh: true }, true);
  assert.deepEqual([b.hidden, text(b.innerHTML), b.classList.on.fresh, b.innerHTML.startsWith("<i>")], [false, "1 file +3", true, true]);
  button(b, { files: 4, adds: 0, dels: 0, fresh: false }, true);
  assert.deepEqual([text(b.innerHTML), b.classList.on.fresh, b.innerHTML.startsWith("<i>")], ["4 files", false, false]);
});
