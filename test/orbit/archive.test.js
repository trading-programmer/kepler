// The archive of Kepler's sessions (assistant/orbitArchive.js): by the owner's word, by itself after a week, and out again
// as soon as the session moves on.
import { test } from "node:test";
import assert from "node:assert/strict";
import { archive, withArchive, UNTOUCHED_MS } from "../../assistant/orbitArchive.js";

const now = Date.parse("2026-12-25T10:00:00Z"), HOUR = 3_600_000;
const own = (sessionId, lastAt, more = {}) => ({ key: `dormant:${sessionId}`, kind: "dormant", status: "dormant", sessionId, lastAt: new Date(lastAt).toISOString(), ...more });
const archived = (list, at = now) => withArchive(list, at).filter((s) => s.archived).map((s) => s.sessionId);

test("the owner lays one away; it comes back when it moves on", () => {
  archive("a", true, now);
  assert.deepEqual(archived([own("a", now - HOUR), own("b", now - HOUR)]), ["a"]);
  assert.deepEqual(archived([own("a", now + HOUR)], now + HOUR), []);
});

test("untouched for a week it goes by itself; taken out, it stays out for another week", () => {
  const old = own("c", now - UNTOUCHED_MS - HOUR);
  assert.deepEqual(archived([old, own("d", now - UNTOUCHED_MS + HOUR)]), ["c"]);
  archive("c", false, now);
  assert.deepEqual(archived([old]), []);
  assert.deepEqual(archived([old], now + UNTOUCHED_MS + HOUR), ["c"]);
});

test("what works, asks, speaks or is not Kepler's own is never archived", () => {
  const long = now - 2 * UNTOUCHED_MS;
  assert.deepEqual(archived([
    own("w", long, { kind: "kepler", status: "working" }), own("q", long, { kind: "kepler", status: "waiting", ask: { id: 1 } }),
    own("v", long, { kind: "kepler", status: "idle", voice: "x" }), own("o", long, { owner: true }), own("p", long, { kind: "panel", status: "idle" }),
  ]), []);
});

test("a call that says nothing usable is refused", () => {
  assert.throws(() => archive("", true), /needs sessionId/);
  assert.throws(() => archive("a"), /needs sessionId/);
});
