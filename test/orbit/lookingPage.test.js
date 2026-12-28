// A page opened to be photographed (?look=1, plugins/own-time) sends nothing that leaves a mark on the owner's orbit: no
// window layout, no chat or story as read — the same messages from the owner's own page go through.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const CLIENT = fs.readFileSync(new URL("../../vscode-extension/media/host-client.js", import.meta.url), "utf8");

async function sent(search, messages) {
  const out = [], heard = {};
  const window = { addEventListener() {}, postMessage() {} };
  const document = { currentScript: { dataset: { page: "orbit", transport: "browser" } }, hidden: false, addEventListener() {}, querySelector: () => null };
  vm.runInNewContext(CLIENT, { window, document, URLSearchParams, URL, Uint8Array, Array, JSON, setTimeout, setInterval: () => 0, crypto, console,
    location: { search, origin: "http://127.0.0.1", href: "http://127.0.0.1/orbit" + search, reload() {} }, localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    EventSource: class { addEventListener(name, fn) { heard[name] = fn; } }, fetch: async (url, { body }) => { out.push(...JSON.parse(body).messages); return { status: 200 }; } });
  const vscode = window.acquireVsCodeApi();
  heard.hello({ data: JSON.stringify({ fresh: true }) });
  for (const m of messages) vscode.postMessage(m);
  await new Promise((r) => setTimeout(r, 20));
  return out.filter((m) => !m.type.startsWith("host:"));
}

const MESSAGES = [{ type: "orbit:ready" }, { type: "orbit:deskSave", desk: {} }, { type: "orbit:widgetsSave", mode: "desktop", widgets: {} }, { type: "orbit:teamsOpen", chatId: "c", ts: 5 }, { type: "orbit:teamsSeen", chatId: "c", ts: 5 },
  { type: "plugin", plugin: "wire", msg: "station", rid: 1 }, { type: "plugin", plugin: "wire", msg: "seen", data: { all: true } }];

test("a page that only looks reads everything and marks nothing", async () => {
  assert.deepEqual(await sent("?look=1", MESSAGES), [{ type: "orbit:ready" }, { type: "orbit:teamsOpen", chatId: "c" }, { type: "plugin", plugin: "wire", msg: "station", rid: 1 }]);
});

test("the owner's own page sends them all", async () => {
  assert.deepEqual(await sent("", MESSAGES), MESSAGES);
});
