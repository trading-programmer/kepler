// The screensaver's windows (assistant/screensaver.js starts this Electron app): a black, borderless window over every
// display, the turning Earth (media/screensaver.html) on the one the orbit was on (KEPLER_SAVER_AT: a point in it). A
// key or a click ends it — the mouse moving does not: a mouse jiggler would end it at once. Not a lock: whoever
// presses a key is in. At its end the windows go at once; then the greeting (POST /api/orbit/screensaver/ended: its
// text and speech) plays from here — whether or not the voice companion runs — with the playback reported to
// /api/voice/playing so the orbit's mascot speaks along; then the app quits.
import { app, BrowserWindow, screen } from "electron";
import { execFile } from "node:child_process";

const BASE = process.env.KEPLER_SAVER_BASE;
if (!BASE) throw new Error("KEPLER_SAVER_BASE is not set: assistant/screensaver.js starts this app");
const AT = (process.env.KEPLER_SAVER_AT ?? "").split(",").map(Number);
const BLACK = "data:text/html,<body style='margin:0;background:#000;cursor:none' onmousedown='window.close()'></body>";

if (!app.requestSingleInstanceLock()) app.quit();
app.on("window-all-closed", () => {}); // it ends itself, after the greeting

let ending = false;
const windows = [];

// The display the orbit is on; without its point, the largest.
function mainDisplay() {
  if (AT.length === 2 && AT.every(Number.isFinite)) return screen.getDisplayNearestPoint({ x: AT[0], y: AT[1] });
  return screen.getAllDisplays().reduce((a, b) => (b.bounds.width * b.bounds.height > a.bounds.width * a.bounds.height ? b : a));
}

// Windows lets a process started in the background show a window but not take the keyboard: the key that should end
// the screensaver goes to the window under it — and Electron's isFocused() says yes all the same (the window is its own
// thread's active one, not the foreground). So a helper always hands the foreground
// over and asks Windows itself whether it worked: its input attached to the foreground thread's for a moment; failing
// that, an Alt press — Windows lifts the foreground lock on it (as AutoHotkey's WinActivate does) — and once more.
function takeForeground(win) {
  const hwnd = win.getNativeWindowHandle().readBigUInt64LE(0).toString();
  const ps = `Add-Type @"
using System; using System.Runtime.InteropServices;
public static class Fg {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, IntPtr p);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  public static string Raise(long hwnd) {
    IntPtr h = new IntPtr(hwnd);
    if (GetForegroundWindow() == h) return "already";
    uint fg = GetWindowThreadProcessId(GetForegroundWindow(), IntPtr.Zero), me = GetCurrentThreadId();
    AttachThreadInput(me, fg, true);
    BringWindowToTop(h);
    SetForegroundWindow(h);
    AttachThreadInput(me, fg, false);
    if (GetForegroundWindow() == h) return "attached";
    keybd_event(0x12, 0, 0, UIntPtr.Zero);
    keybd_event(0x12, 0, 2, UIntPtr.Zero);
    SetForegroundWindow(h);
    return GetForegroundWindow() == h ? "alt" : "refused";
  }
}
"@
[Fg]::Raise(${hwnd})`;
  execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { windowsHide: true }, (e, out) => {
    console.log(`foreground: ${e ? `the helper failed: ${e.message}` : out.trim()}`);
  });
}

app.whenReady().then(() => {
  const main = mainDisplay();
  for (const d of screen.getAllDisplays()) {
    const own = d.id === main.id;
    const win = new BrowserWindow({
      ...d.bounds, frame: false, show: false, fullscreen: true, skipTaskbar: true, alwaysOnTop: true, backgroundColor: "#000000",
      title: "Screensaver", webPreferences: { backgroundThrottling: false },
    });
    win.setAlwaysOnTop(true, "screen-saver");
    win.webContents.on("before-input-event", (e, input) => {
      if (input.type !== "keyDown") return;
      e.preventDefault(); // the key ends it, it types nothing
      end("key");
    });
    win.on("closed", () => end("click")); // a click: the page closes its window
    win.once("ready-to-show", () => {
      win.show();
      if (!own) return;
      win.focus();
      takeForeground(win);
    });
    win.loadURL(own ? `${BASE}/media/screensaver.html` : BLACK);
    windows.push(win);
  }
  console.log(`up: ${windows.length} display(s), the Earth on ${main.bounds.width}×${main.bounds.height} at ${main.bounds.x},${main.bounds.y}`);
});

async function post(path, body) {
  return fetch(`${BASE}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
}

// The greeting's speech in a window no one sees: its playback reported as the voice companion reports its own.
async function speak(text, audio) {
  const win = new BrowserWindow({ show: false, webPreferences: { autoplayPolicy: "no-user-gesture-required" } });
  await win.loadURL("about:blank");
  const ms = await win.webContents.executeJavaScript(`new Promise((ok, fail) => {
    const a = new Audio("data:audio/mpeg;base64,${audio}");
    window.greeting = a;
    a.onplaying = () => ok(Math.round(a.duration * 1000));
    a.onerror = () => fail(new Error("the greeting's audio did not play"));
    a.play().catch(fail);
  })`);
  await post("/api/voice/playing", { text, ms });
  await win.webContents.executeJavaScript(`new Promise((ok) => { if (window.greeting.ended) ok(); else window.greeting.onended = ok; })`);
  await post("/api/voice/playing", { done: true });
}

async function end(how) {
  if (ending) return;
  ending = true;
  for (const w of windows) if (!w.isDestroyed()) w.destroy();
  try {
    const res = await post("/api/orbit/screensaver/ended", { how });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { text, audio } = await res.json();
    console.log(`ended by ${how}; greeting: ${text ? JSON.stringify(text) : "none"}`);
    if (audio) await speak(text, audio);
  } catch (e) {
    console.log(`ended by ${how}; no greeting: ${e.message}`);
  }
  app.quit();
}
