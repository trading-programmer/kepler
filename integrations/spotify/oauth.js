// Spotify OAuth 2.0 Authorization Code Flow.
//
// One-time user consent in the browser → code → token exchange. The refresh
// token never expires unless the user revokes access in their Spotify account
// settings, so the first successful connect is typically the only browser
// interaction needed.

import crypto from "crypto";
import { getConfig } from "../../core/config.js";
import { upsertSpotifyTokens, getSpotifyTokens } from "../../core/db.js";

const AUTH_URL = "https://accounts.spotify.com/authorize";
const TOKEN_URL = "https://accounts.spotify.com/api/token";

export const REQUIRED_SCOPES = [
  "user-read-recently-played",
  "user-top-read",
  "user-read-playback-state",
  "user-modify-playback-state",
  "playlist-read-private",
  "playlist-modify-private",
  // The assistant's discoveries (discover.js): a saved track is a hit, and the heart in the Media station saves it.
  "user-library-read",
  "user-library-modify",
  // The Media station: tracks onto the owner's public playlists, and podcasts' resume points. One reconnect.
  "playlist-modify-public",
  "user-read-playback-position",
];

// In-memory state store for the short-lived OAuth flow (keyed by state → createdAt).
// Spotify redirects back within seconds; we only keep each state for 10 min.
const pendingStates = new Map();
const STATE_TTL_MS = 10 * 60 * 1000;

function pruneStates() {
  const now = Date.now();
  for (const [state, createdAt] of pendingStates) {
    if (now - createdAt > STATE_TTL_MS) pendingStates.delete(state);
  }
}

function requireCredentials() {
  const clientId = process.env.SPOTIFY_CLIENT_ID;
  const clientSecret = process.env.SPOTIFY_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error("SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET are not set (Settings › Plugins › Spotify)");
  }
  return { clientId, clientSecret };
}

export function redirectUri() {
  const cfg = getConfig();
  return cfg.spotify?.redirectUri ?? `http://127.0.0.1:${process.env.PORT || 8081}/api/spotify/callback`;
}

export function buildAuthorizeUrl() {
  pruneStates();
  const { clientId } = requireCredentials();
  const state = crypto.randomBytes(16).toString("hex");
  pendingStates.set(state, Date.now());
  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    scope: REQUIRED_SCOPES.join(" "),
    redirect_uri: redirectUri(),
    state,
    show_dialog: "false",
  });
  return `${AUTH_URL}?${params.toString()}`;
}

export function consumeState(state) {
  pruneStates();
  if (!state || !pendingStates.has(state)) return false;
  pendingStates.delete(state);
  return true;
}

export async function exchangeCodeForTokens(code) {
  const { clientId, clientSecret } = requireCredentials();
  const basic = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri(),
  });
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: {
      Authorization: `Basic ${basic}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: body.toString(),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "<no body>");
    throw new Error(`Spotify token exchange failed (${res.status}): ${text}`);
  }
  const json = await res.json();
  if (!json.refresh_token) {
    throw new Error("Spotify token response missing refresh_token");
  }
  const expiresAt = new Date(Date.now() + (json.expires_in ?? 3600) * 1000).toISOString();
  upsertSpotifyTokens({
    accessToken: json.access_token,
    refreshToken: json.refresh_token,
    expiresAt,
    scope: json.scope ?? REQUIRED_SCOPES.join(" "),
  });
  return { accessToken: json.access_token, expiresAt };
}

export async function refreshAccessToken() {
  const stored = getSpotifyTokens();
  if (!stored?.refreshToken) throw new Error("Spotify not connected — no refresh token");
  const { clientId, clientSecret } = requireCredentials();
  const basic = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: stored.refreshToken,
  });
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: {
      Authorization: `Basic ${basic}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: body.toString(),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "<no body>");
    throw new Error(`Spotify token refresh failed (${res.status}): ${text}`);
  }
  const json = await res.json();
  const expiresAt = new Date(Date.now() + (json.expires_in ?? 3600) * 1000).toISOString();
  // Spotify may or may not rotate the refresh token. Persist whichever we got,
  // falling back to the previous refreshToken if none was returned.
  upsertSpotifyTokens({
    accessToken: json.access_token,
    refreshToken: json.refresh_token ?? stored.refreshToken,
    expiresAt,
    scope: json.scope ?? stored.scope,
  });
  return { accessToken: json.access_token, expiresAt };
}

export function isConnected() {
  return !!getSpotifyTokens()?.refreshToken;
}

export function getConnectionStatus() {
  const tokens = getSpotifyTokens();
  if (!tokens?.refreshToken) return { connected: false };
  return {
    connected: true,
    connectedAt: tokens.connectedAt,
    updatedAt: tokens.updatedAt,
    expiresAt: tokens.expiresAt,
    scope: tokens.scope,
  };
}
