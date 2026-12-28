// assistant/earthMap.js — the whole Earth as one map for the screensaver's turning globe (the live-earth plugin). Every 30
// minutes (the plugin's interval) the newest GeoColor full disk of each of the five geostationary satellites
// (earthMapBuild.js SATS; CIRA/RAMMB SLIDER, zoom 00: one tile each, ~2.8 MB in all; public imagery) is fetched when it
// is new, and the map built from them in a worker (earthMapWorker.js: ~1 s of CPU, off the event loop): 2048 × 1024,
// 5 bits a channel, ~1.2 MB PNG. The page draws the globe from it (media/orbit.js drawGlobe); the phone and the tablet
// keep the Meteosat disk (assistant/earth.js) and never ask for the map.
//
// Each satellite's last tile is kept (memory) — one that fails is drawn from its last; the first map waits for all
// five. The map is kept in data/earth-map.png + .json, so a restart has the last one at once. A round that fails keeps
// it and says so once per reason; the next try a minute later, after one that worked 30 minutes.
import fs from "node:fs";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { SATS } from "./earthMapBuild.js";
import { renameOver } from "../core/renameOver.js";

const SLIDER = "https://slider.cira.colostate.edu/data";
export const latestUrl = (id) => `${SLIDER}/json/${id}/full_disk/geocolor/latest_times.json`;
export const tileUrl = (id, ts) => {
  const s = String(ts);
  return `${SLIDER}/imagery/${s.slice(0, 4)}/${s.slice(4, 6)}/${s.slice(6, 8)}/${id}---full_disk/geocolor/${s}/00/000_000.png`;
};
const timeOf = (ts) => { const s = String(ts); return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(8, 10)}:${s.slice(10, 12)}:${s.slice(12, 14)}Z`; };
const EVERY_MS = 30 * 60_000;
// What the map is made of and whose, for the UI to show beside the globe.
export const EARTH_MAP_CREDIT = "GOES-East, GOES-West (NOAA), Himawari-9 (JMA), Meteosat 0° and IODC (EUMETSAT) · GeoColor imagery via CIRA/RAMMB SLIDER · Night: NASA Earth Observatory, Black Marble 2016";
const WORKER = new URL("./earthMapWorker.js", import.meta.url);

// The map from the satellites' PNGs, in a worker: resolves with the map's PNG.
function buildInWorker(images, { width, height }) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(WORKER, { workerData: { images, width, height }, execArgv: [] });
    worker.once("message", (buf) => { resolve(Buffer.from(buf)); worker.terminate(); });
    worker.once("error", reject);
    worker.once("exit", (code) => { if (code !== 0) reject(new Error(`the map's worker stopped (exit ${code})`)); });
  });
}

// dir: where the map is kept; everyMs: how long after a round that worked the next one is due; fetchImpl, now, build,
// width, height: a test's own.
export function createEarthMap({ dir = path.resolve("data"), fetchImpl = fetch, now = Date.now, build = buildInWorker, width = 2048, height = 1024, everyMs = EVERY_MS } = {}) {
  const PNG_FILE = path.join(dir, "earth-map.png"), META = path.join(dir, "earth-map.json");
  const tiles = new Map(); // satellite id → { ts, png } as last fetched
  let kept, warned = null, okAt = null;

  async function get(url) {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`${url.slice(SLIDER.length)}: HTTP ${res.status}`);
    return res;
  }
  async function newest(id) {
    const list = (await (await get(latestUrl(id))).json())?.timestamps_int;
    const ts = Array.isArray(list) && list.length ? Math.max(...list) : NaN;
    if (!/^\d{14}$/.test(String(ts))) throw new Error(`${id}: latest_times.json names no image`);
    return ts;
  }
  // A satellite's tile, fetched only when SLIDER has a newer one than kept; true when it did.
  async function refresh(id) {
    const ts = await newest(id);
    if (tiles.get(id)?.ts === ts) return false;
    tiles.set(id, { ts, png: Buffer.from(await (await get(tileUrl(id, ts))).arrayBuffer()) });
    return true;
  }
  // One kept in another size is none (a map of another build).
  function read() {
    let meta;
    try { meta = JSON.parse(fs.readFileSync(META, "utf8")); } catch (e) { if (e.code === "ENOENT") return null; throw e; }
    if (meta.width !== width || meta.height !== height) return null;
    return { ...meta, credit: EARTH_MAP_CREDIT, image: `data:image/png;base64,${fs.readFileSync(PNG_FILE).toString("base64")}` };
  }
  // The map as last stored: { at, from, sats, width, height, image } (at, from: its newest and oldest picture), or null.
  function latest() {
    if (kept === undefined) kept = read();
    return kept;
  }
  function store(png) {
    const times = SATS.map((s) => tiles.get(s.id).ts);
    const meta = { at: timeOf(Math.max(...times)), from: timeOf(Math.min(...times)), sats: Object.fromEntries(SATS.map((s) => [s.id, tiles.get(s.id).ts])), width, height };
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(PNG_FILE + ".tmp", png);
    renameOver(PNG_FILE + ".tmp", PNG_FILE);
    fs.writeFileSync(META + ".tmp", JSON.stringify(meta));
    renameOver(META + ".tmp", META);
    kept = { ...meta, credit: EARTH_MAP_CREDIT, image: `data:image/png;base64,${png.toString("base64")}` };
  }
  // A tick: { due: false } within everyMs of a round that worked (every: the plugin's interval, read each tick); else a
  // round — { changed, at } and, when a satellite failed but had a tile to draw from, its error too; { error } when no
  // map could be made.
  async function tick({ every = everyMs } = {}) {
    const at = now();
    if (okAt !== null && at - okAt < every) return { due: false };
    const results = await Promise.allSettled(SATS.map((s) => refresh(s.id)));
    const failed = SATS.map((s, i) => results[i].status === "rejected" ? `${s.id}: ${results[i].reason?.message ?? results[i].reason}` : null).filter(Boolean);
    const error = failed.length ? failed.join("; ") : null;
    try {
      const missing = SATS.filter((s) => !tiles.has(s.id)).map((s) => s.id);
      if (missing.length) throw new Error(`no picture yet from ${missing.join(", ")}${error ? ` (${error})` : ""}`);
      const changed = results.some((r) => r.status === "fulfilled" && r.value) || !latest();
      if (changed) store(await build(SATS.map((s) => ({ id: s.id, png: new Uint8Array(tiles.get(s.id).png) })), { width, height }));
      okAt = at;
      if (error && error !== warned) console.warn(`[earth-map] drawn with the last picture of ${error}`);
      warned = error;
      return error ? { changed, at: latest().at, error } : { changed, at: latest().at };
    } catch (e) {
      if (e.message !== warned) console.warn(`[earth-map] no new map, the last one stays: ${e.message}`);
      warned = e.message;
      return { error: e.message };
    }
  }
  return { tick, latest };
}

let live;
const own = () => (live ??= createEarthMap());
export const earthMapTick = (opts) => own().tick(opts);
export const earthMapImage = () => own().latest();

// The Earth at night the globe shows on its night side (media/globe.js): NASA Earth Observatory's Black Marble 2016 at
// 0.1° (3600 × 1800, city lights and moonlit land; public domain), kept in the repo — one image that never changes, read
// once, as a data URL: a page's canvas reads its pixels, and an image from the page's own media would taint it.
const NIGHT_FILE = path.resolve("assets", "earth", "black-marble-2016.jpg");
let night;
export const nightMapImage = (file = NIGHT_FILE) => (night ??= `data:image/jpeg;base64,${fs.readFileSync(file).toString("base64")}`);
