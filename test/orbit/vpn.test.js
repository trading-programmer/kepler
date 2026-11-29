// The FortiClient VPN (assistant/vpn.js): the session read from FortiClient's file and the tunnel's address, and a login
// again only when the gateway ended it at its timeout — twice, then one push; by hand once. The login itself is a fake.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readSession, createVpn, downMessage } from "../../assistant/vpn.js";

const XML = "<?xml version='1.0'?><sslvpn-tunnel ver='2'><ipv4><assigned-addr ipv4='10.200.1.2' /></ipv4><idle-timeout val='7200' /><auth-timeout val='56000' /></sslvpn-tunnel>";

test("the session: its start is the file's time, its end that plus the auth-timeout; up while an interface has its address", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vpn-"));
  const file = path.join(dir, "fortisslvpn_xml.txt");
  fs.writeFileSync(file, XML);
  const at = new Date("2026-11-19T08:21:49Z");
  fs.utimesSync(file, at, at);
  const up = readSession({ xmlFile: file, interfaces: () => ({ "Ethernet 2": [{ address: "10.200.1.2" }], WLAN: [{ address: "192.168.1.5" }] }) });
  assert.deepEqual(up, { connected: true, since: at.getTime(), endsAt: at.getTime() + 56_000_000 });
  assert.equal(readSession({ xmlFile: file, interfaces: () => ({ WLAN: [{ address: "192.168.1.5" }] }) }).connected, false);
  assert.deepEqual(readSession({ xmlFile: path.join(dir, "none.txt") }), { connected: false, since: null, endsAt: null });
});

// A VPN on fakes: sessions the test sets, logins that answer from a list, pushes kept.
function fake({ answers = [], auto = true } = {}) {
  const t0 = Date.parse("2026-11-19T08:00:00Z");
  const w = { now: t0, session: { connected: true, since: t0, endsAt: t0 + 56_000_000 }, logins: [], pushes: [] };
  w.vpn = createVpn({
    session: () => w.session,
    login: async (onStep) => { onStep({ step: "clicked" }); const r = answers.shift() ?? { done: "up", detail: "signed in" }; w.logins.push(r.done); if (r.done === "up") w.session = { connected: true, since: w.now, endsAt: w.now + 56_000_000 }; return r; },
    push: async (m) => { w.pushes.push(m); },
    autoReconnect: () => auto, available: () => true, now: () => w.now, log: { log() {}, warn() {} },
  });
  return w;
}
const settle = () => new Promise((r) => setImmediate(r));

test("the gateway's timeout: logged in again; a push not confirmed is tried once more, then one push and no more", async () => {
  const w = fake({ answers: [{ done: "timeout", detail: "no tunnel within 300 s" }, { done: "timeout", detail: "no tunnel within 300 s" }] });
  w.vpn.tick();
  w.now = w.session.endsAt + 20_000;
  w.session = { ...w.session, connected: false };
  w.vpn.tick();
  await settle(); await settle();
  assert.deepEqual(w.logins, ["timeout", "timeout"]);
  assert.equal(w.pushes.length, 1);
  assert.match(w.pushes[0], /the sign-in was not confirmed/);
  assert.equal(w.vpn.state().lastError.done, "timeout");
  w.vpn.tick(); // the same ended session: not again
  await settle();
  assert.equal(w.logins.length, 2);
});

test("the second try that connects ends it quietly", async () => {
  const w = fake({ answers: [{ done: "timeout", detail: "x" }, { done: "up", detail: "signed in" }] });
  w.vpn.tick();
  w.now = w.session.endsAt;
  w.session = { ...w.session, connected: false };
  w.vpn.tick();
  await settle(); await settle();
  assert.deepEqual([w.logins, w.pushes, w.vpn.state().lastError], [["timeout", "up"], [], null]);
});

test("the owner's own Disconnect long before the end, or the setting off: no login", async () => {
  const early = fake();
  early.vpn.tick();
  early.now += 3_600_000; // an hour in
  early.session = { ...early.session, connected: false };
  early.vpn.tick();
  const off = fake({ auto: false });
  off.vpn.tick();
  off.now = off.session.endsAt;
  off.session = { ...off.session, connected: false };
  off.vpn.tick();
  await settle();
  assert.deepEqual([early.logins, off.logins], [[], []]);
});

test("a wrong or missing password is not tried twice", async () => {
  for (const done of ["rejected", "no-password"]) {
    const w = fake({ answers: [{ done, detail: done }] });
    w.vpn.tick();
    w.now = w.session.endsAt;
    w.session = { ...w.session, connected: false };
    w.vpn.tick();
    await settle(); await settle();
    assert.deepEqual([w.logins, w.pushes.length], [[done], 1], done);
  }
});

test("by hand: one login, no push, and a second meanwhile is refused", async () => {
  const w = fake({ answers: [{ done: "timeout", detail: "no tunnel within 300 s" }] });
  w.session = { connected: false, since: w.now - 60_000_000, endsAt: w.now - 4_000_000 };
  const running = w.vpn.connect();
  assert.equal(w.vpn.state().busy.step, "clicked");
  await assert.rejects(w.vpn.connect(), { status: 409 });
  const s = await running;
  assert.deepEqual([w.logins, w.pushes, s.busy, s.lastError.detail], [["timeout"], [], null, "no tunnel within 300 s"]);
});

test("the phone's message names why, in the owner's language", () => {
  assert.match(downMessage({ done: "no-password" }, "my-vpn"), /no password stored under my-vpn/);
  assert.match(downMessage({ done: "error", detail: "FortiClient shows no SAML Login button" }, "my-vpn"), /\(FortiClient shows no SAML Login button\)/);
});
