// This computer's monitors as screens for Kepler One: a browser of its own, without bars, full on the picked one. Its own
// profile (data/one-browser): so it may play sound and use the microphone by itself, closing it closes nothing of the owner's,
// and it stays signed out (Edge would sign a new profile in with the computer's account and say so over the picture).

import { execFile, spawn, spawnSync } from "node:child_process";
import path from "node:path";
import { findChromium } from "../sketch.js";

const LIST = "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Screen]::AllScreens | ForEach-Object { '{0}|{1}|{2}|{3}|{4}|{5}' -f $_.DeviceName, $_.Bounds.X, $_.Bounds.Y, $_.Bounds.Width, $_.Bounds.Height, $_.Primary }";

// "\\.\DISPLAY1|0|0|1920|1200|True" a line → [{ id: "1", name, x, y, w, h }], the main one first.
export function parseScreens(text) {
  return text.split(/\r?\n/).map((l) => l.trim().split("|")).filter((p) => p.length === 6).map(([device, x, y, w, h, main]) => ({ id: /(\d+)$/.exec(device)?.[1] ?? device, x: +x, y: +y, w: +w, h: +h, main: main === "True" }))
    .sort((a, b) => b.main - a.main || a.x - b.x);
}

export function createMonitors({ platform = process.platform, exec = execFile, run = spawn, browser = findChromium, profile = path.resolve("data", "one-browser") } = {}) {
  let child = null, seen = [];
  const read = () => (platform !== "win32" ? Promise.resolve([{ id: "main", x: 0, y: 0, w: 0, h: 0, main: true }]) : new Promise((resolve, reject) => {
    exec("powershell", ["-NoProfile", "-NonInteractive", "-Command", LIST], { windowsHide: true, timeout: 15_000 }, (e, out) => (e ? reject(e) : resolve(parseScreens(String(out)))));
  }));
  const named = (s, all) => ({ ...s, name: `${s.main ? "This computer's screen" : all.length > 2 ? `Monitor ${s.id}` : "The second monitor"}${s.w ? ` (${s.w} × ${s.h})` : ""}` });
  function end() {
    if (!child) return;
    if (platform === "win32") spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }); else child.kill();
    child = null;
  }
  return {
    key: "monitor",
    async list() { seen = await read(); return seen.map((s) => named(s, seen)); },
    async open(id, page) {
      const s = seen.find((x) => x.id === id); // listed right before it is opened
      if (!s) throw new Error("that monitor is not connected right now");
      end();
      const mine = child = run(browser(), [`--app=${page.url()}`, "--kiosk", "--start-fullscreen", `--window-position=${s.x + 40},${s.y + 40}`, ...(s.w ? [`--window-size=${s.w - 80},${s.h - 80}`] : []), `--user-data-dir=${profile}`,
        "--autoplay-policy=no-user-gesture-required", "--use-fake-ui-for-media-stream", "--no-first-run", "--no-default-browser-check", "--hide-crash-restore-bubble",
        "--disable-sync", "--disable-features=msImplicitSignin,Translate,CalculateNativeWinOcclusion"], { stdio: "ignore", windowsHide: false });
      mine.on("error", (e) => { if (child === mine) child = null; console.warn(`[one] the browser did not start: ${e.message}`); page.gone(); });
      mine.on("exit", () => { if (child === mine) { child = null; page.gone(); } }); // closed by the owner
    },
    async close() { end(); },
  };
}
let mine = null;
export const monitors = () => (mine ??= createMonitors());
