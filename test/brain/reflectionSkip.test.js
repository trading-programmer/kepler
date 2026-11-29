// A reflection runs only when something new arrived (assistant/reflect.js): 2026-10-25, six runs on two quiet days — the
// counts drifted as old items left the window, and the day's spend moved with every run's own cost.
import { test } from "node:test";
import assert from "node:assert/strict";
import { computeFingerprint, fingerprintChanged } from "../../assistant/reflect.js";

test("the same newest commit, message and analysis is nothing new, whatever the counts", () => {
  const commit = (ts, collectedAt) => ({ ts, collectedAt });
  const before = computeFingerprint([commit("2026-10-23T15:47:00+02:00", "2026-10-23T13:50:00Z"), commit("2026-10-21T09:00:00+02:00", "2026-10-21T07:05:00Z")], [{ ts: "2026-10-23T13:15:00Z" }], []);
  // A day later the older commit left the window: fewer items, nothing new.
  const after = computeFingerprint([commit("2026-10-23T15:47:00+02:00", "2026-10-23T13:50:00Z")], [{ ts: "2026-10-23T13:15:00Z" }], []);
  assert.equal(fingerprintChanged(after, before), false);
  // A commit fetched late with an older author date is new.
  const late = computeFingerprint([commit("2026-10-22T10:00:00+02:00", "2026-10-24T08:00:00Z")], [{ ts: "2026-10-23T13:15:00Z" }], []);
  assert.equal(fingerprintChanged(late, after), true);
  assert.equal(fingerprintChanged(after, null), true);
});
