// Podcasts in the Media station: the shows the owner follows on Spotify and each
// one's latest episodes, read every 30 min (task podcast-sync) and when the station asks for older than 10 min, kept in
// memory. New = out in the last 14 days, not started (Spotify's resume point, scope user-read-playback-position) and
// not marked heard. Spotify gives an app no "mark as played", so heard is Kepler's own record (table podcast_heard). Started
// and not finished = Continue listening. A show's episode list holds null for an episode Spotify does not offer —
// left out.

import { spotifyFetch } from "./client.js";
import { readHeardEpisodeIds, setEpisodesHeard } from "../../core/db.js";

export const NEW_DAYS = 14;
const PER_SHOW = 10;
const STALE_MS = 10 * 60_000;
const DAY_MS = 86_400_000;

// Spotify lists a picture's sizes largest first (640, 300, 64): the middle one.
const imageOf = (imgs) => (imgs?.length > 1 ? imgs.at(-2).url : imgs?.[0]?.url ?? null);
const plain = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

export const showOf = (s) => ({
  id: s.id, uri: s.uri, name: s.name, publisher: s.publisher ?? "", imageUrl: imageOf(s.images),
  description: plain(s.description, 400), totalEpisodes: s.total_episodes ?? null,
});
export const episodeOf = (e, show = null) => ({
  id: e.id, uri: e.uri, name: e.name, description: plain(e.description, 600), releaseDate: e.release_date ?? null,
  durationMs: e.duration_ms ?? null, imageUrl: imageOf(e.images) ?? show?.imageUrl ?? null,
  resumeMs: e.resume_point?.resume_position_ms ?? 0, fullyPlayed: !!e.resume_point?.fully_played,
  showId: show?.id ?? e.show?.id ?? null, showName: show?.name ?? e.show?.name ?? null,
});

async function savedShows() {
  const shows = [];
  for (let url = "/me/shows?limit=50"; url;) {
    const d = await spotifyFetch(url);
    shows.push(...(d?.items ?? []).map((it) => it?.show).filter(Boolean));
    url = d?.next ?? null;
  }
  return shows;
}

// Four shows at a time: ten followed shows are one read of a second or two.
async function eachOf(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  }));
  return out;
}

let cache = null; // { shows, episodes, at }
let reading = null;
async function readAll() {
  const shows = (await savedShows()).map(showOf);
  const lists = await eachOf(shows, 4, async (s) => {
    const d = await spotifyFetch(`/shows/${encodeURIComponent(s.id)}/episodes?limit=${PER_SHOW}`);
    return (d?.items ?? []).filter(Boolean).map((e) => episodeOf(e, s));
  });
  cache = { shows, episodes: lists.flat(), at: Date.now() };
  return cache;
}
// One read at a time, a second asker shares it.
export const syncPodcasts = () => (reading ??= readAll().finally(() => { reading = null; }));

const released = (e) => (e.releaseDate ? Date.parse(e.releaseDate) : 0);
const newest = (a, b) => released(b) - released(a);

// What the station shows: the owner's shows (those with new episodes first), the new episodes, the ones to go on with.
export function viewOf(c, { now = Date.now(), heard = readHeardEpisodeIds() } = {}) {
  const isNew = (e) => !heard.has(e.id) && !e.fullyPlayed && !e.resumeMs && released(e) && now - released(e) <= NEW_DAYS * DAY_MS;
  const started = (e) => !heard.has(e.id) && !e.fullyPlayed && e.resumeMs > 0;
  const fresh = c.episodes.filter(isNew).sort(newest);
  const latest = (id) => Math.max(0, ...c.episodes.filter((e) => e.showId === id).map(released));
  return {
    at: new Date(c.at).toISOString(),
    shows: c.shows.map((s) => ({ ...s, newCount: fresh.filter((e) => e.showId === s.id).length, latestAt: latest(s.id) || null }))
      .sort((a, b) => b.newCount - a.newCount || b.latestAt - a.latestAt),
    newEpisodes: fresh.map((e) => ({ ...e, heard: false })),
    continueListening: c.episodes.filter(started).sort(newest).map((e) => ({ ...e, heard: false })),
  };
}

export async function podcasts({ fresh = false, now = Date.now() } = {}) {
  if (fresh || !cache || now - cache.at > STALE_MS) await syncPodcasts();
  return viewOf(cache, { now });
}

// The widget's line, from what was read last (no read of its own): how many are new, from which shows.
export function podcastSummary(now = Date.now()) {
  if (!cache) return null;
  const { newEpisodes } = viewOf(cache, { now });
  return { newCount: newEpisodes.length, shows: [...new Set(newEpisodes.map((e) => e.showName).filter(Boolean))] };
}

// A show up close: what Spotify knows of it and 50 of its episodes from `offset`, each marked heard or not.
export async function showEpisodes(showId, offset = 0) {
  const id = encodeURIComponent(showId);
  const show = cache?.shows.find((s) => s.id === showId) ?? showOf(await spotifyFetch(`/shows/${id}`));
  const d = await spotifyFetch(`/shows/${id}/episodes?limit=50&offset=${Math.max(0, offset | 0)}`);
  const heard = readHeardEpisodeIds();
  const episodes = (d?.items ?? []).filter(Boolean).map((e) => ({ ...episodeOf(e, show), heard: heard.has(e.id) }));
  return { show: { ...show, followed: !!cache?.shows.some((s) => s.id === showId) }, total: d?.total ?? episodes.length, next: d?.next ? offset + 50 : null, episodes };
}

export const markHeard = (ids, heard) => setEpisodesHeard(ids, heard);

// What the suggestions build on (podcastSuggest.js): the owner's shows, each with how many of its latest episodes
// they played or started.
export async function listeningProfile() {
  await podcasts();
  return cache.shows.map((s) => {
    const eps = cache.episodes.filter((e) => e.showId === s.id);
    return { id: s.id, name: s.name, publisher: s.publisher, description: s.description, played: eps.filter((e) => e.fullyPlayed || e.resumeMs > 0).length, of: eps.length };
  });
}

// Follow or let go of a show on Spotify, then read the owner's shows again.
export async function followShow(showId, on) {
  await spotifyFetch(`/me/shows?ids=${encodeURIComponent(showId)}`, { method: on ? "PUT" : "DELETE" });
  await syncPodcasts();
}

export function resetPodcastsForTests() { cache = null; reading = null; }
