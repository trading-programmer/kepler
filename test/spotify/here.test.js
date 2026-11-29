// "This PC" in the device lists (integrations/spotify/here.js): the device this PC's Spotify brings up — the desktop
// app under the computer's name, a web player this PC opened —, started when none is listed, the playback moved there.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import { hereOf, hereView, playHere, resetHereForTests } from "../../integrations/spotify/here.js";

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
