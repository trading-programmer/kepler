// Kepler's discoveries (integrations/spotify/discover.js): what a batch takes, what becomes of each pick, what the
// curator learns from it. core/db.js is in memory under node --test; nothing here calls Spotify or Deezer.
import { test } from "node:test";
import assert from "node:assert/strict";
import db, { insertMusicBatch, getMusicBatch, insertSpotifyListensMany } from "../../core/db.js";
import { batchPicker, verdictOf, verdictSummary, seedArtists, settleRecs, discoverStats, colistenCandidates, lastfmCandidates, lastfmSeeds } from "../../integrations/spotify/discover.js";
import { extractJsonArray } from "../../integrations/spotify/recommender.js";

const DAY = 86_400_000;
const hit = (id, artist, artistId = `a-${artist}`) => ({ id, uri: `spotify:track:${id}`, name: `Song ${id}`, artistName: artist, artists: [artist], artistIds: [artistId], albumName: "A", albumImageUrl: null });

test("a batch takes nothing he played or was offered, one track per artist, few from artists he knows", () => {
  // t-disliked: a song he disliked, offered before — the song stays out, its artist does not.
  const p = batchPicker({ target: 4, knownTracks: new Set(["t-known", "t-disliked"]), knownArtistIds: new Set(["a-Old Friend"]), knownCap: 1 });
  assert.equal(p.take(hit("t-known", "New One"), {}, "colisten"), false);          // played before
  assert.equal(p.take(hit("t1", "New One"), { reason: "Wie X", via: "X" }, "colisten"), true);
  assert.equal(p.take(hit("t2", "New One"), {}, "colisten"), false);                // one per artist
  assert.equal(p.take(hit("t-disliked", "Kaleo"), {}, "curator"), false);           // the disliked song …
  assert.equal(p.take(hit("t3", "Kaleo"), {}, "curator"), true);                    // … not its artist
  assert.equal(p.take(hit("t4", "Old Friend"), {}, "curator"), true);               // one he knows …
  assert.equal(p.take(hit("t5", "Old Friend 2", "a-Old Friend"), {}, "curator"), false); // … and no second
  assert.deepEqual(p.tracks.map((t) => [t.trackId, t.source, t.reason, t.artistId]), [["t1", "colisten", "Wie X", "a-New One"], ["t3", "curator", null, "a-Kaleo"], ["t4", "curator", null, "a-Old Friend"]]);

  // At most two via one artist of his: the batch spreads over his lanes.
  const q = batchPicker({ target: 10, knownTracks: new Set(), knownArtistIds: new Set(), knownCap: 2 });
  assert.deepEqual(["u1", "u2", "u3"].map((id) => q.take(hit(id, `Artist ${id}`), { via: "Sons of Legion" }, "colisten")), [true, true, false]);
  assert.equal(q.take(hit("u4", "Artist u4"), { via: "ATB" }, "colisten"), true);
});

test("a pick's verdict: his word, a save or two days make a hit; a week on, played, skipped or unheard", () => {
  const now = Date.parse("2026-10-10T12:00:00Z");
  const fresh = { createdAt: new Date(now - DAY).toISOString(), plays: 0, playDays: 0 };
  const old = { ...fresh, createdAt: new Date(now - 8 * DAY).toISOString() };
  assert.equal(verdictOf({ ...fresh, feedback: "dislike", savedAt: "x" }, { now }), "disliked");
  assert.equal(verdictOf({ ...fresh, feedback: "like" }, { now }), "hit");
  assert.equal(verdictOf({ ...fresh, savedAt: "x" }, { now }), "hit");
  assert.equal(verdictOf({ ...fresh, plays: 3, playDays: 2 }, { now }), "hit");
  assert.equal(verdictOf({ ...fresh, plays: 1, playDays: 1 }, { now }), null);     // still open
  assert.equal(verdictOf({ ...old, plays: 1, playDays: 1 }, { now }), "played");
  assert.equal(verdictOf(old, { now, batchPlayed: true }), "skipped");
  assert.equal(verdictOf(old, { now, batchPlayed: false }), "unheard");
  // On the radio a song is played once and skipped on a whim: what he did not rate says nothing (2026-11-02).
  assert.equal(verdictOf(old, { now, batchPlayed: true, radio: true }), "heard");
  assert.equal(verdictOf({ ...old, plays: 1, playDays: 1 }, { now, radio: true }), "heard");
  assert.equal(verdictOf({ ...old, savedAt: "x" }, { now, radio: true }), "hit");
});

test("a radio pick he played or skipped settles as heard, not as played or skipped", async () => {
  const start = Date.now() - 9 * DAY;
  const id = insertMusicBatch({ kind: "radio", recs: [hit("r1", "Radio One"), hit("r2", "Radio Two")].map((h) => ({ trackId: h.id, uri: h.uri, name: h.name, artistName: h.artistName, source: "curator" })) });
  db.prepare(`UPDATE music_recs SET createdAt = ? WHERE batchId = ?`).run(new Date(start).toISOString(), id);
  insertSpotifyListensMany([{ trackId: "r1", playedAt: new Date(start + DAY).toISOString(), artistName: "Radio One" }]);
  await settleRecs();
  assert.deepEqual(getMusicBatch(id).recs.map((r) => r.verdict), ["heard", "heard"]);
});

test("after a sync the picks carry his plays; a batch he played judges its silent tracks skipped", async () => {
  const at = (ms) => new Date(ms).toISOString();
  const start = Date.now() - 9 * DAY;
  const id = insertMusicBatch({ kind: "daily", recs: [hit("s1", "Played Twice"), hit("s2", "Silent"), hit("s3", "Once")].map((h) => ({ trackId: h.id, uri: h.uri, name: h.name, artistName: h.artistName, source: "colisten" })) });
  db.prepare(`UPDATE music_recs SET createdAt = ? WHERE batchId = ?`).run(at(start), id);
  insertSpotifyListensMany([
    { trackId: "s1", playedAt: at(start + DAY), artistName: "Played Twice" }, { trackId: "s1", playedAt: at(start + 3 * DAY), artistName: "Played Twice" },
    { trackId: "s3", playedAt: at(start + DAY + 3600_000), artistName: "Once" },
    { trackId: "s3", playedAt: at(start - DAY), artistName: "Once" },            // before the pick: not counted
  ]);
  await settleRecs();
  const recs = Object.fromEntries(getMusicBatch(id).recs.map((r) => [r.trackId, r]));
  assert.deepEqual([recs.s1.verdict, recs.s1.plays, recs.s1.playDays], ["hit", 2, 2]);
  assert.deepEqual([recs.s2.verdict, recs.s3.verdict, recs.s3.plays], ["skipped", "played", 1]);
  const stats = discoverStats();
  assert.equal(stats.bySource.colisten.hit >= 1, true);
  assert.ok(stats.hitRate > 0 && stats.hitRate <= 1);
});

test("the curator hears his verdicts, and the seeds follow the genres he picked and his hits", () => {
  const s = verdictSummary([
    { verdict: "hit", artistName: "A", name: "a" }, { verdict: "skipped", artistName: "B", name: "b" }, { verdict: "disliked", artistName: "C", name: "c" }, { verdict: null, artistName: "D", name: "d" },
  ]);
  assert.match(s, /Hits \(saved, liked or played on several days\): A — a/);
  assert.match(s, /Skipped .*: B — b/);
  assert.match(s, /Disliked \(that song, not its artist\): C — c/);
  assert.doesNotMatch(s, /D — d/);
  assert.equal(verdictSummary([]), "No verdicts on earlier picks yet.");
  // His ratings, newest first; an unrated pick is not among them.
  const rated = verdictSummary([{ rating: 9, verdict: "heard", artistName: "E", name: "e" }, { rating: null, verdict: "heard", artistName: "F", name: "f" }, { rating: 2, artistName: "G", name: "g" }]);
  assert.match(rated, /Their ratings, 1 to 10: 9\/10 E — e; 2\/10 G — g/);
  assert.doesNotMatch(rated, /F — f/);

  const taste = { profile: { topArtists: {
    short_term: [{ name: "Armin van Buuren", genres: ["trance"] }, { name: "Black Stone Cherry", genres: ["southern rock"] }],
    medium_term: [{ name: "ATB", genres: ["trance", "progressive trance"] }], long_term: [{ name: "AC/DC", genres: ["rock"] }],
  } } };
  assert.deepEqual(seedArtists(taste, [], ["trance"]).sort(), ["ATB", "Armin van Buuren"]);
  assert.equal(seedArtists(taste, [{ verdict: "hit", artistName: "Dorothy, Guest" }])[0], "Dorothy");
});

test("a curator's reply that corrects itself — a draft, its prose, the answer — is read as its answer, the last array", () => {
  const reply = [
    '[{"artist":"Muscadine Bloodline","title":"Dandelion","reason":"—","via":"—"}]',
    "",
    "Entschuldigung, dieser erste Versuch war unvollständig. Let me verify and correct the list:",
    "",
    '[{"artist":"The Red Clay Strays","title":"Moments","reason":"Nah an „Simple Man", die er hoch bewertet.","via":"River Crombie"},',
    ' {"artist":"Cory Wells","title":"Patience","reason":"Southern Rock wie Whiskey Myers.","via":"Whiskey Myers"},]',
  ].join("\n");
  assert.deepEqual(extractJsonArray(reply).map((p) => p.artist), ["The Red Clay Strays", "Cory Wells"]);
  assert.equal(extractJsonArray(reply)[0].reason, "Nah an „Simple Man“, die er hoch bewertet.");
  assert.deepEqual(extractJsonArray('Here: [{"artist":"A","title":"a"}]').map((p) => p.title), ["a"]);
  assert.throws(() => extractJsonArray('[{"artist":"A","title":}]'), /no valid JSON/);
});

// Candidates: Deezer's radio of each seed artist (no key) and, with the owner's own key, Last.fm's neighbours song by song.
test("candidates: a seed's Deezer radio without the seed and the artists he plays, two a new artist at most", async () => {
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("/search/artist")) return Response.json({ data: [{ id: 7, name: "Seed One" }] });
    if (u.includes("/artist/7/radio")) return Response.json({ data: [
      { title: "Own", artist: { name: "Seed One" } }, { title: "Known", artist: { name: "Played Before" } },
      { title: "A1", artist: { name: "New A" } }, { title: "A2", artist: { name: "New A" } }, { title: "A3", artist: { name: "New A" } },
      { title_short: "B1", title: "B1 (Radio Edit)", artist: { name: "New B" } }] });
    throw new Error(`no stub for ${u}`);
  };
  try {
    const c = await colistenCandidates(["Seed One"], { knownNames: new Set(["played before"]) });
    assert.deepEqual(c.map((x) => `${x.artist}|${x.title}|${x.via}`).sort(), ["New A|A1|Seed One", "New A|A2|Seed One", "New B|B1|Seed One"]);
  } finally { globalThis.fetch = real; }
});

test("Last.fm: seeds are the songs he rated 7 or more, then his recent favourites of the seed artists; neighbours name their song", async () => {
  const seeds = lastfmSeeds(
    { profile: { topTracks: { short_term: [{ artistName: "Seed One, Guest", name: "Fav" }, { artistName: "Other", name: "Elsewhere" }] } } },
    [{ rating: 9, artistName: "Rated High", name: "Nine" }, { rating: 3, artistName: "Rated Low", name: "Three" }, { verdict: "hit", artistName: "Saved", name: "Kept" }],
    ["Seed One"]);
  assert.deepEqual(seeds, [{ artist: "Rated High", track: "Nine" }, { artist: "Saved", track: "Kept" }, { artist: "Seed One", track: "Fav" }]);

  const real = globalThis.fetch, key = process.env.LASTFM_API_KEY, asked = [];
  process.env.LASTFM_API_KEY = "test-key";
  globalThis.fetch = async (url) => {
    asked.push(new URL(String(url)).searchParams);
    return Response.json({ similartracks: { track: [{ name: "Near", artist: { name: "Neighbour" } }, { name: "Old", artist: { name: "Played Before" } }] } });
  };
  try {
    const c = await lastfmCandidates([{ artist: "Rated High", track: "Nine" }], { knownNames: new Set(["played before"]) });
    assert.deepEqual(c, [{ artist: "Neighbour", title: "Near", via: "Rated High", seedTrack: "Nine" }]);
    assert.deepEqual([asked[0].get("method"), asked[0].get("artist"), asked[0].get("track"), asked[0].get("api_key")], ["track.getSimilar", "Rated High", "Nine", "test-key"]);
  } finally { globalThis.fetch = real; if (key === undefined) delete process.env.LASTFM_API_KEY; else process.env.LASTFM_API_KEY = key; }
});

test("a seed Last.fm or Deezer does not know costs only its own candidates, not the round's; every seed failing fails", async (t) => {
  const real = globalThis.fetch, key = process.env.LASTFM_API_KEY, warn = console.warn;
  process.env.LASTFM_API_KEY = "test-key";
  console.warn = () => {};
  t.after(() => { globalThis.fetch = real; console.warn = warn; if (key === undefined) delete process.env.LASTFM_API_KEY; else process.env.LASTFM_API_KEY = key; });
  globalThis.fetch = async (url) => {
    const u = new URL(String(url));
    if (u.searchParams.get("track") === "Nine - 2013 Remaster") return Response.json({ error: 6, message: "Track not found" });
    if (u.searchParams.get("track")) return Response.json({ similartracks: { track: { name: "Near", artist: { name: "Neighbour" } } } }); // one: an object
    if (u.pathname.includes("/search/artist") && u.searchParams.get("q") === "Gone") throw new Error("fetch failed");
    if (u.pathname.includes("/search/artist")) return Response.json({ data: [{ id: 8, name: "Seed Two" }] });
    if (u.pathname.includes("/artist/8/radio")) return Response.json({ data: [{ title: "C1", artist: { name: "New C" } }] });
    throw new Error(`no stub for ${u}`);
  };
  const fm = await lastfmCandidates([{ artist: "Rated High", track: "Nine - 2013 Remaster" }, { artist: "Saved", track: "Kept" }], { knownNames: new Set() });
  assert.deepEqual(fm.map((x) => `${x.artist}|${x.title}|${x.via}`), ["Neighbour|Near|Saved"]);
  const dz = await colistenCandidates(["Gone", "Seed Two"], { knownNames: new Set() });
  assert.deepEqual(dz.map((x) => `${x.artist}|${x.title}`), ["New C|C1"]);
  await assert.rejects(lastfmCandidates([{ artist: "Rated High", track: "Nine - 2013 Remaster" }], { knownNames: new Set() }), /Track not found/);
});
