// The orbit's page outside VS Code (assistant/orbitPages.js): every placeholder filled for a browser and for the phone
// app, the app's touch views, the active plugins' UI inlined with the page's nonce (a plugin's text never a placeholder
// and never the end of its tag), and the page's choice of sky photo by the stage's aspect.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { orbitPage, sessionPage } from "../../assistant/orbitPages.js";

const NONE = { scripts: [], styles: [] };
const sky = (html) => /<canvas[^>]*id="oSky"[^>]*>/.exec(html)[0];

test("a browser's page has every placeholder filled and all three sky photos under /media", () => {
  const html = orbitPage({ transport: "browser", mediaUrl: "/media/", ui: NONE });
  assert.deepEqual(html.match(/\{\{\w+\}\}/g), null);
  assert.match(sky(html), /data-desk="\/media\/sky\/desk\.jpg"/);
  assert.match(sky(html), /data-wide="\/media\/sky\/wide\.jpg"/);
  assert.match(sky(html), /data-phone="\/media\/sky\/phone\.jpg"/);
  assert.match(html, /data-transport="browser"/);
  assert.doesNotMatch(html, /href="[^"]*touch\.css"/);
});

test("the app's page is the browser's with its client in app mode and the touch views", () => {
  const html = orbitPage({ transport: "app", mediaUrl: "/media/", ui: NONE });
  assert.deepEqual(html.match(/\{\{\w+\}\}/g), null);
  assert.match(html, /data-transport="app"/);
  assert.match(html, /<link rel="stylesheet" href="\/media\/touch\.css">/);
  assert.match(html, /name="viewport"/);
  assert.throws(() => orbitPage({ transport: "phone", mediaUrl: "/media/", ui: NONE }), /no transport "phone"/);
});

test("the active plugins' scripts and styles are inlined with the page's nonce, after the orbit's own", () => {
  const ui = {
    styles: [{ plugin: "hello-widget", css: ".hw { color: red } </style><b>" }],
    scripts: [{ plugin: "hello-widget", js: "KeplerOrbit.registerWidget({ plugin: 'hello-widget', id: 'n', title: '{{nonce}}', render: () => '</script>' });" }],
  };
  const html = orbitPage({ transport: "browser", mediaUrl: "/media/", ui });
  const nonce = /script-src 'nonce-([^']+)'/.exec(html)[1];
  assert.match(html, new RegExp(`<script nonce="${nonce}" data-plugin="hello-widget">KeplerOrbit\\.registerWidget`));
  assert.ok(html.includes("title: '{{nonce}}'"), "a plugin's text is never filled as a placeholder");
  assert.ok(html.includes("'<\\/script>'") && html.includes("<\\/style><b>"), "a plugin's text cannot end its tag");
  assert.ok(html.indexOf('data-plugin="hello-widget">KeplerOrbit') > html.indexOf("session.js"), "after the orbit's scripts");
  assert.match(html, /<style data-plugin="hello-widget">\.hw/);
});

test("a session tab's page has no plugin UI and every placeholder filled", () => {
  const html = sessionPage({ transport: "browser", mediaUrl: "/media/" });
  assert.deepEqual(html.match(/\{\{\w+\}\}/g), null);
  assert.doesNotMatch(html, /data-plugin=/);
});

test("the page picks the sky photo by the stage's aspect, among those it has", () => {
  const src = fs.readFileSync("vscode-extension/media/orbit.js", "utf8");
  const skyPick = new Function(`return ${/const skyPick = (.+);$/m.exec(src)[1]}`)();
  const all = { desk: "d", wide: "w", phone: "p" };
  assert.equal(skyPick(2560 / 1390, all), "desk");
  assert.equal(skyPick(1920 / 1000, all), "desk");
  assert.equal(skyPick(3440 / 1390, all), "wide"); // 21:9 from 2.4
  assert.equal(skyPick(5120 / 1390, all), "wide");
  assert.equal(skyPick(390 / 700, all), "phone");
  assert.equal(skyPick(1, all), "desk");
  // a page with only the phone's photo: that one whatever the shape (the phone turned sideways)
  const phone = { desk: "", wide: "", phone: "p" };
  assert.equal(skyPick(2.2, phone), "phone");
  assert.equal(skyPick(390 / 700, phone), "phone");
});

test("a picture is named by its page's address, one of a file by the file's name, whatever stands in it", async () => {
  const { runInNewContext } = await import("node:vm");
  const src = fs.readFileSync(new URL("../../vscode-extension/media/session.js", import.meta.url), "utf8");
  const pageOf = runInNewContext(`${src.slice(src.indexOf("const pageOf ="), src.indexOf("const shotName ="))}; pageOf`);
  assert.equal(pageOf("http://127.0.0.1:8099/orbit?a=1"), "http://127.0.0.1:8099/orbit?a=1");
  assert.equal(pageOf("file:///C:/tmp/my%20page.html?x#y"), "my page.html");
  assert.equal(pageOf("file:///C:/tmp/50% done.html"), "50% done.html");
  assert.equal(pageOf(undefined), undefined);
});
