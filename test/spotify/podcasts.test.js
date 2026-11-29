// Podcasts in the Media station (integrations/spotify/podcasts.js, api/spotify.js): his shows read with their latest
// episodes — Spotify's null entries left out —, new = the last 14 days, not started and not marked heard, started and
// not finished = Continue listening; heard is Kepler's own; an episode plays from where he stopped; the player reads an
// episode with its show; the search finds podcasts. Spotify stubbed (fetch), the tokens in the in-memory database.
import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { upsertSpotifyTokens, setEpisodesHeard, readHeardEpisodeIds } from "../../core/db.js";
import createSpotifyRouter from "../../api/spotify.js";
import { podcasts, viewOf, podcastSummary, resetPodcastsForTests } from "../../integrations/spotify/podcasts.js";

upsertSpotifyTokens({ accessToken: "a", refreshToken: "r", expiresAt: new Date(Date.now() + 3600_000).toISOString(), scope: "user-library-read user-library-modify user-read-playback-position" });

const day = (n) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
const ep = (id, n, resume = 0, played = false) => ({ id, uri: `spotify:episode:${id}`, name: `Episode ${id}`, description: "  about\n  it ", release_date: day(n), duration_ms: 3_600_000, images: [{ url: "big" }, { url: "mid" }, { url: "small" }], resume_point: { resume_position_ms: resume, fully_played: played } });
const SHOWS = [
  { id: "s1", uri: "spotify:show:s1", name: "Lage der Nation", publisher: "Banse", images: [{ url: "b" }, { url: "m" }], total_episodes: 500, description: "Politik" },
  { id: "s2", uri: "spotify:show:s2", name: "Gemischtes Hack", publisher: "Spotify", images: [], total_episodes: 380 },
];
const EPISODES = {
  s1: [ep("a1", 1), null, ep("a2", 3, 600_000), ep("a3", 20)],
  s2: [ep("b1", 0), ep("b2", 2, 0, true), null],
};
const calls = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  if (!String(url).startsWith("https://api.spotify.com/v1")) return realFetch(url, init);
  const path = String(url).slice("https://api.spotify.com/v1".length), method = init.method ?? "GET";
  calls.push([method, path, init.body ? JSON.parse(init.body) : null]);
  if (path.startsWith("/me/shows?limit")) return Response.json({ items: SHOWS.map((show) => ({ show })), next: null });
  if (path.startsWith("/me/shows?ids=")) return new Response(null, { status: 200 });
  const m = /^\/shows\/(\w+)\/episodes/.exec(path);
  if (m) return Response.json({ items: EPISODES[m[1]], total: EPISODES[m[1]].length, next: null });
  if (path === "/me/player?additional_types=episode") return Response.json({ is_playing: true, progress_ms: 90_000, device: { id: "d1", name: "Phone" }, item: { type: "episode", uri: "spotify:episode:a2", name: "Episode a2", duration_ms: 3_600_000, images: [{ url: "ep-img" }], show: { name: "Lage der Nation", images: [] } } });
  if (path.startsWith("/me/player/seek")) return new Response(null, { status: 204 });
  if (path === "/me/player/devices") return Response.json({ devices: [{ id: "d1", name: "Phone", is_active: true }] });
  if (path.startsWith("/me/player/play")) return new Response(null, { status: 204 });
  if (path.startsWith("/search")) return Response.json({ shows: { items: [null, SHOWS[0]] }, episodes: { items: [ep("x1", 4)] } });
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

beforeEach(() => { resetPodcastsForTests(); setEpisodesHeard([...readHeardEpisodeIds()], false); calls.length = 0; });

test("new is the last 14 days, not started, not heard; started and open is Continue listening; nulls are gone", async () => {
  const v = await podcasts();
  assert.deepEqual(v.newEpisodes.map((e) => e.id), ["b1", "a1"], "a2 started, a3 too old, b2 played");
  assert.deepEqual(v.continueListening.map((e) => e.id), ["a2"]);
  assert.deepEqual(v.shows.map((s) => [s.name, s.newCount]), [["Gemischtes Hack", 1], ["Lage der Nation", 1]]);
  assert.equal(v.newEpisodes[1].description, "about it");
  assert.equal(v.newEpisodes[1].imageUrl, "mid", "the middle of Spotify's sizes");
  assert.deepEqual(podcastSummary(), { newCount: 2, shows: ["Gemischtes Hack", "Lage der Nation"] });
});

test("an episode marked heard leaves New and Continue listening, and comes back when taken back", async () => {
  await podcasts();
  assert.equal((await ask("POST", "podcasts/heard", { ids: ["a1", "a2"], heard: true })).status, 200);
  let v = await (await ask("GET", "podcasts")).json();
  assert.deepEqual([v.newEpisodes.map((e) => e.id), v.continueListening.length], [["b1"], 0]);
  await ask("POST", "podcasts/heard", { ids: ["a1"], heard: false });
  v = await (await ask("GET", "podcasts")).json();
  assert.deepEqual(v.newEpisodes.map((e) => e.id), ["b1", "a1"]);
  assert.equal((await ask("POST", "podcasts/heard", { ids: ["../x"], heard: true })).status, 400);
});

test("the shows are read once for ten minutes; ?fresh=1 reads Spotify again", async () => {
  await podcasts();
  const reads = () => calls.filter(([, p]) => p.startsWith("/me/shows?limit")).length;
  await ask("GET", "podcasts");
  assert.equal(reads(), 1);
  await ask("GET", "podcasts?fresh=1");
  assert.equal(reads(), 2);
});

test("a show up close marks heard episodes; follow and unfollow are Spotify's", async () => {
  setEpisodesHeard(["a3"], true);
  await podcasts();
  const d = await (await ask("GET", "podcasts/shows/s1")).json();
  assert.deepEqual(d.episodes.map((e) => [e.id, e.heard]), [["a1", false], ["a2", false], ["a3", true]]);
  assert.equal(d.show.followed, true);
  await ask("POST", "podcasts/follow", { id: "s2", on: false });
  assert.ok(calls.some(([m, p]) => m === "DELETE" && p === "/me/shows?ids=s2"));
  assert.equal((await ask("POST", "podcasts/follow", { id: "s2", on: "yes" })).status, 400);
});

test("an episode plays from where he stopped; the player reads it with its show; ↺15 seeks back", async () => {
  await ask("POST", "play", { uris: ["spotify:episode:a2"], positionMs: 600_000 });
  assert.deepEqual(calls.find(([, p]) => p.startsWith("/me/player/play"))[2], { uris: ["spotify:episode:a2"], position_ms: 600_000 });
  const p = await (await ask("GET", "playback")).json();
  assert.deepEqual([p.state.itemType, p.state.trackName, p.state.artistName, p.state.albumImageUrl], ["episode", "Episode a2", "Lage der Nation", "ep-img"]);
  calls.length = 0;
  await ask("POST", "seek", { deltaMs: -15000 });
  assert.ok(calls.some(([m, p]) => m === "PUT" && p === "/me/player/seek?position_ms=75000&device_id=d1"));
  assert.equal((await ask("POST", "seek", {})).status, 400);
});

test("the search finds podcasts and their episodes, Spotify's nulls left out", async () => {
  const r = await (await ask("GET", "search?q=lage")).json();
  assert.deepEqual(r.shows.map((s) => s.name), ["Lage der Nation"]);
  assert.deepEqual(r.episodes.map((e) => e.id), ["x1"]);
});

test("viewOf: an episode released today with no resume point is new; one without a date never", () => {
  const c = { shows: [{ id: "s", name: "S" }], episodes: [{ id: "e1", showId: "s", releaseDate: day(0), resumeMs: 0 }, { id: "e2", showId: "s", releaseDate: null, resumeMs: 0 }], at: Date.now() };
  assert.deepEqual(viewOf(c, { heard: new Set() }).newEpisodes.map((e) => e.id), ["e1"]);
});
