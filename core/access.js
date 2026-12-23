// Who may use the HTTP server. Loopback callers (the orbit in VS Code or a local browser, the voice companion, the MCP
// servers) need no token. Anyone else (the phone app, a browser on another device over LAN or Tailscale) needs
// KEPLER_LAN_TOKEN, as a bearer header or as the kepler_token cookie an orbit page gets once (GET /orbit?token=…).
// No token configured = loopback only. Then the cross-site guard: a web page the owner visits must not drive the API
// through their browser.

import crypto from "node:crypto";

export const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
export const TOKEN_COOKIE = "kepler_token";

// Where the owner is as they ask: "pc" — at this computer — or "phone": on another device, which reaches the server over
// the network (the app, a browser over LAN or Tailscale). The orbit's host asks over loopback for its page and passes the
// page's place on in the body (assistant/orbitHost.js); the app names itself there too.
export const requestOrigin = (req) => (!LOOPBACK.has(req.socket.remoteAddress) || req.body?.origin === "phone" ? "phone" : "pc");

const sha256 = (s) => crypto.createHash("sha256").update(String(s)).digest();
// Hashing both sides keeps timingSafeEqual's lengths equal and the token's length out of the timing.
const same = (a, b) => crypto.timingSafeEqual(sha256(a), sha256(b));

function cookieOf(req, name) {
  for (const part of String(req.headers.cookie ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) {
      try { return decodeURIComponent(v.join("=")); } catch { return null; }
    }
  }
  return null;
}

// token(): the remote-access token now (read per request: the setup may set it while Kepler runs).
export function createAccessGuard({ port, token = () => process.env.KEPLER_LAN_TOKEN }) {
  // DNS rebinding: a foreign hostname resolving to 127.0.0.1 makes the browser treat its page as same-origin, so only
  // our own Host is accepted on loopback.
  const ownHosts = new Set([`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`]);
  return function accessGuard(req, res, next) {
    if (LOOPBACK.has(req.socket.remoteAddress)) {
      if (!ownHosts.has(req.headers.host)) return res.status(403).json({ error: "unexpected Host header" });
      return next();
    }
    const t = token();
    if (!t) return res.status(403).json({ error: "remote access is off (no KEPLER_LAN_TOKEN): turn it on in Settings › Phone & remote" });
    // A page opened with ?token=: the token becomes a cookie, the address loses it.
    if (req.method === "GET" && typeof req.query?.token === "string" && same(req.query.token, t)) {
      res.setHeader("Set-Cookie", `${TOKEN_COOKIE}=${encodeURIComponent(t)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000`);
      const url = new URL(req.originalUrl, "http://x");
      url.searchParams.delete("token");
      return res.redirect(302, url.pathname + url.search);
    }
    const cookie = cookieOf(req, TOKEN_COOKIE);
    if (same(req.headers.authorization ?? "", `Bearer ${t}`) || (cookie && same(cookie, t))) return next();
    return res.status(401).json({ error: "unauthorized" });
  };
}

// Our own pages send their own origin (on loopback, or the address a remote device reached us by); Node callers send
// none. Cross-site top-level GET navigations stay allowed: OAuth callbacks arrive that way.
export function createOriginGuard({ port }) {
  const ownOrigins = new Set([`http://localhost:${port}`, `http://127.0.0.1:${port}`]);
  return function originGuard(req, res, next) {
    const origin = req.headers.origin;
    if (origin !== undefined) {
      if (ownOrigins.has(origin)) return next();
      let host = null;
      try { host = new URL(origin).host; } catch { /* not a URL: refused below */ }
      if (host && host === req.headers.host && !LOOPBACK.has(req.socket.remoteAddress)) return next();
      return res.status(403).json({ error: "cross-origin request refused" });
    }
    const topLevelGet = req.method === "GET"
      && req.headers["sec-fetch-mode"] === "navigate"
      && req.headers["sec-fetch-dest"] === "document";
    if (req.headers["sec-fetch-site"] === "cross-site" && !topLevelGet) {
      return res.status(403).json({ error: "cross-site request refused" });
    }
    next();
  };
}
