// A mail's author in the atlas (assistant/atlas/build.js authorName): the name it carried most often as a first and last
// name — the latest commit's alone would give a login ("nhoff") the commits of a full name.
import { test } from "node:test";
import assert from "node:assert/strict";
import { authorName } from "../../assistant/atlas/build.js";

test("a mail's most frequent full name, not its latest; else its most frequent", () => {
  assert.equal(authorName(new Map([["Nina Hoffmann", 413], ["nhoff", 2]])), "Nina Hoffmann");
  assert.equal(authorName(new Map([["u4821", 40], ["Tom Becker", 12]])), "Tom Becker");
  assert.equal(authorName(new Map([["Jenkins", 30], ["jenkins", 2]])), "Jenkins");
});
