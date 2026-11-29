// The Music widget's routes (api/spotify.js): the volume, shuffle, the device, a like, a free text played — each the
// Spotify call it should be; a non-Premium account's 403 said as that. Spotify itself stubbed (fetch), the tokens in
// the in-memory database.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import os from "node:os";
import { upsertSpotifyTokens, insertMusicBatch } from "../../core/db.js";
import createSpotifyRouter from "../../api/spotify.js";

upsertSpotifyTokens({ accessToken: "a", refreshToken: "r", expiresAt: new Date(Date.now() + 3600_000).toISOString(), scope: "user-modify-playback-state user-library-modify" });
const calls = [];
let premium = true;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  if (!String(url).startsWith("https://api.spotify.com/v1")) return realFetch(url, init);
  const path = String(url).slice("https://api.spotify.com/v1".length);
  calls.push([init.method ?? "GET", path, init.body ? JSON.parse(init.body) : null]);
  if (!premium && path.startsWith("/me/player/volume")) {
    return Response.json({ error: { status: 403, message: "Player command failed: Premium required", reason: "PREMIUM_REQUIRED" } }, { status: 403 });
  }
  if (path.startsWith("/me/tracks/contains")) return Response.json([true]);
  if (path.startsWith("/me/playlists")) return Response.json({ items: [], next: null });
  if (path.startsWith("/search")) return Response.json({ tracks: { items: [{ id: "t1", uri: "spotify:track:t1", name: "Harbour Lights", artists: [{ name: "The Tides" }], album: { name: "A", images: [] }, duration_ms: 1000 }] } });
  if (path.startsWith("/me/player/devices")) return Response.json({ devices: [{ id: "d1", name: "PC", type: "Computer", is_active: true, is_restricted: false, volume_percent: 40 }] });
  if (path === "/me/player?additional_types=episode") return Response.json({ is_playing: true, item: { uri: "spotify:track:p1", name: "Picked" }, context: null });
  return new Response(null, { status: 204 });
};
after(() => { globalThis.fetch = realFetch; });

const app = express();
app.use(express.json());
app.use("/api", createSpotifyRouter({ cfg: {} }));
const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
after(() => server.close());
const base = `http://127.0.0.1:${server.address().port}/api/spotify`;
const post = (path, body) => realFetch(`${base}/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) });

test("each button is the Spotify call it should be", async () => {
  assert.deepEqual(await (await post("volume", { percent: 140 })).json(), { volumePercent: 100 });
  assert.deepEqual(calls.at(-1), ["PUT", "/me/player/volume?volume_percent=100", null]);
  assert.equal((await post("shuffle", { on: true })).status, 200);
  assert.deepEqual(calls.at(-1), ["PUT", "/me/player/shuffle?state=true", null]);
  assert.equal((await post("transfer", { deviceId: "d1" })).status, 200);
  assert.deepEqual(calls.at(-1), ["PUT", "/me/player", { device_ids: ["d1"], play: true }]);
  assert.deepEqual(await (await realFetch(`${base}/liked?uri=spotify:track:t1`)).json(), { uri: "spotify:track:t1", liked: true });
  assert.equal((await post("like", { uri: "spotify:track:t1", liked: false })).status, 200);
  assert.deepEqual(calls.at(-1), ["DELETE", "/me/tracks?ids=t1", null]);
  assert.equal((await post("like", { uri: "spotify:episode:e1", liked: true })).status, 400, "only a track is liked");
});

test("a free text plays his playlist by that name, else the track it names best", async () => {
  const r = await post("playText", { q: "harbour lights" });
  assert.deepEqual(await r.json(), { status: "ok", played: "Harbour Lights — The Tides" });
  assert.deepEqual(calls.at(-1)[2], { uris: ["spotify:track:t1"] });
});

test("a track Kepler picked is rated 1 to 10 and the player read carries it; a track he did not pick is not", async () => {
  insertMusicBatch({ kind: "radio", recs: [{ trackId: "p1", uri: "spotify:track:p1", name: "Picked", artistName: "A", reason: "close to Dorothy" }] });
  assert.equal((await post("rate", { uri: "spotify:track:p1", rating: 11 })).status, 400);
  assert.equal((await post("rate", { uri: "spotify:track:zz", rating: 5 })).status, 404);
  assert.equal((await (await post("rate", { uri: "spotify:track:p1", rating: 8 })).json()).rating, 8);
  const p = await (await realFetch(`${base}/playback`)).json();
  assert.deepEqual([p.pick.rating, p.pick.reason, p.radio.on, p.radio.fixed.includes("Country")], [8, "close to Dorothy", false, true]);
  assert.deepEqual(p.here, { name: os.hostname(), deviceId: null }, "this PC offered: its Spotify is not among the devices");
  assert.equal((await (await post("rate", { uri: "spotify:track:p1", rating: null })).json()).rating, null, "taken back");
  assert.equal((await post("radio/genres", { genres: "Country", custom: [] })).status, 400);
});

test("an account without Premium hears so, not a 500", async () => {
  premium = false;
  const r = await post("volume", { percent: 50 });
  assert.equal(r.status, 403);
  assert.equal((await r.json()).error, "PREMIUM_REQUIRED");
  premium = true;
});
