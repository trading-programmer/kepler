// Loaded before Kepler and every Node it starts (NODE_OPTIONS=--import): the way out of this computer. Anthropic's address
// is pinned in the setup on purpose (core/setup.js checkAnthropic), so the stand-in is put behind it here, outside of
// Kepler's code. Every other name is only found when the walk allows it (E2E_ALLOW: npm and the downloads of the plugins'
// own packages); the rest is refused as on a computer without internet, and written down. Only Node's own: git, Python and
// the Claude CLI do not come by here.
import dns from "node:dns";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { isIP } from "node:net";

const FAKE = process.env.E2E_CLAUDE, LIST = process.env.E2E_OUTSIDE, ALLOW = (process.env.E2E_ALLOW ?? "").split(",").filter(Boolean);
if (FAKE) {
  const real = globalThis.fetch, lookup = dns.lookup;
  globalThis.fetch = (input, init) => {
    const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
    return url.hostname === "api.anthropic.com" ? real(FAKE + url.pathname + url.search, init ?? (input instanceof Request ? input : undefined)) : real(input, init);
  };
  dns.lookup = (host, options, done) => {
    const cb = done ?? options, name = String(host ?? "").toLowerCase();
    if (!name || isIP(name) || name === "localhost" || ALLOW.some((h) => name === h || name.endsWith(`.${h}`))) return done ? lookup(host, options, done) : lookup(host, cb);
    if (LIST) fs.appendFileSync(LIST, `${name}\n`);
    process.nextTick(cb, Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: "ENOTFOUND", errno: -3008, syscall: "getaddrinfo", hostname: host }));
  };
  syncBuiltinESMExports();
}
