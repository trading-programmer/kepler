// The orbit's page outside VS Code (assistant/orbitPages.js): every placeholder filled for a browser and for the phone
// app, the app's touch views, the active plugins' UI inlined with the page's nonce (a plugin's text never a placeholder
// and never the end of its tag).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { orbitPage, sessionPage } from "../../assistant/orbitPages.js";

const NONE = { scripts: [], styles: [] };

test("a browser's page has every placeholder filled, and every file it names is there", () => {
  const html = orbitPage({ transport: "browser", mediaUrl: "/media/", ui: NONE });
  assert.deepEqual(html.match(/\{\{\w+\}\}/g), null);
  for (const [, f] of html.matchAll(/(?:src|href)="\/media\/([^"]+)"/g)) assert.ok(fs.existsSync(`vscode-extension/media/${f}`), f);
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

test("a picture is named by its page's address, one of a file by the file's name, whatever stands in it", async () => {
  const { runInNewContext } = await import("node:vm");
  const src = fs.readFileSync(new URL("../../vscode-extension/media/session.js", import.meta.url), "utf8");
  const pageOf = runInNewContext(`${src.slice(src.indexOf("const pageOf ="), src.indexOf("const shotName ="))}; pageOf`);
  assert.equal(pageOf("http://127.0.0.1:8099/orbit?a=1"), "http://127.0.0.1:8099/orbit?a=1");
  assert.equal(pageOf("file:///C:/tmp/my%20page.html?x#y"), "my page.html");
  assert.equal(pageOf("file:///C:/tmp/50% done.html"), "50% done.html");
  assert.equal(pageOf(undefined), undefined);
});
