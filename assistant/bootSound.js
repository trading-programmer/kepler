// The start sequence's sound on this computer's own speakers. A browser lets no page play sound before the first click,
// unless it knows the page well; the orbit that opens by itself after a start is just such a page. The player is made
// ready while the page loads, so its sound begins with the picture. Windows' own player, or afplay on macOS.

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { getConfig } from "../core/config.js";
import { isSetUp } from "../core/setupState.js";

const FILE = path.resolve("vscode-extension/media/sky/boot.m4a");
const UNUSED_MS = 60_000, LENGTH_MS = 12_000; // a page that never asks; the sound and its last echo
const WINDOWS = String.raw`
Add-Type -AssemblyName presentationCore
$p = New-Object System.Windows.Media.MediaPlayer
$p.Volume = [double]::Parse($env:KEPLER_VOLUME, [Globalization.CultureInfo]::InvariantCulture)
$p.Open([uri]$env:KEPLER_SOUND)
$from = Get-Date
while (-not $p.NaturalDuration.HasTimeSpan -and ((Get-Date) - $from).TotalSeconds -lt 3) { Start-Sleep -Milliseconds 15 }
if ([Console]::In.ReadLine() -ne 'PLAY') { exit }
$p.Play()
[Console]::Out.WriteLine('START'); [Console]::Out.Flush()
[void][Console]::In.ReadLine()
for ($v = $p.Volume; $v -gt 0; $v -= 0.08) { $p.Volume = $v; Start-Sleep -Milliseconds 20 }
$p.Stop()
`;

// { play() → whether it is heard, stop(), gone() }, or null where this computer has no such player. Windows' takes two to three
// seconds until it can (PowerShell and WPF coming up).
export function readySound({ platform = process.platform, run = spawn, volume = 0.9, waitMs = 3000 } = {}) {
  if (platform !== "win32" && platform !== "darwin") return null;
  let child = null, timer = null;
  const start = (cmd, args, env = {}) => {
    child = run(cmd, args, { stdio: ["pipe", "pipe", "ignore"], windowsHide: true, env: { ...process.env, ...env } });
    child.on("error", (e) => { console.warn(`[boot] no sound: ${e.message}`); child = null; });
    child.on("exit", () => { child = null; clearTimeout(timer); });
    child.stdin.on("error", () => { /* it has ended */ });
    for (const x of [child, child.stdin, child.stdout]) x.unref?.(); // Kepler does not wait for it; its input closed, it ends
  };
  const stop = () => { clearTimeout(timer); if (platform === "win32") child?.stdin.end(); else child?.kill(); };
  const endIn = (ms) => { clearTimeout(timer); timer = setTimeout(stop, ms); timer.unref?.(); };
  if (platform === "win32") {
    start("powershell", ["-NoProfile", "-NonInteractive", "-Command", WINDOWS], { KEPLER_SOUND: FILE, KEPLER_VOLUME: String(volume) });
    endIn(UNUSED_MS);
  }
  return {
    stop,
    gone: () => platform === "win32" && !child,
    async play() {
      if (platform === "darwin") { start("afplay", ["-v", String(volume), FILE]); endIn(LENGTH_MS); return !!child; }
      if (!child) return false;
      endIn(LENGTH_MS);
      const began = new Promise((resolve) => { child.stdout.once("data", () => resolve(true)); child.once("exit", () => resolve(false)); });
      child.stdin.write("PLAY\n");
      const heard = await Promise.race([began, new Promise((resolve) => setTimeout(resolve, waitMs, false))]);
      if (!heard) stop(); // too late: the picture runs without it
      return heard;
    },
  };
}

let speakers = null; // the one that is ready, or plays
export function readySpeakers(ready = readySound) { if (!speakers || speakers.gone()) speakers = ready(); }
export async function playSpeakers(on) {
  if (on) return (await speakers?.play()) === true;
  speakers?.stop();
  return false;
}
// Whether the tray started Kepler again (scripts/install-autostart.ps1 -Restart leaves a mark): told to the rest as the
// supervisor tells it, KEPLER_AGAIN. An old mark, of a restart that never came, counts no more.
export function startedAgain({ env = process.env, file = path.resolve("data", ".started-again"), now = Date.now } = {}) {
  const at = fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs;
  if (at === undefined) return;
  fs.rmSync(file, { force: true });
  if (now() - at < 5 * 60_000) env.KEPLER_AGAIN = "1";
}
export const bootSoundOn = (cfg = getConfig()) => cfg.start?.sound !== false && cfg.silentMode !== true;
// The first thing at a start (server.js), before the plugins: on a laptop that has just come on the player takes four seconds
// and more. Not for a Kepler that opens no orbit, or started again by itself.
export function speakersSoon({ env = process.env, ready = readySpeakers } = {}) {
  if (bootSoundOn() && getConfig().start?.sequence !== false && isSetUp() && !env.KEPLER_NO_BROWSER && !env.KEPLER_AGAIN) ready();
}
export const _forgetSpeakersForTests = () => { speakers?.stop(); speakers = null; };
