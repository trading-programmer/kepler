// media/screensaver.js — the screensaver's main screen (assistant/screensaver.js, plugins/screensaver/window/main.js):
// the turning Earth (media/globe.js) large on black, from the whole Earth's map the Live Earth plugin keeps (GET
// /api/orbit/earth-map, asked again every 30 min), lit as the Sun stands now and seen from a satellite on a 12-hour
// orbit — its night side from the Earth at night (GET /api/orbit/night-map, once), the Sun where the satellite sees it
// (#sun). Drawn every 30 s: the satellite moves a quarter of a degree in that. A click ends it (a key: the window's app
// itself); the mouse moving does not. Under a plugin's theme with a screensaver of its own, that instead.
(() => {
  const canvas = document.getElementById("globe"), sun = document.getElementById("sun");
  let map = null, at = null, night = null;

  async function fetchMap() {
    const { map: m } = await (await fetch(`/api/orbit/earth-map${at ? `?have=${encodeURIComponent(at)}` : ""}`)).json();
    if (!m) return; // none yet, or the one drawn
    const img = new Image();
    img.onload = () => { map = window.KeplerGlobe.readMap(img); at = m.at; draw(); };
    img.src = m.image;
  }
  async function fetchNight() {
    const { image } = await (await fetch("/api/orbit/night-map")).json();
    const img = new Image();
    img.onload = () => { night = window.KeplerGlobe.readMap(img); draw(); };
    img.src = image;
  }
  function draw() {
    if (!map) return;
    const css = Math.round(Math.min(innerWidth, innerHeight) * 0.8);
    canvas.style.width = canvas.style.height = `${css}px`;
    const t = Date.now(), R = css / 2;
    window.KeplerGlobe.draw(canvas, map, Math.round(css * (window.devicePixelRatio || 1)), t, night);
    canvas.hidden = false;
    // The Sun where the satellite sees it (media/globe.js sunScreen): not behind the satellite; seen sideways, at the
    // screen's edge in its direction (a third of the globe's radius inside it); under the globe when the Earth hides it,
    // its glow wider near the limb.
    const raw = window.KeplerGlobe.sunScreen(t, Infinity);
    sun.hidden = raw.state === "behind-you";
    if (sun.hidden) return;
    const ux = raw.x / raw.r, uy = raw.y / raw.r;
    const room = Math.min(Math.abs(ux) > 1e-6 ? (innerWidth / 2 - R / 3) / Math.abs(ux) : Infinity, Math.abs(uy) > 1e-6 ? (innerHeight / 2 - R / 3) / Math.abs(uy) : Infinity);
    const at = window.KeplerGlobe.sunScreen(t, room / R);
    const x = innerWidth / 2 + at.x * R, y = innerHeight / 2 + at.y * R;
    sun.style.width = sun.style.height = `${Math.round(R * (at.r < 1.4 ? 1.3 : 0.8))}px`;
    sun.style.left = `${Math.round(x)}px`;
    sun.style.top = `${Math.round(y)}px`;
  }

  // The warm light filter at night (screensaver.html #warm; the plugin's night hours, GET /api/orbit/screensaver), looked
  // at every minute: one that runs across the night's start or end turns it on or off on its own.
  let nightHours = null;
  const warm = () => {
    if (!nightHours) return;
    const h = new Date().getHours(), { from, until } = nightHours;
    document.getElementById("warm").hidden = !(from <= until ? h >= from && h < until : h >= from || h < until);
  };
  fetch("/api/orbit/screensaver").then((r) => r.json()).then((s) => { nightHours = s.night; warm(); });
  setInterval(warm, 60_000);
  // The orbit's theme (GET /api/orbit/theme): a plugin's that gives the screensaver a script of its own loads it — the
  // page is that script's then (what it draws goes before #warm, which stays on top); else the turning Earth.
  fetch("/api/orbit/theme").then((r) => r.json()).then(({ screensaver }) => {
    if (screensaver) return document.body.append(Object.assign(document.createElement("script"), { src: screensaver }));
    fetchMap();
    fetchNight();
    setInterval(fetchMap, 30 * 60_000);
    setInterval(draw, 30_000);
    addEventListener("resize", draw);
  });
  addEventListener("mousedown", () => window.close());
})();
