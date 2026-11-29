// A playlist Kepler builds (integrations/spotify/drafts.js) and the curator under it (recommender.js): the draft fills
// in rounds with each track's genre and why, × puts a spare in the dropped one's place, Save makes a tagged playlist and
// keeps why each track is there. recommendTracks takes the picks in the curator's order however the searches finish.
// Spotify is a stub (fetch), the curator a fake.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { upsertSpotifyTokens, readPlaylistPicks } from "../../core/db.js";
import { startDraft, readDraft, dropFromDraft, saveDraft, requestOf } from "../../integrations/spotify/drafts.js";
import { recommendTracks } from "../../integrations/spotify/recommender.js";

upsertSpotifyTokens({ accessToken: "a", refreshToken: "r", expiresAt: new Date(Date.now() + 3600_000).toISOString(), scope: "playlist-modify-private" });

const made = { playlist: null, added: [] };
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  if (!String(url).startsWith("https://api.spotify.com/v1")) return realFetch(url, init);
  const u = new URL(String(url)), path = u.pathname.replace("/v1", ""), method = init.method ?? "GET";
  const body = init.body ? JSON.parse(init.body) : null;
  if (path === "/me") return Response.json({ id: "owner" });
  if (path === "/users/owner/playlists") { made.playlist = body; return Response.json({ id: "new1", uri: "spotify:playlist:new1", name: body.name, external_urls: { spotify: "https://open.spotify.com/playlist/new1" } }); }
  if (path === "/playlists/new1/tracks" && method === "POST") { made.added.push(...body.uris); return Response.json({ snapshot_id: "s" }); }
  // The search: the track the query names, by the artist it names — the later ones answer first.
  if (path === "/search") {
    const q = u.searchParams.get("q"), title = /track:"([^"]+)"/.exec(q)?.[1], artist = /artist:"([^"]+)"/.exec(q)?.[1];
    const n = Number(/(\d+)/.exec(title ?? "")?.[1] ?? 0);
    await new Promise((r) => setTimeout(r, 40 - (n % 8) * 5));
    const items = title && !title.startsWith("Ghost") ? [{ id: `id${title}`, uri: `spotify:track:id${title.replace(/\s/g, "")}`, name: title, artists: [{ name: artist }], album: { name: "Album", images: [] }, duration_ms: 180000, popularity: 50 }] : [];
    return Response.json({ tracks: { items } });
  }
  throw new Error(`no stub for ${method} ${path}`);
};
after(() => { globalThis.fetch = realFetch; });

// The curator: `count` picks numbered on, every third of them for Rock, each with its why; a name the first time.
let next = 0;
const curator = async ({ count }) => ({
  picks: Array.from({ length: count }, () => { const n = ++next; return { artist: `Artist ${n}`, title: `Song ${n}`, genre: n % 3 ? "Pop" : "Rock", why: `weil ${n}` }; }),
  name: "Sonntagsmix",
});
const recommend = (opts) => recommendTracks({ ...opts, curator });
const settled = async (id) => { for (let i = 0; i < 200 && readDraft(id).status === "picking"; i++) await new Promise((r) => setTimeout(r, 10)); return readDraft(id); };

test("the curator's picks are taken in its order, however the searches finish; the rest are spares", async () => {
  next = 0;
  const heard = [];
  const r = await recommendTracks({ request: "Pop", count: 6, curator, onTrack: (t) => heard.push(t.name) });
  assert.deepEqual(heard, ["Song 1", "Song 2", "Song 3", "Song 4", "Song 5", "Song 6"]);
  assert.deepEqual(r.tracks.map((t) => t.name), heard);
  assert.equal(r.spares.length, 3, "asked for 1.4 × 6 = 9, the 3 beyond the count kept");
  assert.equal(r.name, "Sonntagsmix");
  assert.equal(r.tracks[2].suggestedAs.genre, "Rock");
});

test("a draft fills in rounds to its count, each track with its genre and why, and is named", async () => {
  next = 0;
  const d0 = startDraft({ genres: ["Pop", "Rock"], count: 30, words: "keine Balladen" }, { recommend });
  assert.equal(d0.status, "picking");
  const d = await settled(d0.id);
  assert.equal(d.status, "ready");
  assert.equal(d.tracks.length, 30);
  assert.equal(new Set(d.tracks.map((t) => t.id)).size, 30, "no track twice across the rounds");
  assert.equal(d.name, "Sonntagsmix");
  assert.deepEqual([d.tracks[0].genre, d.tracks[0].reason], ["Pop", "weil 1"]);
  assert.match(requestOf({ genres: ["Pop", "Rock"], words: "keine Balladen" }), /Pop, Rock — spread the playlist over all of them\. In his words: keine Balladen/);
});

test("× takes a track out and puts a spare in its place; Save makes a tagged playlist and keeps why", async () => {
  next = 0;
  const { id } = startDraft({ genres: ["Pop"], count: 5 }, { recommend });
  const d = await settled(id);
  const gone = d.tracks[1];
  const after1 = dropFromDraft(id, gone.uri);
  assert.equal(after1.tracks.length, 5);
  assert.ok(!after1.tracks.some((t) => t.uri === gone.uri));
  assert.equal(after1.tracks[1].name, "Song 6", "the first spare, in the dropped one's place");
  const saved = await saveDraft(id, { name: "Mein Mix" });
  assert.equal(saved.status, "saved");
  assert.equal(made.playlist.name, "Mein Mix");
  assert.match(made.playlist.description, /^Kepler-curated playlist — Pop · 5 tracks/);
  assert.deepEqual(made.added, after1.tracks.map((t) => t.uri));
  assert.equal(readPlaylistPicks("new1").length, 5);
  assert.throws(() => dropFromDraft(id, after1.tracks[0].uri), /already saved/);
});

test("a draft not ready yet is not saved", async () => {
  next = 0;
  let release;
  const slow = (opts) => new Promise((r) => { release = () => r(recommend(opts)); });
  const { id } = startDraft({ genres: ["Pop"], count: 5 }, { recommend: slow });
  await assert.rejects(saveDraft(id), /not ready/);
  release();
  assert.equal((await settled(id)).status, "ready");
});
