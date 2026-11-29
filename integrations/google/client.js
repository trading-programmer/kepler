// Authenticated requests to Google's APIs (Gmail, Calendar, Drive). Refreshes
// the access token transparently — callers just get the endpoint result.

import { getGoogleTokens } from "../../core/db.js";
import { refreshAccessToken } from "./oauth.js";

const REFRESH_SKEW_MS = 60_000;

async function validAccessToken() {
  const tokens = getGoogleTokens();
  if (!tokens?.refreshToken) throw new Error("Google account not connected");
  const expiresAt = tokens.expiresAt ? Date.parse(tokens.expiresAt) : 0;
  if (!tokens.accessToken || Date.now() >= expiresAt - REFRESH_SKEW_MS) {
    return (await refreshAccessToken()).accessToken;
  }
  return tokens.accessToken;
}

// One 401 retry — the token may have been revoked or expired between the
// freshness check and the request. Returns the raw Response.
export async function googleRequest(url, options = {}) {
  const send = (token) => fetch(url, { ...options, headers: { ...(options.headers ?? {}), Authorization: `Bearer ${token}` } });
  let res = await send(await validAccessToken());
  if (res.status === 401) res = await send((await refreshAccessToken()).accessToken);
  if (!res.ok) {
    const body = await res.text().catch(() => "<no body>");
    throw new Error(`Google ${res.status} on ${new URL(url).pathname}: ${body.slice(0, 500)}`);
  }
  return res;
}

/** JSON endpoint; null on an empty body (204). A JSON body sets its content type. */
export async function googleFetch(url, { method = "GET", body } = {}) {
  const res = await googleRequest(url, body === undefined ? { method } : {
    method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}
