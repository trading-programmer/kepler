// A page's picture for a hosted session (assistant/pageShot.js, kepler-view's pageShot): only pages on this computer,
// the window's size kept in bounds, a browser profile of its own removed after, and the tool's answer — the picture and a
// line, or the reason. The browser's part is the test's own stand-in: nothing is launched.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import { checkPageUrl, shootPage, pageShotAnswer, SHOT_WIDTH, SHOT_HEIGHT } from "../../assistant/pageShot.js";

const PNG = Buffer.from("89504e470d0a1a0a", "hex");
const shots = () => fs.readdirSync(fs.realpathSync.native(os.tmpdir())).filter((n) => n.startsWith("kepler-shot-")).length;

test("pages on this computer only: localhost, 127.0.0.1, [::1], *.localhost, file://", () => {
  for (const ok of ["http://localhost:3000/", "https://127.0.0.1:8443/admin", "http://[::1]:5173/", "http://portal.localhost:8080/", "file:///C:/site/index.html"]) {
    assert.equal(checkPageUrl(ok), new URL(ok).href, ok);
  }
  assert.throws(() => checkPageUrl("https://example.com/"), /only at pages on this computer.*example\.com/);
  assert.throws(() => checkPageUrl("http://192.168.1.20:3000/"), /only at pages on this computer/);
  assert.throws(() => checkPageUrl("ftp://localhost/x"), /only at pages on this computer/);
  assert.throws(() => checkPageUrl("localhost:3000"), /only at pages on this computer|must be a full URL/);
  assert.throws(() => checkPageUrl(""), /must be a full URL/);
  // the review of 2026-12-17: a file:// with a host is a share — Windows hands the owner's NTLM hash to it, and
  // 127.0.0.1's C$ is the admin share —; and no picture of a file that holds secrets
  for (const share of ["file://203.0.113.5/share/x.html", "file://127.0.0.1/C$/Windows/win.ini", "file://intranet/docs/a.html"]) {
    assert.throws(() => checkPageUrl(share), /this disk only/, share);
  }
  for (const secret of ["file:///C:/Users/me/.claude/.credentials.json", "file:///C:/Users/me/.ssh/id_rsa", "file:///home/me/.env"]) {
    assert.throws(() => checkPageUrl(secret), /holds secrets/, secret);
  }
});

test("a page that redirected off this computer is no picture of it: the address it ended at is judged as the asked one", async () => {
  const capture = (at) => async () => ({ data: PNG, mime: "image/png", width: 10, height: 10, title: "x", at });
  await assert.rejects(shootPage({ url: "http://localhost:3000/login" }, { browser: () => "edge", capture: capture("https://login.example.com/") }), /redirected to https:\/\/login\.example\.com/);
  const shot = await shootPage({ url: "http://localhost:3000/" }, { browser: () => "edge", capture: capture("http://localhost:3000/home") });
  assert.equal(shot.url, "http://localhost:3000/");
  assert.equal(shot.at, undefined, "the answer keeps its own fields");
});

test("the window's size kept in bounds, the options passed on, the profile removed after", async () => {
  const before = shots(), calls = [];
  const capture = async (o) => { calls.push(o); assert.ok(fs.existsSync(o.profile)); return { data: PNG, mime: "image/png", width: o.width, height: o.height, title: "Portal" }; };
  const shot = await shootPage({ url: "http://localhost:3000/scope", selector: "#chips", waitMs: "500" }, { browser: () => "edge", capture });
  assert.deepEqual(shot, { url: "http://localhost:3000/scope", data: PNG, mime: "image/png", width: SHOT_WIDTH, height: SHOT_HEIGHT, title: "Portal" });
  const { profile, ...rest } = calls[0];
  assert.deepEqual(rest, { exe: "edge", url: "http://localhost:3000/scope", width: SHOT_WIDTH, height: SHOT_HEIGHT, fullPage: false, selector: "#chips", waitMs: 500 });
  await shootPage({ url: "http://localhost:3000/", width: 99999, height: 10, fullPage: true }, { browser: () => "edge", capture });
  assert.deepEqual([calls[1].width, calls[1].height, calls[1].fullPage], [2560, 240, true]);
  assert.equal(shots(), before);
});

test("Kepler's own orbit is looked at without a trace: no start sequence in the picture, nor its sound in the room", async () => {
  const asked = [], capture = async ({ url }) => { asked.push(url); return { data: Buffer.from("x"), mime: "image/png", width: 1, height: 1, title: "" }; };
  const shoot = (url) => shootPage({ url }, { browser: () => "browser", capture });
  assert.equal((await shoot("http://127.0.0.1:8081/orbit")).url, "http://127.0.0.1:8081/orbit", "named as it was asked for: before and after stand side by side");
  for (const url of ["http://localhost:8099/orbit?transport=app#teams", "http://127.0.0.1:8081/orbit?look=1", "http://127.0.0.1:8081/session?key=k1", "http://localhost:3000/orbits"]) await shoot(url);
  assert.deepEqual(asked, ["http://127.0.0.1:8081/orbit?look=1", "http://localhost:8099/orbit?transport=app&look=1#teams", "http://127.0.0.1:8081/orbit?look=1", "http://127.0.0.1:8081/session?key=k1", "http://localhost:3000/orbits"]);
});

test("a page outside is refused before any browser starts; a browser that fails is said with the page's address", async () => {
  let started = 0;
  const browser = () => { started++; return "edge"; };
  await assert.rejects(shootPage({ url: "https://example.com/" }, { browser, capture: async () => ({}) }), /only at pages on this computer/);
  assert.equal(started, 0);
  const before = shots();
  await assert.rejects(shootPage({ url: "http://localhost:1234/" }, { browser, capture: async () => { throw new Error("did not open (net::ERR_CONNECTION_REFUSED) — is the app running?"); } }),
    /no picture of http:\/\/localhost:1234\/: did not open .*is the app running\?/);
  assert.equal(shots(), before);
});

test("the tool answers with the picture and a line naming it, or as an error with the reason", async () => {
  const shoot = async () => ({ url: "http://localhost:3000/", data: PNG, mime: "image/png", width: 1280, height: 800, title: "Portal" });
  assert.deepEqual(await pageShotAnswer({ url: "http://localhost:3000/" }, { shoot }), { content: [
    { type: "image", data: PNG.toString("base64"), mimeType: "image/png" },
    { type: "text", text: 'http://localhost:3000/ — "Portal", 1280×800' },
  ] });
  assert.deepEqual(await pageShotAnswer({ url: "https://example.com/" }), { isError: true, content: [{ type: "text", text: "pageShot looks only at pages on this computer (localhost, 127.0.0.1, file://), not example.com" }] });
});
