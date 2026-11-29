// Authenticated wrapper around the Spotify Web API. Handles access-token
// refresh transparently — callers just get the endpoint result.

import { getSpotifyTokens } from "../../core/db.js";
import { refreshAccessToken } from "./oauth.js";

const API_BASE = "https://api.spotify.com/v1";
const REFRESH_SKEW_MS = 60_000;

async function getValidAccessToken() {
  const tokens = getSpotifyTokens();
  if (!tokens?.refreshToken) throw new Error("Spotify not connected");
  const expiresAt = tokens.expiresAt ? Date.parse(tokens.expiresAt) : 0;
  if (!tokens.accessToken || Date.now() >= expiresAt - REFRESH_SKEW_MS) {
    const refreshed = await refreshAccessToken();
    return refreshed.accessToken;
  }
  return tokens.accessToken;
}

// Spotify's playback control endpoints may return 200 / 202 / 204 with an
// empty body. Parsing empty bodies with res.json() throws SyntaxError, which
// previously surfaced as "Spotify error" even though the command succeeded.
// This helper returns null on any empty 2xx response, and only parses JSON
// when the body actually contains data.
async function parseJsonResponse(res) {
  if (res.status === 204) return null;
  const contentType = res.headers.get("content-type") || "";
  if (!contentType.includes("json")) return null;
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export async function spotifyFetch(path, options = {}) {
  const token = await getValidAccessToken();
  const url = path.startsWith("http") ? path : `${API_BASE}${path}`;
  const send = () => fetch(url, {
    ...options,
    headers: {
      ...(options.headers ?? {}),
      Authorization: `Bearer ${token}`,
    },
  });
  let res = await send();

  // Playlist curation fires a burst of parallel searches; on a rate limit
  // wait out Spotify's Retry-After once instead of dropping the lookup.
  if (res.status === 429) {
    const waitS = Math.min(10, Number(res.headers.get("retry-after")) || 1);
    await new Promise((r) => setTimeout(r, waitS * 1000));
    res = await send();
  }

  // One retry on 401 — token might have been revoked/expired between our
  // freshness check and the actual request.
  if (res.status === 401) {
    const retryToken = (await refreshAccessToken()).accessToken;
    const retry = await fetch(url, {
      ...options,
      headers: {
        ...(options.headers ?? {}),
        Authorization: `Bearer ${retryToken}`,
      },
    });
    if (!retry.ok) {
      const body = await retry.text().catch(() => "<no body>");
      throw new Error(`Spotify ${retry.status} after refresh: ${body}`);
    }
    return parseJsonResponse(retry);
  }

  if (!res.ok) {
    const body = await res.text().catch(() => "<no body>");
    throw new Error(`Spotify ${res.status}: ${body}`);
  }
  return parseJsonResponse(res);
}

export async function getMe() {
  return spotifyFetch("/me");
}
