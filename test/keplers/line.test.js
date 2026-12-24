// The line between two Keplers (assistant/keplers/line.js): who does not want the rest of an answer says so at once.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createLine } from "../../assistant/keplers/line.js";

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

function lines(t, serve) {
  const a = new EventEmitter(), b = new EventEmitter();
  for (const [x, y] of [[a, b], [b, a]]) Object.assign(x, { readyState: 1, send: (m) => queueMicrotask(() => y.emit("message", m, true)), ping() {}, terminate() {} });
  const o = { key: Buffer.alloc(32, 7), nonces: ["n1", "n2"], dialer: "k1", onUp() {}, onMessage() {}, onDown() {} };
  const mine = createLine({ ws: a, me: "k1", other: "k2", serve: async () => {}, ...o }), theirs = createLine({ ws: b, me: "k2", other: "k1", serve, ...o });
  t.after(() => { mine.close(); theirs.close(); });
  mine.send({ t: "hi" });
  theirs.send({ t: "hi" });
  return mine;
}

test("left while the next part is awaited, the other side is told at once, not with its next word", async (t) => {
  let stopped = false;
  const mine = lines(t, (does, input, { signal, part }) => new Promise((r) => { signal.addEventListener("abort", () => { stopped = true; r(); }); part("one"); }));
  const s = mine.stream("spoken", {}, { firstMs: 5000, nextMs: 5000 });
  assert.equal((await s.next()).value, "one");
  const next = s.next(); // as for await does
  await tick();
  s.return();
  await tick();
  assert.equal(stopped, true);
  assert.deepEqual(await next, { value: undefined, done: true }, "over, and no error");
});

test("left between two parts, or never begun: no part more, and nothing is asked", async (t) => {
  const asked = [];
  const mine = lines(t, async (does, input, { signal, part }) => { asked.push(does); part("one"); await new Promise((r) => signal.addEventListener("abort", r)); asked.push("stopped"); });
  const got = [];
  for await (const p of mine.stream("voice", {})) { got.push(p); break; }
  await tick();
  assert.deepEqual([got, asked], [["one"], ["voice", "stopped"]]);
  await mine.stream("spoken", {}).return();
  await tick();
  assert.deepEqual(asked, ["voice", "stopped"]);
});
