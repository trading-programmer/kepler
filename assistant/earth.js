// assistant/earth.js — the Earth in the orbit's middle (the live-earth plugin): the newest Meteosat 0° GeoColor full
// disk — EUMETSAT's data as CIRA/RAMMB SLIDER (Colorado State University, for NOAA) tiles it, a new one every 15 min,
// some 30 min behind; public imagery — made into the image media/orbit.js shows: the whole disk, 512 px across.
//
// Zoom 01: 2 × 2 tiles of 464 px, the disk 902 px of the 928. Stitched, cut to the disk, scaled down by area and stored
// at 5 bits a channel (rounded; the orbit shows it at a few hundred pixels, where the steps do not show): ~180 KB
// instead of ~380 at 8 — it goes to every orbit, the phone's through the relay, with each new image. Kept in
// data/earth.png and data/earth.json, so a restart or a time offline still has the last one; a check that fails keeps it.
//
// The live-earth plugin runs tick() every minute: it checks SLIDER the plugin's interval (15 min by default) after a
// check that worked, else at once — a first check that failed (a timeout in a busy start) is not left waiting a whole
// interval. The tiles only when the newest image is not the one kept. The orbit's host reads latest() through GET
// /api/orbit/earth (api/orbit.js).
import fs from "node:fs";
import path from "node:path";
import { PNG } from "pngjs";
import { renameOver } from "../core/renameOver.js";

const SLIDER = "https://slider.cira.colostate.edu/data";
export const LATEST_URL = `${SLIDER}/json/meteosat-0deg/full_disk/geocolor/latest_times.json`;
const TILE = 464, TILES = 2; // zoom 01: 2 × 2 tiles of 464 px
// The disk in zoom 01's 928 px square, measured: 13 px of space around it, so 902 across.
const MARGIN = 13, DISK = TILES * TILE - 2 * MARGIN;
const SIZE = 512; // the disk across, as the orbit gets it
const EVERY_MS = 15 * 60_000; // a new image comes every 15 min
// What the image is and whose: for the UI to show beside it.
export const EARTH_CREDIT = "Meteosat 0° (EUMETSAT) · GeoColor imagery via CIRA/RAMMB SLIDER (NOAA)";
const fiveBits = (v) => Math.min(248, Math.round(v / 8) * 8);

// A timestamp of the list (20261116073000: UTC, to the second) as SLIDER's paths and as a time.
export const tileUrl = (ts, row, col) => {
  const s = String(ts), n = (i) => String(i).padStart(3, "0");
  return `${SLIDER}/imagery/${s.slice(0, 4)}/${s.slice(4, 6)}/${s.slice(6, 8)}/meteosat-0deg---full_disk/geocolor/${s}/01/${n(row)}_${n(col)}.png`;
};
const timeOf = (ts) => { const s = String(ts); return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(8, 10)}:${s.slice(10, 12)}:${s.slice(12, 14)}Z`; };

// The PNG work streams through zlib off the event loop: decoding the tiles and encoding the image at once held it ~350 ms.
const decode = (buf) => new Promise((resolve, reject) => new PNG().parse(buf, (e, png) => (e ? reject(e) : resolve(png))));
const encode = (png) => new Promise((resolve, reject) => {
  const parts = [];
  png.pack().on("data", (c) => parts.push(c)).on("end", () => resolve(Buffer.concat(parts))).on("error", reject);
});

// For each pixel across the disk as the orbit gets it, the source pixels under it and how much of each.
const TAPS = Array.from({ length: SIZE }, (_, i) => {
  const s = DISK / SIZE, a = MARGIN + i * s, b = a + s, taps = [];
  for (let k = Math.floor(a); k < Math.ceil(b); k++) taps.push([k, (Math.min(b, k + 1) - Math.max(a, k)) / s]);
  return taps;
});

// The tiles put together, the disk cut out and scaled down — across, then down, the loop free between the two.
async function diskOf(tiles) {
  const span = TILES * TILE, src = Buffer.alloc(span * span * 4);
  tiles.forEach(({ row, col, png }) => {
    if (png.width !== TILE || png.height !== TILE) throw new Error(`tile ${row}_${col} is ${png.width}×${png.height}, not ${TILE}×${TILE}`);
    for (let y = 0; y < TILE; y++) png.data.copy(src, ((row * TILE + y) * span + col * TILE) * 4, y * TILE * 4, (y + 1) * TILE * 4);
  });
  const across = new Float32Array(SIZE * span * 3);
  for (let y = 0; y < span; y++) {
    for (let x = 0; x < SIZE; x++) {
      let r = 0, g = 0, b = 0;
      for (const [k, w] of TAPS[x]) { const i = (y * span + k) * 4; r += src[i] * w; g += src[i + 1] * w; b += src[i + 2] * w; }
      const o = (y * SIZE + x) * 3;
      across[o] = r; across[o + 1] = g; across[o + 2] = b;
    }
  }
  await new Promise((resolve) => setImmediate(resolve));
  const out = new PNG({ width: SIZE, height: SIZE, colorType: 2, inputHasAlpha: true, deflateLevel: 9, deflateStrategy: 1, filterType: 4 });
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      let r = 0, g = 0, b = 0;
      for (const [k, w] of TAPS[y]) { const i = (k * SIZE + x) * 3; r += across[i] * w; g += across[i + 1] * w; b += across[i + 2] * w; }
      const o = (y * SIZE + x) * 4;
      out.data[o] = fiveBits(r); out.data[o + 1] = fiveBits(g); out.data[o + 2] = fiveBits(b); out.data[o + 3] = 255;
    }
  }
  return encode(out);
}

// dir: where the image is kept; everyMs: how long after a check that worked the next one is due; fetchImpl, now: a
// test's own.
export function createEarth({ dir = path.resolve("data"), fetchImpl = fetch, now = Date.now, everyMs = EVERY_MS } = {}) {
  const PNG_FILE = path.join(dir, "earth.png"), META = path.join(dir, "earth.json");
  let kept, warned = null; // kept: { ts, at, image } as last stored (undefined: not read yet, null: none)
  let okAt = null; // when the last check that worked began: after a failure (15 min or more on) every tick is due

  async function get(url) {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`${url.slice(SLIDER.length)}: HTTP ${res.status}`);
    return res;
  }
  // The newest image of the list (it comes newest first; its order is not relied on).
  async function newest() {
    const list = (await (await get(LATEST_URL)).json())?.timestamps_int;
    const ts = Array.isArray(list) && list.length ? Math.max(...list) : NaN;
    if (!/^\d{14}$/.test(String(ts))) throw new Error(`latest_times.json names no image: ${JSON.stringify(list)?.slice(0, 120)}`);
    return ts;
  }
  // One kept in another shape is none: drawn as the whole disk it would be squashed, and stay until SLIDER had a newer
  // image.
  function read() {
    let meta;
    try { meta = JSON.parse(fs.readFileSync(META, "utf8")); } catch (e) { if (e.code === "ENOENT") return null; throw e; }
    if (meta.disk !== SIZE) return null;
    return { ...meta, credit: EARTH_CREDIT, image: `data:image/png;base64,${fs.readFileSync(PNG_FILE).toString("base64")}` };
  }
  // The image as last stored, read from disk the first time: { ts, at, image } (a data URL), null when there is none.
  function latest() {
    if (kept === undefined) kept = read();
    return kept;
  }
  // The meta last, so a write cut short leaves the image before it in place.
  function store(ts, png) {
    const meta = { ts, at: timeOf(ts), disk: SIZE };
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(PNG_FILE + ".tmp", png);
    renameOver(PNG_FILE + ".tmp", PNG_FILE);
    fs.writeFileSync(META + ".tmp", JSON.stringify(meta));
    renameOver(META + ".tmp", META);
    kept = { ...meta, credit: EARTH_CREDIT, image: `data:image/png;base64,${png.toString("base64")}` };
  }
  // A tick: { due: false } within everyMs of a check that worked (every: the plugin's interval, read each tick); else a
  // check — { changed } or { error } when SLIDER could not be read. The last image stays, and the WARN is said once for
  // as long as the reason stays the same (offline, every check would have said it again).
  async function tick({ every = everyMs } = {}) {
    const at = now();
    if (okAt !== null && at - okAt < every) return { due: false };
    try {
      const ts = await newest();
      if (ts === latest()?.ts) { okAt = at; return { changed: false }; }
      const tiles = await Promise.all([[0, 0], [0, 1], [1, 0], [1, 1]].map(async ([row, col]) => ({ row, col, png: await decode(Buffer.from(await (await get(tileUrl(ts, row, col))).arrayBuffer())) })));
      store(ts, await diskOf(tiles));
      okAt = at;
      warned = null;
      return { changed: true, ts };
    } catch (e) {
      if (e.message !== warned) console.warn(`[earth] no new Meteosat image, the last one stays: ${e.message}`);
      warned = e.message;
      return { error: e.message };
    }
  }
  return { tick, latest };
}

let live;
const own = () => (live ??= createEarth());
export const earthTick = (opts) => own().tick(opts);
export const earthImage = () => own().latest();
