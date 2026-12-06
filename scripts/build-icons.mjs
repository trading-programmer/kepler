#!/usr/bin/env node
// Derives every picture of Kepler's mascot from its one source, assets/icon/kepler-mascot.png (1024 px, on its own dark
// navy background): the Windows icon assets/icon/kepler.ico (the tray, the shortcut; each frame a PNG — scripts/tray.ps1
// reads its 32 px one as such) and the PNGs the orbit, the setup and an app window show (vscode-extension/media/app-icon.png,
// setup/icon.png), all as a rounded tile; the animated figure's sprite (vscode-extension/media/mascot.webp: its eyes
// painted out, media/avatar.js draws them, and its background cut out, so it sits on any page); the Android launcher's
// foreground and themed-icon layers (their edges faded into the launcher's navy background). Drawn on a canvas in a
// headless Chromium (Edge or Chrome; BROWSER names another) through the DevTools protocol. The outputs are committed; run this again when the source changes.
//
//   node scripts/build-icons.mjs

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MASCOT, paintOutEyes, fadeEdges, cutOut } from "../core/mascot.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = path.join(root, "assets", "icon", "kepler-mascot.png");
const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const SMALL_UP_TO = 24;
const ANDROID_RES = path.join(root, "mobile", "android", "app", "src", "main", "res", "drawable-xxxhdpi");

const browsers = [process.env.BROWSER, "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean);
const exe = browsers.find((b) => fs.existsSync(b));
if (!exe) throw new Error("no Chromium found: set BROWSER to Edge's or Chrome's executable");

// What runs in the page: the source loaded once, then each picture drawn on a canvas and handed back as a data URL.
// The sprite's pixel work is core/mascot.js's own (its functions' source put into the page): a plugin's looks are made
// the same way on the server.
const PAGE = `
const MASCOT = ${JSON.stringify(MASCOT)};
const FIGURE = MASCOT.figure;
${paintOutEyes.toString()}
${fadeEdges.toString()}
${cutOut.toString()}
const src = new Image();
const ready = new Promise((r, j) => { src.onload = r; src.onerror = () => j(new Error("the source did not load")); });
src.src = "data:image/png;base64,${fs.readFileSync(SOURCE).toString("base64")}";
const canvas = (w, h = w) => { const c = document.createElement("canvas"); c.width = w; c.height = h; return c; };
const smooth = (e0, e1, x) => { const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };

// The rounded app-icon tile: a square of the source around the figure (side: of 1024), its corners cut.
function tile(size, side) {
  const c = canvas(size), g = c.getContext("2d"), r = size * 0.2;
  g.beginPath(); g.roundRect(0, 0, size, size, r); g.clip();
  g.imageSmoothingQuality = "high";
  g.drawImage(src, FIGURE.x - side / 2, FIGURE.y - side / 2, side, side, 0, 0, size, size);
  return c;
}

// The source at 1024 with its background faded out towards the edges (an ellipse about the figure): the launcher's
// layers, on a navy of their own.
function faded() {
  const c = canvas(1024), g = c.getContext("2d");
  g.drawImage(src, 0, 0);
  const d = g.getImageData(0, 0, 1024, 1024);
  fadeEdges(d.data, 1024, MASCOT);
  g.putImageData(d, 0, 0);
  return c;
}

// The figure's sprite: the source at 1024 with its background cut out and its eyes painted over with the visor's dark
// blue (the figure draws its own).
function sprite() {
  const c = canvas(1024), g = c.getContext("2d");
  g.drawImage(src, 0, 0);
  const d = g.getImageData(0, 0, 1024, 1024);
  cutOut(d.data, 1024, MASCOT);
  paintOutEyes(d.data, 1024, MASCOT);
  g.putImageData(d, 0, 0);
  return c;
}

// An Android launcher layer (108 dp, 432 px): the body well inside the 66 dp safe zone, the figure with its ring some
// 74 dp wide (the ring's tips reach towards the edge of the 72 dp a launcher shows).
function layer(from) {
  const c = canvas(432), g = c.getContext("2d"), k = (74 / 108 * 432) / 735;
  g.imageSmoothingQuality = "high";
  g.drawImage(from, 216 - FIGURE.x * k, 216 - FIGURE.y * k, 1024 * k, 1024 * k);
  return c;
}

// The themed icon's layer: white, as opaque as the figure is bright (the visor stays a hole, the eyes and ring light).
function monochrome(from) {
  const c = layer(from), g = c.getContext("2d"), d = g.getImageData(0, 0, 432, 432), p = d.data;
  for (let i = 0; i < p.length; i += 4) {
    const l = (0.3 * p[i] + 0.59 * p[i + 1] + 0.11 * p[i + 2]) / 255;
    p[i + 3] = Math.round(p[i + 3] * smooth(0.25, 0.55, l));
    p[i] = p[i + 1] = p[i + 2] = 255;
  }
  g.putImageData(d, 0, 0);
  return c;
}

async function scaled(from, size, type, quality) {
  const c = canvas(size), g = c.getContext("2d");
  g.imageSmoothingQuality = "high";
  g.drawImage(from, 0, 0, size, size);
  return c.toDataURL(type, quality);
}
`;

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
  // An expression in the page, awaited; a data URL comes back as its bytes.
  async function run(expression) {
    const r = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`in the page: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result.value == null ? null : Buffer.from(r.result.value.split(",")[1], "base64");
  }
  await run(`${PAGE}
ready.then(() => null)`);

  const frames = [];
  for (const s of ICO_SIZES) frames.push({ size: s, png: await run(`scaled(tile(512, ${s <= SMALL_UP_TO ? 760 : 820}), ${s}, "image/png")`) });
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
  fs.writeFileSync(path.join(root, "vscode-extension", "media", "app-icon.png"), await run(`scaled(tile(1024, 820), 512, "image/png")`));
  fs.writeFileSync(path.join(root, "setup", "icon.png"), frames.find((f) => f.size === 64).png);
  fs.writeFileSync(path.join(root, "vscode-extension", "media", "mascot.webp"), await run(`sprite().toDataURL("image/webp", 0.9)`));
  fs.mkdirSync(ANDROID_RES, { recursive: true });
  fs.writeFileSync(path.join(ANDROID_RES, "ic_launcher_foreground.png"), await run(`layer(faded()).toDataURL("image/png")`));
  fs.writeFileSync(path.join(ANDROID_RES, "ic_launcher_monochrome.png"), await run(`monochrome(faded()).toDataURL("image/png")`));
  console.log(`icons: kepler.ico (${ICO_SIZES.join(", ")} px), app-icon.png (512 px), setup/icon.png (64 px), mascot.webp (1024 px), the Android launcher's layers (432 px)`);
  ws.close();
} finally {
  proc.kill();
}
