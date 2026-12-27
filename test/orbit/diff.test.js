// Two texts compared and drawn (vscode-extension/media/diff.js): lines, words inside a line, moved blocks, the colours and a
// hunk's declaration — pure functions, loaded as the page loads them (a script that sets globalThis.KeplerDiff).
import { test } from "node:test";
import assert from "node:assert/strict";
import "../../vscode-extension/media/diff.js";

const { diffLines, diffWords, blocksOf, colour, paint, contextOf } = globalThis.KeplerDiff;

// The ops rebuild both sides: every line of a once, every line of b once, in order.
function check(A, B) {
  const ops = diffLines(A, B);
  assert.deepEqual(ops.filter((o) => o[0] <= 0).map((o) => A[o[1]]), A);
  assert.deepEqual(ops.filter((o) => o[0] >= 0).map((o) => B[o[2]]), B);
  return ops;
}

test("the line diff keeps both sides whole and finds the smallest change", () => {
  const ops = check(["a", "b", "c", "d"], ["a", "x", "c", "d", "e"]);
  assert.deepEqual(ops.map((o) => o[0]), [0, -1, 1, 0, 0, 1]);
  check([], ["x"]);
  check(["x"], []);
  check(["}", "}", "}"], ["}", "x", "}", "}"]);
  // Random edits of a long file: always whole, never a quadratic blow-up.
  const rnd = (n, seed) => { let s = seed; return Array.from({ length: n }, () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return `line ${s % 50}`; }); };
  const A = rnd(3000, 7), B = [...A];
  for (let k = 0; k < 200; k++) B.splice((k * 37) % B.length, k % 3, `new ${k}`);
  const t0 = Date.now();
  check(A, B);
  assert.ok(Date.now() - t0 < 2000);
});

test("words inside a changed line, and none when most of the line changed", () => {
  const w = diffWords("const total = price * count;", "const total = price * amount;");
  assert.deepEqual(w.a.map(([s, e]) => "const total = price * count;".slice(s, e)), ["count"]);
  assert.deepEqual(w.b.map(([s, e]) => "const total = price * amount;".slice(s, e)), ["amount"]);
  assert.equal(diffWords("alpha beta gamma", "one two three four"), null);
});

test("a block cut out and put in elsewhere is a move; whitespace alone is marked", () => {
  const body = ["function helper() {", "  const value = compute();", "  return value * 2;", "}"];
  const rest = ["one();", "two();", "three();", "four();", "five();", "six();"];
  const A = ["start", ...body, ...rest, "end"], B = ["start", ...rest, ...body, "end"];
  const blocks = blocksOf(diffLines(A, B), A, B);
  const change = blocks.filter((b) => !b.eq);
  const moved = change.flatMap((b) => [...b.movedA.keys()]);
  assert.ok(moved.length >= 3, "the helper's lines moved");
  const ws = blocksOf(diffLines(["  x = 1;"], ["    x = 1;"]), ["  x = 1;"], ["    x = 1;"]);
  assert.equal([...ws.find((b) => !b.eq).pa.values()][0].ws, true);
  // The split view's rows: a line becomes the one most like it, not the one at its index.
  const A2 = ["  // primer: notes", "export function createSessionHost({ query }) {"];
  const B2 = ["  // primer: notes; rounds: what each", "  // round changed", "export function createSessionHost({ query, rounds }) {"];
  const c = blocksOf(diffLines(A2, B2), A2, B2).find((b) => !b.eq);
  assert.deepEqual(c.rows.map((r) => [r.i, r.j]), [[0, 0], [undefined, 1], [1, 2]]);
});

test("colours: a keyword, a string, a comment carried over lines; the declaration a hunk sits in", () => {
  const lines = ["const a = \"x\"; // note", "/* open", "still */ return 1;"];
  const t = colour(lines, { line: ["//"], block: [["/*", "*/"]], str: ["\"", "'", "`"], multi: "`" });
  assert.deepEqual(t[0].map(([s, e, c]) => [lines[0].slice(s, e), c]), [["const", "k"], ["\"x\"", "s"], ["// note", "c"]]);
  assert.deepEqual(t[1].map((x) => x[2]), ["c"]);
  assert.equal(t[2][0][2], "c");
  assert.equal(paint("a<b", [[0, 1, "k"]], [[2, 3]]), "<span class=\"tk\">a</span>&lt;<mark>b</mark>");
  const src = ["export function send(key) {", "  const s = get(key);", "  if (!s) return;", "  s.busy = true;"];
  assert.equal(contextOf(src, 3), "export function send(key) {");
});

test("drawn: what came and went with its line numbers, unchanged runs folded with where they lead, a long one cut", () => {
  const { compare, draw } = globalThis.KeplerDiff, box = { style: { setProperty() {} }, innerHTML: "" };
  const A = ["function one() {", ...Array.from({ length: 12 }, (_, i) => `  a${i}();`), "}", "function two() {", ...Array.from({ length: 9 }, (_, i) => `  b${i}();`), "  old(1);", "}"];
  const c = compare(A.join("\n"), A.map((l) => (l === "  old(1);" ? "  old(<2>);" : l)).join("\r\n"), "x.js");
  draw(box, c);
  assert.match(box.innerHTML, /^<button type="button" class="gap" data-gap="0"><span>⋯ 21 unchanged lines<\/span><em>function two\(\) \{<\/em><\/button>/);
  assert.deepEqual([...box.innerHTML.matchAll(/class="r (\w)[^"]*"><i class="ln">(\d+)</g)].map((m) => [m[1], m[2]]), [["c", "22"], ["c", "23"], ["c", "24"], ["d", "25"], ["a", "25"], ["c", "26"]]);
  assert.match(box.innerHTML, /<mark>.*&lt;/, "the words that changed marked, and escaped");
  draw(box, c, { expanded: new Set([0]), rows: 10 });
  assert.equal(box.innerHTML.match(/class="r c"/g).length, 10);
  assert.match(box.innerHTML, /data-rest>Show the other 17 lines</);
  draw(box, c, { two: true });
  assert.match(box.innerHTML, /<div class="r2"><i class="lo d">25<\/i><code class="d">/);
  draw(box, compare(null, "one\n", "new.txt"));
  assert.match(box.innerHTML, /^<div class="r a"><i class="ln">1<\/i><code>one<\/code><\/div>$/);
});
