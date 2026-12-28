// The other sessions on Kepler One (assistant/one/waiting.js): who waits for the owner, who has answered them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWaiting } from "../../assistant/one/waiting.js";

const tick = (ms = 25) => new Promise((r) => setTimeout(r, ms));
test("who waits stands first, who has answered after it, by name, until it is opened; what another session asked for is no answer", async () => {
  const got = [], s = (id, title, status, o = {}) => ({ id, title, kepler: null, status, asks: null, byOwner: true, ...o });
  let all = [s("a", "Lights", "working"), s("b", "Doors", "idle"), s("c", "Kepler", "working", { byOwner: false })], open = null;
  const w = createWaiting({ list: async () => all, current: async () => open, tell: (m) => got.push(m), lookMs: 5 });
  w.start();
  await tick();
  assert.deepEqual(got, [], "what was through before it opened is no news");
  all = [s("a", "Lights", "idle"), s("b", "Doors", "idle", { asks: "Which one?" }), s("c", "Kepler", "idle", { byOwner: false })];
  await tick();
  assert.deepEqual(got.at(-1), { type: "waiting", list: [{ title: "Doors", kind: "asks" }, { title: "Lights", kind: "done" }], more: 0 });
  open = "a";
  await tick();
  assert.deepEqual(got.at(-1).list, [{ title: "Doors", kind: "asks" }]);
  open = null;
  await tick();
  assert.deepEqual(got.at(-1).list, [{ title: "Doors", kind: "asks" }], "it was seen");
  all = [s("k1", "Kepler", "idle", { asks: "x", kepler: "Den" }), s("k2", "Kepler", "idle", { asks: "y" }), s("d", "D", "idle", { asks: "z" }), s("e", "E", "idle", { asks: "z" })];
  await tick();
  assert.deepEqual([got.at(-1).list.map((x) => x.title), got.at(-1).more], [["Kepler \u00b7 Den", "Kepler", "D"], 1]);
  assert.deepEqual(w.names().map((x) => x.id), ["k1", "k2", "d"]);
  all = [s("q", "Quick", "idle", { at: 1 })];
  await tick();
  all = [s("q", "Quick", "idle", { at: 2 })];
  await tick();
  assert.deepEqual(got.at(-1).list, [{ title: "Quick", kind: "done" }], "at work for so short that nobody saw it");
  const n = got.length;
  w.stop();
  all = [];
  await tick();
  assert.equal(got.length, n);
});
