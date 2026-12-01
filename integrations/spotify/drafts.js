// A playlist the assistant builds in the Media station from 1 to N genres and a number of tracks: a draft first, filled as the curator's picks are found on
// Spotify — 25 a round, so the first ones show after one curator call —, each with its genre and why. × drops a track
// and another takes its place (a spare the curator found beyond the count, else a new round). Nothing reaches Spotify
// until Save: then a private playlist, tagged as the assistant's, and why each track is there kept beside it. Drafts live in
// memory for two hours; a restart forgets them.

import { randomUUID } from "node:crypto";
import { savePlaylistPicks } from "../../core/db.js";
import { forOwner } from "../../assistant/claudeReserve.js";
import { recommendTracks } from "./recommender.js";
import { createPlaylist, addTracksToPlaylist } from "./playlists.js";
import { KEPLER_PLAYLIST_TAG } from "./discover.js";
import { assistantName } from "../../core/identity.js";

const ROUND = 25;
const KEEP_MS = 2 * 3600_000;
export const DRAFT_MAX = 100;
const drafts = new Map();

// The request the curator reads: the genres, all of them, and the owner's words.
export function requestOf({ genres, words }) {
  return [
    genres.length ? `Genres: ${genres.join(", ")}${genres.length > 1 ? " — spread the playlist over all of them" : ""}` : "",
    words ? `In his words: ${words}` : "",
  ].filter(Boolean).join(". ");
}

const entry = (t) => ({
  id: t.id, uri: t.uri, name: t.name, artistName: t.artistName, albumName: t.albumName,
  imageUrl: t.albumImageUrl ?? null, durationMs: t.durationMs ?? null,
  genre: t.suggestedAs?.genre ?? null, reason: t.suggestedAs?.why ?? null,
});

function view(d) {
  return {
    id: d.id, status: d.status, count: d.count, genres: d.genres, words: d.words,
    name: d.name || d.suggestedName || d.genres.join(", ") || `${assistantName()}'s playlist`,
    tracks: d.tracks, skipped: d.skipped, error: d.error, playlist: d.playlist,
    // Fewer than asked, and the curator found no more.
    short: d.status === "ready" && d.tracks.length < d.count,
  };
}

function prune(now = Date.now()) {
  for (const [id, d] of drafts) if (now - d.at > KEEP_MS) { d.status = "discarded"; drafts.delete(id); }
}

// Rounds until the count is reached or a round finds nothing new; spares first. One loop per draft at a time.
function fill(d) {
  if (d.building) return d.building;
  const run = forOwner(async () => {
    d.status = "picking";
    try {
      while (d.tracks.length < d.count && d.status === "picking") {
        while (d.tracks.length < d.count && d.spares.length) d.tracks.push(d.spares.shift());
        if (d.tracks.length >= d.count) break;
        const before = d.tracks.length;
        const { missed, spares, name } = await d.recommend({
          request: requestOf(d), count: Math.min(ROUND, d.count - d.tracks.length), explain: true, caller: "spotify-drafts",
          existing: [...d.tracks, ...d.dropped],
          onTrack: (t) => { if (d.status === "picking" && d.tracks.length < d.count && !d.tracks.some((x) => x.id === t.id)) d.tracks.push(entry(t)); },
        });
        d.suggestedName ??= name;
        d.skipped.push(...missed.map((m) => ({ artist: m.artist, title: m.title })));
        d.spares.push(...spares.map(entry).filter((s) => !d.tracks.some((x) => x.id === s.id)));
        if (d.tracks.length === before && !d.spares.length) break;
      }
      if (d.status === "picking") d.status = "ready";
    } catch (e) {
      if (d.status === "picking") { d.status = "failed"; d.error = e.message; }
    }
  });
  d.building = run;
  run.finally(() => { if (d.building === run) d.building = null; });
  return run;
}

// `recommend`: the curator's round (a test's own).
export function startDraft({ genres = [], count = 30, words = "", name = "" } = {}, { recommend = recommendTracks } = {}) {
  prune();
  const d = {
    id: randomUUID().slice(0, 8), at: Date.now(), status: "picking", recommend,
    genres: [...new Set(genres.map((g) => String(g).trim()).filter(Boolean))], count: Math.round(count),
    words: String(words ?? "").trim(), name: String(name ?? "").trim(), suggestedName: null,
    tracks: [], spares: [], dropped: [], skipped: [], error: null, playlist: null, building: null,
  };
  if (!(d.count >= 5 && d.count <= DRAFT_MAX)) throw Object.assign(new Error(`count: 5 to ${DRAFT_MAX}`), { status: 400 });
  if (!d.genres.length && !d.words) throw Object.assign(new Error("a genre or a few words"), { status: 400 });
  drafts.set(d.id, d);
  fill(d);
  return view(d);
}

const draftOf = (id) => {
  const d = drafts.get(id);
  if (!d) throw Object.assign(new Error("no such draft (they last two hours, and a restart ends them)"), { status: 404 });
  return d;
};
export const readDraft = (id) => view(draftOf(id));

// × on a track: out, and in its place a spare, or the next round's first.
export function dropFromDraft(id, uri) {
  const d = draftOf(id);
  if (d.status === "saved") throw Object.assign(new Error("already saved"), { status: 409 });
  const at = d.tracks.findIndex((t) => t.uri === uri);
  if (at < 0) throw Object.assign(new Error("not in the draft"), { status: 404 });
  const [gone] = d.tracks.splice(at, 1);
  d.dropped.push(gone);
  if (d.spares.length) d.tracks.splice(at, 0, d.spares.shift());
  else if (!d.building) fill(d);
  return view(d);
}

export async function saveDraft(id, { name } = {}) {
  const d = draftOf(id);
  if (d.status === "saved") return view(d);
  if (d.status !== "ready" || !d.tracks.length) throw Object.assign(new Error("the draft is not ready"), { status: 409 });
  const title = String(name ?? "").trim() || view(d).name;
  const what = [d.genres.join(", "), `${d.tracks.length} tracks`, d.words ? `"${d.words}"` : ""].filter(Boolean).join(" · ");
  const created = await createPlaylist({ name: title.slice(0, 100), description: `${KEPLER_PLAYLIST_TAG} — ${what}`.slice(0, 300) });
  await addTracksToPlaylist(created.id, d.tracks.map((t) => t.uri));
  savePlaylistPicks(created.id, d.tracks.map((t) => ({ trackId: t.id, genre: t.genre, reason: t.reason })));
  d.status = "saved";
  d.playlist = { id: created.id, uri: created.uri, name: created.name, url: created.url };
  console.log(`[media] playlist "${created.name}" saved: ${d.tracks.length} tracks`);
  return view(d);
}

export function discardDraft(id) {
  const d = drafts.get(id);
  if (d) { d.status = "discarded"; drafts.delete(id); }
}

export function resetDraftsForTests() { drafts.clear(); }
