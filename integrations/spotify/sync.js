// Sync Spotify data into the local SQLite store.
//
// Two jobs run behind one entry point:
//   1. syncRecentlyPlayed() — pulls the last 50 plays since the newest stored
//      play. Safe to call hourly; Spotify only keeps ~50 in this endpoint's
//      window, so a longer gap loses plays.
//   2. syncTasteSnapshot() — once per day pulls top artists/tracks across the
//      three time windows and aggregates audio features + genres.

import { spotifyFetch } from "./client.js";
import {
  insertSpotifyListensMany,
  getLatestListenPlayedAt,
  upsertSpotifyTaste,
  getLatestSpotifyTaste,
} from "../../core/db.js";
import { isConnected } from "./oauth.js";

const TIME_RANGES = ["short_term", "medium_term", "long_term"];

export async function syncRecentlyPlayed() {
  if (!isConnected()) return { skipped: "not connected" };
  const latest = getLatestListenPlayedAt();
  const afterMs = latest ? Date.parse(latest) : 0;
  const url = afterMs > 0
    ? `/me/player/recently-played?limit=50&after=${afterMs}`
    : `/me/player/recently-played?limit=50`;

  const data = await spotifyFetch(url);
  const items = data?.items ?? [];
  if (!items.length) return { fetched: 0, inserted: 0 };

  const rows = items.map((it) => ({
    trackId: it.track?.id ?? null,
    playedAt: it.played_at,
    trackName: it.track?.name ?? null,
    artistName: it.track?.artists?.map((a) => a.name).join(", ") ?? null,
    artistId: it.track?.artists?.[0]?.id ?? null,
    albumName: it.track?.album?.name ?? null,
    albumId: it.track?.album?.id ?? null,
    durationMs: it.track?.duration_ms ?? null,
    contextType: it.context?.type ?? null,
    contextUri: it.context?.uri ?? null,
  })).filter((r) => r.trackId && r.playedAt);

  const inserted = insertSpotifyListensMany(rows);
  return { fetched: items.length, inserted };
}

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

function mean(nums) {
  if (!nums.length) return null;
  return nums.reduce((s, n) => s + n, 0) / nums.length;
}

function stddev(nums) {
  if (nums.length < 2) return null;
  const m = mean(nums);
  const variance = nums.reduce((s, n) => s + (n - m) * (n - m), 0) / nums.length;
  return Math.sqrt(variance);
}

function aggregateFeatures(features) {
  const keys = ["danceability", "energy", "valence", "tempo", "acousticness", "instrumentalness", "speechiness"];
  const out = {};
  for (const k of keys) {
    const values = features.map((f) => f?.[k]).filter((v) => typeof v === "number");
    if (!values.length) continue;
    out[k] = { mean: +mean(values).toFixed(3), stddev: stddev(values) != null ? +stddev(values).toFixed(3) : null, count: values.length };
  }
  return out;
}

function aggregateGenres(artistsByRange) {
  const counts = {};
  for (const range of TIME_RANGES) {
    for (const a of artistsByRange[range] ?? []) {
      for (const g of a.genres ?? []) {
        counts[g] = (counts[g] ?? 0) + 1;
      }
    }
  }
  // Sort descending, keep top 25
  return Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 25)
    .map(([genre, count]) => ({ genre, count }));
}

async function fetchTopArtists(range, limit = 20) {
  const data = await spotifyFetch(`/me/top/artists?time_range=${range}&limit=${limit}`);
  return (data?.items ?? []).map((a) => ({
    id: a.id,
    name: a.name,
    popularity: a.popularity,
    genres: a.genres ?? [],
    imageUrl: a.images?.[0]?.url ?? null,
  }));
}

async function fetchTopTracks(range, limit = 20) {
  const data = await spotifyFetch(`/me/top/tracks?time_range=${range}&limit=${limit}`);
  return (data?.items ?? []).map((t) => ({
    id: t.id,
    name: t.name,
    artistName: t.artists?.map((a) => a.name).join(", ") ?? "",
    albumName: t.album?.name ?? "",
    popularity: t.popularity,
    albumImageUrl: t.album?.images?.[0]?.url ?? null,
  }));
}

async function fetchAudioFeatures(trackIds) {
  // Spotify restricted /audio-features for development-mode apps in Nov 2024.
  // The endpoint 403s for new apps. Gracefully degrade — the rest of the taste
  // profile (top artists/tracks/genres) still works. The 403 is expected, so it
  // goes unlogged: it was a red line in every sync.
  if (!trackIds.length) return [];
  const chunks = [];
  for (let i = 0; i < trackIds.length; i += 100) {
    chunks.push(trackIds.slice(i, i + 100));
  }
  const results = [];
  for (const c of chunks) {
    try {
      const data = await spotifyFetch(`/audio-features?ids=${c.join(",")}`);
      results.push(...(data?.audio_features ?? []));
    } catch (e) {
      if (String(e.message).includes("403")) return [];
      throw e;
    }
  }
  return results;
}

export async function syncTasteSnapshot({ force = false } = {}) {
  if (!isConnected()) return { skipped: "not connected" };
  if (!force) {
    const latest = getLatestSpotifyTaste();
    if (latest?.snapshotDate === todayIso()) {
      return { skipped: "already synced today", snapshotDate: latest.snapshotDate };
    }
  }

  const topArtists = {};
  const topTracks = {};
  for (const range of TIME_RANGES) {
    topArtists[range] = await fetchTopArtists(range);
    topTracks[range] = await fetchTopTracks(range);
  }

  const allTrackIds = new Set();
  for (const range of TIME_RANGES) {
    for (const t of topTracks[range]) if (t.id) allTrackIds.add(t.id);
  }
  const allFeatures = await fetchAudioFeatures([...allTrackIds]);
  const featuresById = new Map(allFeatures.filter((f) => f?.id).map((f) => [f.id, f]));

  const audioFeatures = {};
  for (const range of TIME_RANGES) {
    const feats = topTracks[range]
      .map((t) => featuresById.get(t.id))
      .filter(Boolean);
    audioFeatures[range] = aggregateFeatures(feats);
  }

  const genreCounts = aggregateGenres(topArtists);

  const profile = {
    topArtists,
    topTracks,
    audioFeatures,
    genreCounts,
  };

  const snapshotDate = todayIso();
  upsertSpotifyTaste({ snapshotDate, profile });
  return { snapshotDate, artists: Object.fromEntries(TIME_RANGES.map((r) => [r, topArtists[r].length])), tracks: Object.fromEntries(TIME_RANGES.map((r) => [r, topTracks[r].length])), genres: genreCounts.length };
}

export async function runSync({ forceTaste = false } = {}) {
  const listens = await syncRecentlyPlayed();
  const taste = await syncTasteSnapshot({ force: forceTaste });
  return { listens, taste };
}
