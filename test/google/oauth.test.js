// The one Google account connection (Gmail, Google Calendar and Drive on one consent): the consent URL, the token
// exchange with the account's e-mail, refresh and the 401 retry, a lapsed token, disconnect. In-memory database, Google stubbed.
import { test, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { getGoogleTokens, upsertGoogleTokens, deleteGoogleTokens } from "../../core/db.js";
import { REQUIRED_SCOPES, SCOPE, buildAuthorizeUrl, consumeState, exchangeCodeForTokens, getConnectionStatus, isConnected, disconnect } from "../../integrations/google/oauth.js";
import { googleFetch } from "../../integrations/google/client.js";

process.env.GOOGLE_CLIENT_ID = "client-id";
process.env.GOOGLE_CLIENT_SECRET = "client-secret";

const realFetch = globalThis.fetch;
after(() => { globalThis.fetch = realFetch; });
let calls = [];
let reply;
globalThis.fetch = async (url, opts = {}) => {
  calls.push({ url: String(url), opts });
  return reply(String(url), opts);
};
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const idToken = (email) => `h.${Buffer.from(JSON.stringify({ email })).toString("base64url")}.s`;
const future = () => new Date(Date.now() + 3600_000).toISOString();

beforeEach(() => { calls = []; deleteGoogleTokens(); });

test("the consent URL asks for every scope, offline and with the consent screen; its state works once", () => {
  const url = new URL(buildAuthorizeUrl());
  assert.deepEqual(url.searchParams.get("scope").split(" "), REQUIRED_SCOPES);
  assert.equal(url.searchParams.get("access_type"), "offline");
  assert.equal(url.searchParams.get("prompt"), "consent");
  assert.equal(url.searchParams.get("redirect_uri"), "http://127.0.0.1:8081/api/google/callback");
  const state = url.searchParams.get("state");
  assert.equal(consumeState(state), true);
  assert.equal(consumeState(state), false);
});

test("the token exchange stores the tokens and the account's e-mail; no refresh token is refused", async () => {
  reply = () => json(200, { access_token: "a1", refresh_token: "r1", expires_in: 3600, scope: REQUIRED_SCOPES.join(" "), id_token: idToken("owner@example.com") });
  await exchangeCodeForTokens("code");
  assert.equal(new URLSearchParams(calls[0].opts.body).get("grant_type"), "authorization_code");
  const status = getConnectionStatus();
  assert.equal(status.connected, true);
  assert.equal(status.email, "owner@example.com");
  assert.deepEqual(status.missingScopes, []);

  reply = () => json(200, { access_token: "a2", expires_in: 3600 });
  await assert.rejects(exchangeCodeForTokens("code"), /missing refresh_token/);
});

test("a request refreshes an expired token first and retries once on 401 — the refresh token stays", async () => {
  upsertGoogleTokens({ accessToken: "old", refreshToken: "r1", expiresAt: new Date(Date.now() - 1000).toISOString(), scope: SCOPE.gmail, email: "owner@example.com" });
  let refreshes = 0;
  reply = (url, opts) => {
    if (url.startsWith("https://oauth2.googleapis.com/token")) return json(200, { access_token: `fresh${++refreshes}`, expires_in: 3600 });
    return opts.headers.Authorization === "Bearer fresh2" ? json(200, { ok: true }) : json(401, { error: "expired" });
  };
  assert.deepEqual(await googleFetch("https://gmail.googleapis.com/gmail/v1/users/me/profile"), { ok: true });
  assert.equal(refreshes, 2); // expired → fresh1, rejected → fresh2
  assert.equal(getGoogleTokens().refreshToken, "r1");
  assert.equal(getGoogleTokens().email, "owner@example.com");
});

test("a lapsed or revoked refresh token says to reconnect", async () => {
  upsertGoogleTokens({ accessToken: null, refreshToken: "r1", expiresAt: null, scope: SCOPE.gmail });
  reply = () => json(400, { error: "invalid_grant", error_description: "Token has been expired or revoked." });
  await assert.rejects(googleFetch("https://gmail.googleapis.com/gmail/v1/users/me/profile"), /reconnect it in Settings/);
});

test("connected for a scope only when it was granted: the old Drive-only consent has no Gmail", () => {
  upsertGoogleTokens({ accessToken: "a", refreshToken: "r1", expiresAt: future(), scope: SCOPE.drive });
  assert.equal(isConnected(SCOPE.drive), true);
  assert.equal(isConnected(SCOPE.gmail), false);
  assert.ok(getConnectionStatus().missingScopes.includes(SCOPE.gmail));
});

test("disconnect revokes at Google and forgets the tokens; a failed revoke keeps them", async () => {
  upsertGoogleTokens({ accessToken: "a", refreshToken: "r1", expiresAt: future(), scope: SCOPE.gmail });
  reply = () => json(500, {});
  await assert.rejects(disconnect(), /revoke failed/);
  assert.ok(getGoogleTokens());
  reply = () => json(200, {});
  await disconnect();
  assert.equal(new URLSearchParams(calls.at(-1).opts.body).get("token"), "r1");
  assert.equal(getGoogleTokens(), null);
  assert.equal(getConnectionStatus().connected, false);
});
