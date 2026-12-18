// Sketches the assistant draws in a conversation (the drawSketch tool, assistant/tools/talk.js): its SVG rendered to a PNG
// by a headless Chromium (Edge or Chrome; BROWSER names another), then shown like any picture (assistant/chatPictures.js)
// — the phone shows PNGs, not SVG. The SVG is the model's: it may carry what it read, so it gets no scripts, no links
// out, and a browser with scripting and network off and a profile of its own.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { presentPicture, showingPictures, PICTURES_DIR } from "./chatPictures.js";

export const MAX_SKETCH_KB = 300;
const WIDTH = 1280;                  // CSS px; rendered at twice that for a sharp picture on a phone
const MIN_HEIGHT = 200, MAX_HEIGHT = 3200;
const RENDER_TIMEOUT_MS = 30_000;

// What no sketch needs and a page could use to run code or reach out: refused, not stripped — the model writes it anew.
const FORBIDDEN = [
  [/<script\b/i, "a script"],
  [/<[^>]*\son[a-z]+\s*=/i, "an event handler"],
  [/<foreignObject\b/i, "a foreignObject"],
  [/<(?:iframe|object|embed)\b/i, "an embedded document"],
  [/javascript:/i, "a javascript: link"],
  [/@import\b/i, "an @import"],
  // url()'s quote inside the look-ahead: an optional one outside it let `url('#g')` past the # and refused it
  [/(?:href\s*=\s*["']|url\()(?!\s*["']?\s*(?:#|data:image\/))/i, "a link to outside the sketch (only #ids and data:image are allowed)"],
  [/\bhref\s*=\s*(?![\s"'#])/i, "a link to outside the sketch (only #ids and data:image are allowed)"], // unquoted
  [/<(?:img|audio|video|source|track|picture|link|meta|base)\b/i, "an HTML element that loads or redirects"],
  [/\ssrc\s*=/i, "a src"],
  [/image-set\(/i, "an image-set()"],
];

/** The sketch's SVG checked: one self-contained <svg> with a viewBox (or width and height). → { width, height } of the page. */
export function checkSvg(svg) {
  if (typeof svg !== "string" || !svg.trim()) throw new Error("'svg' must be the sketch's SVG markup");
  if (Buffer.byteLength(svg) > MAX_SKETCH_KB * 1024) throw new Error(`the SVG is more than ${MAX_SKETCH_KB} KB — draw it simpler`);
  const body = svg.trim().replace(/^<\?xml[^>]*\?>\s*/i, "");
  if (!/^<svg\b/i.test(body) || !/<\/svg>\s*$/i.test(body)) throw new Error("'svg' must be one <svg>…</svg> document");
  for (const [re, what] of FORBIDDEN) if (re.test(body)) throw new Error(`the SVG contains ${what} — a sketch is drawn only`);
  const root = body.match(/^<svg\b[^>]*>/i)[0];
  const box = root.match(/viewBox\s*=\s*["']\s*[-\d.eE]+[\s,]+[-\d.eE]+[\s,]+([\d.eE]+)[\s,]+([\d.eE]+)\s*["']/);
  const attr = (name) => Number.parseFloat(root.match(new RegExp(`\\s${name}\\s*=\\s*["']\\s*([\\d.]+)`))?.[1]);
  const [w, h] = box ? [Number(box[1]), Number(box[2])] : [attr("width"), attr("height")];
  if (!(w > 0 && h > 0)) throw new Error("the <svg> needs a viewBox (or a width and a height in pixels)");
  return { width: WIDTH, height: Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.round(WIDTH * h / w))) };
}

/** The page the browser photographs: the sketch filling a white page of exactly its size. */
export function sketchPage(svg) {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:#fff}svg{display:block;width:100vw;height:100vh}</style></head><body>${svg.trim().replace(/^<\?xml[^>]*\?>\s*/i, "")}</body></html>`;
}

/** Edge's or Chrome's executable on this computer; BROWSER names another. */
export function findChromium({ env = process.env, platform = process.platform, exists = fs.existsSync } = {}) {
  if (env.BROWSER) {
    if (!exists(env.BROWSER)) throw new Error(`BROWSER names ${env.BROWSER}, which does not exist`);
    return env.BROWSER;
  }
  const pf = env.ProgramFiles ?? "C:\\Program Files", pf86 = env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";
  const local = env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local");
  const candidates = platform === "win32" ? [
    path.join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"), path.join(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
    path.join(pf, "Google", "Chrome", "Application", "chrome.exe"), path.join(pf86, "Google", "Chrome", "Application", "chrome.exe"),
    path.join(local, "Google", "Chrome", "Application", "chrome.exe"),
  ] : platform === "darwin" ? [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
  ] : ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge"]
    .map((bin) => spawnSync("which", [bin], { encoding: "utf8" }).stdout?.trim()).filter(Boolean);
  const found = candidates.find((f) => exists(f));
  if (!found) throw new Error("drawing a sketch needs Edge or Chrome on this computer — install one, or set BROWSER to its executable");
  return found;
}

// The page's DevTools over its socket: call(method, params) → its result or its error; next(method, test) → the params of
// an event, one that came already included (a page's load may fire before anyone waits for it). The deadline's time left
// bounds every wait.
function devtools(ws, left, timeoutMs) {
  let id = 0;
  const pending = new Map(), seen = [], waiting = new Set();
  const late = (what) => new Error(`nothing after ${timeoutMs / 1000} s (${what})`);
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.method) {
      seen.push(m);
      if (seen.length > 500) seen.shift();
      for (const w of waiting) if (w.method === m.method && w.test(m.params)) { waiting.delete(w); w.resolve(m.params); }
      return;
    }
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    if (m.error) p.reject(new Error(`${p.method}: ${m.error.message}`)); else p.resolve(m.result);
  };
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const n = ++id;
    const timer = setTimeout(() => { pending.delete(n); reject(late(method)); }, left());
    pending.set(n, { method, resolve: (r) => { clearTimeout(timer); resolve(r); }, reject: (e) => { clearTimeout(timer); reject(e); } });
    ws.send(JSON.stringify({ id: n, method, params }));
  });
  const next = (method, test = () => true) => new Promise((resolve, reject) => {
    const had = seen.find((m) => m.method === method && test(m.params));
    if (had) return resolve(had.params);
    const w = { method, test, resolve: (p) => { clearTimeout(timer); resolve(p); } };
    const timer = setTimeout(() => { waiting.delete(w); reject(late(method)); }, left());
    waiting.add(w);
  });
  return { call, next };
}

/**
 * A headless Chromium for one piece of work over its DevTools protocol, killed right after: fn({ call, next }) on its
 * page → what fn returns. Not --screenshot: Edge then took up to a minute to exit, or exited without a picture (live
 * 2026-12-14). scripts: whether the page runs its JavaScript (a sketch never; a page of the owner's app does).
 */
export async function withChromium({ exe, profile, scripts = false, timeoutMs = RENDER_TIMEOUT_MS }, fn) {
  const deadline = Date.now() + timeoutMs;
  const left = () => {
    const ms = deadline - Date.now();
    if (ms <= 0) throw new Error(`nothing after ${timeoutMs / 1000} s`);
    return ms;
  };
  // A fresh profile's Edge otherwise syncs, fetches components and updates while it starts: none of it for a picture.
  const proc = spawn(exe, [
    "--headless=new", "--disable-gpu", "--hide-scrollbars", "--mute-audio", "--no-first-run", "--no-default-browser-check",
    "--disable-extensions", "--disable-sync", "--disable-background-networking", "--disable-component-update", "--disable-default-apps",
    ...(scripts ? [] : ["--blink-settings=scriptEnabled=false"]), "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank",
  ], { stdio: "ignore", windowsHide: true });
  const state = { error: null, exited: false };
  proc.once("error", (e) => { state.error = e; });
  const exited = new Promise((r) => proc.once("exit", () => { state.exited = true; r(); }));
  let ws = null;
  try {
    // Port 0: the browser takes a free one and writes it into its profile.
    let port = 0;
    while (!port) {
      if (state.error) throw state.error;
      if (state.exited) throw new Error("the browser ended before it was ready");
      try { port = Number(fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n")[0]) || 0; } catch { /* not up yet */ }
      if (!port) { left(); await sleep(100); }
    }
    const targets = await (await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(left()) })).json();
    const page = targets.find((t) => t.type === "page");
    if (!page) throw new Error("the browser opened no page");
    ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = () => reject(new Error("the browser's DevTools did not answer")); });
    return await fn(devtools(ws, left, timeoutMs));
  } finally {
    ws?.close();
    proc.kill();
    await Promise.race([exited, sleep(5000)]);
  }
}

/** The sketch's page photographed → the PNG's bytes. */
export function captureInChromium({ exe, html, width, height, profile }) {
  return withChromium({ exe, profile }, async ({ call }) => {
    await call("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: false });
    // Nothing reaches out, whatever the SVG's check missed (an <img> the HTML parser lifts out of the SVG, a CSS-escaped
    // url()): every request off the page refused before it is set.
    await call("Network.enable");
    await call("Network.setBlockedURLs", { urls: ["http://*", "https://*", "ws://*", "wss://*", "ftp://*", "file://*"] });
    const { frameTree } = await call("Page.getFrameTree");
    await call("Page.setDocumentContent", { frameId: frameTree.frame.id, html });
    const { data } = await call("Page.captureScreenshot", { format: "png" });
    return Buffer.from(data, "base64");
  });
}

// A temporary folder of its own for a browser's profile and its picture — the long form of the temp path: Windows may
// hand out an 8.3 short one (C:\Users\ABCDEF~1\…).
export const drawingDir = (prefix) => fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), prefix));

// The temporary folder away, with a few tries: a browser just killed may still hold its profile's files on Windows. Left
// behind it costs nothing but a folder, so it is only logged.
// Not synchronous: a profile is thousands of files, and rmSync held the server's event loop 2.7–5.7 s after every
// picture (2026-12-17). → a promise that never rejects.
export async function removeDrawing(dir) {
  try { await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
  catch (e) { console.warn(`[sketch] ${dir} left behind: ${e.message}`); }
}

/**
 * The SVG as a PNG in its own temporary folder → { file, dir }; the caller removes dir (removeDrawing). capture is the
 * browser's part (a test's stand-in).
 */
export async function renderSketch(svg, { browser = findChromium, capture = captureInChromium } = {}) {
  const { width, height } = checkSvg(svg);
  const exe = browser();
  const dir = drawingDir("kepler-sketch-");
  const file = path.join(dir, "sketch.png");
  try {
    fs.writeFileSync(file, await capture({ exe, html: sketchPage(svg), width, height, profile: path.join(dir, "profile") }));
  } catch (e) {
    await removeDrawing(dir);
    throw new Error(`the browser could not draw the sketch: ${e.message}`);
  }
  return { file, dir };
}

/** The tool's work: drawn, then shown in the turn under way; without one there is nowhere to show it, and that is said first. */
export async function showSketch({ svg, caption } = {}, { render = renderSketch, dir = PICTURES_DIR } = {}) {
  if (!showingPictures()) throw new Error("no conversation turn is under way to show the sketch in");
  const drawn = await render(svg);
  try {
    return presentPicture({ path: drawn.file, caption }, { dir });
  } finally {
    await removeDrawing(drawn.dir);
  }
}
