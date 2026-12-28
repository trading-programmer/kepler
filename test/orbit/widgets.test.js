// The widgets on the orbit (media/widgets.js): one that grew or came onto others at its side moves them, each as little as
// it takes — and none when the side has no room for all.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const page = { window: {} };
vm.runInNewContext(fs.readFileSync(new URL("../../vscode-extension/media/widgets.js", import.meta.url), "utf8"), page);
const stacked = (...a) => { const r = page.window.KeplerWidgets.stacked(...a); return r && [...r]; };

test("one grown onto the next: both stay on the side, a gap apart, in the order they came in", () => {
  assert.deepEqual(stacked([{ y: 546, h: 228 }, { y: 124, h: 476 }], 64, 892, 30), [630, 124], "the lower one gives way downwards");
  assert.deepEqual(stacked([{ y: 124, h: 476 }, { y: 660, h: 228 }], 64, 800, 30), [66, 572], "no room below: both go up as far as it takes");
});

test("what does not meet stays where it is; too much for the side: nobody moves", () => {
  assert.deepEqual(stacked([{ y: 100, h: 104 }, { y: 500, h: 228 }], 64, 892, 30), [100, 500]);
  assert.equal(stacked([{ y: 100, h: 476 }, { y: 200, h: 476 }], 64, 892, 30), null);
});
