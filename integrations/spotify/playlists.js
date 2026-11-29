// Playlist management: create, add tracks, list user-owned playlists.

import { spotifyFetch, getMe } from "./client.js";

// All of the owner's playlists — Spotify pages at 50.
export async function listMyPlaylists() {
  const items = [];
  let url = "/me/playlists?limit=50";
  while (url) {
    const data = await spotifyFetch(url);
    items.push(...(data?.items ?? []));
    url = data?.next ?? null;
  }
  return items.map((p) => ({
    id: p.id,
    uri: p.uri,
    name: p.name,
    description: p.description ?? "",
    ownerName: p.owner?.display_name ?? "",
    ownerId: p.owner?.id ?? null,
    trackCount: p.tracks?.total ?? 0,
    isPublic: p.public ?? false,
    collaborative: p.collaborative ?? false,
    imageUrl: p.images?.[0]?.url ?? null,
  }));
}

// Find a playlist by name among the user's own playlists (case-insensitive,
// substring match). Returns the best match or null.
export async function findMyPlaylistByName(name) {
  const all = await listMyPlaylists();
  const needle = name.trim().toLowerCase();
  // Exact match first, then substring.
  const exact = all.find((p) => p.name.toLowerCase() === needle);
  if (exact) return exact;
  return all.find((p) => p.name.toLowerCase().includes(needle)) ?? null;
}

export async function createPlaylist({ name, description = "", isPublic = false }) {
  const me = await getMe();
  const data = await spotifyFetch(`/users/${encodeURIComponent(me.id)}/playlists`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name,
      description,
      public: isPublic,
    }),
  });
  return {
    id: data.id,
    uri: data.uri,
    name: data.name,
    url: data.external_urls?.spotify ?? null,
  };
}

export async function getPlaylistTracks(playlistId) {
  const tracks = [];
  let url = `/playlists/${encodeURIComponent(playlistId)}/tracks?limit=100&fields=next,items(track(id,uri,name,artists(name)))`;
  while (url) {
    const data = await spotifyFetch(url);
    for (const it of data?.items ?? []) {
      if (!it.track?.id) continue; // local files and removed tracks
      tracks.push({ id: it.track.id, uri: it.track.uri, name: it.track.name, artistName: it.track.artists?.map((a) => a.name).join(", ") ?? "" });
    }
    url = data?.next ?? null;
  }
  return tracks;
}

// One page of a playlist for the Media station: 100 tracks from `offset`, with album, cover and length.
export async function getPlaylistPage(playlistId, offset = 0) {
  const fields = "total,next,items(track(id,uri,name,duration_ms,artists(name),album(name,images)))";
  const data = await spotifyFetch(`/playlists/${encodeURIComponent(playlistId)}/tracks?limit=100&offset=${Math.max(0, offset | 0)}&fields=${encodeURIComponent(fields)}`);
  const tracks = (data?.items ?? []).filter((it) => it.track?.id).map((it) => trackOf(it.track));
  return { total: data?.total ?? tracks.length, tracks, next: data?.next ? offset + 100 : null };
}

// A track as the Media station shows it.
export const trackOf = (t) => ({
  id: t.id,
  uri: t.uri,
  name: t.name,
  artistName: t.artists?.map((a) => a.name).join(", ") ?? "",
  albumName: t.album?.name ?? "",
  imageUrl: t.album?.images?.at(-1)?.url ?? t.album?.images?.[0]?.url ?? null,
  durationMs: t.duration_ms ?? null,
});

export async function renamePlaylist(playlistId, name) {
  await spotifyFetch(`/playlists/${encodeURIComponent(playlistId)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
}

export async function addTracksToPlaylist(playlistId, trackUris) {
  if (!trackUris?.length) return { added: 0 };
  // Spotify accepts max 100 URIs per call.
  let added = 0;
  for (let i = 0; i < trackUris.length; i += 100) {
    const chunk = trackUris.slice(i, i + 100);
    await spotifyFetch(`/playlists/${encodeURIComponent(playlistId)}/tracks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ uris: chunk }),
    });
    added += chunk.length;
  }
  return { added };
}

// Deleting a playlist is unfollowing it on Spotify; the owner's account page restores it for 90 days.
export async function unfollowPlaylist(playlistId) {
  await spotifyFetch(`/playlists/${encodeURIComponent(playlistId)}/followers`, { method: "DELETE" });
}

export async function removeTracksFromPlaylist(playlistId, trackUris) {
  if (!trackUris?.length) return { removed: 0 };
  await spotifyFetch(`/playlists/${encodeURIComponent(playlistId)}/tracks`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ tracks: trackUris.map((uri) => ({ uri })) }),
  });
  return { removed: trackUris.length };
}

// Replace all tracks in a playlist. First PUT overwrites with up to 100 URIs,
// subsequent chunks are appended via POST. Empty array clears the playlist.
export async function replacePlaylistTracks(playlistId, trackUris) {
  const uris = trackUris ?? [];
  const first = uris.slice(0, 100);
  await spotifyFetch(`/playlists/${encodeURIComponent(playlistId)}/tracks`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ uris: first }),
  });
  let replaced = first.length;
  for (let i = 100; i < uris.length; i += 100) {
    const chunk = uris.slice(i, i + 100);
    await spotifyFetch(`/playlists/${encodeURIComponent(playlistId)}/tracks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ uris: chunk }),
    });
    replaced += chunk.length;
  }
  return { replaced };
}
