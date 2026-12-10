// core/db/personal.js — Spotify and the Google account's tokens.

import db from "./connection.js";
import "./schema.js";

// ######################## SPOTIFY ########################

const upsertSpotifyTokensStmt = db.prepare(`
  INSERT INTO spotify_tokens (id, accessToken, refreshToken, expiresAt, scope, connectedAt, updatedAt)
  VALUES (1, @accessToken, @refreshToken, @expiresAt, @scope, @connectedAt, @updatedAt)
  ON CONFLICT(id) DO UPDATE SET
    accessToken = excluded.accessToken,
    refreshToken = excluded.refreshToken,
    expiresAt = excluded.expiresAt,
    scope = excluded.scope,
    updatedAt = excluded.updatedAt
`);

export function upsertSpotifyTokens({ accessToken, refreshToken, expiresAt, scope }) {
  const now = new Date().toISOString();
  const existing = getSpotifyTokens();
  upsertSpotifyTokensStmt.run({
    accessToken: accessToken ?? null,
    refreshToken,
    expiresAt: expiresAt ?? null,
    scope: scope ?? null,
    connectedAt: existing?.connectedAt ?? now,
    updatedAt: now,
  });
}

const selectSpotifyTokensStmt = db.prepare(`SELECT * FROM spotify_tokens WHERE id = 1`);

export function getSpotifyTokens() {
  return selectSpotifyTokensStmt.get() ?? null;
}

// ######################## GOOGLE ACCOUNT ########################

const upsertGoogleTokensStmt = db.prepare(`
  INSERT INTO google_tokens (id, accessToken, refreshToken, expiresAt, scope, email, connectedAt, updatedAt)
  VALUES (1, @accessToken, @refreshToken, @expiresAt, @scope, @email, @connectedAt, @updatedAt)
  ON CONFLICT(id) DO UPDATE SET
    accessToken = excluded.accessToken,
    refreshToken = excluded.refreshToken,
    expiresAt = excluded.expiresAt,
    scope = excluded.scope,
    email = excluded.email,
    connectedAt = excluded.connectedAt,
    updatedAt = excluded.updatedAt
`);

// A new consent (another refresh token) is a new connection; a refresh keeps its date.
export function upsertGoogleTokens({ accessToken, refreshToken, expiresAt, scope, email }) {
  const now = new Date().toISOString();
  const existing = getGoogleTokens();
  upsertGoogleTokensStmt.run({
    accessToken: accessToken ?? null,
    refreshToken,
    expiresAt: expiresAt ?? null,
    scope: scope ?? null,
    email: email ?? null,
    connectedAt: existing?.refreshToken === refreshToken ? existing.connectedAt : now,
    updatedAt: now,
  });
}

const selectGoogleTokensStmt = db.prepare(`SELECT * FROM google_tokens WHERE id = 1`);

export function getGoogleTokens() {
  return selectGoogleTokensStmt.get() ?? null;
}

const deleteGoogleTokensStmt = db.prepare(`DELETE FROM google_tokens WHERE id = 1`);

export function deleteGoogleTokens() {
  deleteGoogleTokensStmt.run();
}

const insertSpotifyListenStmt = db.prepare(`
  INSERT OR IGNORE INTO spotify_listens
    (trackId, playedAt, trackName, artistName, artistId, albumName, albumId, durationMs, contextType, contextUri)
  VALUES (@trackId, @playedAt, @trackName, @artistName, @artistId, @albumName, @albumId, @durationMs, @contextType, @contextUri)
`);

export function insertSpotifyListen(entry) {
  insertSpotifyListenStmt.run({
    trackId: entry.trackId,
    playedAt: entry.playedAt,
    trackName: entry.trackName ?? null,
    artistName: entry.artistName ?? null,
    artistId: entry.artistId ?? null,
    albumName: entry.albumName ?? null,
    albumId: entry.albumId ?? null,
    durationMs: entry.durationMs ?? null,
    contextType: entry.contextType ?? null,
    contextUri: entry.contextUri ?? null,
  });
}

export const insertSpotifyListensMany = db.transaction((entries) => {
  let inserted = 0;
  for (const e of entries) {
    const r = insertSpotifyListenStmt.run({
      trackId: e.trackId,
      playedAt: e.playedAt,
      trackName: e.trackName ?? null,
      artistName: e.artistName ?? null,
      artistId: e.artistId ?? null,
      albumName: e.albumName ?? null,
      albumId: e.albumId ?? null,
      durationMs: e.durationMs ?? null,
      contextType: e.contextType ?? null,
      contextUri: e.contextUri ?? null,
    });
    if (r.changes > 0) inserted++;
  }
  return inserted;
});

const selectLatestListenStmt = db.prepare(
  `SELECT playedAt FROM spotify_listens ORDER BY playedAt DESC LIMIT 1`
);

export function getLatestListenPlayedAt() {
  return selectLatestListenStmt.get()?.playedAt ?? null;
}

const selectRecentListensStmt = db.prepare(
  `SELECT * FROM spotify_listens ORDER BY playedAt DESC LIMIT ?`
);

export function readRecentSpotifyListens(limit = 100) {
  return selectRecentListensStmt.all(limit);
}

const countListensStmt = db.prepare(`SELECT COUNT(*) AS n FROM spotify_listens`);

export function countSpotifyListens() {
  return countListensStmt.get().n;
}

const upsertTasteStmt = db.prepare(`
  INSERT INTO spotify_taste (snapshotDate, capturedAt, profile)
  VALUES (@snapshotDate, @capturedAt, @profile)
  ON CONFLICT(snapshotDate) DO UPDATE SET
    capturedAt = excluded.capturedAt,
    profile = excluded.profile
`);

export function upsertSpotifyTaste({ snapshotDate, profile }) {
  upsertTasteStmt.run({
    snapshotDate,
    capturedAt: new Date().toISOString(),
    profile: JSON.stringify(profile),
  });
}

const selectLatestTasteStmt = db.prepare(
  `SELECT * FROM spotify_taste ORDER BY snapshotDate DESC LIMIT 1`
);

export function getLatestSpotifyTaste() {
  const row = selectLatestTasteStmt.get();
  if (!row) return null;
  return { ...row, profile: JSON.parse(row.profile) };
}

// ---- Kepler's music discoveries (integrations/spotify/discover.js) ----

const insertMusicBatchStmt = db.prepare(`INSERT INTO music_batches (kind, request, createdAt) VALUES (@kind, @request, @createdAt)`);
const insertMusicRecStmt = db.prepare(`
  INSERT INTO music_recs (batchId, trackId, uri, name, artistName, artistId, albumName, albumImageUrl, reason, via, source, createdAt)
  VALUES (@batchId, @trackId, @uri, @name, @artistName, @artistId, @albumName, @albumImageUrl, @reason, @via, @source, @createdAt)
`);

// A batch and its tracks, in the curator's order; returns the batch id.
export const insertMusicBatch = db.transaction(({ kind, request = null, recs }) => {
  const createdAt = new Date().toISOString();
  const batchId = Number(insertMusicBatchStmt.run({ kind, request, createdAt }).lastInsertRowid);
  for (const r of recs) {
    insertMusicRecStmt.run({
      batchId, createdAt, trackId: r.trackId, uri: r.uri, name: r.name ?? null, artistName: r.artistName ?? null,
      artistId: r.artistId ?? null, albumName: r.albumName ?? null, albumImageUrl: r.albumImageUrl ?? null,
      reason: r.reason ?? null, via: r.via ?? null, source: r.source ?? null,
    });
  }
  return batchId;
});

export function setMusicBatchPlaylist(id, { playlistId, playlistUrl }) {
  db.prepare(`UPDATE music_batches SET playlistId = ?, playlistUrl = ? WHERE id = ?`).run(playlistId, playlistUrl ?? null, id);
}

// A playlist deleted on Spotify: the batches that went into it have none any more.
export function clearMusicBatchPlaylist(playlistId) {
  db.prepare(`UPDATE music_batches SET playlistId = NULL, playlistUrl = NULL WHERE playlistId = ?`).run(playlistId);
}

const recsOfBatchStmt = db.prepare(`SELECT * FROM music_recs WHERE batchId = ? ORDER BY id`);
const withRecs = (b) => b && { ...b, recs: recsOfBatchStmt.all(b.id) };

export function getMusicBatch(id) {
  return withRecs(db.prepare(`SELECT * FROM music_batches WHERE id = ?`).get(id));
}

export function readMusicBatches(limit = 14) {
  return db.prepare(`SELECT * FROM music_batches ORDER BY id DESC LIMIT ?`).all(limit).map(withRecs);
}

export function lastMusicBatch(kind) {
  return db.prepare(`SELECT * FROM music_batches WHERE kind = ? ORDER BY id DESC LIMIT 1`).get(kind) ?? null;
}

export function getMusicRec(id) {
  return db.prepare(`SELECT * FROM music_recs WHERE id = ?`).get(id) ?? null;
}

// A playlist Kepler built (the Media station): why each of its tracks is there.
const savePlaylistPickStmt = db.prepare(`INSERT OR REPLACE INTO spotify_playlist_picks (playlistId, trackId, genre, reason, createdAt) VALUES (?, ?, ?, ?, ?)`);
export const savePlaylistPicks = db.transaction((playlistId, picks) => {
  const at = new Date().toISOString();
  for (const p of picks) savePlaylistPickStmt.run(playlistId, p.trackId, p.genre ?? null, p.reason ?? null, at);
});
export function readPlaylistPicks(playlistId) {
  return db.prepare(`SELECT trackId, genre, reason FROM spotify_playlist_picks WHERE playlistId = ?`).all(playlistId);
}
export function forgetPlaylistPicks(playlistId) {
  db.prepare(`DELETE FROM spotify_playlist_picks WHERE playlistId = ?`).run(playlistId);
}

// Podcast episodes the owner marked heard (the Media station).
export function readHeardEpisodeIds() {
  return new Set(db.prepare(`SELECT episodeId FROM podcast_heard`).pluck().all());
}
const heardStmt = db.prepare(`INSERT OR REPLACE INTO podcast_heard (episodeId, heardAt) VALUES (?, ?)`);
const unheardStmt = db.prepare(`DELETE FROM podcast_heard WHERE episodeId = ?`);
export const setEpisodesHeard = db.transaction((ids, heard) => {
  const at = new Date().toISOString();
  for (const id of ids) (heard ? heardStmt.run(id, at) : unheardStmt.run(id));
});

// The shows Kepler suggested (the Media station's Kepler suggests).
const suggestionOf = (r) => r && { ...r, because: JSON.parse(r.because ?? "[]"), sample: r.sample ? JSON.parse(r.sample) : null };
const insertSuggestionStmt = db.prepare(`INSERT INTO podcast_suggestions (roundAt, focus, showId, name, publisher, imageUrl, language, cadence, avgMinutes, latestAt, why, because, sample)
  VALUES (@roundAt, @focus, @showId, @name, @publisher, @imageUrl, @language, @cadence, @avgMinutes, @latestAt, @why, @because, @sample)`);
export const insertPodcastSuggestions = db.transaction((roundAt, focus, rows) => {
  for (const r of rows) {
    insertSuggestionStmt.run({
      roundAt, focus: focus || null, showId: r.showId, name: r.name, publisher: r.publisher ?? null, imageUrl: r.imageUrl ?? null,
      language: r.language ?? null, cadence: r.cadence ?? null, avgMinutes: r.avgMinutes ?? null, latestAt: r.latestAt ?? null,
      why: r.why ?? null, because: JSON.stringify(r.because ?? []), sample: r.sample ? JSON.stringify(r.sample) : null,
    });
  }
});
export function readPodcastSuggestions(limit = 200) {
  return db.prepare(`SELECT * FROM podcast_suggestions ORDER BY id DESC LIMIT ?`).all(limit).map(suggestionOf);
}
export function getPodcastSuggestion(id) {
  return suggestionOf(db.prepare(`SELECT * FROM podcast_suggestions WHERE id = ?`).get(id));
}
export function decidePodcastSuggestion(id, status, reason = null) {
  db.prepare(`UPDATE podcast_suggestions SET status = ?, reason = ?, decidedAt = ? WHERE id = ?`).run(status, reason, new Date().toISOString(), id);
}
export function lastPodcastRoundAt() {
  return db.prepare(`SELECT MAX(roundAt) FROM podcast_suggestions`).pluck().get() ?? null;
}

// The pick a track was, its newest: the Music widget's rating.
export function pickOfTrack(trackId) {
  return db.prepare(`SELECT * FROM music_recs WHERE trackId = ? ORDER BY id DESC LIMIT 1`).get(trackId) ?? null;
}

const MUSIC_REC_FIELDS = new Set(["plays", "playDays", "lastPlayedAt", "savedAt", "feedback", "verdict", "settledAt", "rating"]);
export function updateMusicRec(id, fields) {
  const keys = Object.keys(fields).filter((k) => MUSIC_REC_FIELDS.has(k));
  if (keys.length !== Object.keys(fields).length) throw new Error(`music_recs: not updatable: ${Object.keys(fields).filter((k) => !MUSIC_REC_FIELDS.has(k)).join(", ")}`);
  if (!keys.length) return;
  db.prepare(`UPDATE music_recs SET ${keys.map((k) => `${k} = @${k}`).join(", ")} WHERE id = @id`).run({ ...fields, id });
}

// Every pick so far (newest first), or those since an ISO time.
export function readMusicRecs({ sinceIso = null } = {}) {
  return sinceIso
    ? db.prepare(`SELECT * FROM music_recs WHERE createdAt >= ? ORDER BY id DESC`).all(sinceIso)
    : db.prepare(`SELECT * FROM music_recs ORDER BY id DESC`).all();
}

// The picks the owner rated (newest first), each with what its batch was asked for: the taste profile's material.
export function readRatedMusicRecs() {
  return db.prepare(`SELECT r.*, b.kind AS batchKind, b.request AS batchRequest FROM music_recs r JOIN music_batches b ON b.id = r.batchId WHERE r.rating IS NOT NULL ORDER BY r.id DESC`).all();
}

// The picks without a verdict yet, each with its batch's kind.
export function readOpenMusicRecs() {
  return db.prepare(`SELECT r.*, b.kind AS batchKind FROM music_recs r JOIN music_batches b ON b.id = r.batchId WHERE r.verdict IS NULL ORDER BY r.id`).all();
}

// His plays of a track since a time, oldest first.
export function listensOfTrackSince(trackId, sinceIso) {
  return db.prepare(`SELECT playedAt, contextUri FROM spotify_listens WHERE trackId = ? AND playedAt >= ? ORDER BY playedAt`).all(trackId, sinceIso);
}

// What the owner has heard: the tracks, and the primary artists by id and by name.
export function listenedMusic() {
  const tracks = new Set(db.prepare(`SELECT DISTINCT trackId FROM spotify_listens`).pluck().all());
  const artistIds = new Set(db.prepare(`SELECT DISTINCT artistId FROM spotify_listens WHERE artistId IS NOT NULL`).pluck().all());
  const artistNames = new Set();
  for (const n of db.prepare(`SELECT DISTINCT artistName FROM spotify_listens WHERE artistName IS NOT NULL`).pluck().all()) {
    for (const part of n.split(", ")) artistNames.add(part);
  }
  return { tracks, artistIds, artistNames };
}
