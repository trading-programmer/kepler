// How fresh a fact is for associative recall (assistant/activation.js freshness): counted from its last use, not from
// when it was noted. core/db.js is in memory under node --test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { freshness } from "../../assistant/activation.js";

const now = Date.parse("2026-10-25T08:00:00Z");
const daysAgo = (d) => new Date(now - d * 86_400_000).toISOString();

test("a fact recalled lately is fresh however old; one nobody recalls fades to half", () => {
  assert.equal(freshness({ createdAt: daysAgo(0) }, now), 1);
  assert.equal(freshness({ createdAt: daysAgo(30) }, now), 0.75);
  assert.ok(Math.abs(freshness({ createdAt: daysAgo(3000) }, now) - 0.5) < 1e-9);
  // Noted in June, recalled yesterday: fresh again (it sank like one nobody read).
  assert.ok(freshness({ createdAt: daysAgo(120), lastRecalledAt: daysAgo(1) }, now) > 0.98);
  // Confirmed lately: as fresh as its confirmation.
  assert.equal(freshness({ createdAt: daysAgo(120), confirmedAt: daysAgo(30) }, now), 0.75);
});
