// Google OAuth 2.0 Authorization Code Flow — one connection to the owner's Google
// account for Gmail, Calendar and Drive, through the owner's own Google Cloud OAuth
// client (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET; plugins/mail-calendar/plugin.json).
//
// One-time consent in the browser → code → token exchange. Google only returns
// a refresh_token when access_type=offline AND the consent screen is actually
// shown, so every authorize forces prompt=consent. Google does not rotate the
// refresh_token on refresh — the stored one is kept. A consent screen left in
// "Testing" expires it after 7 days: the Cloud project must be published.

import crypto from "crypto";
import { getConfig } from "../../core/config.js";
import { upsertGoogleTokens, getGoogleTokens, deleteGoogleTokens } from "../../core/db.js";

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";

export const SCOPE = {
  gmail: "https://www.googleapis.com/auth/gmail.modify",            // read, label, send — no permanent delete
  calendarEvents: "https://www.googleapis.com/auth/calendar.events", // read and write events
  calendarList: "https://www.googleapis.com/auth/calendar.readonly", // which calendars there are
  drive: "https://www.googleapis.com/auth/drive.readonly",          // files the health plugin reads (a sleep tracker's backup)
};
export const REQUIRED_SCOPES = ["openid", "email", ...Object.values(SCOPE)];

// In-memory state store for the short-lived OAuth flow (state → createdAt).
const pendingStates = new Map();
const STATE_TTL_MS = 10 * 60 * 1000;

function pruneStates() {
  const now = Date.now();
  for (const [state, createdAt] of pendingStates) {
    if (now - createdAt > STATE_TTL_MS) pendingStates.delete(state);
  }
}

export function clientConfigured() {
  return !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
}

function requireCredentials() {
  if (!clientConfigured()) throw new Error("GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET are not set (Settings › Plugins › Mail & Calendar)");
  return { clientId: process.env.GOOGLE_CLIENT_ID, clientSecret: process.env.GOOGLE_CLIENT_SECRET };
}

// Must match an authorized redirect URI of the OAuth client exactly.
export function redirectUri() {
  return getConfig().google?.redirectUri ?? `http://127.0.0.1:${process.env.PORT || 8081}/api/google/callback`;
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
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
  });
  return `${AUTH_URL}?${params.toString()}`;
}

export function consumeState(state) {
  pruneStates();
  if (!state || !pendingStates.has(state)) return false;
  pendingStates.delete(state);
  return true;
}

async function tokenCall(params, what) {
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "<no body>");
    if (res.status === 400 && /invalid_grant/.test(text)) {
      throw new Error("Google connection expired or revoked — reconnect it in Settings › Plugins › Mail & Calendar");
    }
    throw new Error(`Google token ${what} failed (${res.status}): ${text}`);
  }
  return res.json();
}

// The id_token comes straight from Google's token endpoint over TLS — its
// payload is read, not verified.
function emailOf(idToken) {
  if (!idToken) return null;
  const payload = JSON.parse(Buffer.from(idToken.split(".")[1], "base64url").toString("utf8"));
  return payload.email ?? null;
}

export async function exchangeCodeForTokens(code) {
  const { clientId, clientSecret } = requireCredentials();
  const json = await tokenCall({
    grant_type: "authorization_code", code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri(),
  }, "exchange");
  if (!json.refresh_token) {
    throw new Error("Google token response missing refresh_token (re-consent with prompt=consent + access_type=offline)");
  }
  const expiresAt = new Date(Date.now() + (json.expires_in ?? 3600) * 1000).toISOString();
  upsertGoogleTokens({
    accessToken: json.access_token,
    refreshToken: json.refresh_token,
    expiresAt,
    scope: json.scope ?? REQUIRED_SCOPES.join(" "),
    email: emailOf(json.id_token),
  });
  return { accessToken: json.access_token, expiresAt };
}

export async function refreshAccessToken() {
  const stored = getGoogleTokens();
  if (!stored?.refreshToken) throw new Error("Google account not connected");
  const { clientId, clientSecret } = requireCredentials();
  const json = await tokenCall({
    grant_type: "refresh_token", refresh_token: stored.refreshToken, client_id: clientId, client_secret: clientSecret,
  }, "refresh");
  const expiresAt = new Date(Date.now() + (json.expires_in ?? 3600) * 1000).toISOString();
  upsertGoogleTokens({
    accessToken: json.access_token,
    refreshToken: json.refresh_token ?? stored.refreshToken,
    expiresAt,
    scope: json.scope ?? stored.scope,
    email: stored.email,
  });
  return { accessToken: json.access_token, expiresAt };
}

/** Connected with the given scope granted (all of them when none is named). */
export function isConnected(scope) {
  const tokens = getGoogleTokens();
  if (!tokens?.refreshToken) return false;
  return !scope || (tokens.scope ?? "").split(" ").includes(scope);
}

export function getConnectionStatus() {
  const tokens = getGoogleTokens();
  if (!tokens?.refreshToken) return { configured: clientConfigured(), connected: false };
  const granted = (tokens.scope ?? "").split(" ");
  return {
    configured: clientConfigured(),
    connected: true,
    email: tokens.email,
    connectedAt: tokens.connectedAt,
    missingScopes: REQUIRED_SCOPES.filter((s) => !granted.includes(s) && s.startsWith("https://")),
  };
}

// Revoke at Google, then forget locally. A token Google no longer knows (400)
// is gone already; anything else keeps the row so the disconnect can be retried.
export async function disconnect() {
  const stored = getGoogleTokens();
  if (!stored?.refreshToken) return;
  const res = await fetch(REVOKE_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token: stored.refreshToken }).toString(),
  });
  if (!res.ok && res.status !== 400) throw new Error(`Google revoke failed (${res.status})`);
  deleteGoogleTokens();
}
