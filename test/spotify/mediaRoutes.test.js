// The Media station's routes (api/spotify.js, 2026-11-20): his playlists sorted by kind, a playlist's tracks with his
// likes and why Kepler picked each, a track added once, any playlist of his deleted but the radio's while it plays,
// playing from a track or shuffled, a search without Spotify's hidden playlists, a draft's refusals. Spotify itself
// stubbed (fetch), the tokens in the in-memory database.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { upsertSpotifyTokens, setMeta, savePlaylistPicks } from "../../core/db.js";
import createSpotifyRouter from "../../api/spotify.js";

upsertSpotifyTokens({ accessToken: "a", refreshToken: "r", expiresAt: new Date(Date.now() + 3600_000).toISOString(), scope: "playlist-modify-private user-library-read" });
setMeta("music:radio", JSON.stringify({ playlist: { id: "radio1", uri: "spotify:playlist:radio1" }, on: true, genres: [], custom: [] }));

const pl = (id, name, ownerId, description = "", total = 3) => ({ id, uri: `spotify:playlist:${id}`, name, description, owner: { id: ownerId, display_name: ownerId }, tracks: { total }, public: false, images: [] });
const PLAYLISTS = [
  pl("radio1", "Kepler Radio", "owner", "Kepler-curated playlist — the next song always"),
  pl("j1", "Sunday Oldies", "owner", "Kepler-curated playlist — Oldies · 12 tracks · &quot;keine Balladen&quot;"),
  pl("m1", "Autofahrt", "owner"),
  pl("f1", "French Touch", "marc"),
  pl("s1", "All Out 80s", "spotify"),
];
const track = (id, name) => ({ id, uri: `spotify:track:${id}`, name, duration_ms: 200000, artists: [{ name: "A" }], album: { name: "Al", images: [{ url: "https://i.scdn.co/image/x" }] } });
const calls = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  if (!String(url).startsWith("https://api.spotify.com/v1")) return realFetch(url, init);
  const path = String(url).slice("https://api.spotify.com/v1".length), method = init.method ?? "GET";
  calls.push([method, path, init.body ? JSON.parse(init.body) : null]);
  if (path === "/me") return Response.json({ id: "owner" });
  if (path.startsWith("/me/playlists")) return Response.json({ items: PLAYLISTS, next: null });
  if (path.startsWith("/me/tracks/contains")) return Response.json(new URL(`http://x${path}`).searchParams.get("ids").split(",").map((id) => id === "t2"));
  if (path.startsWith("/me/tracks?limit=1")) return Response.json({ total: 126, items: [] });
  if (path.startsWith("/playlists/s1/tracks")) return Response.json({ error: { status: 404, message: "Not found" } }, { status: 404 });
  if (path.startsWith("/playlists/j1/tracks") && method === "GET") return Response.json({ total: 2, next: null, items: [{ track: track("t1", "September") }, { track: track("t2", "Africa") }] });
  if (path.startsWith("/playlists/") && method === "POST") return Response.json({ snapshot_id: "s" });
  if (path.startsWith("/playlists/") && path.endsWith("/followers") && method === "DELETE") return new Response(null, { status: 200 });
  if (path.startsWith("/playlists/radio1/tracks") && method === "GET") return Response.json({ total: 3, next: null, items: [{ track: track("t1", "September") }, { track: track("t2", "Africa") }, { track: track("t3", "Rosanna") }] });
  if (path === "/me/player?additional_types=episode") return Response.json({ is_playing: true, context: { uri: "spotify:playlist:radio1" }, item: track("t1", "September"), device: { id: "d1", name: "PC" } });
  if (path === "/me/player/devices") return Response.json({ devices: [{ id: "d1", name: "PC", is_active: true }] });
  if (path.startsWith("/me/player/play") || path.startsWith("/me/player/shuffle")) return new Response(null, { status: 204 });
  if (path.startsWith("/search")) return Response.json({ tracks: { items: [track("t9", "One More Time")] }, artists: { items: [] }, albums: { items: [] }, playlists: { items: [null, { id: "p9", uri: "spotify:playlist:p9", name: "This Is Daft Punk", owner: { display_name: "Spotify" }, tracks: { total: 50 }, images: [] }] } });
  throw new Error(`no stub for ${method} ${path}`);
};
after(() => { globalThis.fetch = realFetch; });

const app = express();
app.use(express.json());
app.use("/api", createSpotifyRouter({ cfg: {} }));
const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
after(() => server.close());
const base = `http://127.0.0.1:${server.address().port}/api/spotify`;
const ask = (method, path, body) => realFetch(`${base}/${path}`, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });

test("the library sorts his playlists by kind and reads Spotify's escaped description", async () => {
  const lib = await (await ask("GET", "library")).json();
  assert.deepEqual(lib.playlists.map((p) => [p.id, p.kind]), [["radio1", "radio"], ["j1", "kepler"], ["m1", "mine"], ["f1", "followed"], ["s1", "spotify"]]);
  assert.equal(lib.likedTotal, 126);
  assert.equal(lib.scopes.modifyPublic, false, "the new scope comes with a reconnect");
  assert.match(lib.playlists[1].description, /"keine Balladen"/);
});

test("a playlist's tracks carry his likes and why Kepler picked them; one Spotify keeps back says so", async () => {
  savePlaylistPicks("j1", [{ trackId: "t1", genre: "Oldies", reason: "Läuft bei dir sonntags oft" }]);
  const page = await (await ask("GET", "playlists/j1/tracks?offset=0&kepler=1")).json();
  assert.deepEqual(page.tracks.map((t) => [t.id, t.liked, t.reason, t.genre]), [["t1", false, "Läuft bei dir sonntags oft", "Oldies"], ["t2", true, null, null]]);
  assert.equal(page.tracks[0].durationMs, 200000);
  const kept = await ask("GET", "playlists/s1/tracks");
  assert.equal(kept.status, 404);
  assert.equal((await kept.json()).error, "NO_TRACKS");
});

test("a track already in the playlist is not added twice", async () => {
  calls.length = 0;
  const r = await (await ask("POST", "playlists/j1/tracks", { uris: ["spotify:track:t2", "spotify:track:t7"] })).json();
  assert.deepEqual(r, { added: 1, already: 1 });
  assert.deepEqual(calls.find(([m, p]) => m === "POST" && p === "/playlists/j1/tracks")?.[2], { uris: ["spotify:track:t7"] });
  assert.equal((await ask("POST", "playlists/j1/tracks", { uris: ["spotify:episode:e1"] })).status, 400);
});

test("any playlist of his can go — but not the radio's while it plays", async () => {
  assert.equal((await ask("DELETE", "playlists/m1")).status, 200, "his own, not only Kepler's");
  assert.equal((await ask("DELETE", "playlists/f1")).status, 200, "one he follows: unfollowed");
  const radio = await ask("DELETE", "playlists/radio1");
  assert.equal(radio.status, 409);
  assert.equal((await radio.json()).error, "RADIO_ON");
  assert.equal((await ask("DELETE", "playlists/nope")).status, 404);
});

test("play from a track of a playlist; Play in order, Shuffle from a random place", async () => {
  calls.length = 0;
  await ask("POST", "play", { contextUri: "spotify:playlist:j1", offsetUri: "spotify:track:t2" });
  assert.deepEqual(calls.find(([, p]) => p.startsWith("/me/player/play"))[2], { context_uri: "spotify:playlist:j1", offset: { uri: "spotify:track:t2" } });
  assert.ok(!calls.some(([, p]) => p.startsWith("/me/player/shuffle")), "a row's play leaves shuffle as it is");
  calls.length = 0;
  await ask("POST", "play", { contextUri: "spotify:playlist:j1", shuffle: true, total: 40 });
  const pos = calls.find(([, p]) => p.startsWith("/me/player/play"))[2].offset.position;
  assert.ok(pos >= 0 && pos < 40);
  assert.ok(calls.some(([, p]) => p === "/me/player/shuffle?state=true&device_id=d1"));
  calls.length = 0;
  await ask("POST", "play", { contextUri: "spotify:playlist:j1", shuffle: false, total: 40 });
  assert.equal(calls.find(([, p]) => p.startsWith("/me/player/play"))[2].offset, undefined);
  assert.ok(calls.some(([, p]) => p === "/me/player/shuffle?state=false&device_id=d1"));
});

test("the search leaves out the playlists Spotify hides (null)", async () => {
  const r = await (await ask("GET", "search?q=daft%20punk")).json();
  assert.deepEqual(r.playlists.map((p) => p.id), ["p9"]);
  assert.equal(r.tracks[0].name, "One More Time");
  assert.equal((await ask("GET", "search?q=")).status, 400);
});

test("a draft needs a genre or words, and 5 to 100 tracks; an unknown one is gone", async () => {
  assert.equal((await ask("POST", "drafts", { genres: [], words: "", count: 30 })).status, 400);
  assert.equal((await ask("POST", "drafts", { genres: ["Pop"], count: 3 })).status, 400);
  assert.equal((await ask("POST", "drafts", { genres: ["Pop"], count: 101 })).status, 400);
  assert.equal((await ask("GET", "drafts/nope")).status, 404);
});

test("the radio's queue: the one on and the ones ahead, each with his like", async () => {
  const q = await (await ask("GET", "radio/queue")).json();
  assert.equal(q.on, true);
  assert.equal(q.now.uri, "spotify:track:t1");
  assert.deepEqual(q.ahead.map((t) => [t.uri, t.liked]), [["spotify:track:t2", true], ["spotify:track:t3", false]]);
});
