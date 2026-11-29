#!/usr/bin/env node
// Renders Kepler's icon (assets/icon/kepler.svg, and kepler-small.svg for 16–24 px) into what uses it: the Windows icon
// assets/icon/kepler.ico (the tray, the shortcut; each frame a PNG — scripts/tray.ps1 reads its 32 px one as such),
// and the PNG the orbit, the setup and an app window show (vscode-extension/media/app-icon.png, setup/icon.png). Through
// a headless Chromium (Edge or Chrome; BROWSER names another) and the DevTools protocol, on a transparent background.
// The outputs are committed; run this again when the SVGs change.
//
//   node scripts/build-icons.mjs

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SVG = { big: path.join(root, "assets", "icon", "kepler.svg"), small: path.join(root, "assets", "icon", "kepler-small.svg") };
const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const SMALL_UP_TO = 24;

const browsers = [process.env.BROWSER, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean);
const exe = browsers.find((b) => fs.existsSync(b));
if (!exe) throw new Error("no Chromium found: set BROWSER to Edge's or Chrome's executable");

const profile = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-icons-"));
const port = 9400 + Math.floor(Math.random() * 400);
const proc = spawn(exe, ["--headless=new", "--disable-gpu", "--mute-audio", `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  let targets = null;
  for (let i = 0; i < 160 && !targets; i++) { await sleep(250); try { targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); } catch { /* not up yet */ } }
  if (!targets) throw new Error("the browser did not start");
  const ws = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (!m.id || !pending.has(m.id)) return;
    const { resolve, reject, method } = pending.get(m.id);
    pending.delete(m.id);
    if (m.error) reject(new Error(`${method}: ${m.error.message}`)); else resolve(m.result);
  };
  const call = (method, params = {}) => new Promise((resolve, reject) => { const n = ++id; pending.set(n, { resolve, reject, method }); ws.send(JSON.stringify({ id: n, method, params })); });
  await call("Page.enable");
  await call("Emulation.setDefaultBackgroundColorOverride", { color: { r: 0, g: 0, b: 0, a: 0 } });

  async function render(size) {
    const svg = fs.readFileSync(size <= SMALL_UP_TO ? SVG.small : SVG.big).toString("base64");
    await call("Emulation.setDeviceMetricsOverride", { width: size, height: size, deviceScaleFactor: 1, mobile: false });
    const html = `<html><body style="margin:0;background:transparent"><img src="data:image/svg+xml;base64,${svg}" width="${size}" height="${size}" style="display:block"></body></html>`;
    await call("Page.navigate", { url: `data:text/html;base64,${Buffer.from(html).toString("base64")}` });
    await sleep(300);
    const r = await call("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width: size, height: size, scale: 1 } });
    return Buffer.from(r.data, "base64");
  }

  const frames = [];
  for (const s of ICO_SIZES) frames.push({ size: s, png: await render(s) });
  // ICO: its header, one entry per frame (0 for 256), then the PNGs.
  const head = Buffer.alloc(6 + 16 * frames.length);
  head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(frames.length, 4);
  let offset = head.length;
  frames.forEach((f, i) => {
    const e = 6 + 16 * i;
    head.writeUInt8(f.size >= 256 ? 0 : f.size, e); head.writeUInt8(f.size >= 256 ? 0 : f.size, e + 1);
    head.writeUInt8(0, e + 2); head.writeUInt8(0, e + 3); head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6);
    head.writeUInt32LE(f.png.length, e + 8); head.writeUInt32LE(offset, e + 12);
    offset += f.png.length;
  });
  fs.writeFileSync(path.join(root, "assets", "icon", "kepler.ico"), Buffer.concat([head, ...frames.map((f) => f.png)]));
  const big = await render(512);
  fs.writeFileSync(path.join(root, "vscode-extension", "media", "app-icon.png"), big);
  fs.writeFileSync(path.join(root, "setup", "icon.png"), frames.find((f) => f.size === 64).png);
  console.log(`icons: kepler.ico (${ICO_SIZES.join(", ")} px), app-icon.png (512 px), setup/icon.png (64 px)`);
  ws.close();
} finally {
  proc.kill();
}
