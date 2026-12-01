// "This PC" in the device lists. Spotify lists a device only while one of its clients runs there, so this PC is offered
// even when none does: picked, Kepler starts the desktop app when
// it is installed, else opens the web player in the default browser, waits for the device it brings up and moves the
// playback there. The desktop app takes the computer's name as its device name; a web player's id is kept while it is
// listed (each page load registers a new one).

import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { getDevices } from "./playback.js";
import { spotifyFetch } from "./client.js";

export const WEB_PLAYER = "https://open.spotify.com/";
const WAIT_MS = 60_000; // the web player may first want him to log in
const POLL_MS = 1500;

let webId = null; // the web player this PC opened last

const hostName = () => os.hostname().toLowerCase();
const isWeb = (d) => /^web player\b/i.test(d.name);

// The device that is this PC among those Spotify lists, or null.
export function hereOf(devices) {
  return devices.find((d) => d.name.toLowerCase() === hostName()) ?? devices.find((d) => d.id === webId) ?? null;
}

// The device lists' entry: this PC's name and its device while one is listed.
export const hereView = (devices) => ({ name: os.hostname(), deviceId: hereOf(devices)?.id ?? null });

// What starts Spotify here: the installed desktop app — on Windows the classic installer's or the Store's alias, on macOS
// Spotify.app opened by `open` —, else the web player in the default browser. → { cmd, args, kind: "desktop" | "web" }.
// The arguments: a test's.
export function launchCommand({ platform = process.platform, env = process.env, home = os.homedir(), exists = fs.existsSync } = {}) {
  if (platform === "win32") {
    const app = [
      env.APPDATA && path.win32.join(env.APPDATA, "Spotify", "Spotify.exe"),
      env.LOCALAPPDATA && path.win32.join(env.LOCALAPPDATA, "Microsoft", "WindowsApps", "Spotify.exe"),
    ].filter(Boolean).find((p) => exists(p));
    return app ? { cmd: app, args: [], kind: "desktop" } : { cmd: "rundll32", args: ["url.dll,FileProtocolHandler", WEB_PLAYER], kind: "web" };
  }
  if (platform === "darwin") {
    const app = ["/Applications/Spotify.app", path.posix.join(home, "Applications", "Spotify.app")].find((p) => exists(p));
    return { cmd: "open", args: app ? ["-a", app] : [WEB_PLAYER], kind: app ? "desktop" : "web" };
  }
  return { cmd: "xdg-open", args: [WEB_PLAYER], kind: "web" };
}

// A program that does not start (none at that path, no opener) is said: unheard, its error would end the server.
// spawn: a test's.
export function launch({ start = spawn, command = launchCommand() } = {}) {
  const { cmd, args, kind } = command;
  const child = start(cmd, args, { detached: true, stdio: "ignore", windowsHide: kind === "web" });
  child.on("error", (e) => console.warn(`[spotify] could not start ${kind === "web" ? "the web player" : "the Spotify app"}: ${e.message}`));
  child.unref();
  return kind;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const transfer = (deviceId) => spotifyFetch("/me/player", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ device_ids: [deviceId], play: true }) });

// Picked "This PC": the playback moves to its device, started first when none is listed. Throws when none came up in
// time (code HERE_TIMEOUT) — the web player waits for a login, or the browser was closed.
export async function playHere({ devices = getDevices, start = launch, move = transfer, waitMs = WAIT_MS, pollMs = POLL_MS } = {}) {
  const before = await devices();
  const listed = hereOf(before);
  if (listed) { await move(listed.id); return { device: listed.name, started: null }; }
  const known = new Set(before.map((d) => d.id));
  const started = start();
  const fits = (d) => !known.has(d.id) && (d.name.toLowerCase() === hostName() || (started === "web" ? isWeb(d) : d.type === "Computer" && !isWeb(d)));
  for (const until = Date.now() + waitMs; Date.now() < until;) {
    await sleep(pollMs);
    const found = (await devices()).find(fits);
    if (!found) continue;
    if (started === "web") webId = found.id;
    await move(found.id);
    return { device: found.name, started };
  }
  throw Object.assign(new Error(started === "web"
    ? "Spotify did not come up in the browser within a minute. Log in to the web player that opened, then pick This PC again."
    : "The Spotify app did not show up as a device within a minute. Pick This PC again once it is open."), { code: "HERE_TIMEOUT" });
}

export const resetHereForTests = () => { webId = null; };
