// The whole Earth as one map (assistant/earthMapBuild.js, assistant/earthMap.js): five geostationary full disks put on one
// equirectangular map — each point from the satellites that see it, the one overhead weighted most, the poles none sees
// filled to one colour, every pixel set; fetched every 30 min, only the tiles that are new, a failing satellite drawn
// from its last picture, the first map only from all five.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PNG } from "pngjs";
import { SATS, buildMap, scanAngles } from "../../assistant/earthMapBuild.js";
import { createEarthMap, latestUrl, tileUrl } from "../../assistant/earthMap.js";

const COLOURS = { "goes-19": [200, 40, 40], "goes-18": [40, 200, 40], himawari: [40, 40, 200], "meteosat-0deg": [200, 200, 40], "meteosat-9": [40, 200, 200] };
const satOf = (id) => SATS.find((s) => s.id === id);

// A full disk as SLIDER draws it: the Earth in one colour, space black around it (size px square); speck: a few pure
// black pixels at its centre.
function disk(id, { size = 64, speck = false } = {}) {
  const sat = satOf(id), png = new PNG({ width: size, height: size }), mid = (size - 1) / 2;
  const limb = Math.asin(6378.137 / 42164.16) / (sat.span / size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const inside = Math.hypot(x - mid, y - mid) < limb - 0.5, hole = speck && Math.abs(x - mid) < 2 && Math.abs(y - mid) < 2;
      png.data.set(inside && !hole ? [...COLOURS[id], 255] : [0, 0, 0, 255], (y * size + x) * 4);
    }
  }
  return png;
}
const images = (opts = {}) => SATS.map((sat) => { const p = disk(sat.id, opts[sat.id]); return { sat, width: p.width, height: p.height, data: p.data }; });
const at = (map, w, x, y) => [...map.subarray((y * w + x) * 4, (y * w + x) * 4 + 4)];
const nearest = (rgb) => Object.entries(COLOURS).sort(([, a], [, b]) => a.reduce((s, v, i) => s + (v - rgb[i]) ** 2, 0) - b.reduce((s, v, i) => s + (v - rgb[i]) ** 2, 0))[0][0];

test("a point's scan angles are GOES-R's own worked example (PUG vol. 3, 5.1.2.8): x −0.024052, y 0.095340 rad", () => {
  const r = scanAngles({ lon: -75, sweep: "x" }, 33.846162, -84.690932);
  assert.ok(Math.abs(r.x - -0.024052) < 1e-6 && Math.abs(r.y - 0.09534) < 1e-6, JSON.stringify(r));
  assert.ok(Math.abs(scanAngles({ lon: 0, sweep: "y" }, 0, 81.3).cz) < 1e-3, "the limb: seen edge-on");
});

test("each satellite's own ground is its colour, two equally far blend, and every pixel of the map is set", () => {
  const W = 360, H = 180, map = buildMap(images(), { width: W, height: H });
  for (const sat of SATS) {
    const x = Math.floor(((sat.lon + 180) / 360) * W);
    assert.equal(nearest(at(map, W, x, H / 2)), sat.id, `under ${sat.id}`);
  }
  // Halfway between GOES-West and Himawari (across the date line): as much of each.
  const mid = at(map, W, 1, H / 2);
  COLOURS["goes-18"].forEach((g, i) => assert.ok(Math.abs(mid[i] - (g + COLOURS.himawari[i]) / 2) < 10, `${mid} blends ${g}/${COLOURS.himawari[i]}`));
  for (let o = 3; o < map.length; o += 4) assert.equal(map[o], 255, `pixel ${(o - 3) / 4} set`);
});

test("the poles, which none sees, fade to one colour: the top and bottom rows the same all round", () => {
  const W = 360, H = 180, map = buildMap(images(), { width: W, height: H });
  for (const y of [0, H - 1]) {
    const first = at(map, W, 0, y);
    for (let x = 1; x < W; x++) assert.deepEqual(at(map, W, x, y), first, `row ${y}, column ${x}`);
  }
});

test("pure black in a picture is no picture (space, SLIDER's mask): the ground under it is the neighbours' colour", () => {
  const W = 360, H = 180, map = buildMap(images({ "meteosat-0deg": { speck: true } }), { width: W, height: H });
  const under = at(map, W, W / 2, H / 2); // 0°, 0°: Meteosat 0°'s centre
  assert.equal(nearest(under), "meteosat-9", `${under}: not darkened by the black`);
});

// SLIDER as the test has it: per satellite the list of pictures and their tiles; what was asked, in order.
function slider(list) {
  const s = { list: { ...list }, asked: [], failing: new Set() };
  s.fetch = async (url) => {
    s.asked.push(url);
    const sat = SATS.find((x) => url.includes(`/${x.id}/`) || url.includes(`/${x.id}---`));
    if (!sat) return new Response("?", { status: 404 });
    if (s.failing.has(sat.id)) return new Response("down", { status: 500 });
    if (url === latestUrl(sat.id)) return Response.json({ timestamps_int: [s.list[sat.id], s.list[sat.id] - 1000] });
    if (url === tileUrl(sat.id, s.list[sat.id])) return new Response(PNG.sync.write(disk(sat.id)));
    return new Response("not there", { status: 404 });
  };
  s.tiles = () => s.asked.filter((u) => u.endsWith(".png"));
  return s;
}
const clock = () => { const c = { t: Date.parse("2026-11-17T16:00:00Z") }; c.now = () => c.t; c.pass = (min) => { c.t += min * 60_000; }; return c; };
const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "kepler-earthmap-"));
const LIST = { "goes-19": 20261117163021, "goes-18": 20261117163021, himawari: 20261117161000, "meteosat-0deg": 20261117161500, "meteosat-9": 20261117160000 };

test("a round fetches each satellite's newest tile and builds the map in its worker, kept on disk for a restart", async () => {
  const dir = tempDir(), s = slider(LIST), c = clock();
  const m = createEarthMap({ dir, fetchImpl: s.fetch, now: c.now, width: 128, height: 64 });
  assert.equal(m.latest(), null, "none yet");
  assert.deepEqual(await m.tick(), { changed: true, at: "2026-11-17T16:30:21Z" });
  assert.deepEqual(s.tiles().sort(), SATS.map((x) => tileUrl(x.id, LIST[x.id])).sort());
  const png = PNG.sync.read(fs.readFileSync(path.join(dir, "earth-map.png")));
  assert.deepEqual([png.width, png.height], [128, 64]);
  const kept = m.latest();
  assert.equal(kept.from, "2026-11-17T16:00:00Z", "its oldest picture");
  assert.match(kept.image, /^data:image\/png;base64,/);
  // A restart: the map at once, from disk.
  assert.equal(createEarthMap({ dir, width: 128, height: 64 }).latest().at, kept.at);
});

test("within 30 minutes nothing is asked; then only the lists, and only a new picture's tile", async () => {
  const s = slider(LIST), c = clock();
  const m = createEarthMap({ dir: tempDir(), fetchImpl: s.fetch, now: c.now, width: 128, height: 64 });
  await m.tick();
  const asked = s.asked.length;
  c.pass(29);
  assert.deepEqual(await m.tick(), { due: false });
  assert.equal(s.asked.length, asked);
  c.pass(1);
  assert.deepEqual(await m.tick(), { changed: false, at: "2026-11-17T16:30:21Z" });
  assert.equal(s.tiles().length, 5, "no tile again");
  s.list.himawari = 20261117164000;
  c.pass(30);
  assert.deepEqual(await m.tick(), { changed: true, at: "2026-11-17T16:40:00Z" });
  assert.deepEqual(s.tiles().slice(5), [tileUrl("himawari", 20261117164000)]);
});

test("a satellite that fails is drawn from its last picture and named; the first map waits for all five", async () => {
  const s = slider(LIST), c = clock(), warns = [];
  const warn = console.warn;
  console.warn = (m) => warns.push(m);
  try {
    s.failing.add("goes-18");
    const m = createEarthMap({ dir: tempDir(), fetchImpl: s.fetch, now: c.now, width: 128, height: 64 });
    const first = await m.tick();
    assert.match(first.error, /no picture yet from goes-18/);
    assert.equal(m.latest(), null);
    c.pass(1); // a minute after a round that failed: again
    s.failing.clear();
    assert.equal((await m.tick()).changed, true);
    s.failing.add("meteosat-9");
    s.list["goes-19"] = 20261117164021;
    c.pass(30);
    const r = await m.tick();
    assert.equal(r.changed, true);
    assert.match(r.error, /^meteosat-9: .*HTTP 500/);
    assert.equal(m.latest().sats["meteosat-9"], LIST["meteosat-9"], "its last picture");
    assert.equal(warns.filter((w) => w.includes("meteosat-9")).length, 1, "said once");
  } finally {
    console.warn = warn;
  }
});
