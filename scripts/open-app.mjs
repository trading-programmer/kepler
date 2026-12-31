#!/usr/bin/env node
// Opens Kepler in a window of its own: Chrome in app mode (--app: no tabs, no address bar), else Edge, Chromium or
// Brave, else the default browser. Nothing answering on Kepler's port, it is started first: on Windows through its
// logon task when Kepler runs in the tray (scripts/install-autostart.ps1), else the supervisor in the background
// (scripts/supervise.js: the server, restarted when it ends; its log in logs/). Kepler.bat and kepler.sh run this.
//
//   node scripts/open-app.mjs            PORT from the environment or .env, else 8081
//   node scripts/open-app.mjs /setup     the setup wizard instead of the orbit
//   node scripts/open-app.mjs / --running 8099   the Kepler that runs on this port asks for it (assistant/boot.js): only a window

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
dotenv.config({ path: path.join(root, ".env"), quiet: true });

// The port Kepler's tray task was installed with (scripts/install-autostart.ps1 puts it last in the task's arguments):
// where Kepler runs when the tray runs it. null without the task, or off Windows.
function taskPort() {
  if (process.platform !== "win32") return null;
  const r = spawnSync("schtasks", ["/Query", "/TN", "kepler", "/XML"], { windowsHide: true });
  if (r.status !== 0) return null;
  const xml = r.stdout[0] === 0xff && r.stdout[1] === 0xfe ? r.stdout.toString("utf16le") : r.stdout.toString("utf8");
  const n = Number(/<Arguments>[^<]*?\s(\d{2,5})\s*<\/Arguments>/.exec(xml)?.[1]);
  return Number.isInteger(n) && n > 0 ? n : null;
}

const running = process.argv[3] === "--running" ? Number(process.argv[4]) : null;
const asked = running ?? Number(process.env.PORT || 8081);
const trayPort = running ? null : taskPort();
if (trayPort && trayPort !== asked) {
  console.log(`Kepler's tray runs it on port ${trayPort}, not ${asked} (PORT in .env or the environment): opening ${trayPort}.`);
}
const port = trayPort ?? asked;
// A page of its own (the tray's Open setup: /setup), else the start: the orbit, or the setup until it is done.
const page = /^\/[\w/-]*$/.test(process.argv[2] ?? "") ? process.argv[2] : "/";
const url = `http://localhost:${port}${page}`;

async function answers() {
  try {
    await fetch(`http://127.0.0.1:${port}/`, { redirect: "manual", signal: AbortSignal.timeout(2000) });
    return true;
  } catch {
    return false;
  }
}

function start() {
  if (trayPort) {
    console.log("Starting Kepler in the tray…");
    spawnSync("schtasks", ["/Run", "/TN", "kepler"], { windowsHide: true, stdio: "ignore" });
    return;
  }
  console.log(`Starting Kepler in the background on port ${port} (logs in ${path.join(root, "logs")}; stop it with npm run stop)…`);
  spawn(process.execPath, [path.join(root, "scripts", "supervise.js")], {
    cwd: root, detached: true, stdio: "ignore", windowsHide: true, env: { ...process.env, PORT: String(port) },
  }).unref();
}

// The start sequence is heard without a click first; a browser that runs already keeps its own rule.
const SOUND = "--autoplay-policy=no-user-gesture-required";
// The browsers that open a URL as an app window, where this system keeps them.
function appBrowsers() {
  const home = os.homedir();
  if (process.platform === "win32") {
    const pf = process.env.ProgramFiles ?? "C:\\Program Files", pf86 = process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";
    const local = process.env.LOCALAPPDATA ?? path.join(home, "AppData", "Local");
    return [
      path.join(pf, "Google", "Chrome", "Application", "chrome.exe"), path.join(pf86, "Google", "Chrome", "Application", "chrome.exe"),
      path.join(local, "Google", "Chrome", "Application", "chrome.exe"),
      path.join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"), path.join(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
    ].filter((f) => fs.existsSync(f)).map((exe) => ({ cmd: exe, args: [`--app=${url}`, SOUND] }));
  }
  if (process.platform === "darwin") {
    return ["Google Chrome", "Microsoft Edge", "Chromium", "Brave Browser"]
      .flatMap((name) => [`/Applications/${name}.app`, path.join(home, "Applications", `${name}.app`)])
      .filter((app) => fs.existsSync(app)).map((app) => ({ cmd: "open", args: ["-na", app, "--args", `--app=${url}`, SOUND] }));
  }
  return ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge", "brave-browser"]
    .filter((bin) => spawnSync("which", [bin], { stdio: "ignore" }).status === 0).map((bin) => ({ cmd: bin, args: [`--app=${url}`, SOUND] }));
}

function openWindow() {
  const [browser] = appBrowsers();
  const launch = browser ?? (process.platform === "win32" ? { cmd: "cmd", args: ["/c", "start", "", url] }
    : process.platform === "darwin" ? { cmd: "open", args: [url] } : { cmd: "xdg-open", args: [url] });
  const child = spawn(launch.cmd, launch.args, { detached: true, stdio: "ignore", windowsHide: true });
  child.on("error", () => console.log(`No browser was found on this computer. Kepler runs: ${url}`)); // a server without a screen
  child.unref();
  if (child.pid) console.log(browser ? `Kepler opened as an app window (${path.basename(browser.cmd === "open" ? browser.args[1] : browser.cmd)}).` : `Kepler opened in your browser: ${url}`);
}

if (!(await answers())) {
  if (running) process.exit(1); // it has ended meanwhile: not this one's to start
  start();
  console.log(`Waiting for Kepler on port ${port}…`);
  const until = Date.now() + 90_000;
  while (!(await answers())) {
    if (Date.now() > until) {
      console.error(`Kepler did not answer on port ${port} within 90 s: see the newest file in ${path.join(root, "logs")}.`);
      process.exit(1);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
}
await fetch(`http://127.0.0.1:${port}/api/orbit/boot/opening`, { method: "POST", signal: AbortSignal.timeout(2000) }).catch(() => { /* an older Kepler: it opens none itself */ });
openWindow();
