import { test } from "node:test";
import assert from "node:assert/strict";
import { createAccessGuard, createOriginGuard, requestOrigin } from "../../core/access.js";

function run(guard, req) {
  const out = { status: 200, headers: {}, body: null, redirect: null, next: false };
  const res = {
    status(s) { out.status = s; return this; },
    json(b) { out.body = b; return this; },
    setHeader(k, v) { out.headers[k] = v; },
    redirect(s, u) { out.status = s; out.redirect = u; },
  };
  const full = { method: "GET", headers: {}, query: {}, originalUrl: "/", ...req, socket: { remoteAddress: req.ip ?? "127.0.0.1" } };
  guard(full, res, () => { out.next = true; });
  return out;
}

const TOKEN = "t0ken-for-tests";
const guard = createAccessGuard({ port: 8099, token: () => TOKEN });

test("loopback needs no token but must name our own host", () => {
  assert.equal(run(guard, { headers: { host: "127.0.0.1:8099" } }).next, true);
  assert.equal(run(guard, { headers: { host: "evil.example:8099" } }).status, 403);
});

test("a remote caller needs the token as bearer or cookie", () => {
  const remote = { ip: "192.168.1.20", headers: { host: "192.168.1.5:8099" } };
  assert.equal(run(guard, remote).status, 401);
  assert.equal(run(guard, { ...remote, headers: { ...remote.headers, authorization: `Bearer ${TOKEN}` } }).next, true);
  assert.equal(run(guard, { ...remote, headers: { ...remote.headers, cookie: `x=1; kepler_token=${TOKEN}` } }).next, true);
  assert.equal(run(guard, { ...remote, headers: { ...remote.headers, authorization: "Bearer nope" } }).status, 401);
});

test("?token= becomes a cookie and leaves the address", () => {
  const out = run(guard, {
    ip: "100.64.0.7", headers: { host: "kepler.tailnet:8099" },
    query: { token: TOKEN, transport: "app" }, originalUrl: `/orbit?token=${TOKEN}&transport=app`,
  });
  assert.equal(out.status, 302);
  assert.equal(out.redirect, "/orbit?transport=app");
  assert.match(out.headers["Set-Cookie"], /^kepler_token=.*HttpOnly; SameSite=Strict/);
});

test("where a request comes from: this computer, or the phone — another device, or one its host names", () => {
  const from = (remoteAddress, body) => requestOrigin({ socket: { remoteAddress }, body });
  assert.deepEqual(["127.0.0.1", "::1", "::ffff:127.0.0.1"].map((ip) => from(ip)), ["pc", "pc", "pc"]);
  assert.deepEqual([from("100.64.0.7"), from("::ffff:192.168.1.20", { text: "hi" })], ["phone", "phone"]);
  assert.deepEqual([from("127.0.0.1", { origin: "phone" }), from("127.0.0.1", { origin: "pc" }), from("100.64.0.7", { origin: "pc" })], ["phone", "pc", "phone"]);
});

test("no token configured: remote access is off", () => {
  const off = createAccessGuard({ port: 8099, token: () => undefined });
  assert.equal(run(off, { ip: "192.168.1.20", headers: { host: "192.168.1.5:8099", authorization: "Bearer x" } }).status, 403);
});

test("origins: our own and the address a remote device reached us by; nothing cross-site", () => {
  const og = createOriginGuard({ port: 8099 });
  assert.equal(run(og, { headers: { origin: "http://localhost:8099" } }).next, true);
  assert.equal(run(og, { ip: "192.168.1.20", headers: { origin: "http://192.168.1.5:8099", host: "192.168.1.5:8099" } }).next, true);
  assert.equal(run(og, { headers: { origin: "https://evil.example", host: "127.0.0.1:8099" } }).status, 403);
  assert.equal(run(og, { method: "POST", headers: { "sec-fetch-site": "cross-site" } }).status, 403);
  assert.equal(run(og, { headers: { "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" } }).next, true);
});
