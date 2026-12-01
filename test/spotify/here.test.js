// "This PC" in the device lists (integrations/spotify/here.js): the device this PC's Spotify brings up — the desktop
// app under the computer's name, a web player this PC opened —, started when none is listed, the playback moved there.
import { test, beforeEach, mock } from "node:test";
import { EventEmitter } from "node:events";
import assert from "node:assert/strict";
import os from "node:os";
import { hereOf, hereView, playHere, resetHereForTests, launchCommand, launch, WEB_PLAYER } from "../../integrations/spotify/here.js";

const phone = { id: "p", name: "Pixel 9", type: "Smartphone" };
const desk = { id: "d", name: os.hostname().toLowerCase(), type: "Computer" };
const web = { id: "w", name: "Web Player (Microsoft Edge)", type: "Computer" };
const otherPc = { id: "o", name: "DESKTOP-OTHER", type: "Computer" };

beforeEach(() => resetHereForTests());

// Spotify's device list over time: each read the next state, the last one kept.
function listing(...states) {
  let i = 0;
  return async () => states[Math.min(i++, states.length - 1)];
}

test("the desktop app is this PC by its name, whatever the case", () => {
  assert.equal(hereOf([phone, desk])?.id, "d");
  assert.equal(hereOf([phone, web, otherPc]), null, "a web player it did not open could be any computer's");
  assert.deepEqual(hereView([phone]), { name: os.hostname(), deviceId: null });
});

test("listed already: the playback moves there, nothing is started", async () => {
  const moved = [];
  const r = await playHere({ devices: listing([phone, desk]), start: () => assert.fail("started"), move: async (id) => moved.push(id), pollMs: 1 });
  assert.deepEqual(moved, ["d"]);
  assert.deepEqual(r, { device: desk.name, started: null });
});

test("no Spotify here: the web player is opened, its new device taken and kept as this PC", async () => {
  const moved = [];
  const r = await playHere({ devices: listing([phone, otherPc], [phone, otherPc], [phone, otherPc, web]), start: () => "web", move: async (id) => moved.push(id), pollMs: 1 });
  assert.deepEqual(moved, ["w"]);
  assert.equal(r.started, "web");
  assert.equal(hereOf([phone, web])?.id, "w", "the web player it opened is this PC while it is listed");
});

test("the desktop app started: a new computer is taken, a web player elsewhere is not", async () => {
  const moved = [];
  const app = { id: "n", name: "DESKTOP-RENAMED", type: "Computer" };
  await playHere({ devices: listing([phone], [phone, web], [phone, web, app]), start: () => "desktop", move: async (id) => moved.push(id), pollMs: 1 });
  assert.deepEqual(moved, ["n"]);
});

test("none came up in time: said, nothing moved", async () => {
  await assert.rejects(
    playHere({ devices: listing([phone]), start: () => "web", move: async () => assert.fail("moved"), waitMs: 20, pollMs: 5 }),
    (e) => e.code === "HERE_TIMEOUT" && /log in to the web player/i.test(e.message),
  );
});

test("what starts Spotify here: the desktop app where it is installed, else the web player — on Windows, macOS and Linux", () => {
  const only = (...paths) => (p) => paths.includes(p);
  const env = { APPDATA: String.raw`C:\Users\alex\AppData\Roaming`, LOCALAPPDATA: String.raw`C:\Users\alex\AppData\Local` };
  const exe = String.raw`C:\Users\alex\AppData\Roaming\Spotify\Spotify.exe`;
  assert.deepEqual(launchCommand({ platform: "win32", env, exists: only(exe) }), { cmd: exe, args: [], kind: "desktop" });
  assert.deepEqual(launchCommand({ platform: "win32", env, exists: only() }), { cmd: "rundll32", args: ["url.dll,FileProtocolHandler", WEB_PLAYER], kind: "web" });
  assert.deepEqual(launchCommand({ platform: "darwin", home: "/Users/alex", exists: only("/Applications/Spotify.app") }), { cmd: "open", args: ["-a", "/Applications/Spotify.app"], kind: "desktop" });
  assert.deepEqual(launchCommand({ platform: "darwin", home: "/Users/alex", exists: only("/Users/alex/Applications/Spotify.app") }).args, ["-a", "/Users/alex/Applications/Spotify.app"]);
  assert.deepEqual(launchCommand({ platform: "darwin", home: "/Users/alex", exists: only() }), { cmd: "open", args: [WEB_PLAYER], kind: "web" });
  assert.deepEqual(launchCommand({ platform: "linux", exists: only() }), { cmd: "xdg-open", args: [WEB_PLAYER], kind: "web" });
});

test("a launcher that does not start is said, never left to end the server", async () => {
  const warned = mock.method(console, "warn", () => {});
  try {
    let child;
    const start = (cmd, args, opts) => { child = new EventEmitter(); child.unref = () => {}; child.opts = opts; return child; };
    assert.equal(launch({ start, command: { cmd: "open", args: [WEB_PLAYER], kind: "web" } }), "web");
    assert.equal(child.opts.detached, true);
    child.emit("error", Object.assign(new Error("spawn open ENOENT"), { code: "ENOENT" })); // throws without a listener
    assert.match(warned.mock.calls[0].arguments[0], /could not start the web player: spawn open ENOENT/);
  } finally {
    warned.mock.restore();
  }
});
