// Where the music starts (integrations/spotify/playback.js): the active device, else the one that played last, a phone by
// its own play key; never a guess among several. Spotify is a stub (fetch), the phone app a waiting phone.
import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { upsertSpotifyTokens, deleteMeta } from "../../core/db.js";
import { getCurrentPlayback, lastPlayer, playContext, resume } from "../../integrations/spotify/playback.js";
import { phoneReports, phoneWaits } from "../../assistant/phoneTasks.js";

upsertSpotifyTokens({ accessToken: "a", refreshToken: "r", expiresAt: new Date(Date.now() + 3600_000).toISOString(), scope: "" });

let devices, player, played;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const path = String(url).replace("https://api.spotify.com/v1", "");
  if (path === "/me/player/devices") return Response.json({ devices });
  if (path.startsWith("/me/player?")) return player ? Response.json(player) : new Response(null, { status: 204 });
  if (path.startsWith("/me/player/play")) { played.push(new URL(url).searchParams.get("device_id")); return new Response(null, { status: 204 }); }
  throw new Error(`no stub for ${init.method ?? "GET"} ${path}`);
};
after(() => { globalThis.fetch = realFetch; });

const device = (id, name, type, is_active = false) => ({ id, name, type, is_active, is_restricted: false });
const PHONE = device("p1", "Phone", "Smartphone"), KITCHEN = device("k", "Kitchen", "Speaker"), ALL = device("all", "Everywhere", "Speaker");
const playedOn = async (d) => { player = { is_playing: true, device: d }; await getCurrentPlayback(); player = null; };
// Kepler's app on the phone: presses play, and Spotify lists the phone again.
const app = (then = () => {}) => { const pressed = []; const leave = phoneWaits({ device: "Phone", can: ["play"], give: (task) => { pressed.push(task.app); then(); setImmediate(() => phoneReports(task.id, { ok: true })); } }); return { pressed, leave }; };

beforeEach(() => { deleteMeta("spotify:lastPlayer"); devices = [KITCHEN, ALL]; player = null; played = []; });

test("the active device plays on, whatever played last", async () => {
  await playedOn(ALL);
  devices = [ALL, { ...KITCHEN, is_active: true }];
  await resume();
  assert.deepEqual(played, ["k"]);
});

test("none active: the one that played last, also under a new id; several and none known: not a guess", async () => {
  await assert.rejects(resume(), { code: "NO_ACTIVE_DEVICE" });
  await playedOn(KITCHEN);
  devices = [ALL, { ...KITCHEN, id: "k2" }];
  await resume();
  assert.deepEqual(played, ["k2"]);
  devices = [ALL];
  await assert.rejects(resume(), { code: "NO_ACTIVE_DEVICE" });
});

test("a paused player is not remembered, the only device there is needs no memory", async () => {
  player = { is_playing: false, device: KITCHEN };
  await getCurrentPlayback();
  assert.equal(lastPlayer(), null);
  devices = [ALL];
  await resume();
  assert.deepEqual(played, ["all"]);
});

test("the phone played last and is gone: its own play key, no speaker", async () => {
  await playedOn(PHONE);
  const { pressed } = app();
  assert.deepEqual(await resume(), { deviceId: "p1" });
  assert.deepEqual([pressed, played], [["com.spotify.music"], []]);
});

test("a playlist for the phone that is gone: it is woken, then plays it under its new id", async () => {
  await playedOn(PHONE);
  app(() => { devices = [KITCHEN, { ...PHONE, id: "p2" }]; });
  await playContext("spotify:playlist:x");
  assert.deepEqual(played, ["p2"]);
});

test("without Kepler's app on it a listed phone is asked over Spotify; a gone one says why", async () => {
  await playedOn(PHONE);
  await assert.rejects(resume(), { code: "NO_PHONE" });
  devices = [KITCHEN, PHONE];
  await resume();
  assert.deepEqual(played, ["p1"]);
});
