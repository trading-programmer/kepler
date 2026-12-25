// Playback control wrappers. Requires `user-modify-playback-state` scope and
// an active Spotify device (phone / desktop / web player).
//
// Common failure: 404 NO_ACTIVE_DEVICE → caller should surface
// "Open Spotify on a device first".

import { getMeta, setMeta } from "../../core/db.js";
import { spotifyFetch } from "./client.js";
import { playOnPhone } from "./phone.js";

const LAST_PLAYER = "spotify:lastPlayer"; // { id, name, type }: where the owner's music played last
const WOKEN_MS = 20_000; // a phone's Spotify that was just started takes a while until Spotify lists it
const LOOK_MS = 1_000;

export const lastPlayer = () => JSON.parse(getMeta(LAST_PLAYER) ?? "null");
function rememberPlayer({ id, name, type }) {
  const last = lastPlayer();
  if (last?.id !== id || last.name !== name || last.type !== type) setMeta(LAST_PLAYER, JSON.stringify({ id, name, type }));
}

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
  if (data.is_playing && data.device?.name) rememberPlayer(data.device);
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

// A device's id is not kept for good: its name and type say it too.
const listedAs = (devices, player) => devices.find((d) => d.id === player.id) ?? devices.find((d) => d.name === player.name && d.type === player.type) ?? null;

// The active device, else the one that played last, else the only one there is. Never a guess among several: a home's
// speakers stay listed while the phone is gone, and the music would start in another room. A phone that is gone is
// started first (integrations/spotify/phone.js).
async function pickActiveDeviceId(preferredDeviceId, { wokenMs = WOKEN_MS, lookMs = LOOK_MS } = {}) {
  if (preferredDeviceId) return preferredDeviceId;
  const usable = (await getDevices()).filter((d) => !d.isRestricted);
  const active = usable.find((d) => d.isActive);
  if (active) return active.id;
  const last = lastPlayer();
  if (!last) return usable.length === 1 ? usable[0].id : null;
  const listed = listedAs(usable, last);
  if (listed) return listed.id;
  if (last.type !== "Smartphone") return null;
  await playOnPhone({ device: last.name });
  for (const until = Date.now() + wokenMs; Date.now() < until;) {
    const woken = listedAs(await getDevices(), last);
    if (woken) return woken.id;
    await new Promise((r) => setTimeout(r, lookMs));
  }
  return null;
}

function playUrl(deviceId) {
  return deviceId ? `/me/player/play?device_id=${encodeURIComponent(deviceId)}` : "/me/player/play";
}

// Resume whatever was last playing, where it played. A phone that is not active presses its own play key: listed or not,
// that starts it, while Spotify may take the command for one that sleeps and play nothing. Without Kepler's app on it
// (NO_PHONE) it is asked like any other device.
export async function resume(deviceId) {
  const last = deviceId ? null : lastPlayer();
  if (last?.type === "Smartphone" && !(await getDevices()).some((d) => d.isActive)) {
    try {
      await playOnPhone({ device: last.name });
      return { deviceId: last.id };
    } catch (e) {
      if (e.code !== "NO_PHONE" || !listedAs(await getDevices(), last)) throw e;
    }
  }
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
