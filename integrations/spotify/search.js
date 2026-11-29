// Thin wrappers around /v1/search. The search endpoint still works for
// dev-mode apps even after the Nov 2024 restrictions.

import { spotifyFetch } from "./client.js";
import { showOf, episodeOf } from "./podcasts.js";

function buildSearchUrl(q, type, limit) {
  const params = new URLSearchParams({ q, type, limit: String(Math.min(50, Math.max(1, limit))) });
  return `/search?${params.toString()}`;
}

export async function searchTracks(query, limit = 10) {
  const data = await spotifyFetch(buildSearchUrl(query, "track", limit));
  return (data?.tracks?.items ?? []).map((t) => ({
    id: t.id,
    uri: t.uri,
    name: t.name,
    artistName: t.artists?.map((a) => a.name).join(", ") ?? "",
    artists: t.artists?.map((a) => a.name) ?? [],
    artistIds: t.artists?.map((a) => a.id) ?? [],
    albumName: t.album?.name ?? "",
    albumType: t.album?.album_type ?? null,
    albumImageUrl: t.album?.images?.[0]?.url ?? null,
    durationMs: t.duration_ms,
    popularity: t.popularity,
  }));
}

export async function searchArtists(query, limit = 10) {
  const data = await spotifyFetch(buildSearchUrl(query, "artist", limit));
  return (data?.artists?.items ?? []).map((a) => ({
    id: a.id,
    uri: a.uri,
    name: a.name,
    genres: a.genres ?? [],
    popularity: a.popularity,
    imageUrl: a.images?.[0]?.url ?? null,
  }));
}

export async function searchPlaylists(query, limit = 10) {
  const data = await spotifyFetch(buildSearchUrl(query, "playlist", limit));
  return (data?.playlists?.items ?? []).map((p) => ({
    id: p.id,
    uri: p.uri,
    name: p.name,
    description: p.description ?? "",
    ownerName: p.owner?.display_name ?? "",
    trackCount: p.tracks?.total ?? 0,
    imageUrl: p.images?.[0]?.url ?? null,
  }));
}

// The Media station's search: songs, artists, albums, playlists, podcasts and their episodes at once. Spotify answers a
// playlist it hides as null among the items.
export async function searchAll(query, limit = 10) {
  const data = await spotifyFetch(buildSearchUrl(query, "track,artist,album,playlist,show,episode", limit));
  const items = (k) => (data?.[k]?.items ?? []).filter(Boolean);
  const image = (imgs) => imgs?.at(-2)?.url ?? imgs?.[0]?.url ?? null;
  return {
    tracks: items("tracks").map((t) => ({
      id: t.id, uri: t.uri, name: t.name, artistName: t.artists?.map((a) => a.name).join(", ") ?? "",
      albumName: t.album?.name ?? "", imageUrl: t.album?.images?.at(-1)?.url ?? null, durationMs: t.duration_ms ?? null,
    })),
    artists: items("artists").map((a) => ({ id: a.id, uri: a.uri, name: a.name, genres: a.genres ?? [], imageUrl: image(a.images) })),
    albums: items("albums").map((a) => ({
      id: a.id, uri: a.uri, name: a.name, artistName: a.artists?.map((x) => x.name).join(", ") ?? "",
      year: String(a.release_date ?? "").slice(0, 4), albumType: a.album_type ?? null, imageUrl: image(a.images),
    })),
    playlists: items("playlists").map((p) => ({ id: p.id, uri: p.uri, name: p.name, ownerName: p.owner?.display_name ?? "", trackCount: p.tracks?.total ?? 0, imageUrl: image(p.images) })),
    shows: items("shows").map(showOf),
    episodes: items("episodes").map((e) => episodeOf(e)),
  };
}

// Best-effort: find a single track matching "artist - title" or free text.
// Returns the top hit or null.
export async function resolveTrack(query) {
  const results = await searchTracks(query, 1);
  return results[0] ?? null;
}

// ---- Verified lookup for curated picks --------------------------------------
// Free-text search happily returns karaoke uploads, covers, DJ-mix cuts and
// live TV versions for a famous title. A curated pick only counts when the
// artist and title really match and the version is the plain original.

// Rejected outright unless the requested title asks for that version itself.
const VARIANT = /\b(karaoke|in the style of|originally performed|made famous|tribute|covered|cover version|instrumental|acoustic|live|unplugged|mixed|recap|sped up|slowed|nightcore|reverb|lullaby|8 bit|piano version|re recorded|workout)\b/g;
// Radio-show episode cuts: "(ABGT674)", "(ASOT 1000)", "(FYH491)".
const RADIO_SHOW = /\(\s*[A-Z]{2,5}\s?\d{3,4}\s*\)/;
// Real releases, but not what a plain "artist — title" pick means.
const SOFT_VARIANT = /\b(remix|rmx|bootleg|mashup|vip|dub|extended|club mix|radio edit|version|stripped)\b/g;
const FAKE_ARTIST = /karaoke|tribute|in the style of|cover|made famous|backing track/i;

const norm = (s) => String(s ?? "").replace(/ß/g, "ss").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
  .replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();
// "Levels - Radio Edit", "Latch (feat. Sam Smith)" → "levels", "latch"
const baseTitle = (s) => norm(String(s ?? "").replace(/\s[-–—]\s.*$/, "").replace(/[([].*?[)\]]/g, ""));
const words = (re, s) => new Set([...norm(s).matchAll(re)].map((m) => m[1]));
const artistParts = (s) => String(s ?? "")
  .split(/\s*(?:,|&|\+|\/|\bfeat\.?|\bft\.?|\bfeaturing\b|\bwith\b|\bx\b|\bund\b|\band\b)\s*/i)
  .map(norm).filter(Boolean);

function editDistance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const up = row[j];
      row[j] = Math.min(up + 1, row[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = up;
    }
  }
  return row[b.length];
}

// Spelling variants the curator gets slightly wrong ("Mexico"/"Mexiko",
// "Micky"/"Mickie"): about one edit per six characters, never on short strings.
const nearlySame = (a, b) =>
  Math.min(a.length, b.length) >= 6 && editDistance(a, b) <= Math.floor(Math.max(a.length, b.length) / 6);

function artistMatches(wanted, candidateArtists) {
  const parts = [norm(wanted), ...artistParts(wanted)];
  return candidateArtists.map(norm).some((c) =>
    parts.some((p) => p === c || nearlySame(p, c) || (p.length >= 4 && c.length >= 4 && (c.includes(p) || p.includes(c)))));
}

// Score one search hit against the pick, or null when it doesn't qualify.
export function scoreCandidate(track, { artist, title }) {
  if (track.artists.some((a) => FAKE_ARTIST.test(a))) return null;
  if (!artistMatches(artist, track.artists)) return null;
  const want = baseTitle(title), got = baseTitle(track.name);
  if (!want || !got) return null;
  const exact = want === got;
  const near = !exact && nearlySame(want, got);
  if (!exact && !near && !(Math.min(want.length, got.length) >= 4 && (got.startsWith(want) || want.startsWith(got)))) return null;

  const asked = words(VARIANT, title);
  const release = `${track.name} ${track.albumName}`;
  if ([...words(VARIANT, release)].some((w) => !asked.has(w))) return null;
  if (RADIO_SHOW.test(release) && !RADIO_SHOW.test(title)) return null;

  const askedSoft = words(SOFT_VARIANT, title);
  const softPenalty = [...words(SOFT_VARIANT, track.name)].filter((w) => !askedSoft.has(w)).length * 1.5;
  return (exact ? 3 : near ? 2.5 : 1)
    - softPenalty
    - (track.albumType === "compilation" ? 1.5 : 0)
    + (track.popularity ?? 0) / 50;
}

function bestMatch(candidates, pick) {
  let best = null;
  for (const track of candidates) {
    const score = scoreCandidate(track, pick);
    if (score !== null && (!best || score > best.score)) best = { track, score };
  }
  return best;
}

export function pickBestTrack(candidates, pick) {
  return bestMatch(candidates, pick)?.track ?? null;
}

// The artist's best-known clean track that isn't taken yet — the stand-in
// when the curator got the artist right but the title wrong.
export async function findArtistTrack(artist, takenIds) {
  const a = String(artist ?? "").replace(/"/g, "").trim();
  if (!a) return null;
  let best = null, bestScore = -Infinity;
  for (const track of await searchTracks(`artist:"${a}"`, 10)) {
    if (takenIds.has(track.id)) continue;
    if (track.artists.some((x) => FAKE_ARTIST.test(x)) || !artistMatches(a, track.artists)) continue;
    const release = `${track.name} ${track.albumName}`;
    if (words(VARIANT, release).size || RADIO_SHOW.test(release)) continue;
    const score = (track.popularity ?? 0) / 50
      - words(SOFT_VARIANT, track.name).size * 1.5
      - (track.albumType === "compilation" ? 1.5 : 0);
    if (score > bestScore) { best = track; bestScore = score; }
  }
  return best;
}

// Field-filtered search first. Plain text runs as well when that found no
// clean original (score < 3: nothing, only remixes/compilations, or a title
// whose punctuation trips the field syntax). Both go through the same
// verification.
export async function findTrack({ artist, title }) {
  const a = String(artist ?? "").replace(/"/g, "").trim();
  const t = String(title ?? "").replace(/"/g, "").trim();
  if (!a || !t) return null;
  const pick = { artist: a, title: t };
  const strict = await searchTracks(`track:"${t}" artist:"${a}"`, 10);
  const best = bestMatch(strict, pick);
  if (best && best.score >= 3) return best.track;
  return pickBestTrack([...strict, ...(await searchTracks(`${a} ${t}`, 10))], pick);
}
