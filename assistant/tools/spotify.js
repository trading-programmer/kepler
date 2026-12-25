// assistant/tools/spotify.js — Spotify playback, devices, recommendations and playlists.

import { z } from "zod";
import { isConnected as isSpotifyConnected } from "../../integrations/spotify/oauth.js";
import { resolveTrack, searchPlaylists } from "../../integrations/spotify/search.js";
import { resume as spotifyResume, pause as spotifyPause, skipNext as spotifyNext, skipPrevious as spotifyPrev, getDevices, getCurrentPlayback, playTracks, playContext } from "../../integrations/spotify/playback.js";
import { playOnPhone } from "../../integrations/spotify/phone.js";
import { createPlaylist, addTracksToPlaylist, replacePlaylistTracks, findMyPlaylistByName, listMyPlaylists, getPlaylistTracks } from "../../integrations/spotify/playlists.js";
import { recommendTracks } from "../../integrations/spotify/recommender.js";
import { KEPLER_PLAYLIST_TAG } from "../../integrations/spotify/discover.js";

// ==================== SPOTIFY HANDLERS ====================

function notConnectedMessage() {
  return "Spotify is not connected yet — open the Music tab in the dashboard and click Connect.";
}

function noDeviceMessage() {
  return "No active Spotify device. Open Spotify on a phone/desktop/web player first (start playing anything for a second so it becomes the active device), then try again.";
}

async function handleSpotifyControl(args) {
  if (!isSpotifyConnected()) return notConnectedMessage();
  const action = String(args?.action ?? "").toLowerCase();
  try {
    switch (action) {
      case "resume":
      case "play":
        await spotifyResume();
        return "Spotify resumed.";
      case "pause":
      case "stop":
        await spotifyPause();
        return "Spotify paused.";
      case "next":
      case "skip":
        await spotifyNext();
        return "Skipped to next track.";
      case "previous":
      case "prev":
      case "back":
        await spotifyPrev();
        return "Went back one track.";
      default:
        return `Unknown action: ${action}. Supported: play, pause, next, previous.`;
    }
  } catch (e) {
    if (e.code === "NO_ACTIVE_DEVICE") return noDeviceMessage();
    return `Spotify error: ${e.message}`;
  }
}

// A failure is thrown: a returned one would pass for music the owner hears (seen).
async function handleStartSpotifyOnPhone() {
  const { device } = await playOnPhone();
  return `Spotify plays on ${device}, from where it stopped.`;
}

async function handleListSpotifyDevices() {
  if (!isSpotifyConnected()) return notConnectedMessage();
  try {
    const devices = await getDevices();
    if (!devices.length) return "No Spotify devices found. Open Spotify on any device first.";
    const playback = await getCurrentPlayback();
    return devices.map(d => {
      const active = d.isActive ? " [ACTIVE]" : "";
      return `- ${d.name} (${d.type}, vol ${d.volumePercent ?? "?"}%)${active}`;
    }).join("\n") + (playback?.trackName ? `\nNow playing: ${playback.trackName} — ${playback.artistName}` : "");
  } catch (e) {
    return `Spotify error: ${e.message}`;
  }
}

// Resolves the `device` tool arg ("S25", "Wohnzimmer") to a visible Spotify
// device; no name = null, playback then picks the active device.
async function resolveSpotifyDevice(name) {
  if (!name) return null;
  const devices = await getDevices();
  const q = name.trim().toLowerCase();
  const hit = devices.find(d => d.name.toLowerCase() === q)
    ?? devices.find(d => d.name.toLowerCase().includes(q) || q.includes(d.name.toLowerCase()));
  if (!hit) throw new Error(`no Spotify device "${name}" is visible (visible: ${devices.map(d => d.name).join(", ") || "none"}) — Spotify has to be open there`);
  return hit;
}

// The device playback really landed on — the reply must not echo the device
// the owner asked for when Spotify picked another one.
async function playingOn(deviceId, device) {
  if (device) return device.name;
  return (await getDevices()).find(d => d.id === deviceId)?.name ?? "the active device";
}

async function handlePlaySpotify(args) {
  if (!isSpotifyConnected()) return notConnectedMessage();
  const { query, playlistName, uri, device: deviceName } = args ?? {};
  try {
    const device = await resolveSpotifyDevice(deviceName);
    const on = async ({ deviceId }) => ` on ${await playingOn(deviceId, device)}`;
    if (uri) {
      if (uri.includes(":playlist:") || uri.includes(":album:") || uri.includes(":artist:")) {
        return `Playing ${uri}${await on(await playContext(uri, device?.id))}.`;
      }
      return `Playing ${uri}${await on(await playTracks([uri], device?.id))}.`;
    }
    if (playlistName) {
      const hit = await findMyPlaylistByName(playlistName);
      if (!hit) {
        const searched = await searchPlaylists(playlistName, 1);
        if (!searched.length) return `No playlist found matching "${playlistName}".`;
        const played = await playContext(searched[0].uri, device?.id);
        return `Playing playlist "${searched[0].name}" by ${searched[0].ownerName}${await on(played)}.`;
      }
      const played = await playContext(hit.uri, device?.id);
      return `Playing your playlist "${hit.name}" (${hit.trackCount} tracks)${await on(played)}.`;
    }
    if (query) {
      const track = await resolveTrack(query);
      if (!track) return `No track found matching "${query}".`;
      const played = await playTracks([track.uri], device?.id);
      return `Playing "${track.name}" by ${track.artistName}${await on(played)}.`;
    }
    return `Spotify resumed${await on(await spotifyResume(device?.id))}.`;
  } catch (e) {
    if (e.code === "NO_ACTIVE_DEVICE") return noDeviceMessage();
    return `Spotify error: ${e.message}`;
  }
}

function formatTrackList(tracks, missed) {
  let text = tracks.map((t, i) => `${i + 1}. ${t.artistName} — ${t.name}`).join("\n");
  if (missed.length) text += `\n(Not on Spotify or only as karaoke/cover/live versions, skipped: ${missed.map((m) => `${m.artist} — ${m.title}`).join("; ")})`;
  return text;
}

async function startPlaylistPlayback(uri, deviceName) {
  try {
    const device = await resolveSpotifyDevice(deviceName);
    const { deviceId } = await playContext(uri, device?.id);
    return ` Now playing on ${await playingOn(deviceId, device)}.`;
  } catch (e) {
    if (e.code === "NO_ACTIVE_DEVICE") return " (No active device — open Spotify somewhere and press play.)";
    return ` (Playback failed: ${e.message})`;
  }
}

async function handleGetMusicRecommendations(args) {
  if (!isSpotifyConnected()) return notConnectedMessage();
  const { request, count = 5 } = args ?? {};
  try {
    const n = Math.min(15, Math.max(1, count));
    const { tracks, missed } = await recommendTracks({ request, count: n, discover: true });
    if (!tracks.length) return "Could not find any matching recommendations right now.";
    return `Recommendations:\n${formatTrackList(tracks, missed)}`;
  } catch (e) {
    return `Recommendation error: ${e.message}`;
  }
}

async function handleCreateSpotifyPlaylist(args) {
  if (!isSpotifyConnected()) return notConnectedMessage();
  const { name, request, count = 20, autoPlay = false, device } = args ?? {};
  if (!name) return "Missing playlist name.";
  try {
    const { tracks, missed } = await recommendTracks({ request, count: Math.min(50, Math.max(5, count)) });
    if (!tracks.length) return "Could not generate any tracks for this playlist.";
    const description = `${KEPLER_PLAYLIST_TAG} — ${String(request ?? "").replace(/\s+/g, " ")}`.slice(0, 300);
    const created = await createPlaylist({ name, description, isPublic: false });
    await addTracksToPlaylist(created.id, tracks.map(t => t.uri));
    let result = `Created playlist "${created.name}" with ${tracks.length} tracks.`;
    result += autoPlay || device ? await startPlaylistPlayback(created.uri, device) : " Not playing — playback was not requested.";
    if (created.url) result += ` Link: ${created.url}`;
    return `${result}\n${formatTrackList(tracks, missed)}`;
  } catch (e) {
    return `Playlist error: ${e.message}`;
  }
}

async function handleUpdateSpotifyPlaylist(args) {
  if (!isSpotifyConnected()) return notConnectedMessage();
  const { playlistId, playlistName, request, mode = "replace", count = 20, autoPlay = false, device } = args ?? {};
  if (!playlistId && !playlistName) return "Missing playlist identifier (playlistId or playlistName).";
  try {
    let target = null;
    if (playlistId) {
      const mine = await listMyPlaylists();
      target = mine.find((p) => p.id === playlistId) ?? { id: playlistId, name: playlistId, uri: `spotify:playlist:${playlistId}` };
    } else {
      target = await findMyPlaylistByName(playlistName);
      if (!target) return `No playlist of yours matches "${playlistName}".`;
    }
    const existing = await getPlaylistTracks(target.id);
    const { tracks, missed } = await recommendTracks({ request, count: Math.min(50, Math.max(5, count)), existing });
    if (!tracks.length) return "Could not generate any tracks for this playlist.";
    let result;
    if (mode === "append") {
      const { added } = await addTracksToPlaylist(target.id, tracks.map((t) => t.uri));
      result = `Added ${added} tracks to "${target.name}" (now ${existing.length + added}).`;
    } else {
      const { replaced } = await replacePlaylistTracks(target.id, tracks.map((t) => t.uri));
      result = `Updated playlist "${target.name}" — replaced with ${replaced} tracks.`;
    }
    result += autoPlay || device ? await startPlaylistPlayback(target.uri, device) : " Not playing — playback was not requested.";
    return `${result}\n${formatTrackList(tracks, missed)}`;
  } catch (e) {
    return `Playlist update error: ${e.message}`;
  }
}

export default [
  {
    name: 'startSpotifyOnPhone',
    fastLane: true,
    description: "Start Spotify on the owner's phone, going on where it stopped; also when the app is closed there or the screen is off. For 'play Spotify', 'start Spotify on my phone', 'put the music on again' when nothing else plays. It cannot choose a song: for that use playSpotify.",
    schema: {},
    jsonSchema: {},
    required: [],
    handler: handleStartSpotifyOnPhone,
    // The owner hears the music start.
    seen: () => true,
    dashboardOnly: false,
    condition: () => true,
  },
  {
    name: 'spotifyControl',
    fastLane: true,
    description: "Control Spotify playback on the owner's active device: play/resume, pause, skip to next, or go back to previous track. Use for voice commands like 'resume Spotify', 'pause', 'next song', 'go back'.",
    schema: {
      action: z.enum(["play", "pause", "next", "previous"]).describe("The playback action"),
    },
    jsonSchema: { action: { type: "string", enum: ["play", "pause", "next", "previous"] } },
    required: ["action"],
    handler: handleSpotifyControl,
    dashboardOnly: false,
    condition: () => true,
  },
  {
    name: 'playSpotify',
    fastLane: true,
    description: "Start playback of a specific track, playlist, album, or artist on the owner's active Spotify device. Pass EITHER `query` (free text like 'Bohemian Rhapsody Queen') OR `playlistName` (name of a playlist the owner owns or a public one) OR `uri` (spotify:track:... / spotify:playlist:...). If none is given, resumes the last playback.",
    schema: {
      query: z.string().optional().describe("Free-text track search like 'Song Name Artist'"),
      playlistName: z.string().optional().describe("Name of a playlist (the owner's own playlists are preferred)"),
      uri: z.string().optional().describe("Direct Spotify URI"),
      device: z.string().optional().describe("Device to play on, name as listSpotifyDevices shows it (e.g. 'S25'); default = the active device"),
    },
    jsonSchema: { query: { type: "string" }, playlistName: { type: "string" }, uri: { type: "string" }, device: { type: "string" } },
    required: [],
    handler: handlePlaySpotify,
    dashboardOnly: false,
    condition: () => true,
  },
  {
    name: 'listSpotifyDevices',
    fastLane: true,
    description: "List all Spotify devices currently visible to the owner's account and indicate which one is active. Useful when playback fails with 'no active device' so the owner knows where to open Spotify.",
    schema: {},
    jsonSchema: {},
    required: [],
    handler: handleListSpotifyDevices,
    dashboardOnly: false,
    condition: () => true,
  },
  {
    name: 'getMusicRecommendations',
    description: "Recommend music the owner doesn't listen to yet, based on their Spotify listening data. Pass `request` with what they asked for in their own words (genre, mood, artists they mentioned). Returns a numbered list of verified Spotify tracks. Only for recommendations — for a playlist call createSpotifyPlaylist directly, it curates on its own.",
    schema: {
      request: z.string().optional().describe("What the owner asked for, in their own words — don't invent a mood they didn't give"),
      count: z.number().int().min(1).max(15).optional().describe("Number of recommendations (default 5)"),
    },
    jsonSchema: { request: { type: "string" }, count: { type: "integer", minimum: 1, maximum: 15 } },
    required: [],
    handler: handleGetMusicRecommendations,
    dashboardOnly: false,
    condition: () => true,
  },
  {
    name: 'createSpotifyPlaylist',
    description: "Create a new private Spotify playlist for the owner. A music curator picks the tracks from their request plus their listening data (top artists and tracks, recent plays, remembered music preferences); every pick is verified on Spotify. Use for 'make me a playlist', 'a playlist for the flight'. Pass `request` = what the owner asked for, in their words, with every detail they gave (genre, era, mood, occasion, artists or songs they named, what to avoid). Do NOT invent a mood or occasion they didn't give — for 'make me a nice playlist' pass exactly that, the curator then builds it from their own taste. Don't call getMusicRecommendations first. `name`: short and fitting. `autoPlay: true` starts playback. The result lists the tracks — mention a few highlights, not the whole list.",
    schema: {
      name: z.string().describe("Playlist name, short and human-readable"),
      request: z.string().describe("The owner's wish in their own words, with every detail they gave"),
      count: z.number().int().min(5).max(50).optional().describe("Number of tracks to include (default 20)"),
      autoPlay: z.boolean().optional().describe("Start playing the new playlist immediately (default false)"),
      device: z.string().optional().describe("Device to play on, name as listSpotifyDevices shows it (e.g. 'S25') — setting it starts playback there"),
    },
    jsonSchema: {
      name: { type: "string" },
      request: { type: "string" },
      count: { type: "integer", minimum: 5, maximum: 50 },
      autoPlay: { type: "boolean" },
      device: { type: "string" },
    },
    required: ["name", "request"],
    handler: handleCreateSpotifyPlaylist,
    dashboardOnly: false,
    condition: () => true,
  },
  {
    name: 'updateSpotifyPlaylist',
    description: "Refresh or extend one of the owner's existing Spotify playlists with curated, verified tracks (same curator as createSpotifyPlaylist; tracks already in the playlist are never repeated). `mode: \"append\"` adds tracks ('add 10 more songs to XYZ'); `mode: \"replace\"` (default) swaps ALL tracks for a fresh selection ('refresh my focus playlist', 'swap the tracks in XYZ'). Identify the target via `playlistName` (preferred, fuzzy-matches the owner's own playlists) or `playlistId` (exact). Pass `request` = the owner's wish in their words; don't invent a mood they didn't give.",
    schema: {
      playlistName: z.string().optional().describe("Name of the owner's playlist to update (fuzzy, case-insensitive)"),
      playlistId: z.string().optional().describe("Exact Spotify playlist ID (overrides playlistName)"),
      request: z.string().optional().describe("The owner's wish in their own words, with every detail they gave"),
      mode: z.enum(["replace", "append"]).optional().describe("replace = swap all tracks (default), append = add tracks"),
      count: z.number().int().min(5).max(50).optional().describe("Number of tracks to put in / add (default 20)"),
      autoPlay: z.boolean().optional().describe("Start playing the updated playlist immediately (default false)"),
      device: z.string().optional().describe("Device to play on, name as listSpotifyDevices shows it (e.g. 'S25') — setting it starts playback there"),
    },
    jsonSchema: {
      playlistName: { type: "string" },
      playlistId: { type: "string" },
      request: { type: "string" },
      mode: { type: "string", enum: ["replace", "append"] },
      count: { type: "integer", minimum: 5, maximum: 50 },
      autoPlay: { type: "boolean" },
      device: { type: "string" },
    },
    required: [],
    handler: handleUpdateSpotifyPlaylist,
    dashboardOnly: false,
    condition: () => true,
  }
];
