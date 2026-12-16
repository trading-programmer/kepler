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
