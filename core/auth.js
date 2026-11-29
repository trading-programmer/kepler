// Microsoft sign-in for the Teams plugin: a public client application (no client secret) with the device code flow.
// The owner registers the app in Microsoft Entra ID (plugins/teams/plugin.json walks through it) and gives Kepler its
// client id (CLIENT_ID) and, for a single-tenant app, the tenant id (TENANT_ID; unset = any work or school account).
// Tokens are cached in data/msal_cache.json.
import { PublicClientApplication, InteractionRequiredAuthError } from "@azure/msal-node";
import fs from "fs";
import path from "path";

const tokenCachePath = path.resolve("data/msal_cache.json");
const cachePlugin = {
  beforeCacheAccess: async (cacheContext) => {
    if (fs.existsSync(tokenCachePath)) {
      cacheContext.tokenCache.deserialize(fs.readFileSync(tokenCachePath, "utf-8"));
    }
  },
  afterCacheAccess:  async (cacheContext) => {
    if (cacheContext.cacheHasChanged) {
      fs.writeFileSync(tokenCachePath, cacheContext.tokenCache.serialize());
    }
  },
};

let pca = null;
function client() {
  if (pca) return pca;
  const clientId = process.env.CLIENT_ID?.trim();
  if (!clientId) throw new Error("CLIENT_ID is not set: register an app in Microsoft Entra ID (Settings › Plugins › Microsoft Teams)");
  const tenant = process.env.TENANT_ID?.trim() || "organizations";
  pca = new PublicClientApplication({
    auth: { clientId, authority: `https://login.microsoftonline.com/${tenant}` },
    cache: { cachePlugin },
  });
  return pca;
}

// Delegated Graph permissions, none of which needs admin consent in a default tenant: reading chats, their members
// and messages, hiding and leaving a chat (Chat.ReadWrite); sending messages and reactions (ChatMessage.Send).
const SCOPES = [
  "offline_access",
  "https://graph.microsoft.com/Chat.ReadWrite",
  "https://graph.microsoft.com/ChatMessage.Send",
];

// One device-code login at a time: every caller waits on the same one.
let deviceLogin = null;
// The code of the login under way, for the orbit (api/teamsTab.js GET /teams/login): a code only in the log goes unseen.
let deviceCode = null;
// The signed-in account: { localAccountId, tenantId }.
let account = null;

export function pendingLogin() {
  return deviceCode && deviceCode.expiresAt > Date.now() ? deviceCode : null;
}

const remember = (a) => { account = { localAccountId: a.localAccountId, tenantId: a.tenantId }; };

// interactive: false never starts a device code sign-in (a connection test must not wait for the owner); it throws
// instead when one is needed.
export async function getToken({ interactive = true } = {}) {
  const pca = client();
  // 1) Silently, from the cache
  const accounts = await pca.getTokenCache().getAllAccounts();
  if (accounts.length > 0) {
    try {
      const res = await pca.acquireTokenSilent({ account: accounts[0], scopes: SCOPES });
      remember(res.account);
      return res.accessToken;
    } catch (e) {
      // A network blip or a timeout is no reason to sign in anew (the device code flow would hold every caller for
      // minutes): only a login MSAL says needs the owner goes on to the device code.
      if (!(e instanceof InteractionRequiredAuthError)) throw e;
    }
  }

  // 2) Device code flow (first sign-in, or a login that needs the owner)
  if (!interactive) throw new Error("not signed in to Microsoft yet: the Teams poll starts the sign-in, the orbit shows its code");
  deviceLogin ??= pca.acquireTokenByDeviceCode({
    deviceCodeCallback: (response) => {
      deviceCode = { code: response.userCode, url: response.verificationUri, expiresAt: Date.now() + response.expiresIn * 1000 };
      console.log(response.message);
    },
    scopes: SCOPES,
  }).finally(() => { deviceLogin = null; deviceCode = null; });

  const res = await deviceLogin;
  remember(res.account);
  return res.accessToken;
}

// The cached account as MSAL serializes it (snake_case), before any token was asked for in this process.
function cachedAccount() {
  if (!fs.existsSync(tokenCachePath)) return null;
  const a = Object.values(JSON.parse(fs.readFileSync(tokenCachePath, "utf-8")).Account ?? {})[0];
  return a ? { localAccountId: a.local_account_id, tenantId: a.realm } : null;
}

// The owner's Microsoft user id: the id Graph puts in from.user.id of their messages. It is the signed-in account's
// own object id, so no /me call and no User.Read permission is needed. null before the first sign-in.
export function ownerUserId() {
  account ??= cachedAccount();
  return account?.localAccountId ?? null;
}

// The signed-in account's tenant (hiding a chat names it).
export function ownerTenantId() {
  account ??= cachedAccount();
  return account?.tenantId ?? null;
}

export async function getAccountCount() {
  try {
    const accounts = await client().getTokenCache().getAllAccounts();
    return accounts.length;
  } catch {
    return -1;
  }
}
