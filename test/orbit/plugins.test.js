// The plugins' side of the orbit (assistant/orbitPlugins.js): a page's message reaches the plugin's orbit handler and the
// answer goes back to that page by its request id; a refusal and a throw say why; a broadcast reaches every open page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { broadcast, handlePluginMessage, joinBroadcasts } from "../../assistant/orbitPlugins.js";

const handlers = (id) => (id === "hello-widget" ? new Map([
  ["count", async ({ by }) => ({ count: 41 + by })],
  ["boom", () => { throw new Error("the counter is broken"); }],
]) : null);

test("a page's message goes to its plugin's handler, the answer back by its request id", async () => {
  const sent = [];
  await handlePluginMessage({ type: "plugin", plugin: "hello-widget", msg: "count", data: { by: 1 }, rid: 7 }, (m) => sent.push(m), { handlers });
  assert.deepEqual(sent, [{ type: "plugin:reply", rid: 7, plugin: "hello-widget", msg: "count", ok: true, data: { count: 42 } }]);
});

test("the handler learns where the page is: the PC unless its host says the phone", async () => {
  const seen = [];
  const where = () => new Map([["order", (data, { origin }) => { seen.push(origin); }]]);
  await handlePluginMessage({ plugin: "hello-widget", msg: "order" }, () => {}, { handlers: where });
  await handlePluginMessage({ plugin: "hello-widget", msg: "order" }, () => {}, { handlers: where, origin: "phone" });
  assert.deepEqual(seen, ["pc", "phone"]);
});

test("a plugin that is not active, a message it has no handler for, a handler that throws: each answered with why", async () => {
  const sent = [];
  const send = (m) => sent.push(m);
  await handlePluginMessage({ plugin: "acme-tracker", msg: "count", rid: 1 }, send, { handlers });
  await handlePluginMessage({ plugin: "hello-widget", msg: "nope", rid: 2 }, send, { handlers });
  await handlePluginMessage({ plugin: "hello-widget", msg: "boom", rid: 3 }, send, { handlers });
  assert.deepEqual(sent.map((m) => [m.rid, m.ok, m.error]), [
    [1, false, 'no active plugin "acme-tracker"'],
    [2, false, 'hello-widget has no orbit handler for "nope"'],
    [3, false, "the counter is broken"],
  ]);
});

test("a broadcast reaches every open page, and none that left", () => {
  const a = [], b = [];
  const leaveA = joinBroadcasts((m) => a.push(m));
  const leaveB = joinBroadcasts((m) => b.push(m));
  assert.equal(broadcast("hello-widget", "count", { count: 3 }), 2);
  leaveB();
  broadcast("hello-widget", "count", { count: 4 });
  leaveA();
  assert.deepEqual(a.map((m) => m.data.count), [3, 4]);
  assert.deepEqual(b, [{ type: "plugin:event", plugin: "hello-widget", msg: "count", data: { count: 3 } }]);
  assert.throws(() => broadcast("hello-widget", ""), /needs a message type/);
});
