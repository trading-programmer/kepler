// assistant/earthMapBuild.js — the whole Earth as one map, from the five geostationary satellites that see it. Each
// one's newest GeoColor full disk (CIRA/RAMMB SLIDER, zoom 00: one tile, 464–688 px) is put on an equirectangular map,
// every point from the satellites that see it, weighted by how straight down each looks (the one overhead wins; two
// blend where they are alike). The poles, which none sees (beyond ~75°), take the last row seen and fade to one colour
// a cap, so the globe drawn from the map has no hole and no seam at its top or bottom. Pure: the worker (earthMapWorker.js) and the tests call it.

// The satellites: where each stands over the equator and how its full disk is laid out — the scan angles (radians) of
// the image's full width, centred, square pixels — and which axis its scan sweeps (GOES: x; the CGMS convention of
// Himawari and Meteosat: y). Measured on SLIDER's zoom 00 against the limb: GOES 448, Himawari 447,
// Meteosat 672 µrad a pixel.
export const SATS = [
  { id: "goes-19", name: "GOES-East", lon: -75.2, sweep: "x", span: 0.303744 }, // ABI's fixed grid: ±0.151872 rad
  { id: "goes-18", name: "GOES-West", lon: -137.2, sweep: "x", span: 0.303744 },
  { id: "himawari", name: "Himawari-9", lon: 140.7, sweep: "y", span: 0.307373 }, // AHI: 5500 × 55.886 µrad
  { id: "meteosat-0deg", name: "Meteosat 0°", lon: 0, sweep: "y", span: 0.311226 }, // 3712 × 83.843 µrad
  { id: "meteosat-9", name: "Meteosat IODC", lon: 45.5, sweep: "y", span: 0.311226 },
];

const REQ = 6378.137, RPOL = 6356.7523, H = 42164.16; // GRS80's radii; a geostationary orbit's radius (km)
const E2 = 1 - (RPOL / REQ) ** 2, FLAT = (RPOL / REQ) ** 2;
const CZ_MIN = 0.087; // a view zenith over 85°: not used
// The weight (cos zenith)^3, rescaled: the satellite overhead takes most of its ground, and two blend over a wide band
// where they meet — at the 8th power the seams ran as hard lines along the meridians (two GeoColors in one place
// differ: another sensor, another angle to the sun).
const POWER = 3;
const FADE_DEG = 10; // beyond the last row seen, the poles fade to their cap's colour over 10°
const D2R = Math.PI / 180;

// Where a satellite sees a point: its scan angles (radians, x east, y north) and the cosine of the view zenith there
// (≤ 0: behind the limb). lat, lon in degrees (geodetic).
export function scanAngles(sat, lat, lon) {
  const phi = lat * D2R, dl = (lon - sat.lon) * D2R;
  const c = Math.atan(FLAT * Math.tan(phi)), cc = Math.cos(c);
  const rl = RPOL / Math.sqrt(1 - E2 * cc * cc);
  const sx = H - rl * cc * Math.cos(dl), sy = -rl * cc * Math.sin(dl), sz = rl * Math.sin(c);
  const rn = Math.sqrt(sx * sx + sy * sy + sz * sz);
  const cz = (Math.cos(phi) * Math.cos(dl) * sx + Math.cos(phi) * Math.sin(dl) * sy - Math.sin(phi) * sz) / rn;
  return sat.sweep === "x"
    ? { x: Math.asin(-sy / rn), y: Math.atan(sz / sx), cz }
    : { x: Math.atan(-sy / sx), y: Math.asin(sz / rn), cz };
}

// images: one per satellite, { sat, width, height, data } (RGBA, pngjs's). The map: width × height RGBA, longitude
// −180..180 left to right, latitude 90..−90 top to bottom, every pixel set.
export function buildMap(images, { width = 2048, height = 1024 } = {}) {
  const n = width * height, acc = new Float32Array(n * 3), wsum = new Float32Array(n);
  for (const { sat, width: iw, height: ih, data } of images) {
    if (iw !== ih) throw new Error(`${sat.id}: a full disk is square, this one ${iw}×${ih}`);
    const per = sat.span / iw, mid = (iw - 1) / 2;
    // per column: the longitude's offset from the satellite; per row: the latitude's terms
    const cosDl = new Float64Array(width), sinDl = new Float64Array(width);
    for (let x = 0; x < width; x++) {
      const dl = (((x + 0.5) / width) * 360 - 180 - sat.lon) * D2R;
      cosDl[x] = Math.cos(dl);
      sinDl[x] = Math.sin(dl);
    }
    for (let y = 0; y < height; y++) {
      const phi = (90 - ((y + 0.5) / height) * 180) * D2R;
      const c = Math.atan(FLAT * Math.tan(phi)), cc = Math.cos(c), sc = Math.sin(c);
      const rl = RPOL / Math.sqrt(1 - E2 * cc * cc), cp = Math.cos(phi), sp = Math.sin(phi), sz = rl * sc;
      for (let x = 0; x < width; x++) {
        const sx = H - rl * cc * cosDl[x], sy = -rl * cc * sinDl[x];
        const rn = Math.sqrt(sx * sx + sy * sy + sz * sz);
        const cz = (cp * cosDl[x] * sx + cp * sinDl[x] * sy - sp * sz) / rn;
        if (cz <= CZ_MIN) continue;
        const ax = sat.sweep === "x" ? Math.asin(-sy / rn) : Math.atan(-sy / sx);
        const ay = sat.sweep === "x" ? Math.atan(sz / sx) : Math.asin(sz / rn);
        const col = mid + ax / per, row = mid - ay / per;
        if (col < 0 || row < 0 || col > iw - 1 || row > ih - 1) continue;
        const c0 = Math.min(iw - 2, Math.floor(col)), r0 = Math.min(ih - 2, Math.floor(row)), fc = col - c0, fr = row - r0;
        const i = (r0 * iw + c0) * 4, j = i + iw * 4;
        // Pure black is no picture: space beyond the limb, and what SLIDER masks (Meteosat's far north) —
        // the night is dark, never 0,0,0. A sample touching it is left to the others.
        if (black(data, i) || black(data, i + 4) || black(data, j) || black(data, j + 4)) continue;
        const w = ((cz - CZ_MIN) / (1 - CZ_MIN)) ** POWER, o = y * width + x;
        for (let k = 0; k < 3; k++) {
          const v = (data[i + k] * (1 - fc) + data[i + 4 + k] * fc) * (1 - fr) + (data[j + k] * (1 - fc) + data[j + 4 + k] * fc) * fr;
          acc[o * 3 + k] += v * w;
        }
        wsum[o] += w;
      }
    }
  }
  const out = Buffer.alloc(n * 4);
  for (let o = 0; o < n; o++) {
    if (wsum[o] <= 0) continue;
    for (let k = 0; k < 3; k++) out[o * 4 + k] = Math.round(acc[o * 3 + k] / wsum[o]);
    out[o * 4 + 3] = 255;
  }
  fillPoles(out, wsum, width, height);
  fillGaps(out, wsum, width, height);
  return out;
}

const black = (data, i) => data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 0;

// What none saw between rows that were seen (a speck of masked pixels): per column, the colours above and below it
// blended across the gap.
function fillGaps(out, wsum, width, height) {
  for (let x = 0; x < width; x++) {
    let y = 0;
    while (y < height) {
      if (out[(y * width + x) * 4 + 3] === 255) { y++; continue; }
      let end = y;
      while (end < height && out[(end * width + x) * 4 + 3] !== 255) end++;
      const a = (y - 1) * width + x, b = end * width + x;
      for (let g = y; g < end; g++) {
        const t = (g - y + 1) / (end - y + 1), o = (g * width + x) * 4;
        for (let k = 0; k < 3; k++) out[o + k] = Math.round(out[a * 4 + k] * (1 - t) + out[b * 4 + k] * t);
        out[o + 3] = 255;
      }
      y = end;
    }
  }
}

// The rows none sees, per column: the colour of its last row seen, fading over FADE_DEG to the cap's (the mean of
// those last rows), so the columns meet at the pole in one colour instead of a star of streaks.
function fillPoles(out, wsum, width, height) {
  const fade = (FADE_DEG / 180) * height;
  for (const north of [true, false]) {
    const edge = new Int32Array(width), cap = [0, 0, 0];
    for (let x = 0; x < width; x++) {
      let y = north ? 0 : height - 1;
      while (y >= 0 && y < height && wsum[y * width + x] <= 0) y += north ? 1 : -1;
      if (y < 0 || y >= height) throw new Error(`no satellite sees the map's column ${x}`);
      edge[x] = y;
      for (let k = 0; k < 3; k++) cap[k] += out[(y * width + x) * 4 + k] / width;
    }
    for (let x = 0; x < width; x++) {
      const e = edge[x], from = (e * width + x) * 4;
      for (let y = north ? e - 1 : e + 1; north ? y >= 0 : y < height; y += north ? -1 : 1) {
        const t = Math.min(1, Math.abs(e - y) / fade), o = (y * width + x) * 4;
        for (let k = 0; k < 3; k++) out[o + k] = Math.round(out[from + k] * (1 - t) + cap[k] * t);
        out[o + 3] = 255;
      }
    }
  }
}
