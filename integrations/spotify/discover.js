// The assistant's discoveries: new songs from the owner's taste of the last years, months and weeks (the radio,
// integrations/spotify/radio.js, picks the next ones as the owner listens). Spotify's own recommendations are closed
// to dev-mode apps, and a model on its own recommends the canonical and the known. So the candidates come from real
// co-listening — Deezer's artist radio: what fans of the owner's artists also play; with the owner's Last.fm key also
// what listeners of the owner's favourite songs play — a curator model picks from them in the lanes of the owner's taste
// and says why, and every pick is verified on Spotify. What becomes of each pick (rating, played, saved, played again,
// skipped) goes into the next one — the radio's ratings also as a written taste profile (tasteProfile.js): the selection
// comes from the owner's listening, not from the model agreeing with itself.

import {
  getLatestSpotifyTaste, readRecentSpotifyListens, readMusicRecs, readOpenMusicRecs, listensOfTrackSince, listenedMusic,
  insertMusicBatch, getMusicBatch, updateMusicRec,
} from "../../core/db.js";
import { ownerFirstName, languageName } from "../../core/identity.js";
import { spotifyFetch } from "./client.js";
import { getConnectionStatus } from "./oauth.js";
import { findTrack, findArtistTrack } from "./search.js";
import { askCuratorModel, buildTasteSummary, extractJsonArray, mapLimit } from "./recommender.js";
import { currentProfile } from "./tasteProfile.js";

const SETTLE_DAYS = 7;                 // a pick nobody decided on is judged a week after it came
const KNOWN_ARTIST_SHARE = 0.2;        // at most this much of a batch from artists he already plays
const SEEDS = 8;
const RECENT_ARTISTS = 15;             // the radio's picks: none from the artists of the last this many
// The description every playlist the assistant makes starts with (assistant/tools/spotify.js too): how the Media station
// finds them. A data tag with the software's name: renaming the assistant must not orphan its playlists.
export const KEPLER_PLAYLIST_TAG = "Kepler-curated playlist";

const DAY_MS = 86_400_000;
const norm = (s) => String(s ?? "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const primary = (artistName) => String(artistName ?? "").split(", ")[0];
const localDay = (iso) => new Date(iso).toLocaleDateString("sv-SE");
const shuffle = (xs) => { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
export const hasScope = (s) => (getConnectionStatus().scope ?? "").split(" ").includes(s);

// ---- candidates: what fans of the owner's artists also play (Deezer, no key) ---------------------------------------------

async function deezer(path) {
  const res = await fetch(`https://api.deezer.com${path}`, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`Deezer ${res.status} on ${path}`);
  const j = await res.json();
  if (j?.error) throw new Error(`Deezer: ${j.error.message ?? j.error.type} on ${path}`);
  return j;
}

// The artists to start from: the owner's top artists over the three ranges (with genres chosen, those in them), and the
// artists of the owner's recent hits, which say where the owner is heading.
export function seedArtists(taste, recs, genres = []) {
  const p = taste?.profile ?? {};
  let pool = [...(p.topArtists?.short_term ?? []).slice(0, 12), ...(p.topArtists?.medium_term ?? []).slice(0, 12), ...(p.topArtists?.long_term ?? []).slice(0, 8)];
  if (genres.length) {
    const wanted = genres.map(norm);
    pool = pool.filter((a) => (a.genres ?? []).some((g) => wanted.some((w) => norm(g).includes(w))));
  }
  const hits = recs.filter((r) => r.verdict === "hit").map((r) => primary(r.artistName));
  const names = [...new Set([...hits.slice(0, 3), ...shuffle(pool.map((a) => a.name))])];
  return names.slice(0, SEEDS);
}

// Each seed on its own: one the service does not know ("Track not found" for a "- 2013 Remaster") or that times out costs
// its own candidates, said, not the round's (mapLimit is all or nothing). Every seed failing is the round's failure.
async function eachSeed(seeds, limit, service, fn) {
  const failed = [];
  await mapLimit(seeds, limit, async (seed) => {
    try { await fn(seed); } catch (e) { failed.push(e); console.warn(`[radio] ${service}: a seed left out (${e.message})`); }
  });
  if (seeds.length && failed.length === seeds.length) throw failed[0];
}

// Deezer's radio of each seed artist: its tracks and those of the artists its fans also play, deeper than their best-known
// three (each related artist's top tracks before, 2026-12-10). Never the seed's own or an artist the owner plays; two a
// new artist at most.
export async function colistenCandidates(seeds, { knownNames }) {
  const tracks = new Map(), perArtist = new Map();
  await eachSeed(seeds, 4, "Deezer", async (seed) => {
    const found = (await deezer(`/search/artist?q=${encodeURIComponent(seed)}&limit=3`)).data ?? [];
    const artist = found.find((a) => norm(a.name) === norm(seed));
    if (!artist) return;
    for (const t of (await deezer(`/artist/${artist.id}/radio?limit=25`)).data ?? []) {
      const name = t.artist?.name, title = t.title_short || t.title, key = norm(name);
      if (!name || !title || knownNames.has(key) || key === norm(seed) || (perArtist.get(key) ?? 0) >= 2) continue;
      const k = `${key}|${norm(title)}`;
      if (tracks.has(k)) continue;
      tracks.set(k, { artist: name, title, via: seed });
      perArtist.set(key, (perArtist.get(key) ?? 0) + 1);
    }
  });
  return shuffle([...tracks.values()]);
}

// Last.fm, with the owner's own key only (LASTFM_API_KEY, optional in the Spotify plugin's settings): what listeners of a
// song also play, song by song — from the songs the owner rated 7 or more and the owner's own recent favourites.
async function lastfm(params) {
  const query = new URLSearchParams({ ...params, api_key: process.env.LASTFM_API_KEY, format: "json", autocorrect: "1" });
  const res = await fetch(`https://ws.audioscrobbler.com/2.0/?${query}`, { headers: { "User-Agent": "Kepler" }, signal: AbortSignal.timeout(8000) });
  const j = await res.json().catch(() => null);
  if (!res.ok || j?.error) throw new Error(`Last.fm ${j?.error ?? res.status}: ${j?.message ?? res.statusText}`);
  return j;
}

export function lastfmSeeds(taste, recs, seedArtistNames) {
  const loved = recs.filter((r) => r.rating >= 7 || r.verdict === "hit").slice(0, 5).map((r) => ({ artist: primary(r.artistName), track: r.name }));
  const wanted = new Set(seedArtistNames.map(norm));
  const own = (taste?.profile?.topTracks?.short_term ?? []).filter((t) => wanted.has(norm(primary(t.artistName)))).slice(0, 5).map((t) => ({ artist: primary(t.artistName), track: t.name }));
  const seen = new Set();
  return [...loved, ...own].filter((s) => { const k = `${norm(s.artist)}|${norm(s.track)}`; return !seen.has(k) && seen.add(k); });
}

export async function lastfmCandidates(seeds, { knownNames }) {
  const tracks = new Map();
  await eachSeed(seeds, 3, "Last.fm", async (seed) => {
    // one neighbour comes as an object, not a list
    const similar = [].concat((await lastfm({ method: "track.getSimilar", artist: seed.artist, track: seed.track, limit: "15" }))?.similartracks?.track ?? []);
    for (const t of similar) {
      const name = t.artist?.name, key = norm(name);
      if (!name || !t.name || knownNames.has(key)) continue;
      const k = `${key}|${norm(t.name)}`;
      if (!tracks.has(k)) tracks.set(k, { artist: name, title: t.name, via: seed.artist, seedTrack: seed.track });
    }
  });
  return shuffle([...tracks.values()]);
}

// ---- the curator ---------------------------------------------------------------------------------------------------

const systemInstruction = () => [
  `You find new music for ${ownerFirstName()} and know music deeply. Below, "they" is ${ownerFirstName()}.`,
  'Return ONLY a JSON array, no prose, no code fences: [{"artist":"…","title":"…","reason":"…","via":"…"}, …]',
  "One array, once: settle your picks before you write — no draft, no correction after it.",
  "Rules:",
  "- Only tracks they have never played: nothing from their listening data below.",
  "- Mostly artists new to them; at most a fifth from artists they already play, and then a track of that artist they have not played.",
  "- Prefer the candidates: real co-listening data, what fans of their artists also play. You may take another track of a candidate artist than the one listed. Up to a third may be your own picks beyond the list, in the lanes of their taste.",
  "- Learn from their verdicts on earlier picks: more like the hits, less like what they skipped. A disliked song is about that song: steer away from its sound, but its artist stays open.",
  "- Their ratings (1 to 10) weigh most: more like what they rated 8 to 10, away from the sound of what they rated 1 to 3. A song they did not rate says nothing.",
  "- Follow the request (genres, their words) when there is one. Without one, spread over several lanes of their taste instead of ten of one kind.",
  `- reason: one short line in ${languageName()}, why it fits them — name the artist or track of theirs it is close to. via: that artist.`,
  "- Only real, released tracks, the exact official title and the primary artist as listed on Spotify. No karaoke, tribute or sound-alike uploads, live recordings, DJ-mix or radio-show cuts.",
  "- A rework of a classic by another artist — a sax or acoustic version, a stripped cover — is welcome where their taste points there: a real release, named as Spotify lists it, its version in the title as listed (\"… - Acoustic\").",
  "- One track per artist, and at most two via the same artist of theirs.",
].join("\n");

// The owner's verdicts and ratings on earlier picks (newest first), for the curator.
export function verdictSummary(recs) {
  const line = (r) => `${r.artistName} — ${r.name}`;
  const of = (v, n) => recs.filter((r) => r.verdict === v).slice(0, n).map(line);
  const parts = [
    ["Their ratings, 1 to 10", recs.filter((r) => r.rating != null).slice(0, 40).map((r) => `${r.rating}/10 ${line(r)}`)],
    ["Hits (saved, liked or played on several days)", of("hit", 30)],
    ["Played once, not again", of("played", 15)],
    ["Skipped (they played that batch, this one not past 30 s)", of("skipped", 25)],
    ["Disliked (that song, not its artist)", of("disliked", 30)],
  ].filter(([, xs]) => xs.length).map(([label, xs]) => `${label}: ${xs.join("; ")}`);
  return parts.length ? `Their verdicts on earlier picks:\n${parts.join("\n")}` : "No verdicts on earlier picks yet.";
}

function recentSummary(listens, n = 60) {
  const seen = new Set();
  for (const r of listens) { seen.add(`${r.artistName} — ${r.trackName}`); if (seen.size >= n) break; }
  return seen.size ? `Recently played (newest first): ${[...seen].join("; ")}` : "";
}

async function askCurator({ count, request, taste, recs, candidates, missed, avoid = [], profile = null, caller }) {
  const parts = [
    request ? `The request: ${request}` : "No request: from their taste.",
    profile ? `What they love and avoid, written from their ratings — pick by this first:\n${profile}` : "",
    "Their listening data:",
    buildTasteSummary(taste),
    recentSummary(readRecentSpotifyListens(300)),
    verdictSummary(recs),
    candidates.length
      ? `Candidates (what fans of their artists, or listeners of their songs, also play):\n${candidates.slice(0, 90).map((c) => `${c.artist} — ${c.title} (${c.seedTrack ? `listeners of ${c.via} — ${c.seedTrack}` : `fans of ${c.via}`})`).join("\n")}`
      : "No co-listening candidates this time: pick from your own knowledge, in the lanes of their taste.",
    missed.length ? `Not found on Spotify or already known to them, suggest none of these again: ${missed.map((m) => `${m.artist} — ${m.title}`).join("; ")}` : "",
    // The radio's last artists are taken: unsaid, the curator chases what was rated high to them, and most picks would
    // fall.
    avoid.length ? `Picked for them lately, so none of these artists now — not even another track of theirs: ${avoid.join("; ")}` : "",
    `Return exactly ${count} items.`,
  ];
  const ask = (question) => askCuratorModel({ caller, useCase: "recommender", question, systemInstruction: systemInstruction() });
  const question = parts.filter(Boolean).join("\n\n");
  const first = await ask(question);
  try { return extractJsonArray(first?.text ?? ""); } catch (e) {
    // Once more with what was wrong: a reply the parse cannot repair would cost the whole batch.
    console.warn(`[discover] ${e.message} — asking once more`);
    const again = await ask(`${question}\n\nYour last reply was not valid JSON (${e.message.slice(0, 300)}). Return only the JSON array; inside strings use „…“ or escaped quotes, never a bare ".`);
    return extractJsonArray(again?.text ?? "");
  }
}

// ---- a batch ---------------------------------------------------------------------------------------------------------

// Takes verified hits into a batch: never a track the owner has played or was offered before (a disliked one included — a
// dislike is about the song, not its artist), one track per artist, at most `knownCap` from
// artists the owner already plays and `viaCap` via one artist of the owner's (a first batch of six came from two of the owner's artists,
// none from trance, the owner's top genre). avoidArtists: artists taken already (normalized), the radio's last picks.
export function batchPicker({ target, knownTracks, knownArtistIds, knownCap, viaCap = Math.max(2, Math.ceil(target / 5)), avoidArtists = [] }) {
  const tracks = [], seen = new Set(), artists = new Set(avoidArtists), vias = new Map();
  let known = 0;
  const take = (hit, pick, source) => {
    if (!hit || tracks.length >= target || knownTracks.has(hit.id) || seen.has(hit.id)) return false;
    const artist = norm(hit.artists?.[0]);
    if (artists.has(artist)) return false;
    const via = norm(pick.via);
    if (via && (vias.get(via) ?? 0) >= viaCap) return false;
    const isKnown = knownArtistIds.has(hit.artistIds?.[0]);
    if (isKnown && known >= knownCap) return false;
    if (isKnown) known++;
    if (via) vias.set(via, (vias.get(via) ?? 0) + 1);
    seen.add(hit.id);
    artists.add(artist);
    tracks.push({
      trackId: hit.id, uri: hit.uri, name: hit.name, artistName: hit.artistName, artistId: hit.artistIds?.[0] ?? null,
      albumName: hit.albumName, albumImageUrl: hit.albumImageUrl,
      reason: String(pick.reason ?? "").trim() || null, via: String(pick.via ?? "").trim() || null, source,
    });
    return true;
  };
  return { tracks, seen, take };
}

// A batch of new tracks: the radio's next few, or more on request (genres, the owner's words). Stored with each track's reason.
export async function discover({ kind = "more", count = 10, genres = [], words = "" } = {}) {
  const target = Math.min(30, Math.max(1, Math.round(count)));
  const taste = getLatestSpotifyTaste();
  const recs = readMusicRecs();
  const heard = listenedMusic();
  const p = taste?.profile ?? {};
  for (const range of ["short_term", "medium_term", "long_term"]) {
    for (const a of p.topArtists?.[range] ?? []) { if (a.id) heard.artistIds.add(a.id); heard.artistNames.add(a.name); }
    for (const t of p.topTracks?.[range] ?? []) if (t.id) heard.tracks.add(t.id);
  }
  const knownTracks = new Set([...heard.tracks, ...recs.map((r) => r.trackId)]);
  const knownNames = new Set([...heard.artistNames].map(norm));

  const seeds = seedArtists(taste, recs, genres);
  let candidates = [], similar = [];
  try { candidates = await colistenCandidates(seeds, { knownNames }); }
  catch (e) { console.warn(`[discover] no co-listening candidates this time: ${e.message}`); }
  if (process.env.LASTFM_API_KEY?.trim()) {
    try { similar = await lastfmCandidates(lastfmSeeds(taste, recs, seeds), { knownNames }); }
    catch (e) { console.warn(`[discover] no Last.fm candidates this time: ${e.message}`); }
  }
  const candidateArtists = new Set(candidates.map((c) => norm(c.artist))), similarArtists = new Set(similar.map((c) => norm(c.artist)));
  // Last.fm's song-by-song neighbours first where there are any: the closer kind.
  const shown = [...similar.slice(0, 45), ...candidates];
  // The radio's picks go by the taste profile its ratings wrote (integrations/spotify/tasteProfile.js).
  const profile = kind === "radio" ? await currentProfile() : null;
  const request = [genres.length ? `genres ${genres.join(", ")}` : "", String(words ?? "").trim() ? `in their words: "${String(words).trim()}"` : ""].filter(Boolean).join("; ");

  // The radio's few at a time: one artist each over its last picks too, or the same artist came every third song.
  const avoid = kind === "radio" ? [...new Set(recs.slice(0, RECENT_ARTISTS).map((r) => primary(r.artistName)))] : [];
  const picker = batchPicker({ target, knownTracks, knownArtistIds: heard.artistIds, knownCap: Math.max(1, Math.floor(target * KNOWN_ARTIST_SHARE)), avoidArtists: avoid.map(norm) });
  const missed = [];
  // Twice the gap and up to three rounds: known tracks, the caps and missing titles drop many (8 of 10 once).
  for (let round = 0; round < 3 && picker.tracks.length < target; round++) {
    const picks = await askCurator({ count: Math.ceil((target - picker.tracks.length) * 2), request, taste, recs, candidates: shown, missed, avoid,
      profile, caller: kind === "radio" ? "spotify-radio" : "spotify-discover" });
    const hits = await mapLimit(picks, 6, findTrack);
    for (const [i, pick] of picks.entries()) {
      const source = similarArtists.has(norm(pick.artist)) ? "lastfm" : candidateArtists.has(norm(pick.artist)) ? "colisten" : "curator";
      if (picker.take(hits[i], pick, source)) continue;
      // Right artist, wrong title: that artist's best-known track the owner has not heard stands in.
      const standIn = hits[i] ? null : await findArtistTrack(pick.artist, new Set([...picker.seen, ...knownTracks]));
      if (!picker.take(standIn, pick, source)) missed.push(pick);
    }
  }
  if (!picker.tracks.length) throw new Error("the curator found nothing new that is on Spotify");
  console.log(`[discover] ${kind}: ${picker.tracks.length}/${target} tracks, ${candidates.length} co-listening and ${similar.length} Last.fm candidates, ${missed.length} dropped`);
  return getMusicBatch(insertMusicBatch({ kind, request: request || null, recs: picker.tracks }));
}

// ---- what became of each pick ------------------------------------------------------------------------------------------

// A pick's verdict: the owner's word first, then a save or plays on two days make it a hit; a week on, played once, skipped
// (its batch ran, it did not pass 30 s) or unheard (nobody played the batch). A radio pick is "heard" then: on the
// radio a song is played once and skipped on a whim — what was not rated says nothing. Null while
// it is open.
export function verdictOf(rec, { now = Date.now(), batchPlayed = false, radio = false } = {}) {
  if (rec.feedback === "dislike") return "disliked";
  if (rec.feedback === "like" || rec.savedAt || rec.playDays >= 2) return "hit";
  if (now - Date.parse(rec.createdAt) < SETTLE_DAYS * DAY_MS) return null;
  if (radio) return "heard";
  return rec.plays > 0 ? "played" : batchPlayed ? "skipped" : "unheard";
}

async function savedAmong(trackIds) {
  if (!hasScope("user-library-read") || !trackIds.length) return null;
  const saved = new Set();
  for (let i = 0; i < trackIds.length; i += 50) {
    const chunk = trackIds.slice(i, i + 50);
    const flags = await spotifyFetch(`/me/tracks/contains?ids=${chunk.join(",")}`);
    chunk.forEach((id, j) => { if (flags?.[j]) saved.add(id); });
  }
  return saved;
}

// After each sync: the owner's plays and saves of the open picks, and their verdicts.
export async function settleRecs({ now = Date.now() } = {}) {
  const open = readOpenMusicRecs();
  if (!open.length) return { open: 0, settled: 0 };
  const saved = await savedAmong(open.map((r) => r.trackId));
  const nowIso = new Date(now).toISOString();
  const updated = open.map((r) => {
    const plays = listensOfTrackSince(r.trackId, r.createdAt);
    return {
      ...r, plays: plays.length, playDays: new Set(plays.map((x) => localDay(x.playedAt))).size,
      lastPlayedAt: plays.at(-1)?.playedAt ?? null, savedAt: r.savedAt ?? (saved?.has(r.trackId) ? nowIso : null),
    };
  });
  const played = new Set(readMusicRecs({ sinceIso: new Date(now - 30 * DAY_MS).toISOString() }).filter((r) => r.plays > 0).map((r) => r.batchId));
  for (const r of updated) if (r.plays > 0) played.add(r.batchId);
  let settled = 0;
  for (const r of updated) {
    const verdict = verdictOf(r, { now, batchPlayed: played.has(r.batchId), radio: r.batchKind === "radio" });
    if (verdict) settled++;
    updateMusicRec(r.id, { plays: r.plays, playDays: r.playDays, lastPlayedAt: r.lastPlayedAt, savedAt: r.savedAt, ...(verdict ? { verdict, settledAt: nowIso } : {}) });
  }
  return { open: open.length, settled };
}

// How the picks of the last four weeks did, overall and by where they came from.
export function discoverStats({ now = Date.now() } = {}) {
  const recs = readMusicRecs({ sinceIso: new Date(now - 28 * DAY_MS).toISOString() });
  const tally = (rs) => {
    const n = (v) => rs.filter((r) => r.verdict === v).length;
    const t = { total: rs.length, hit: n("hit"), played: n("played"), skipped: n("skipped"), unheard: n("unheard"), disliked: n("disliked"), open: rs.filter((r) => !r.verdict).length };
    const judged = t.hit + t.played + t.skipped + t.disliked;
    return { ...t, judged, hitRate: judged ? t.hit / judged : null };
  };
  return { ...tally(recs), bySource: Object.fromEntries(["colisten", "lastfm", "curator"].map((s) => [s, tally(recs.filter((r) => r.source === s))])) };
}
