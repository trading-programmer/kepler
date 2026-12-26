// media/globe.js — the Earth as a globe from the whole Earth's map (assistant/earthMap.js: the five geostationary
// satellites' newest pictures on one equirectangular map), lit as the Sun stands now ("a real Sun
// that stands to the Earth as the season has it"): the day side from the map, the night side from NASA's Earth at night
// (Black Marble 2016, assets/earth — city lights and moonlit land), a band of twilight between them.
//   Seen from a satellite ("like a satellite circling the Earth, a full turn in 12 h — then the Sun
// moves in the background too"): a circular orbit of 12 h, so at 4.17 Earth radii (26,560 km — where a 12-hour orbit
// is; the Earth 13.9° across from there), inclined 30°, fixed against the Sun while the Earth turns under it. Over a turn:
// above the day side the Earth is nearly full and the Sun is behind the satellite (not drawn); towards the night side
// the terminator comes in and the Sun appears far out, nears the Earth, goes behind it (its glow at the limb) and comes
// out on the other side. The season stays: the Arctic lit in June, dark in December. Drawn in perspective from there
// (each pixel a ray to the sphere), the Sun projected the same way. Shared by the orbit's centre (orbit.js drawGlobe)
// and the screensaver (screensaver.js): window.KeplerGlobe.
(() => {
  const DEG = 180 / Math.PI, RAD = Math.PI / 180, DAY_MS = 86_400_000;
  const ORBIT_MS = 12 * 3_600_000, ORBIT_RADII = 4.17, INCLINATION = 30;
  const TAN_EARTH = Math.tan(Math.asin(1 / ORBIT_RADII)); // the Earth's angular radius from the orbit: the disk's edge

  // The longitude where the Sun stands highest at t: noon there, by the equation of time (NOAA's short form, within a
  // minute).
  function noonLon(t) {
    const year = Date.UTC(new Date(t).getUTCFullYear(), 0, 0), b = (2 * Math.PI * ((t - year) / DAY_MS - 81)) / 365;
    const eot = 9.87 * Math.sin(2 * b) - 7.53 * Math.cos(b) - 1.5 * Math.sin(b); // minutes the sundial is ahead
    const min = (t % DAY_MS) / 60_000;
    return ((((720 - min - eot) / 4) % 360) + 540) % 360 - 180;
  }
  // The latitude where the Sun stands overhead at t — the season: +23.4° about June 21, −23.4° about December 21
  // (NOAA's series in the fractional year, within ~0.2°).
  function declination(t) {
    const g = ((2 * Math.PI) / 365) * ((t - Date.UTC(new Date(t).getUTCFullYear(), 0, 1)) / DAY_MS - 0.5);
    return (0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g)
      - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g)) * DEG;
  }

  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const unit = (a) => { const l = Math.hypot(a[0], a[1], a[2]); return [a[0] / l, a[1] / l, a[2] / l]; };

  // The view at t, in Earth-fixed coordinates (x to 0°/0°, y to 90° E, z to the north pole): the satellite's direction
  // F from the Earth's centre, its screen's east E and north N (north up as far as the view allows), and the Sun's
  // direction in the view's own (e right, n up, f towards the satellite). The orbit is laid against the Sun: A its
  // direction in the equator's plane, B 90° east of it; phase 0 above the day side (00:00 and 12:00 UTC), the night
  // side at 06:00 and 18:00 UTC.
  function view(t) {
    const lonS = noonLon(t) * RAD, latS = declination(t) * RAD;
    const S = [Math.cos(latS) * Math.cos(lonS), Math.cos(latS) * Math.sin(lonS), Math.sin(latS)];
    const A = [Math.cos(lonS), Math.sin(lonS), 0], B = [-Math.sin(lonS), Math.cos(lonS), 0], i = INCLINATION * RAD;
    const phase = (2 * Math.PI * (((t % ORBIT_MS) + ORBIT_MS) % ORBIT_MS)) / ORBIT_MS;
    const F = unit([0, 1, 2].map((k) => Math.cos(phase) * A[k] + Math.sin(phase) * (Math.cos(i) * B[k] + (k === 2 ? Math.sin(i) : 0))));
    const N = unit([-F[2] * F[0], -F[2] * F[1], 1 - F[2] * F[2]]); // the pole's direction, less its part along F
    const E = cross(N, F);
    return { E, N, F, S, sun: { e: dot(S, E), n: dot(S, N), f: dot(S, F) } };
  }
  // Where the Sun is on screen at t, in the globe's radii from its centre (x right, y down): { x, y, r, state, edge } —
  // "behind-you" (behind the satellite: not drawn), "occulted" (behind the Earth: r < 1, its glow at the limb), or
  // "visible" (beside it). Seen nearly sideways it is tens of radii out, far past any screen (:
  // "shouldn't the Sun be somewhere to the left?" with the terminator across the middle): past `edge` radii it is set at
  // `edge` in its true direction (edge: true) — where the light comes from; r stays the true distance.
  const SUN_EDGE = 3.5;
  function sunScreen(t = Date.now(), edge = SUN_EDGE) {
    const { sun } = view(t);
    if (sun.f >= 0) return { x: 0, y: 0, r: Infinity, state: "behind-you", edge: false };
    const x = sun.e / -sun.f / TAN_EARTH, y = -sun.n / -sun.f / TAN_EARTH, r = Math.hypot(x, y), k = r > edge ? edge / r : 1;
    return { x: x * k, y: y * k, r, state: r < 1 ? "occulted" : "visible", edge: k < 1 };
  }

  // A decoded map image's pixels, read once: { px, w, h }.
  function readMap(img) {
    const c = document.createElement("canvas");
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const g = c.getContext("2d", { willReadFrequently: true });
    g.drawImage(img, 0, 0);
    return { px: g.getImageData(0, 0, c.width, c.height).data, w: c.width, h: c.height };
  }
  // A map's colour at a longitude and latitude (degrees), from its four nearest pixels (bilinear), into out[0..2].
  function sample(map, lon, lat, out) {
    const { px, w, h } = map;
    let mx = ((lon + 180) / 360) * w - 0.5;
    mx = ((mx % w) + w) % w;
    const my = Math.min(h - 1, Math.max(0, ((90 - lat) / 180) * h - 0.5));
    const x0 = Math.floor(mx), fx = mx - x0, x1 = (x0 + 1) % w, y0 = Math.min(h - 2, Math.floor(my)), fy = my - y0;
    const r0 = y0 * w, r1 = r0 + w;
    for (let ch = 0; ch < 3; ch++) {
      const a = px[(r0 + x0) * 4 + ch] * (1 - fx) + px[(r0 + x1) * 4 + ch] * fx;
      const b = px[(r1 + x0) * 4 + ch] * (1 - fx) + px[(r1 + x1) * 4 + ch] * fx;
      out[ch] = a * (1 - fy) + b * fy;
    }
  }
  const smooth = (a, b, x) => { const k = Math.max(0, Math.min(1, (x - a) / (b - a))); return k * k * (3 - 2 * k); };

  // The globe into canvas at n × n device pixels, as at t: each pixel a ray from the satellite to the sphere (the disk's
  // edge the limb), its light from the Sun's height there (cosZ: the cosine of its zenith angle) — the day map where the
  // Sun is up, dimmed only near the horizon; the night map (when there is one yet; else the day map darkened) where it
  // is down; twilight between, warmed a little; the rim antialiased. Only the map that shows is sampled. 25–40 ms at
  // the orbit's size. Returns where the Sun is on screen (sunScreen), for its glow.
  function draw(canvas, map, n, t = Date.now(), night = null) {
    // both sides: a new canvas is 300 × 150, and at a 395 px core the orbit's globe is 300 wide — its height never set,
    // half the globe was drawn and stretched to the whole
    if (canvas.width !== n || canvas.height !== n) { canvas.width = n; canvas.height = n; }
    const g = canvas.getContext("2d"), out = g.createImageData(n, n), o = out.data;
    const { E, N, F, S } = view(t);
    const C = F.map((c) => c * ORBIT_RADII), cc = ORBIT_RADII * ORBIT_RADII - 1;
    const d = [0, 0, 0], nt = [0, 0, 0];
    for (let j = 0; j < n; j++) {
      const v = 1 - ((j + 0.5) / n) * 2;
      for (let i = 0; i < n; i++) {
        const u = ((i + 0.5) / n) * 2 - 1, r2 = u * u + v * v;
        if (r2 > 1) continue; // transparent
        // The ray: towards the centre, turned by the pixel's place on the disk; where it first meets the sphere.
        const rx = -F[0] + TAN_EARTH * (u * E[0] + v * N[0]), ry = -F[1] + TAN_EARTH * (u * E[1] + v * N[1]), rz = -F[2] + TAN_EARTH * (u * E[2] + v * N[2]);
        const rl = Math.hypot(rx, ry, rz), dx = rx / rl, dy = ry / rl, dz = rz / rl;
        const b = C[0] * dx + C[1] * dy + C[2] * dz, s = -b - Math.sqrt(Math.max(0, b * b - cc));
        const px = C[0] + s * dx, py = C[1] + s * dy, pz = C[2] + s * dz;
        const lat = Math.asin(Math.max(-1, Math.min(1, pz))) * DEG, lon = Math.atan2(py, px) * DEG;
        const cosZ = px * S[0] + py * S[1] + pz * S[2];
        const day = smooth(-0.1, 0.08, cosZ); // the Sun 6° below the horizon to 5° above it: twilight
        const lit = 0.35 + 0.65 * smooth(0, 0.3, cosZ);
        const warm = Math.exp(-((cosZ / 0.045) ** 2)) * 0.1;
        const k = (j * n + i) * 4;
        if (day > 0 || !night) sample(map, lon, lat, d);
        if (day < 1) {
          if (night) sample(night, lon, lat, nt); else { nt[0] = d[0] * 0.12; nt[1] = d[1] * 0.12; nt[2] = d[2] * 0.16; }
        }
        o[k] = Math.min(255, d[0] * lit * day + nt[0] * (1 - day) + 255 * warm);
        o[k + 1] = Math.min(255, d[1] * lit * day + nt[1] * (1 - day) + 120 * warm);
        o[k + 2] = d[2] * lit * day + nt[2] * (1 - day) + 40 * warm;
        o[k + 3] = Math.max(0, Math.min(1, (1 - Math.sqrt(r2)) * (n / 2) + 0.5)) * 255;
      }
    }
    g.putImageData(out, 0, 0);
    return sunScreen(t);
  }

  window.KeplerGlobe = { noonLon, declination, view, sunScreen, readMap, draw };
})();
