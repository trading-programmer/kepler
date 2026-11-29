// The Earth in the orbit's middle (assistant/earth.js): the newest Meteosat image from SLIDER, its tiles fetched only when it
// is new, made into the whole disk, kept on disk — and kept when a check fails; checked again a minute after a failure,
// 15 minutes after one that worked.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PNG } from "pngjs";
import { createEarth, LATEST_URL, tileUrl } from "../../assistant/earth.js";

// Zoom 01 as SLIDER serves it: 2 × 2 tiles of 464 px (row_col), here each one colour.
const COLOURS = { "000_000": [10, 21, 30], "000_001": [201, 77, 13], "001_000": [90, 160, 250], "001_001": [3, 3, 3] };
const TILES = Object.fromEntries(Object.entries(COLOURS).map(([k, [r, g, b]]) => {
  const png = new PNG({ width: 464, height: 464 });
  for (let i = 0; i < png.data.length; i += 4) png.data.set([r, g, b, 255], i);
  return [k, PNG.sync.write(png)];
}));
const tileOf = (url) => /\/01\/(\d{3}_\d{3})\.png$/.exec(url)?.[1];

// SLIDER as the test has it: the list of images, the tiles of any of them; what was asked, in order.
function slider({ list }) {
  const s = { list, asked: [], down: false, missing: null };
  s.fetch = async (url) => {
    s.asked.push(url);
    if (s.down) throw new Error("fetch failed");
    if (url === LATEST_URL) return Response.json({ timestamps_int: s.list });
    if (url === s.missing) return new Response("not there", { status: 404 });
    const tile = TILES[tileOf(url)];
    return tile ? new Response(tile) : new Response("?", { status: 404 });
  };
  return s;
}
// A clock the test moves on.
function clock() {
  const c = { t: Date.parse("2026-11-16T09:44:00Z") };
  c.now = () => c.t;
  c.pass = (min) => { c.t += min * 60_000; };
  return c;
}
const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "kepler-earth-"));
const pixel = (png, x, y) => [...png.data.subarray((y * png.width + x) * 4, (y * png.width + x) * 4 + 3)];
const MIN = 60_000;

test("the newest image's zoom 01 tiles are fetched and made into the whole disk, kept on disk", async () => {
  const dir = tempDir(), s = slider({ list: [20261116071500, 20261116073000, 20261116070000] });
  const earth = createEarth({ dir, fetchImpl: s.fetch });
  assert.equal(earth.latest(), null, "none yet");
  assert.deepEqual(await earth.tick(), { changed: true, ts: 20261116073000 });
  assert.equal(s.asked[0], LATEST_URL);
  assert.deepEqual(s.asked.slice(1).sort(), ["000_000", "000_001", "001_000", "001_001"].map((t) => `https://slider.cira.colostate.edu/data/imagery/2026/11/16/meteosat-0deg---full_disk/geocolor/20261116073000/01/${t}.png`));
  assert.equal(tileUrl(20261116073000, 1, 0), s.asked.slice(1).sort()[2]);

  // The disk alone (902 px of the 928, 13 of space around it), 512 px across; 5 bits a channel, rounded.
  const png = PNG.sync.read(fs.readFileSync(path.join(dir, "earth.png")));
  assert.deepEqual([png.width, png.height], [512, 512]);
  assert.deepEqual(pixel(png, 100, 100), [8, 24, 32], "top left");
  assert.deepEqual(pixel(png, 400, 100), [200, 80, 16], "top right");
  assert.deepEqual(pixel(png, 100, 400), [88, 160, 248], "bottom left");
  assert.deepEqual(pixel(png, 400, 400), [0, 0, 0], "bottom right");
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "earth.json"), "utf8")), { ts: 20261116073000, at: "2026-11-16T07:30:00Z", disk: 512 });
  const kept = earth.latest();
  assert.equal(kept.at, "2026-11-16T07:30:00Z");
  assert.deepEqual(Buffer.from(kept.image.replace(/^data:image\/png;base64,/, ""), "base64"), fs.readFileSync(path.join(dir, "earth.png")));
});

test("the tiles are fetched only when the newest image is not the one kept — over a restart too", async () => {
  const dir = tempDir(), s = slider({ list: [20261116073000] }), c = clock();
  await createEarth({ dir, fetchImpl: s.fetch, now: c.now }).tick();
  s.asked.length = 0;
  // Kepler started again: the image kept is there before any check, and the same newest one fetches no tile.
  const earth = createEarth({ dir, fetchImpl: s.fetch, now: c.now });
  assert.equal(earth.latest().ts, 20261116073000);
  assert.deepEqual(await earth.tick(), { changed: false });
  assert.deepEqual(s.asked, [LATEST_URL]);
  s.list = [20261116074500, 20261116073000];
  c.pass(15);
  assert.deepEqual(await earth.tick(), { changed: true, ts: 20261116074500 });
  assert.equal(s.asked.filter((u) => u !== LATEST_URL).length, 4);
  assert.ok(s.asked.every((u) => u === LATEST_URL || u.includes("/20261116074500/01/")));
  assert.equal(earth.latest().at, "2026-11-16T07:45:00Z");
});

test("no image yet or the last check failed: the next tick (a minute on) checks; after one that worked, 15 minutes on", async (t) => {
  t.mock.method(console, "warn", () => {});
  const s = slider({ list: [20261116073000] }), c = clock();
  const earth = createEarth({ dir: tempDir(), fetchImpl: s.fetch, now: c.now });
  // Kepler's start: the first check runs into the storm of everything else starting.
  s.down = true;
  assert.deepEqual(await earth.tick(), { error: "fetch failed" });
  c.pass(1);
  s.down = false;
  assert.deepEqual(await earth.tick(), { changed: true, ts: 20261116073000 }, "a minute later, not 15");
  // Worked: the next 14 ticks ask nothing, the 15th checks.
  s.asked.length = 0;
  for (let i = 1; i < 15; i++) { c.pass(1); assert.deepEqual(await earth.tick(), { due: false }, `minute ${i}`); }
  assert.deepEqual(s.asked, []);
  c.pass(1);
  assert.deepEqual(await earth.tick(), { changed: false });
  assert.deepEqual(s.asked, [LATEST_URL]);
  // A failure after it: checked again every minute until one works.
  c.pass(15);
  s.down = true;
  assert.deepEqual(await earth.tick(), { error: "fetch failed" });
  c.pass(1);
  assert.deepEqual(await earth.tick(), { error: "fetch failed" });
  s.down = false;
  c.pass(1);
  assert.deepEqual(await earth.tick(), { changed: false });
  c.pass(1);
  assert.deepEqual(await earth.tick(), { due: false });
});

test("a check that fails keeps the last image and says so once, as long as the reason stays the same", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const dir = tempDir(), s = slider({ list: [20261116073000] }), c = clock();
  const earth = createEarth({ dir, fetchImpl: s.fetch, now: c.now });
  await earth.tick();
  const before = earth.latest();

  c.pass(15);
  s.down = true; // offline
  assert.deepEqual(await earth.tick(), { error: "fetch failed" });
  c.pass(1);
  assert.deepEqual(await earth.tick(), { error: "fetch failed" });
  assert.equal(earth.latest(), before);
  assert.equal(warn.mock.callCount(), 1);
  assert.match(warn.mock.calls[0].arguments[0], /^\[earth\] .*fetch failed$/);

  // Back, but a newer image's tile is not there yet: that is said, and the image before it stays — on disk too.
  c.pass(1);
  s.down = false;
  s.list = [20261116074500];
  s.missing = tileUrl(20261116074500, 1, 1);
  assert.match((await earth.tick()).error, /001_001\.png: HTTP 404$/);
  assert.equal(warn.mock.callCount(), 2);
  assert.equal(earth.latest(), before);
  assert.equal(createEarth({ dir, fetchImpl: s.fetch }).latest().ts, 20261116073000);

  // A list that names no image is a failure like the others.
  c.pass(1);
  s.list = [];
  assert.match((await earth.tick()).error, /names no image/);
  assert.equal(earth.latest(), before);
});

test("an image kept in another shape (the horizon strip before the disk) counts as none: the disk is fetched for it", async () => {
  const dir = tempDir(), s = slider({ list: [20261116091500] });
  // As the horizon of 2026-11-16 left it: a wide strip of the disk's top, its meta without the disk's size.
  const strip = new PNG({ width: 1280, height: 320 });
  fs.writeFileSync(path.join(dir, "earth.png"), PNG.sync.write(strip));
  fs.writeFileSync(path.join(dir, "earth.json"), JSON.stringify({ ts: 20261116091500, at: "2026-11-16T09:15:00Z" }));
  const earth = createEarth({ dir, fetchImpl: s.fetch });
  assert.equal(earth.latest(), null, "the strip is never sent as the disk");
  assert.deepEqual(await earth.tick(), { changed: true, ts: 20261116091500 }, "the same image, fetched again as the disk");
  const png = PNG.sync.read(Buffer.from(earth.latest().image.split(",")[1], "base64"));
  assert.deepEqual([png.width, png.height], [512, 512]);
  assert.equal(createEarth({ dir, fetchImpl: s.fetch }).latest().ts, 20261116091500, "kept as the disk now");
});
