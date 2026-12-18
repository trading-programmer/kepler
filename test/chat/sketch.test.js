// Sketches the assistant draws (assistant/sketch.js, the drawSketch tool): the SVG checked, the page the browser
// photographs, the browser found, the render's call and its failures, and the sketch shown in the turn under way. The
// browser's part is the test's own stand-in: nothing is launched.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import createChatRouter from "../../api/chat.js";
import { checkSvg, sketchPage, findChromium, renderSketch, showSketch, removeDrawing, MAX_SKETCH_KB } from "../../assistant/sketch.js";
import { listenForPictures } from "../../assistant/chatPictures.js";

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), `kepler-${p}-`));
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 600"><defs><marker id="a"/></defs><rect width="1200" height="600" fill="url(#a)"/><use href="#a"/><text x="20" y="40">Queue → worker, only = once</text></svg>';
// A browser that photographs the page: the PNG's bytes.
const camera = (calls) => async (opts) => { calls.push(opts); return PNG; };

test("a sketch's page size comes from its viewBox, or its width and height", () => {
  assert.deepEqual(checkSvg(SVG), { width: 1280, height: 640 });
  assert.deepEqual(checkSvg(`<?xml version="1.0"?>\n<svg width="800" height="800"></svg>`), { width: 1280, height: 1280 });
  assert.equal(checkSvg('<svg viewBox="0 0 4000 100"></svg>').height, 200, "no thinner than a strip");
  assert.equal(checkSvg('<svg viewBox="0 0 100 9000"></svg>').height, 3200, "no taller than a phone scrolls");
  assert.doesNotThrow(() => checkSvg('<svg viewBox="0 0 10 10"><image href="data:image/png;base64,AAAA"/></svg>'));
  // a gradient's or an arrow's #id in quotes is one too (refused before: the optional quote let the check past the #)
  assert.doesNotThrow(() => checkSvg(`<svg viewBox="0 0 10 10"><rect fill="url('#g')"/><path marker-end='url("#m")'/><rect fill="url( '#g' )"/></svg>`));
});

test("refused with a reason: no SVG, more than one thing, code, links out, no size, too large", () => {
  assert.throws(() => checkSvg(""), /'svg' must be/);
  assert.throws(() => checkSvg("<div></div>"), /one <svg>/);
  assert.throws(() => checkSvg('<svg viewBox="0 0 1 1"></svg><svg></svg>x'), /one <svg>/);
  assert.throws(() => checkSvg('<svg viewBox="0 0 1 1"><script>x()</script></svg>'), /a script/);
  assert.throws(() => checkSvg('<svg viewBox="0 0 1 1"><rect onclick="x()"/></svg>'), /an event handler/);
  assert.throws(() => checkSvg('<svg viewBox="0 0 1 1"><foreignObject/></svg>'), /foreignObject/);
  assert.throws(() => checkSvg('<svg viewBox="0 0 1 1"><image href="https://example.com/x.png"/></svg>'), /link to outside/);
  assert.throws(() => checkSvg('<svg viewBox="0 0 1 1"><a href="javascript:x()"/></svg>'), /javascript: link|link to outside/);
  assert.throws(() => checkSvg('<svg viewBox="0 0 1 1"><style>@import "x.css";</style></svg>'), /@import/);
  assert.throws(() => checkSvg('<svg viewBox="0 0 1 1"><rect fill="url(http://x/y)"/></svg>'), /link to outside/);
  // What the review of 2026-12-14 got past it: an <img> the HTML parser lifts out of the SVG, an unquoted href, the rest
  for (const [inner, why] of [['<img src="https://x/y">', /HTML element/], ['<image href=https://x/y.png/>', /link to outside/],
    ['<rect style="fill:image-set(\'https://x/y\' 1x)"/>', /image-set/], ['<meta http-equiv="refresh" content="0;url=https://x">', /HTML element/],
    ['<a src="https://x/y"/>', /a src/]]) {
    assert.throws(() => checkSvg(`<svg viewBox="0 0 1 1">${inner}</svg>`), why, inner);
  }
  assert.throws(() => checkSvg("<svg></svg>"), /needs a viewBox/);
  assert.throws(() => checkSvg(`<svg viewBox="0 0 1 1">${"x".repeat(MAX_SKETCH_KB * 1024)}</svg>`), /more than/);
});

test("the page is the sketch alone on white, without the XML prolog", () => {
  const page = sketchPage(`<?xml version="1.0"?>\n${SVG}`);
  assert.match(page, /^<!DOCTYPE html>/);
  assert.match(page, /background:#fff/);
  assert.ok(page.includes(`<body>${SVG}</body>`));
});

test("the browser: BROWSER when set (and there), else Edge or Chrome where the system keeps them, else a clear error", () => {
  assert.equal(findChromium({ env: { BROWSER: "/opt/chrome" }, exists: (f) => f === "/opt/chrome" }), "/opt/chrome");
  assert.throws(() => findChromium({ env: { BROWSER: "/nope" }, exists: () => false }), /BROWSER names \/nope/);
  const edge = path.join("C:\\PF86", "Microsoft", "Edge", "Application", "msedge.exe");
  assert.equal(findChromium({ env: { "ProgramFiles(x86)": "C:\\PF86" }, platform: "win32", exists: (f) => f === edge }), edge);
  assert.throws(() => findChromium({ env: {}, platform: "win32", exists: () => false }), /needs Edge or Chrome/);
});

test("photographed as its page, at the sketch's size, in a browser profile of its own", async () => {
  const calls = [];
  const drawn = await renderSketch(SVG, { browser: () => "chromium", capture: camera(calls) });
  assert.deepEqual(fs.readFileSync(drawn.file), PNG);
  assert.equal(path.dirname(drawn.file), drawn.dir);
  assert.deepEqual(calls, [{ exe: "chromium", html: sketchPage(SVG), width: 1280, height: 640, profile: path.join(drawn.dir, "profile") }]);
  assert.doesNotMatch(drawn.dir, /~/, "the temp path's long form: Edge failed on an 8.3 short one");
  fs.rmSync(drawn.dir, { recursive: true, force: true });
});

const drawings = () => fs.readdirSync(fs.realpathSync.native(os.tmpdir())).filter((n) => n.startsWith("kepler-sketch-")).length;

test("a browser that fails is said, and leaves nothing behind; a bad SVG never reaches it", async () => {
  const before = drawings(), calls = [];
  await assert.rejects(renderSketch(SVG, { browser: () => "chromium", capture: async () => { throw new Error("spawn ENOENT"); } }), /could not draw the sketch: spawn ENOENT/);
  await assert.rejects(renderSketch("<p>", { browser: () => "chromium", capture: camera(calls) }), /one <svg>/);
  assert.equal(calls.length, 0);
  assert.equal(drawings(), before);
});

test("shown in the turn under way, its drawing removed; with no turn listening it is not even drawn", async () => {
  const before = drawings();
  let drawnAt = 0;
  const render = async (svg) => { drawnAt++; return renderSketch(svg, { browser: () => "chromium", capture: camera([]) }); };
  await assert.rejects(showSketch({ svg: SVG }, { render }), /no conversation turn/);
  assert.equal(drawnAt, 0);
  const dir = tmp("pics"), seen = [];
  const stop = listenForPictures((p) => seen.push(p));
  const shown = await showSketch({ svg: SVG, caption: "The blob sync" }, { render, dir });
  stop();
  assert.deepEqual(seen, [shown]);
  assert.equal(shown.caption, "The blob sync");
  const [kept] = fs.readdirSync(dir);
  assert.equal(shown.url, `/api/chat/pictures/${kept}`);
  assert.deepEqual(fs.readFileSync(path.join(dir, kept)), PNG);
  assert.equal(drawings(), before);
});

// The orbit's chat bar asks through /ask-deep: a picture the turn shows goes down its stream and into the turn's memory.
const kept = [];
const app = express();
app.use(express.json());
app.use("/api", createChatRouter({
  cfg: {},
  ask: async (question, ctx) => {
    ctx.onPicture({ url: "/api/chat/pictures/x.png", caption: "The flow" });
    return { text: "Here it is.", toolsUsed: ["drawSketch"], toolDetails: [], pictures: [{ url: "/api/chat/pictures/x.png", caption: "The flow" }] };
  },
  remember: (chatId, entry) => kept.push(entry),
}));
const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
after(() => server.close());

test("/ask-deep streams a turn's pictures and keeps them with the turn", async () => {
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/ask-deep`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sentence: "Draw the sync", chatId: "dashboard:owner" }),
  });
  const lines = (await res.text()).trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(lines.find((l) => l.type === "picture"), { type: "picture", url: "/api/chat/pictures/x.png", caption: "The flow" });
  assert.deepEqual(kept[0].pictures, [{ url: "/api/chat/pictures/x.png", caption: "The flow" }]);
});

test("a drawing's folder goes without holding the server: removed while its thread goes on, gone once awaited", async () => {
  // A browser profile is thousands of files: removed in one synchronous go it blocked the event loop 2.7–5.7 s after
  // every pageShot and Draw (2026-12-17), every session, the orbit and voice with it.
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), "kepler-sketch-"));
  for (let i = 0; i < 300; i++) fs.writeFileSync(path.join(dir, `f${i}.txt`), "x");
  const gone = removeDrawing(dir);
  assert.ok(fs.existsSync(dir), "not removed on the spot");
  await gone;
  assert.ok(!fs.existsSync(dir));
});
