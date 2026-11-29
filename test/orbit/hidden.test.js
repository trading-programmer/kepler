// The orbit's hidden cards (assistant/orbitHidden.js): hidden for every device until the session moves on.
import { test } from "node:test";
import assert from "node:assert/strict";
import { hide, unhidden, unhideAll } from "../../assistant/orbitHidden.js";

const at = Date.parse("2026-10-31T10:00:00Z");
const card = (key, lastAt) => ({ key, kind: "panel", lastAt: new Date(lastAt).toISOString() });

test("a hidden card stays away until its session moves on; what a page hid before comes in all at once", () => {
  hide({ "panel:a": at, "panel:b": at });
  assert.deepEqual(unhidden([card("panel:a", at), card("panel:b", at), card("panel:c", at)], at).map((s) => s.key), ["panel:c"]);
  assert.deepEqual(unhidden([card("panel:a", at + 60_000), card("panel:b", at)], at).map((s) => s.key), ["panel:a"], "a moved on");
  hide({ "panel:b": at - 60_000 }); // an older hide from another page keeps the later one
  assert.deepEqual(unhidden([card("panel:b", at)], at), []);
});

test("an entry is let go 2 days after its session left; a time that is none is refused", () => {
  hide({ "panel:old": at });
  unhidden([], at + 3 * 86_400_000);
  assert.deepEqual(unhidden([card("panel:old", at)], at).map((s) => s.key), ["panel:old"]);
  assert.throws(() => hide({ "panel:x": "yesterday" }), /is no time/);
});

test("the chip brings them all back", () => {
  hide({ "panel:d": at });
  unhideAll();
  assert.deepEqual(unhidden([card("panel:d", at)], at).map((s) => s.key), ["panel:d"]);
});
