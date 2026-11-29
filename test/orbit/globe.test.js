// The globe (media/globe.js; a page script, loaded here with a window of its own): the Sun's place by the season and
// the hour, the satellite's 12-hour orbit that sees the day side, the night side and the Sun between, and the light —
// the day map where the Sun is up, the night map where it is down.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const window = {};
vm.runInNewContext(fs.readFileSync(new URL("../../vscode-extension/media/globe.js", import.meta.url), "utf8"), { window, Math, Date });
const { declination, noonLon, sunScreen, draw } = window.KeplerGlobe;
const H = 3_600_000;

test("the Sun stands overhead at +23.4° in June, −23.4° in December and on the equator at the equinoxes", () => {
  const near = (a, b, tol = 0.6) => assert.ok(Math.abs(a - b) <= tol, `${a.toFixed(2)} ≉ ${b}`);
  near(declination(Date.UTC(2026, 5, 21, 12)), 23.44);
  near(declination(Date.UTC(2026, 11, 21, 12)), -23.44);
  near(declination(Date.UTC(2026, 2, 20, 12)), 0, 1);
  near(declination(Date.UTC(2026, 8, 23, 12)), 0, 1);
  near(noonLon(Date.UTC(2026, 5, 21, 12)), 0, 1); // UTC noon: the Sun over Greenwich, give or take the equation of time
});

test("the satellite: above the day side the Sun is behind it, towards the night side it comes into view, then the Earth hides it", () => {
  const equinox = Date.UTC(2026, 2, 20, 0);
  assert.equal(sunScreen(equinox).state, "behind-you", "00:00 UTC: above the day side");
  assert.equal(sunScreen(equinox + 12 * H).state, "behind-you", "a turn later, the same");
  const beside = sunScreen(equinox + 5 * H);
  assert.equal(beside.state, "visible");
  assert.ok(beside.r > 1 && beside.r < 3, `beside the Earth: ${beside.r}`);
  const behind = sunScreen(equinox + 6 * H);
  assert.equal(behind.state, "occulted", "06:00 UTC at the equinox: right behind the Earth");
  assert.ok(behind.r < 0.2);
  // Seen nearly sideways (the terminator across the middle) it is tens of radii out: set at the edge, 3.5 radii, in its
  // direction; nearer, where it is.
  const side = sunScreen(Date.UTC(2026, 10, 25, 3));
  assert.equal(side.state, "visible");
  assert.ok(side.r > 10 && side.edge, `sideways: ${side.r}`);
  assert.ok(Math.abs(Math.hypot(side.x, side.y) - 3.5) < 1e-9);
  assert.ok(side.x < 0, "to the west, where the light comes from");
  assert.equal(sunScreen(Date.UTC(2026, 10, 25, 3), Infinity).edge, false, "no edge: where it is");
  assert.equal(beside.edge, false);
  // Late November the Sun stands 21° south: on the night pass it goes by below the Earth, not behind it.
  const november = sunScreen(Date.UTC(2026, 10, 25, 6));
  assert.equal(november.state, "visible");
  assert.ok(november.y > 1 && Math.abs(november.x) < 0.1, `below: ${november.x}, ${november.y}`);
});

// A canvas that keeps what is drawn into it.
function canvas() {
  const c = { width: 0, height: 0, image: null };
  c.getContext = () => ({ createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }), putImageData: (img) => { c.image = img; } });
  return c;
}
const plain = (r, g, b, w = 64, h = 32) => {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) px.set([r, g, b, 255], i * 4);
  return { px, w, h };
};

test("the day map where the Sun is up, the night map where it is down; the Sun's place comes back for its glow", () => {
  const n = 101, centre = (c) => { const k = (Math.floor(n / 2) * n + Math.floor(n / 2)) * 4; return [...c.image.data.slice(k, k + 4)]; };
  const equinox = Date.UTC(2026, 2, 20, 0);
  const day = canvas();
  assert.equal(draw(day, plain(255, 255, 255), n, equinox, plain(0, 0, 200)).state, "behind-you");
  assert.ok(centre(day)[0] > 200, `above the day side: day — ${centre(day)}`);
  const night = canvas();
  assert.deepEqual(draw(night, plain(255, 255, 255), n, equinox + 6 * H, plain(0, 0, 200)), sunScreen(equinox + 6 * H));
  const c = centre(night);
  assert.ok(c[0] < 30 && c[2] > 150, `above the night side: the night map — ${c}`);
  const corner = [...night.image.data.slice(0, 4)];
  assert.equal(corner[3], 0, "outside the disk: transparent");
  // Without a night map yet, the night side is the day map darkened.
  const dark = canvas();
  draw(dark, plain(255, 255, 255), n, equinox + 6 * H);
  assert.ok(centre(dark)[0] < 60, `darkened: ${centre(dark)}`);
});
