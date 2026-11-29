// Playback control wrappers. Requires `user-modify-playback-state` scope and
// an active Spotify device (phone / desktop / web player).
//
// Common failure: 404 NO_ACTIVE_DEVICE → caller should surface
// "Open Spotify on a device first".

import { spotifyFetch } from "./client.js";

export async function getDevices() {
  const data = await spotifyFetch("/me/player/devices");
  return (data?.devices ?? []).map((d) => ({
    id: d.id,
    name: d.name,
    type: d.type,
    isActive: d.is_active,
    isRestricted: d.is_restricted,
    volumePercent: d.volume_percent,
  }));
}

// A podcast episode too (additional_types=episode; without it Spotify answers one with no item): its show stands where
// a track's artist and album do, `itemType` says which.
export async function getCurrentPlayback() {
  // 204 = nothing playing
  const data = await spotifyFetch("/me/player?additional_types=episode");
  if (!data) return null;
  const it = data.item, episode = it?.type === "episode";
  return {
    isPlaying: data.is_playing,
    deviceName: data.device?.name ?? null,
    deviceId: data.device?.id ?? null,
    shuffleState: data.shuffle_state,
    repeatState: data.repeat_state,
    contextUri: data.context?.uri ?? null, // the playlist or album it plays from: the radio's, or not
    itemType: it?.type ?? null,
    trackName: it?.name ?? null,
    trackUri: it?.uri ?? null,
    artistName: episode ? it.show?.name ?? null : it?.artists?.map((a) => a.name).join(", ") ?? null,
    albumName: episode ? it.show?.name ?? null : it?.album?.name ?? null,
    albumImageUrl: episode ? it.images?.[0]?.url ?? it.show?.images?.[0]?.url ?? null : it?.album?.images?.[0]?.url ?? null,
    progressMs: data.progress_ms,
    durationMs: it?.duration_ms,
  };
}

// Back or on within what plays (an episode's ↺15 / ↻30), or to a place of it.
export async function seek({ deltaMs = null, positionMs = null } = {}) {
  const state = await getCurrentPlayback();
  if (!state?.durationMs) { const err = new Error("NO_ACTIVE_DEVICE"); err.code = "NO_ACTIVE_DEVICE"; throw err; }
  const to = Math.round(Math.max(0, Math.min(state.durationMs - 1000, positionMs ?? (state.progressMs ?? 0) + (deltaMs ?? 0))));
  await spotifyFetch(`/me/player/seek?position_ms=${to}${state.deviceId ? `&device_id=${encodeURIComponent(state.deviceId)}` : ""}`, { method: "PUT" });
  return { positionMs: to };
}

async function pickActiveDeviceId(preferredDeviceId) {
  if (preferredDeviceId) return preferredDeviceId;
  const devices = await getDevices();
  if (!devices.length) return null;
  // Prefer the currently-active one, then the first non-restricted.
  const active = devices.find((d) => d.isActive && !d.isRestricted);
  if (active) return active.id;
  const usable = devices.find((d) => !d.isRestricted);
  return usable?.id ?? null;
}

function playUrl(deviceId) {
  return deviceId ? `/me/player/play?device_id=${encodeURIComponent(deviceId)}` : "/me/player/play";
}

// Resume whatever was last playing. If no device is active, pick one and
// transfer playback first.
export async function resume(deviceId) {
  const target = await pickActiveDeviceId(deviceId);
  if (!target) {
    const err = new Error("NO_ACTIVE_DEVICE");
    err.code = "NO_ACTIVE_DEVICE";
    throw err;
  }
  await spotifyFetch(playUrl(target), { method: "PUT" });
  return { deviceId: target };
}

export async function pause(deviceId) {
  const url = deviceId ? `/me/player/pause?device_id=${encodeURIComponent(deviceId)}` : "/me/player/pause";
  await spotifyFetch(url, { method: "PUT" });
}

export async function skipNext(deviceId) {
  const url = deviceId ? `/me/player/next?device_id=${encodeURIComponent(deviceId)}` : "/me/player/next";
  await spotifyFetch(url, { method: "POST" });
}

export async function skipPrevious(deviceId) {
  const url = deviceId ? `/me/player/previous?device_id=${encodeURIComponent(deviceId)}` : "/me/player/previous";
  await spotifyFetch(url, { method: "POST" });
}

// Play a specific track URI (spotify:track:...). uris array is supported too; positionMs: the first from there (an
// episode where the owner stopped).
export async function playTracks(uris, deviceId, { positionMs = 0 } = {}) {
  const target = await pickActiveDeviceId(deviceId);
  if (!target) {
    const err = new Error("NO_ACTIVE_DEVICE");
    err.code = "NO_ACTIVE_DEVICE";
    throw err;
  }
  const body = { uris: Array.isArray(uris) ? uris : [uris], ...(positionMs > 0 ? { position_ms: Math.round(positionMs) } : {}) };
  await spotifyFetch(playUrl(target), {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { deviceId: target, played: body.uris.length };
}

// Add a track to the end of the queue on the active device (the Music page's "queue").
export async function queueTrack(uri, deviceId) {
  const target = await pickActiveDeviceId(deviceId);
  if (!target) {
    const err = new Error("NO_ACTIVE_DEVICE");
    err.code = "NO_ACTIVE_DEVICE";
    throw err;
  }
  await spotifyFetch(`/me/player/queue?uri=${encodeURIComponent(uri)}&device_id=${encodeURIComponent(target)}`, { method: "POST" });
  return { deviceId: target };
}

// Play a context (playlist URI, album URI, artist URI — spotify:playlist:xxx); fromStart: its first track, shuffle on
// or off; offsetUri: from that track of it; offsetPosition: from its track at that place.
export async function playContext(contextUri, deviceId, { fromStart = false, offsetUri = null, offsetPosition = null } = {}) {
  const target = await pickActiveDeviceId(deviceId);
  if (!target) {
    const err = new Error("NO_ACTIVE_DEVICE");
    err.code = "NO_ACTIVE_DEVICE";
    throw err;
  }
  await spotifyFetch(playUrl(target), {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ context_uri: contextUri, ...(offsetUri ? { offset: { uri: offsetUri } } : offsetPosition !== null ? { offset: { position: offsetPosition } } : fromStart ? { offset: { position: 0 } } : {}) }),
  });
  return { deviceId: target };
}

// What plays next: Spotify's queue on the active device (the first `limit`).
export async function getQueue(limit = 10) {
  const data = await spotifyFetch("/me/player/queue");
  return (data?.queue ?? []).filter((t) => t?.type === "track" && t.id).slice(0, limit);
}

export async function setVolume(percent, deviceId) {
  const p = Math.max(0, Math.min(100, Math.round(percent)));
  const url = deviceId
    ? `/me/player/volume?volume_percent=${p}&device_id=${encodeURIComponent(deviceId)}`
    : `/me/player/volume?volume_percent=${p}`;
  await spotifyFetch(url, { method: "PUT" });
  return { volumePercent: p };
}

export async function setShuffle(enabled, deviceId) {
  const url = deviceId
    ? `/me/player/shuffle?state=${enabled ? "true" : "false"}&device_id=${encodeURIComponent(deviceId)}`
    : `/me/player/shuffle?state=${enabled ? "true" : "false"}`;
  await spotifyFetch(url, { method: "PUT" });
}
