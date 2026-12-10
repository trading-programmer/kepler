import express from "express";
import { buildAuthorizeUrl, consumeState, exchangeCodeForTokens, getConnectionStatus, redirectUri } from "../integrations/spotify/oauth.js";
import { getMe } from "../integrations/spotify/client.js";
import { countSpotifyListens, getLatestSpotifyTaste, readMusicBatches, getMusicBatch, getMusicRec, updateMusicRec, setMusicBatchPlaylist, clearMusicBatchPlaylist, pickOfTrack, readPlaylistPicks, savePlaylistPicks, forgetPlaylistPicks } from "../core/db.js";
import { runSync } from "../integrations/spotify/sync.js";
import { resume as spotifyResume, pause as spotifyPause, skipNext as spotifyNext, skipPrevious as spotifyPrev, getDevices, getCurrentPlayback, playTracks, playContext, queueTrack, setVolume, setShuffle, getQueue, seek } from "../integrations/spotify/playback.js";
import { podcasts, podcastSummary, showEpisodes, markHeard, followShow } from "../integrations/spotify/podcasts.js";
import { startRound, suggestionsView, decideSuggestion } from "../integrations/spotify/podcastSuggest.js";
import { resolveTrack, searchAll } from "../integrations/spotify/search.js";
import { spotifyFetch } from "../integrations/spotify/client.js";
import { listMyPlaylists, createPlaylist, addTracksToPlaylist, removeTracksFromPlaylist, unfollowPlaylist, findMyPlaylistByName, getPlaylistTracks, getPlaylistPage, renamePlaylist, trackOf } from "../integrations/spotify/playlists.js";
import { discover, discoverStats, hasScope, verdictOf, KEPLER_PLAYLIST_TAG } from "../integrations/spotify/discover.js";
import { startRadio, setRadioGenres, radioView, nudgeRadio, radioPlaylistId, radioOn, radioQueue, moreRadio, freshRadio } from "../integrations/spotify/radio.js";
import { assistantName, locale } from "../core/identity.js";
import { recommendTracks } from "../integrations/spotify/recommender.js";
import { startDraft, readDraft, dropFromDraft, saveDraft, discardDraft } from "../integrations/spotify/drafts.js";
import { forOwner } from "../assistant/claudeReserve.js";
import { hereView, playHere } from "../integrations/spotify/here.js";

// A playback call without a device to play on says so; anything else is a 500.
function fail(res, e) {
  if (e.code === "NO_ACTIVE_DEVICE") return res.status(409).json({ error: "NO_ACTIVE_DEVICE", message: "Open Spotify on a device first." });
  // Spotify lets only a Premium account steer the player: said as that, not as a 500 "Spotify 403".
  if (/^Spotify 403\b/.test(e.message) && /PREMIUM_REQUIRED/.test(e.message)) return res.status(403).json({ error: "PREMIUM_REQUIRED", message: "Spotify Premium is needed to control playback." });
  res.status(500).json({ error: e.message });
}
// A track's id from its URI (spotify:track:<id>), or null.
const trackId = (uri) => /^spotify:track:([A-Za-z0-9]+)$/.exec(String(uri ?? ""))?.[1] ?? null;
const trackUris = (xs) => Array.isArray(xs) && xs.length > 0 && xs.every((u) => trackId(u));
// What a draft or the store refused: its status and word; the rest as fail() says it.
const refuse = (res, e) => (e.status ? res.status(e.status).json({ error: e.message }) : fail(res, e));
// Spotify writes a playlist's description with HTML entities.
const unescapeHtml = (s) => String(s ?? "").replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
// A playlist as the Media station sorts it: the radio's, one the assistant made, the owner's own, Spotify's, or a followed one.
const kindOf = (p, meId, radioId) => (p.id === radioId ? "radio"
  : p.ownerId === meId ? (p.description.startsWith(KEPLER_PLAYLIST_TAG) ? "kepler" : "mine")
    : p.ownerId === "spotify" ? "spotify" : "followed");
// Which of these tracks are among the owner's liked songs (50 a call).
async function likedAmong(ids) {
  const liked = new Set();
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    const flags = await spotifyFetch(`/me/tracks/contains?ids=${chunk.join(",")}`);
    chunk.forEach((id, j) => { if (flags?.[j]) liked.add(id); });
  }
  return liked;
}

export default function createSpotifyRouter({ cfg }) {
  const router = express.Router();

  // GET /api/spotify/status — connection state for the Music tab.
  router.get("/spotify/status", async (req, res) => {
    try {
      const status = getConnectionStatus();
      let me = null;
      if (status.connected) {
        try {
          const profile = await getMe();
          me = { id: profile.id, displayName: profile.display_name, country: profile.country };
        } catch (e) {
          // Connected flag stays — token may just be temporarily invalid.
          me = { error: e.message };
        }
      }
      res.json({
        enabled: cfg.spotify?.enabled ?? true,
        listens: countSpotifyListens(),
        ...status,
        me,
        redirectUri: redirectUri(), // what the owner's Spotify app must list before Connect works
        keys: !!(process.env.SPOTIFY_CLIENT_ID?.trim() && process.env.SPOTIFY_CLIENT_SECRET?.trim()), // the app's, without which Connect fails
      });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // GET /api/spotify/connect — browser entry point. Redirects to Spotify consent.
  router.get("/spotify/connect", (req, res) => {
    try {
      const url = buildAuthorizeUrl();
      res.redirect(url);
    } catch (e) {
      res.status(500).send(`Spotify connect failed: ${e.message}`);
    }
  });

  // GET /api/spotify/callback — Spotify redirects here with ?code=...&state=...
  router.get("/spotify/callback", async (req, res) => {
    const { code, state, error } = req.query;
    if (error) {
      return res.status(400).send(renderResult(false, `Spotify denied: ${error}`));
    }
    if (!code || !state) {
      return res.status(400).send(renderResult(false, "Missing code or state"));
    }
    if (!consumeState(String(state))) {
      return res.status(400).send(renderResult(false, "Invalid or expired state"));
    }
    try {
      await exchangeCodeForTokens(String(code));
      res.send(renderResult(true, "Spotify connected. You can close this tab."));
    } catch (e) {
      res.status(500).send(renderResult(false, e.message));
    }
  });

  // GET /api/spotify/taste — latest snapshot (topArtists/topTracks/audioFeatures/genres).
  router.get("/spotify/taste", (req, res) => {
    try {
      const snap = getLatestSpotifyTaste();
      if (!snap) return res.json({ available: false });
      res.json({ available: true, ...snap });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // POST /api/spotify/sync — manual trigger (body: { forceTaste?: boolean }).
  router.post("/spotify/sync", async (req, res) => {
    try {
      const { forceTaste = false } = req.body ?? {};
      const result = await runSync({ forceTaste });
      res.json(result);
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // Playback controls ------------------------------------------------------

  // With Kepler Radio's state and, for a track Kepler picked, the pick: its rating.
  router.get("/spotify/playback", async (req, res) => {
    try {
      const [state, devices] = await Promise.all([getCurrentPlayback(), getDevices()]);
      const rec = trackId(state?.trackUri) && pickOfTrack(trackId(state.trackUri));
      // podcasts: the widget's line of new episodes, from the last read of the owner's shows (none of its own).
      res.json({ assistant: assistantName(), state, devices, here: hereView(devices), radio: radioView(), pick: rec ? { id: rec.id, rating: rec.rating, reason: rec.reason } : null, podcasts: podcastSummary() });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  router.post("/spotify/playback/:action", async (req, res) => {
    const { action } = req.params;
    try {
      switch (action) {
        case "play":
        case "resume":
          await spotifyResume();
          break;
        case "pause":
          await spotifyPause();
          break;
        case "next":
          await spotifyNext();
          nudgeRadio(); // a skip on the radio: the next ones picked now, not at the next tick
          break;
        case "previous":
          await spotifyPrev();
          break;
        default:
          return res.status(400).json({ error: `unknown action: ${action}` });
      }
      res.json({ status: "ok", action });
    } catch (e) {
      if (e.code === "NO_ACTIVE_DEVICE") {
        return res.status(409).json({ error: "NO_ACTIVE_DEVICE", message: "Open Spotify on a device first." });
      }
      res.status(500).json({ error: e.message });
    }
  });

  // The orbit's Music widget: the volume, shuffle, the device it plays on, a liked track, the
  // radio with its genres and ratings, and a free text played — what the Music page and the chat's tools did, for a
  // widget's buttons.
  router.post("/spotify/volume", async (req, res) => {
    const percent = Number(req.body?.percent);
    if (!Number.isFinite(percent)) return res.status(400).json({ error: "percent: 0-100" });
    try { res.json(await setVolume(percent)); } catch (e) { fail(res, e); }
  });
  router.post("/spotify/shuffle", async (req, res) => {
    if (typeof req.body?.on !== "boolean") return res.status(400).json({ error: "on: true or false" });
    try { await setShuffle(req.body.on); res.json({ status: "ok", on: req.body.on }); } catch (e) { fail(res, e); }
  });
  // POST /api/spotify/transfer — { deviceId }: playback moves there and goes on.
  router.post("/spotify/transfer", async (req, res) => {
    const { deviceId } = req.body ?? {};
    if (!deviceId) return res.status(400).json({ error: "deviceId required" });
    try { await spotifyFetch("/me/player", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ device_ids: [deviceId], play: true }) }); res.json({ status: "ok" }); }
    catch (e) { fail(res, e); }
  });
  // POST /api/spotify/here — the playback to this PC, its Spotify started first when none runs (integrations/spotify/here.js).
  router.post("/spotify/here", async (req, res) => {
    try { res.json(await playHere()); }
    catch (e) { e.code === "HERE_TIMEOUT" ? res.status(504).json({ error: e.message }) : fail(res, e); }
  });
  // GET /api/spotify/liked?uri= — whether the track is among the liked songs; POST /api/spotify/like { uri, liked }.
  router.get("/spotify/liked", async (req, res) => {
    const id = trackId(req.query.uri);
    if (!id) return res.status(400).json({ error: "uri: spotify:track:<id>" });
    try { res.json({ uri: req.query.uri, liked: !!(await spotifyFetch(`/me/tracks/contains?ids=${id}`))?.[0] }); } catch (e) { fail(res, e); }
  });
  router.post("/spotify/like", async (req, res) => {
    const id = trackId(req.body?.uri);
    if (!id || typeof req.body?.liked !== "boolean") return res.status(400).json({ error: "uri (spotify:track:<id>) and liked (true or false)" });
    try { await spotifyFetch(`/me/tracks?ids=${id}`, { method: req.body.liked ? "PUT" : "DELETE" }); res.json({ uri: req.body.uri, liked: req.body.liked }); }
    catch (e) { fail(res, e); }
  });
  // POST /api/spotify/radio/play — Kepler Radio on the active device (integrations/spotify/radio.js): about half a
  // minute when the curator has to pick first.
  router.post("/spotify/radio/play", async (req, res) => {
    try { res.json({ status: "ok", ...(await startRadio()) }); } catch (e) { fail(res, e); }
  });
  // POST /api/spotify/radio/more — { count } (1–25, 5 when left out): that many picks more onto its end, by hand.
  // POST /api/spotify/radio/fresh — what waits picked anew (playing, the one on and the next stay). Each about half a
  // minute: the curator.
  router.post("/spotify/radio/more", async (req, res) => {
    try { res.json(await moreRadio({ count: Math.min(25, Math.max(1, Number(req.body?.count) || 5)) })); } catch (e) { fail(res, e); }
  });
  router.post("/spotify/radio/fresh", async (req, res) => {
    try { res.json(await freshRadio()); } catch (e) { fail(res, e); }
  });
  // POST /api/spotify/radio/genres — { genres, custom }: the genres picked (several at once) and the owner's own the owner keeps.
  router.post("/spotify/radio/genres", async (req, res) => {
    const { genres, custom } = req.body ?? {};
    const names = (xs) => Array.isArray(xs) && xs.every((x) => typeof x === "string" && x.trim());
    if (!names(genres) || !names(custom)) return res.status(400).json({ error: "genres and custom: lists of names" });
    try { res.json(await setRadioGenres({ genres: genres.map((g) => g.trim()), custom: custom.map((g) => g.trim()) })); } catch (e) { fail(res, e); }
  });
  // POST /api/spotify/rate — { uri, rating }: the owner's 1 to 10 for a track Kepler picked; null takes it back.
  router.post("/spotify/rate", (req, res) => {
    const id = trackId(req.body?.uri), rating = req.body?.rating ?? null;
    if (!id || !(rating === null || (Number.isInteger(rating) && rating >= 1 && rating <= 10))) return res.status(400).json({ error: "uri (spotify:track:<id>) and rating (1-10 or null)" });
    const rec = pickOfTrack(id);
    if (!rec) return res.status(404).json({ error: "NOT_A_PICK", message: `${assistantName()} did not pick this track.` });
    updateMusicRec(rec.id, { rating });
    res.json({ id: rec.id, rating });
  });
  // POST /api/spotify/playText — { q }: one of the owner's playlists by that name, else the track it names best.
  router.post("/spotify/playText", async (req, res) => {
    const q = String(req.body?.q ?? "").trim();
    if (!q) return res.status(400).json({ error: "q required" });
    try {
      const own = await findMyPlaylistByName(q);
      if (own) { await playContext(own.uri); return res.json({ status: "ok", played: `your playlist "${own.name}"` }); }
      const track = await resolveTrack(q);
      if (!track) return res.status(404).json({ error: "NOT_FOUND", message: `Nothing found for "${q}".` });
      await playTracks([track.uri]);
      res.json({ status: "ok", played: `${track.name} — ${track.artistName}` });
    } catch (e) { fail(res, e); }
  });

  // POST /api/spotify/play — { uris } plays tracks or an episode (from { positionMs }: where the owner stopped), { contextUri }
  // a playlist or album: from { offsetUri } on, and with { shuffle } (the Media station's Play and Shuffle) in order or
  // shuffled from a random place of its { total }.
  router.post("/spotify/play", async (req, res) => {
    const { uris, contextUri, offsetUri = null, shuffle, total = 0, positionMs = 0 } = req.body ?? {};
    try {
      if (contextUri) {
        const offsetPosition = shuffle === true && total > 1 ? Math.floor(Math.random() * total) : null;
        const { deviceId } = await playContext(contextUri, undefined, { offsetUri, offsetPosition });
        if (typeof shuffle === "boolean") await setShuffle(shuffle, deviceId);
      } else if (Array.isArray(uris) && uris.length) await playTracks(uris, undefined, { positionMs: Number(positionMs) || 0 });
      else return res.status(400).json({ error: "uris or contextUri required" });
      res.json({ status: "ok" });
    } catch (e) { fail(res, e); }
  });

  // POST /api/spotify/queue — { uris }: each to the end of the queue, in order.
  router.post("/spotify/queue", async (req, res) => {
    const { uris } = req.body ?? {};
    if (!Array.isArray(uris) || !uris.length) return res.status(400).json({ error: "uris required" });
    try {
      for (const uri of uris) await queueTrack(uri);
      res.json({ status: "ok", queued: uris.length });
    } catch (e) { fail(res, e); }
  });

  // Kepler's discoveries (integrations/spotify/discover.js) ------------------

  // GET /api/spotify/discover — the recent batches with what became of each pick, the four weeks' tally, the genres
  // to ask for, and whether the heart can save to the owner's library.
  router.get("/spotify/discover", (req, res) => {
    try {
      const taste = getLatestSpotifyTaste();
      res.json({
        batches: readMusicBatches(14),
        stats: discoverStats(),
        radio: radioView(),
        library: hasScope("user-library-read") && hasScope("user-library-modify"),
        genres: (taste?.profile?.genreCounts ?? []).slice(0, 18).map((g) => g.genre),
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // POST /api/spotify/discover — { count, genres, words }: more on request.
  router.post("/spotify/discover", async (req, res) => {
    const { count = 10, genres = [], words = "" } = req.body ?? {};
    try { res.json(await discover({ kind: "more", count: Number(count) || 10, genres: Array.isArray(genres) ? genres : [], words })); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });

  // POST /api/spotify/recs/:id/feedback — { feedback: "like" | "dislike" | null }. A like saves the track to the owner's
  // library (when the connection allows it); a dislike takes the song out of its playlist — the song, not its artist.
  router.post("/spotify/recs/:id/feedback", async (req, res) => {
    const rec = getMusicRec(Number(req.params.id));
    if (!rec) return res.status(404).json({ error: "no such pick" });
    const feedback = req.body?.feedback ?? null;
    if (![null, "like", "dislike"].includes(feedback)) return res.status(400).json({ error: "feedback: like, dislike or null" });
    try {
      let savedAt = rec.savedAt;
      if (feedback === "like" && !savedAt && hasScope("user-library-modify")) {
        await spotifyFetch(`/me/tracks?ids=${encodeURIComponent(rec.trackId)}`, { method: "PUT" });
        savedAt = new Date().toISOString();
      }
      const batch = getMusicBatch(rec.batchId);
      if (feedback === "dislike" && batch?.playlistId) await removeTracksFromPlaylist(batch.playlistId, [rec.uri]);
      const next = { ...rec, feedback, savedAt };
      const verdict = verdictOf(next, { radio: batch?.kind === "radio" });
      updateMusicRec(rec.id, { feedback, savedAt, verdict, settledAt: verdict ? new Date().toISOString() : null });
      res.json(getMusicRec(rec.id));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // POST /api/spotify/batches/:id/playlist — a batch on request as a playlist of its own.
  router.post("/spotify/batches/:id/playlist", async (req, res) => {
    const batch = getMusicBatch(Number(req.params.id));
    if (!batch) return res.status(404).json({ error: "no such batch" });
    if (batch.playlistId) return res.json({ id: batch.playlistId, url: batch.playlistUrl });
    try {
      const day = new Date(batch.createdAt).toLocaleDateString(locale(), { day: "numeric", month: "short" });
      const topic = batch.request ? batch.request.replace(/^genres /, "").replace(/; in his words: /, " · ").replace(/"/g, "") : "Discoveries";
      const created = await createPlaylist({ name: `${assistantName()} · ${topic}`.slice(0, 80) + ` · ${day}`, description: `${KEPLER_PLAYLIST_TAG} — ${batch.recs.length} discoveries${batch.request ? `, ${batch.request}` : ""}`.slice(0, 300) });
      await addTracksToPlaylist(created.id, batch.recs.filter((r) => r.verdict !== "disliked").map((r) => r.uri));
      setMusicBatchPlaylist(batch.id, { playlistId: created.id, playlistUrl: created.url });
      res.json({ id: created.id, url: created.url });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // GET /api/spotify/playlists/kepler — the playlists the assistant made (by their description), the radio's first.
  router.get("/spotify/playlists/kepler", async (req, res) => {
    try {
      const mine = (await listMyPlaylists()).filter((p) => p.description.startsWith(KEPLER_PLAYLIST_TAG));
      const radioId = radioPlaylistId();
      mine.sort((a, b) => (b.id === radioId) - (a.id === radioId));
      res.json(mine);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // DELETE /api/spotify/playlists/:id — any of the owner's playlists (the Media station).
  // Spotify deletes none: unfollowing the owner's own is it, the owner's account page restores it for 90 days; one the owner follows stays
  // with its owner. The radio's is refused while the radio plays from it, and comes back when it is played next.
  router.delete("/spotify/playlists/:id", async (req, res) => {
    try {
      const target = (await listMyPlaylists()).find((p) => p.id === req.params.id);
      if (!target) return res.status(404).json({ error: "not among your playlists" });
      if (target.id === radioPlaylistId() && radioOn()) return res.status(409).json({ error: "RADIO_ON", message: "The radio plays from it." });
      await unfollowPlaylist(target.id);
      clearMusicBatchPlaylist(target.id);
      forgetPlaylistPicks(target.id);
      res.json({ status: "deleted", id: target.id, name: target.name });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // The Media station (vscode-extension/media/media.js) ------------------

  // GET /api/spotify/library — the owner's playlists, each with its kind; how many liked songs; whether a public playlist can
  // be changed (the scope came with the station: one reconnect).
  router.get("/spotify/library", async (req, res) => {
    try {
      const [me, playlists, liked] = await Promise.all([getMe(), listMyPlaylists(), spotifyFetch("/me/tracks?limit=1")]);
      const radioId = radioPlaylistId();
      res.json({
        assistant: assistantName(), meId: me.id, likedTotal: liked?.total ?? 0, radioOn: radioOn(),
        scopes: { modifyPublic: hasScope("playlist-modify-public") },
        playlists: playlists.map((p) => ({ ...p, description: unescapeHtml(p.description), kind: kindOf(p, me.id, radioId) })),
      });
    } catch (e) { fail(res, e); }
  });

  // GET /api/spotify/playlists/:id/tracks?offset=&kepler=1 — 100 of its tracks with the owner's likes and, on Kepler's, why
  // each is there. Spotify keeps some playlists' tracks from apps (its own, since 2024-11): NO_TRACKS.
  router.get("/spotify/playlists/:id/tracks", async (req, res) => {
    try {
      const page = await getPlaylistPage(req.params.id, Number(req.query.offset) || 0);
      const liked = await likedAmong(page.tracks.map((t) => t.id));
      const picks = new Map(readPlaylistPicks(req.params.id).map((p) => [p.trackId, p]));
      const kepler = req.query.kepler === "1";
      res.json({
        ...page,
        tracks: page.tracks.map((t) => ({
          ...t, liked: liked.has(t.id), genre: picks.get(t.id)?.genre ?? null,
          reason: picks.get(t.id)?.reason ?? (kepler ? pickOfTrack(t.id)?.reason ?? null : null),
        })),
      });
    } catch (e) {
      if (/^Spotify (403|404)\b/.test(e.message)) return res.status(404).json({ error: "NO_TRACKS", message: "Spotify gives apps no track list for this playlist." });
      fail(res, e);
    }
  });

  // GET /api/spotify/liked/tracks?offset= — the owner's liked songs, newest first, 50 a page.
  router.get("/spotify/liked/tracks", async (req, res) => {
    const offset = Math.max(0, Number(req.query.offset) || 0);
    try {
      const data = await spotifyFetch(`/me/tracks?limit=50&offset=${offset}`);
      const tracks = (data?.items ?? []).filter((it) => it.track?.id).map((it) => ({ ...trackOf(it.track), liked: true }));
      res.json({ total: data?.total ?? tracks.length, tracks, next: data?.next ? offset + 50 : null });
    } catch (e) { fail(res, e); }
  });

  // POST /api/spotify/playlists — { name, uris? }: a new private playlist of the owner's, with these tracks.
  router.post("/spotify/playlists", async (req, res) => {
    const name = String(req.body?.name ?? "").trim(), uris = req.body?.uris ?? [];
    if (!name) return res.status(400).json({ error: "name required" });
    if (uris.length && !trackUris(uris)) return res.status(400).json({ error: "uris: spotify:track:<id>, …" });
    try {
      const created = await createPlaylist({ name: name.slice(0, 100) });
      if (uris.length) await addTracksToPlaylist(created.id, uris);
      res.json({ ...created, added: uris.length });
    } catch (e) { fail(res, e); }
  });

  // PUT /api/spotify/playlists/:id — { name }: renamed (the owner's own; Spotify refuses the rest).
  router.put("/spotify/playlists/:id", async (req, res) => {
    const name = String(req.body?.name ?? "").trim();
    if (!name) return res.status(400).json({ error: "name required" });
    try { await renamePlaylist(req.params.id, name.slice(0, 100)); res.json({ id: req.params.id, name: name.slice(0, 100) }); } catch (e) { fail(res, e); }
  });

  // POST /api/spotify/playlists/:id/tracks — { uris }: onto its end, those not in it yet.
  router.post("/spotify/playlists/:id/tracks", async (req, res) => {
    if (!trackUris(req.body?.uris)) return res.status(400).json({ error: "uris: spotify:track:<id>, …" });
    try {
      const have = new Set((await getPlaylistTracks(req.params.id)).map((t) => t.uri));
      const fresh = [...new Set(req.body.uris)].filter((u) => !have.has(u));
      if (fresh.length) await addTracksToPlaylist(req.params.id, fresh);
      res.json({ added: fresh.length, already: req.body.uris.length - fresh.length });
    } catch (e) {
      if (/^Spotify 403\b/.test(e.message) && !hasScope("playlist-modify-public")) {
        return res.status(403).json({ error: "RECONNECT", message: "Spotify refused: a public playlist needs one reconnect of Spotify." });
      }
      fail(res, e);
    }
  });

  // DELETE /api/spotify/playlists/:id/tracks — { uris }: out of it.
  router.delete("/spotify/playlists/:id/tracks", async (req, res) => {
    if (!trackUris(req.body?.uris)) return res.status(400).json({ error: "uris: spotify:track:<id>, …" });
    try { res.json(await removeTracksFromPlaylist(req.params.id, req.body.uris)); } catch (e) { fail(res, e); }
  });

  // POST /api/spotify/playlists/:id/more — { count }: Kepler adds tracks in the spirit of the ones in it (half a minute).
  router.post("/spotify/playlists/:id/more", async (req, res) => {
    const count = Math.min(25, Math.max(1, Number(req.body?.count) || 10));
    try {
      const p = (await listMyPlaylists()).find((x) => x.id === req.params.id);
      if (!p) return res.status(404).json({ error: "not among your playlists" });
      const existing = await getPlaylistTracks(p.id);
      const made = unescapeHtml(p.description).startsWith(KEPLER_PLAYLIST_TAG) ? unescapeHtml(p.description).slice(KEPLER_PLAYLIST_TAG.length).replace(/^\s*—\s*/, "") : "";
      const request = `${made ? `${made}. ` : ""}More for his playlist "${p.name}", in the spirit of the tracks already in it.`;
      const { tracks } = await forOwner(() => recommendTracks({ request, count, existing, explain: true }));
      await addTracksToPlaylist(p.id, tracks.map((t) => t.uri));
      savePlaylistPicks(p.id, tracks.map((t) => ({ trackId: t.id, genre: t.suggestedAs?.genre, reason: t.suggestedAs?.why })));
      res.json({ added: tracks.length });
    } catch (e) { fail(res, e); }
  });

  // GET /api/spotify/search?q= — songs, artists, albums, playlists.
  router.get("/spotify/search", async (req, res) => {
    const q = String(req.query.q ?? "").trim();
    if (!q) return res.status(400).json({ error: "q required" });
    try { res.json(await searchAll(q)); } catch (e) { fail(res, e); }
  });

  // GET /api/spotify/upnext — Spotify's queue, its first five, with why Kepler picked one.
  router.get("/spotify/upnext", async (req, res) => {
    try { res.json((await getQueue(5)).map((t) => ({ ...trackOf(t), reason: pickOfTrack(t.id)?.reason ?? null }))); } catch (e) { fail(res, e); }
  });

  // GET /api/spotify/radio/queue — the radio's played, playing and waiting tracks, each with why, the owner's rating and
  // whether it is among his liked songs.
  router.get("/spotify/radio/queue", async (req, res) => {
    try {
      const q = await radioQueue();
      const liked = await likedAmong([...q.behind, ...(q.now ? [q.now] : []), ...q.ahead].map((t) => t.id));
      const why = (t) => { if (!t) return null; const pick = pickOfTrack(t.id); return { ...t, reason: pick?.reason ?? null, rating: pick?.rating ?? null, liked: liked.has(t.id) }; };
      res.json({ on: q.on, behind: q.behind.map(why), now: why(q.now), ahead: q.ahead.map(why) });
    } catch (e) { fail(res, e); }
  });

  // A playlist built by Kepler (integrations/spotify/drafts.js): POST { genres, count, words, name } starts the draft,
  // GET follows it, drop swaps a track, save makes it a playlist, DELETE throws it away.
  router.post("/spotify/drafts", (req, res) => {
    const { genres, count, words, name } = req.body ?? {};
    try { res.json(startDraft({ genres: Array.isArray(genres) ? genres : [], count: Number(count), words, name })); } catch (e) { refuse(res, e); }
  });
  router.get("/spotify/drafts/:id", (req, res) => {
    try { res.json(readDraft(req.params.id)); } catch (e) { refuse(res, e); }
  });
  router.post("/spotify/drafts/:id/drop", (req, res) => {
    try { res.json(dropFromDraft(req.params.id, req.body?.uri)); } catch (e) { refuse(res, e); }
  });
  router.post("/spotify/drafts/:id/save", async (req, res) => {
    try { res.json(await saveDraft(req.params.id, { name: req.body?.name })); } catch (e) { refuse(res, e); }
  });
  router.delete("/spotify/drafts/:id", (req, res) => { discardDraft(req.params.id); res.json({ status: "discarded" }); });

  // POST /api/spotify/seek — { deltaMs } back or on within what plays (an episode's ↺15 / ↻30), or { positionMs }.
  router.post("/spotify/seek", async (req, res) => {
    const { deltaMs = null, positionMs = null } = req.body ?? {};
    if (!Number.isFinite(deltaMs) && !Number.isFinite(positionMs)) return res.status(400).json({ error: "deltaMs or positionMs" });
    try { res.json(await seek({ deltaMs, positionMs })); } catch (e) { fail(res, e); }
  });

  // Podcasts (integrations/spotify/podcasts.js): GET the owner's shows, the new episodes and the ones to go on with (?fresh=1
  // reads Spotify again); a show up close; episodes marked heard or not; a show followed or let go.
  router.get("/spotify/podcasts", async (req, res) => {
    try { res.json(await podcasts({ fresh: req.query.fresh === "1" })); } catch (e) { fail(res, e); }
  });
  router.get("/spotify/podcasts/shows/:id", async (req, res) => {
    try { res.json(await showEpisodes(req.params.id, Number(req.query.offset) || 0)); } catch (e) { fail(res, e); }
  });
  router.post("/spotify/podcasts/heard", (req, res) => {
    const { ids, heard = true } = req.body ?? {};
    if (!Array.isArray(ids) || !ids.length || !ids.every((x) => /^[A-Za-z0-9]+$/.test(String(x))) || typeof heard !== "boolean") {
      return res.status(400).json({ error: "ids: episode ids, heard: true or false" });
    }
    markHeard(ids, heard);
    res.json({ marked: ids.length, heard });
  });
  // Shows Kepler suggests (integrations/spotify/podcastSuggest.js): GET what shows, POST { focus } a round now (it runs
  // on; GET follows it), POST :id { action: follow | decline, reason }.
  router.get("/spotify/podcasts/suggestions", (req, res) => {
    try { res.json(suggestionsView()); } catch (e) { fail(res, e); }
  });
  router.post("/spotify/podcasts/suggestions", (req, res) => {
    try { startRound({ focus: req.body?.focus ?? "" }); res.json(suggestionsView()); } catch (e) { refuse(res, e); }
  });
  router.post("/spotify/podcasts/suggestions/:id", async (req, res) => {
    try { res.json(await decideSuggestion(Number(req.params.id), { action: req.body?.action, reason: req.body?.reason })); } catch (e) { refuse(res, e); }
  });
  router.post("/spotify/podcasts/follow", async (req, res) => {
    const { id, on } = req.body ?? {};
    if (!/^[A-Za-z0-9]+$/.test(String(id ?? "")) || typeof on !== "boolean") return res.status(400).json({ error: "id: a show id, on: true or false" });
    try { await followShow(id, on); res.json({ id, followed: on }); } catch (e) { fail(res, e); }
  });

  return router;
}

function renderResult(ok, msg) {
  const color = ok ? "#4caf50" : "#e53935";
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>Spotify ${ok ? "Connected" : "Error"}</title>
<style>body{font-family:system-ui,sans-serif;background:#0f1115;color:#e6e6e6;display:flex;align-items:center;justify-content:center;height:100vh;margin:0}
.card{background:#1a1d23;padding:32px 40px;border-radius:12px;border-left:4px solid ${color};max-width:460px}
h1{margin:0 0 12px;font-size:20px}p{margin:0;color:#b0b0b0;line-height:1.5}</style></head>
<body><div class="card"><h1>${ok ? "✅ Connected" : "❌ Failed"}</h1><p>${escapeHtml(msg)}</p></div>
<script>setTimeout(()=>window.close(),${ok ? 1500 : 5000});</script></body></html>`;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
