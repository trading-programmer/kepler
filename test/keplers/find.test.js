import test from "node:test";
import assert from "node:assert/strict";
import dgram from "node:dgram";
import { answerSearches, broadcasts, cleanName, search } from "../../assistant/keplers/find.js";

const freePort = () => new Promise((r) => { const s = dgram.createSocket("udp4"); s.bind(0, () => { const { port } = s.address(); s.close(() => r(port)); }); });

test("a search finds the other Kepler, not itself and nothing that is none", async (t) => {
  const port = await freePort(), other = answerSearches({ me: () => ({ id: "other-id", name: "Work<b>\n", port: 8081 }), port });
  t.after(() => other.close());
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(await search({ id: "my-id", port, ms: 200, to: ["127.0.0.1"] }), [{ id: "other-id", name: "Work b", address: "127.0.0.1:8081" }]);
  assert.deepEqual(await search({ id: "other-id", port, ms: 200, to: ["127.0.0.1"] }), []);
});

test("nonsense in either direction is passed over", async (t) => {
  const port = await freePort(), other = answerSearches({ me: () => ({ id: "other-id", name: "Work", port: 8081 }), port }), odd = { toString: 0, valueOf: 0 };
  t.after(() => other.close());
  const liar = dgram.createSocket({ type: "udp4" }), at = await freePort();
  t.after(() => liar.close());
  await new Promise((r) => liar.bind(at, "127.0.0.1", r));
  liar.on("message", (_m, from) => { for (const m of [{ id: "x", port: 99999 }, { id: "x", port: 0 }, { id: odd, port: 1 }, { id: "odd-name", name: odd, port: 8081 }]) liar.send(JSON.stringify({ kepler: 1, ...m }), from.port, from.address); });
  assert.deepEqual(await search({ id: "my-id", port: at, ms: 200, to: ["127.0.0.1"] }), [{ id: "odd-name", name: "127.0.0.1", address: "127.0.0.1:8081" }]);
  for (const m of ["null", "{", JSON.stringify({ kepler: 1, ask: odd }), JSON.stringify({ kepler: 1, ask: 7 })]) liar.send(m, port, "127.0.0.1");
  await new Promise((r) => setTimeout(r, 50));
  assert.equal((await search({ id: "my-id", port, ms: 200, to: ["127.0.0.1"] })).length, 1, "it still answers");
});

test("each network's broadcast address", () => {
  const nets = { wifi: [{ family: "IPv4", address: "192.168.1.20", netmask: "255.255.255.0", internal: false }, { family: "IPv6", address: "fe80::1", netmask: "ffff::", internal: false }], lo: [{ family: "IPv4", address: "127.0.0.1", netmask: "255.0.0.0", internal: true }], vpn: [{ family: "IPv4", address: "10.4.7.9", netmask: "255.255.240.0", internal: false }] };
  assert.deepEqual(broadcasts(nets), ["192.168.1.255", "10.4.15.255", "255.255.255.255"]);
  assert.equal(cleanName(`  A\tvery ${"long ".repeat(20)}`).length <= 40, true);
});
