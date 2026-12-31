// New versions of Kepler: once a day it fetches a small file of the newest release from GitHub and compares the version
// in it with its own. Nothing that tells one Kepler from another goes along. GitHub counts how often the file is fetched,
// so its number of a day is about the number of Keplers that ran on it. Nobody is counted without having been told: a new
// setup says it on its last page, a Kepler set up before says it once in the orbit; until then updates.check is unset and
// nothing is fetched. .github/workflows/release.yml sees to it that every release has the file.
import fs from "node:fs";
import { getConfig } from "./config.js";
import { getMeta, setMeta } from "./db.js";
import { KEPLER_VERSION, isNewer } from "./version.js";

const REPO = "https://github.com/trading-programmer/kepler";
export const NEWEST_URL = `${REPO}/releases/latest/download/kepler-version.json`;
export const LOOK_EVERY_S = 3600;  // whether it is a new day; a failed look is tried again then
export const FIRST_LOOK_S = 600;   // not for a Kepler that is only started for a moment
const TRIES = 3;                   // a day: a network that lets GitHub through but not its files would ask every hour
const ASKED = "updates:askedAt", TRIED = "updates:tried", LOOKED = "updates:lookedAt", NEWEST = "updates:newest";

let error = null; // why the last look failed, until one succeeds: { why, again }
const chosen = (cfg) => cfg.updates?.check;

// get, now, ci: a test's own. A build server is nobody's Kepler.
export async function lookForUpdate({ get = fetch, now = Date.now, ci = !!process.env.CI, cfg = getConfig() } = {}) {
  if (ci || chosen(cfg) !== true) return;
  const at = new Date(now()).toISOString(), day = at.slice(0, 10);
  if (getMeta(ASKED)?.slice(0, 10) === day) return; // once a day (UTC), however often Kepler starts
  const [on, n] = (getMeta(TRIED) ?? "").split(" "), tries = on === day ? Number(n) : 0;
  if (tries >= TRIES) return;
  setMeta(TRIED, `${day} ${tries + 1}`);
  let answered = false;
  try {
    const res = await get(NEWEST_URL, { headers: { "User-Agent": "Kepler" }, signal: AbortSignal.timeout(20_000) });
    answered = true;
    setMeta(ASKED, at); // enough for today, whatever it said
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
    const { version } = await res.json().catch(() => ({}));
    if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) throw new Error("what came back names no version");
    setMeta(NEWEST, version);
    setMeta(LOOKED, at);
    error = null;
  } catch (e) {
    const why = e.cause?.code ?? e.message;
    if (why !== error?.why) console.warn(`[updates] whether there is a new version is not known: ${why}`); // offline for days is one line
    error = { why, again: answered || tries + 1 >= TRIES ? "tomorrow" : "in an hour" };
  }
}

// For the settings and the orbit. newer: the version that is out, null when this is the newest or nobody looks; tell: the owner has
// not been told yet, so nothing is fetched so far; lookedAt: the last look that brought an answer; install: the line that
// installed it and brings it up to date, where the installer did (site/install.ps1, install.sh leave it here).
const installLine = () => { try { return fs.readFileSync(".installed", "utf8").trim(); } catch (e) { if (e.code === "ENOENT") return null; throw e; } };
export function updateState({ have = KEPLER_VERSION, cfg = getConfig(), git = fs.existsSync(".git"), install = installLine() } = {}) {
  const on = chosen(cfg) !== false, newest = getMeta(NEWEST), newer = on && newest && isNewer(newest, have) ? newest : null;
  return { on, tell: chosen(cfg) === undefined, have, newer, url: newer ? `${REPO}/releases/tag/v${newer}` : null, lookedAt: getMeta(LOOKED) ?? null, error: on ? error : null, git, install };
}
