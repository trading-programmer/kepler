// The assistant's radio: the next song always. A playlist that runs on: a few picks wait ahead of the one playing (the
// curator takes about half a minute, a skip should not), the played ones leave it behind the owner, a few kept for
// previous. What the owner rated 1 to 10 steers the next ones and an unrated song says nothing
// (integrations/spotify/discover.js); the genres the owner picked, fixed ones and their own, bend them.

import { getMeta, setMeta, setMusicBatchPlaylist } from "../../core/db.js";
import { discover, KEPLER_PLAYLIST_TAG } from "./discover.js";
import { assistantName } from "../../core/identity.js";
import { getCurrentPlayback, playContext, setShuffle } from "./playback.js";
import { createPlaylist, listMyPlaylists, getPlaylistTracks, getPlaylistPage, addTracksToPlaylist, removeTracksFromPlaylist } from "./playlists.js";

// Named after the assistant when it is made; found again by its id (meta), not its name.
export const radioName = () => `${assistantName()} Radio`;
export const RADIO_GENRES = ["Pop", "Rock", "Hip-Hop", "Electronic", "Country", "Indie", "Jazz", "Metal", "R&B", "Classical"];
const META = "music:radio"; // { playlist, on, last, genres, custom, lane }
const LOW = 3;              // fewer ahead than this: the curator picks again,
const FULL = 8;             // up to this many ahead — a list that visibly runs on, in fewer, larger picks
const BEHIND = 5;           // the played ones kept for previous

const read = () => ({ playlist: null, on: false, last: null, genres: [], custom: [], lane: null, ...JSON.parse(getMeta(META) ?? "null") });
const write = (patch) => { const next = { ...read(), ...patch }; setMeta(META, JSON.stringify(next)); return next; };

let picking = null;
// Bumped whenever its playlist changes here: the Media station reads it again when this moves, not on a timer.
let rev = 0;
const add = (id, uris) => addTracksToPlaylist(id, uris).then((r) => { rev++; return r; });
const drop = (id, uris) => removeTracksFromPlaylist(id, uris).then((r) => { rev++; return r; });

// What the Music widget shows: on or not, the genres picked and the owner's own, whether the curator is at it.
export function radioView() {
  const r = read();
  return { on: r.on, genres: r.genres, custom: r.custom, fixed: RADIO_GENRES, picking: !!picking, rev, low: LOW };
}

// The playlist the radio plays from, and whether it plays now — the Media station marks it and keeps it from deletion.
export const radioPlaylistId = () => read().playlist?.id ?? null;
export const radioOn = () => read().on;

// The Media station's radio: the ones played behind the owner (kept for previous), the one playing, the ones waiting ahead.
export async function radioQueue() {
  const r = read();
  if (!r.playlist) return { on: false, behind: [], now: null, ahead: [] };
  const [state, { tracks }] = await Promise.all([getCurrentPlayback(), getPlaylistPage(r.playlist.id)]);
  const at = state?.contextUri === r.playlist.uri ? tracks.findIndex((t) => t.uri === state.trackUri) : -1;
  if (at < 0) return { on: false, behind: [], now: null, ahead: tracks };
  return { on: true, behind: tracks.slice(Math.max(0, at - BEHIND), at), now: tracks[at], ahead: tracks.slice(at + 1) };
}

// The playlist: made once, made again when the owner removed it from the owner's library.
async function radioPlaylist() {
  const { playlist } = read();
  if (playlist?.id && (await listMyPlaylists()).some((p) => p.id === playlist.id)) return playlist;
  const created = await createPlaylist({ name: radioName(), description: `${KEPLER_PLAYLIST_TAG} — the next song always, from what fans of your artists play and what you rated` });
  write({ playlist: created });
  return created;
}

// Its tracks and where the owner is in them: at -1 when the one playing is not among them.
async function position(playlist, state) {
  const tracks = await getPlaylistTracks(playlist.id);
  const at = tracks.findIndex((t) => t.uri === state?.trackUri);
  return { tracks, at, ahead: at < 0 ? tracks.length : tracks.length - at - 1 };
}

// The lane after `last` among the genres picked, in their order: each round of picks stays in one, the next round moves on
// (2026-12-10: several genres in one round changed from one to the next song by song).
export const nextLane = (genres, last) => (genres.length ? genres[(genres.indexOf(last) + 1) % genres.length] : null);

// count more picks onto its end, all in the next lane; one pick at a time, a second asker shares it. Picks made for genres the
// owner changed meanwhile are dropped: the next tick picks for the new ones.
function fill(playlist, count, pick) {
  return (picking ??= (async () => {
    const { genres, lane: last } = read();
    const lane = nextLane(genres, last);
    const batch = await pick({ kind: "radio", count, genres: lane ? [lane] : [] });
    if (String(read().genres) !== String(genres)) return 0;
    await add(playlist.id, batch.recs.map((r) => r.uri));
    setMusicBatchPlaylist(batch.id, { playlistId: playlist.id, playlistUrl: playlist.url });
    write({ lane });
    console.log(`[radio] ${batch.recs.length} picked ahead${lane ? ` (${lane})` : ""}`);
    return batch.recs.length;
  })().finally(() => { picking = null; }));
}

// The widget's radio: what the owner has not heard yet from its first (picked first when too few wait), in order —
// shuffled, the ones behind would not be the played ones.
export async function startRadio({ pick = discover } = {}) {
  const playlist = await radioPlaylist();
  let tracks = await getPlaylistTracks(playlist.id);
  const heard = tracks.findIndex((t) => t.uri === read().last) + 1;
  if (heard) {
    await drop(playlist.id, tracks.slice(0, heard).map((t) => t.uri));
    tracks = tracks.slice(heard);
  }
  // Picks for genres the owner changed while it picked are dropped: once more, for the owner's new ones.
  if (tracks.length < LOW && !(await fill(playlist, FULL - tracks.length, pick))) await fill(playlist, FULL - tracks.length, pick);
  await playContext(playlist.uri, undefined, { fromStart: true });
  await setShuffle(false);
  write({ on: true });
  return { played: radioName() };
}

// Once a minute (music-radio) and after a skip: whether its playlist plays — started here or in Spotify itself, it is
// in the owner's library —, then where the owner is, the played ones behind the owner trimmed, more picked when few wait.
export async function radioTick({ pick = discover } = {}) {
  const r = read();
  if (!r.playlist) return null;
  const state = await getCurrentPlayback();
  const on = state?.contextUri === r.playlist.uri;
  if (on !== r.on) write({ on });
  if (!on) return null;
  const { tracks, at, ahead } = await position(r.playlist, state);
  if (at < 0) return null;
  write({ last: state.trackUri });
  if (at > BEHIND && !state.shuffleState) await drop(r.playlist.id, tracks.slice(0, at - BEHIND).map((t) => t.uri));
  if (ahead < LOW) await fill(r.playlist, FULL - ahead, pick);
  return { ahead };
}

// By hand: count more onto its end, whether it
// plays or not — it runs on through them before it picks again.
export async function moreRadio({ count = 5, pick = discover } = {}) {
  const playlist = await radioPlaylist();
  return { added: await fill(playlist, count, pick) };
}

// New picks for what waits: the ones not heard yet go — playing, the one on and the next stay (as a change of genres
// keeps them) — and FULL are picked anew.
export async function freshRadio({ pick = discover } = {}) {
  const playlist = await radioPlaylist();
  const state = await getCurrentPlayback();
  const { tracks, at } = await position(playlist, state);
  const playing = state?.contextUri === playlist.uri && at >= 0;
  const from = playing ? at + 2 : tracks.findIndex((t) => t.uri === read().last) + 1;
  const stale = tracks.slice(from);
  if (stale.length) await drop(playlist.id, stale.map((t) => t.uri));
  const kept = playing ? Math.min(1, tracks.length - at - 1) : 0;
  return { dropped: stale.length, added: await fill(playlist, FULL - kept, pick) };
}

export const nudgeRadio = (opts) => radioTick(opts).catch((e) => console.warn(`[radio] ${e.message}`));

// The genres the owner picked (fixed ones and the owner's own, several at once) and the owner's own the owner keeps: while it plays the next song
// stays, the ones after it make way for the new mood.
export async function setRadioGenres({ genres = [], custom = [] }, { pick = discover } = {}) {
  const r = write({ genres: [...new Set(genres)], custom: [...new Set(custom)] });
  if (r.on && r.playlist) {
    const state = await getCurrentPlayback();
    if (state?.contextUri === r.playlist.uri) {
      const { tracks, at } = await position(r.playlist, state);
      const after = at < 0 ? [] : tracks.slice(at + 2);
      if (after.length) await drop(r.playlist.id, after.map((t) => t.uri));
      nudgeRadio({ pick });
    }
  }
  return radioView();
}
