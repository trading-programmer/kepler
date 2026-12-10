// Kepler Radio (integrations/spotify/radio.js): a playlist that runs on — picks wait ahead of the one playing, the
// played ones leave it behind him, the genres he picked bend the next ones. Spotify is a stub with a player and the
// playlist (fetch); the curator a fake that hands back numbered tracks; core/db.js in memory under node --test.
import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { upsertSpotifyTokens, insertMusicBatch, getMusicBatch, deleteMeta } from "../../core/db.js";
import { startRadio, radioTick, setRadioGenres, radioView, moreRadio, freshRadio, nextLane } from "../../integrations/spotify/radio.js";

upsertSpotifyTokens({ accessToken: "a", refreshToken: "r", expiresAt: new Date(Date.now() + 3600_000).toISOString(), scope: "playlist-modify-private" });

let spotify, calls;
const PL = "spotify:playlist:pl1";
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  if (!String(url).startsWith("https://api.spotify.com/v1")) return realFetch(url, init);
  const path = String(url).slice("https://api.spotify.com/v1".length), method = init.method ?? "GET";
  const body = init.body ? JSON.parse(init.body) : null;
  calls.push(`${method} ${path.split("?")[0]}`);
  const s = spotify, p = s.player;
  if (path === "/me") return Response.json({ id: "owner" });
  if (path.startsWith("/me/playlists")) return Response.json({ items: s.made ? [{ id: "pl1", uri: PL, name: "Kepler Radio", description: "", tracks: { total: s.tracks.length } }] : [], next: null });
  if (path === "/users/owner/playlists") { s.made = true; return Response.json({ id: "pl1", uri: PL, name: body.name, external_urls: { spotify: "https://open.spotify.com/playlist/pl1" } }); }
  if (path.startsWith("/playlists/pl1/tracks")) {
    if (method === "GET") return Response.json({ items: s.tracks.map((uri) => ({ track: { id: uri.split(":")[2], uri, name: uri, artists: [{ name: "x" }] } })), next: null });
    if (method === "POST") { s.tracks.push(...body.uris); return Response.json({ snapshot_id: "s" }); }
    if (method === "DELETE") { const gone = new Set(body.tracks.map((t) => t.uri)); s.tracks = s.tracks.filter((u) => !gone.has(u)); return Response.json({ snapshot_id: "s" }); }
  }
  if (path === "/me/player/devices") return Response.json({ devices: [{ id: "d1", name: "PC", is_active: true }] });
  if (path.startsWith("/me/player/play")) { Object.assign(p, { context: body.context_uri, track: s.tracks[body.offset?.position ?? 0], playing: true }); return new Response(null, { status: 204 }); }
  if (path.startsWith("/me/player/shuffle")) { p.shuffle = /state=true/.test(path); return new Response(null, { status: 204 }); }
  if (path === "/me/player?additional_types=episode") return p.track ? Response.json({ is_playing: p.playing, shuffle_state: p.shuffle, context: p.context ? { uri: p.context } : null, item: { uri: p.track, name: "t" }, device: { id: "d1" } }) : new Response(null, { status: 204 });
  throw new Error(`no stub for ${method} ${path}`);
};
after(() => { globalThis.fetch = realFetch; });

// The curator: `count` new tracks, numbered on; what it was asked, kept.
let made = 0;
const asked = [];
const pick = async ({ kind, count, genres }) => {
  asked.push({ kind, count, genres });
  const recs = Array.from({ length: count }, () => { const id = `n${++made}`; return { trackId: id, uri: `spotify:track:${id}`, name: id, artistName: `artist ${id}` }; });
  return getMusicBatch(insertMusicBatch({ kind, recs }));
};
const at = (i) => { spotify.player.track = spotify.tracks[i]; };

beforeEach(() => {
  deleteMeta("music:radio");
  spotify = { made: false, tracks: [], player: { shuffle: true } };
  calls = [];
  asked.length = 0;
});

test("started, it makes its playlist, picks first when nothing waits, and plays from its first track with shuffle off", async () => {
  assert.deepEqual(await startRadio({ pick }), { played: "Kepler Radio" });
  assert.deepEqual(asked, [{ kind: "radio", count: 8, genres: [] }]);
  assert.equal(spotify.tracks.length, 8);
  assert.deepEqual([spotify.player.context, spotify.player.track, spotify.player.shuffle], [PL, spotify.tracks[0], false]);
  assert.equal(radioView().on, true);
  assert.equal(getMusicBatch(1).playlistId, "pl1"); // its picks are the playlist's: the Music page's Play all plays them
});

test("as he listens, the played ones leave it behind him (five kept) and it picks again when fewer than three wait", async () => {
  await startRadio({ pick });
  spotify.tracks.push(...Array.from({ length: 6 }, (_, i) => `spotify:track:old${i}`)); // 14 in all
  at(12); // the thirteenth of fourteen: one ahead
  const rev = radioView().rev;
  assert.deepEqual(await radioTick({ pick }), { ahead: 1 });
  assert.equal(asked.length, 2, "one ahead: picked again");
  assert.equal(asked[1].count, 7);
  assert.ok(radioView().rev > rev, "its playlist changed: the station reads it again");
  assert.equal(spotify.tracks.indexOf(spotify.player.track), 5, "five played ones kept behind him");
  assert.equal(spotify.tracks.length - spotify.tracks.indexOf(spotify.player.track) - 1, 8);
  calls.length = 0;
  assert.deepEqual(await radioTick({ pick }), { ahead: 8 });
  assert.equal(asked.length, 2, "eight ahead: nothing picked");
});

test("something else playing turns it off; its playlist played from Spotify itself turns it on", async () => {
  assert.equal(await radioTick({ pick }), null);
  assert.deepEqual(calls, [], "no playlist yet: nothing read");
  await startRadio({ pick });
  spotify.player.context = "spotify:album:other";
  assert.equal(await radioTick({ pick }), null);
  assert.equal(radioView().on, false);
  spotify.player.context = PL;
  assert.deepEqual(await radioTick({ pick }), { ahead: 7 });
  assert.equal(radioView().on, true);
});

test("started again, it goes on after the last song he heard: the heard ones are dropped", async () => {
  await startRadio({ pick });
  at(1);
  await radioTick({ pick });
  spotify.player.context = "spotify:album:other";
  await radioTick({ pick }); // off
  const waiting = spotify.tracks.slice(2);
  await startRadio({ pick });
  assert.deepEqual(spotify.tracks, waiting, "six still wait: nothing picked");
  assert.equal(spotify.player.track, waiting[0]);
});

test("new genres: the next song stays, the rest ahead make way, and the next picks are for them", async () => {
  await startRadio({ pick });
  const [, next] = spotify.tracks;
  const view = await setRadioGenres({ genres: ["Country", "Sea shanties"], custom: ["Sea shanties"] }, { pick });
  assert.deepEqual([view.genres, view.custom, view.fixed.includes("Country")], [["Country", "Sea shanties"], ["Sea shanties"], true]);
  await new Promise((r) => setTimeout(r, 20)); // the nudge it left running
  assert.equal(spotify.tracks[1], next);
  assert.deepEqual(asked.at(-1), { kind: "radio", count: 7, genres: ["Country"] }); // one lane a round, the first first
  assert.equal(spotify.tracks.length, 9);
});

test("each round of picks stays in one of his genres, the next round moves on to the next", async () => {
  await startRadio({ pick });
  await setRadioGenres({ genres: ["Country", "Sea shanties", "Jazz"], custom: ["Sea shanties"] }, { pick });
  await new Promise((r) => setTimeout(r, 20));
  for (let i = 0; i < 3; i++) await moreRadio({ count: 5, pick });
  assert.deepEqual(asked.slice(-4).map((a) => a.genres), [["Country"], ["Sea shanties"], ["Jazz"], ["Country"]]);
  assert.equal(nextLane([], "Jazz"), null, "no genres: his taste, as before");
  assert.equal(nextLane(["Pop", "Rock"], "Jazz"), "Pop", "a lane he dropped: the first again");
});

test("picks made for genres he changed meanwhile are dropped: started, it picks once more for his new ones", async () => {
  let release;
  const slow = async (opts) => { if (!release) await new Promise((r) => { release = r; }); return pick(opts); };
  const starting = startRadio({ pick: slow });
  await new Promise((r) => setTimeout(r, 20));
  await setRadioGenres({ genres: ["Jazz"], custom: [] }, { pick });
  release();
  await starting;
  assert.deepEqual(asked.map((a) => a.genres), [[], ["Jazz"]]);
  assert.equal(spotify.tracks.length, 8, "only the Jazz picks went in");
  assert.equal(spotify.player.track, spotify.tracks[0]);
});

// By hand: more onto its end whether it plays or not; new picks for what waits.
test("five more by hand go onto its end, playing or not", async () => {
  await startRadio({ pick });
  asked.length = 0;
  const from = made; // the curator's numbers run on across the tests
  assert.deepEqual(await moreRadio({ count: 5, pick }), { added: 5 });
  assert.deepEqual(asked, [{ kind: "radio", count: 5, genres: [] }]);
  assert.equal(spotify.tracks.length, 13);
  assert.deepEqual(spotify.tracks.slice(-5), [1, 2, 3, 4, 5].map((i) => `spotify:track:n${from + i}`));
});

test("new picks while it plays: the song on and the next stay, the rest goes, the rest picked anew", async () => {
  await startRadio({ pick });
  at(1); // the second plays
  await radioTick({ pick }); // where he is (no fill: six wait)
  const [first, now, next] = spotify.tracks;
  asked.length = 0;
  const r = await freshRadio({ pick });
  assert.deepEqual(r, { dropped: 5, added: 7 });
  assert.deepEqual(asked, [{ kind: "radio", count: 7, genres: [] }]);
  assert.deepEqual(spotify.tracks.slice(0, 3), [first, now, next], "the one heard, the one on and the next stay");
  assert.equal(spotify.tracks.length, 10);
});

test("new picks while it is off: what was not heard yet goes, eight picked anew", async () => {
  await startRadio({ pick });
  at(1);
  await radioTick({ pick }); // heard up to the second
  spotify.player.context = "spotify:album:other"; // now something else plays
  await radioTick({ pick });
  assert.equal(radioView().on, false);
  const heard = spotify.tracks.slice(0, 2);
  asked.length = 0;
  assert.deepEqual(await freshRadio({ pick }), { dropped: 6, added: 8 });
  assert.deepEqual(spotify.tracks.slice(0, 2), heard, "the heard ones stay (a start trims them)");
  assert.equal(spotify.tracks.length, 10);
});
