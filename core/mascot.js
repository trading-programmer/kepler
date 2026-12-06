// The mascot's sprite and the look a plugin may give it. The sprite is the source picture (1024 px, on its own dark navy
// background) with its eyes painted out — media/avatar.js draws them, so they can blink and look — and that background
// cut out, so the figure sits on any page. scripts/build-icons.mjs makes the core sprite (media/mascot.webp) in a
// headless browser with the same pixel functions (their source is put into its page); a plugin's looks are made here
// with pngjs. Pure: no side effects.

import fs from "node:fs";
import path from "node:path";
import { PNG } from "pngjs";

// Places in the 1024 px picture. The eyes are where media/avatar.js draws them (its EYES, EYE_RX, EYE_RY).
export const MASCOT = {
  size: 1024,
  eyes: [{ x: 410, y: 488 }, { x: 592, y: 488 }],
  eyeRx: 30,
  eyeRy: 46,
  figure: { x: 522, y: 520 },   // the middle of the figure with its ring
  body: { x: 509, y: 506, rx: 224, ry: 237 },   // the planet's outline: a dark part enclosed inside it is the figure's
  visor: [4, 20, 62],           // the visor's dark blue the eyes are painted over with
};

export const CORE_SOURCE = path.resolve("assets", "icon", "kepler-mascot.png");
export const CORE_SPRITE = path.resolve("vscode-extension", "media", "mascot.webp");

// The eyes painted over with the visor's colour: an ellipse 64 × 83 px about each, solid to 72 % of its radius, then
// fading out (a radial gradient's falloff). p: RGBA bytes of a w × w picture.
export function paintOutEyes(p, w, M) {
  for (const e of M.eyes) {
    for (let y = Math.max(0, Math.floor(e.y - 84)); y <= Math.min(w - 1, Math.ceil(e.y + 84)); y++) {
      for (let x = Math.max(0, Math.floor(e.x - 64)); x <= Math.min(w - 1, Math.ceil(e.x + 64)); x++) {
        const r = Math.hypot(x - e.x, (y - e.y) / 1.3) / 64;
        if (r >= 1) continue;
        const a = r <= 0.72 ? 1 : 1 - (r - 0.72) / 0.28, i = (y * w + x) * 4;
        for (let c = 0; c < 3; c++) p[i + c] = Math.round(p[i + c] * (1 - a) + M.visor[c] * a);
      }
    }
  }
}

// The background faded out towards the edges: opaque inside an ellipse about the figure, transparent beyond it. For the
// Android launcher's layers, which lie on a navy of their own.
export function fadeEdges(p, w, M) {
  const k = w / M.size;
  for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) {
    const n = Math.hypot((x / k - M.figure.x) / 470, (y / k - M.figure.y) / 400);
    const t = Math.max(0, Math.min(1, (n - 0.78) / 0.22));
    p[(y * w + x) * 4 + 3] = Math.round(255 * (1 - t * t * (3 - 2 * t)));
  }
}

// The render's background cut out (the image model cannot draw transparency), so the figure sits on any page. Self-
// contained: scripts/build-icons.mjs puts its source into a browser page. p: RGBA bytes of a w × w picture.
//  1. Dark pixels in components. One touching the border is background; an enclosed one is the figure's own (the visor,
//     the body's shaded underside, a speck of shade) when it lies inside the body or is small, else a pocket of
//     background framed by ring and body.
//  2. The background grows from those into the glow's rise towards the figure; the rest, if anything in it is bright,
//     is the figure (opaque).
//  3. The background's colour where the figure's glow lies: the pixels well away from the figure, blurred into it.
//  4. Beside the figure the alpha is the least that, over that colour, gives the pixel back, and the colour is
//     un-premultiplied against it: the glow keeps its hue on any backdrop. It fades out within some 40 px of the figure,
//     so the soft floor glow and the brighter background about the figure are dropped.
export function cutOut(p, w, M) {
  const k = w / M.size, n = w * w, DARK = 50, BRIGHT = 90;
  const luma = new Float32Array(n);
  for (let i = 0; i < n; i++) luma[i] = 0.2126 * p[i * 4] + 0.7152 * p[i * 4 + 1] + 0.0722 * p[i * 4 + 2];

  // 1. Dark components (4-connected), each marked background (1) or the figure's (2).
  const dark = new Uint8Array(n), stack = new Int32Array(n);
  const inBody = (x, y) => ((x / k - M.body.x) / M.body.rx) ** 2 + ((y / k - M.body.y) / M.body.ry) ** 2 < 1;
  for (let s = 0; s < n; s++) {
    if (dark[s] || luma[s] >= DARK) continue;
    const members = [];
    let top = 0, border = false, sx = 0, sy = 0;
    stack[top++] = s; dark[s] = 3;
    while (top) {
      const i = stack[--top], x = i % w, y = (i - x) / w;
      members.push(i); sx += x; sy += y;
      if (x === 0 || y === 0 || x === w - 1 || y === w - 1) border = true;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < w - 1 ? i + w : -1]) {
        if (j >= 0 && !dark[j] && luma[j] < DARK) { dark[j] = 3; stack[top++] = j; }
      }
    }
    const mark = !border && (inBody(sx / members.length, sy / members.length) || members.length < 1500 * k * k) ? 2 : 1;
    for (const i of members) dark[i] = mark;
  }
  const visor = Math.round(M.eyes[0].y * k) * w + Math.round((M.eyes[0].x + M.eyes[1].x) / 2 * k);
  if (dark[visor] !== 2) throw new Error("the mascot's visor between the eyes is not dark and enclosed by its body: its background cannot be told from it");

  // 2. The background: its dark components, grown by up to 16 px through pixels neither bright nor the figure's dark, and
  //    never more than a little below the brightest pixel on the way — the glow's rise from the background to the
  //    figure's edge. Past a rim (downhill), or further in, a shaded part of the figure begins.
  const outside = new Uint8Array(n), depth = new Uint16Array(n), peak = new Float32Array(n), reach = Math.round(16 * k);
  let head = 0, tail = 0;
  for (let i = 0; i < n; i++) if (dark[i] === 1) { outside[i] = 1; peak[i] = luma[i]; stack[tail++] = i; }
  while (head < tail) {
    const i = stack[head++], x = i % w;
    if (depth[i] >= reach) continue;
    for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
      if (j >= 0 && j < n && !outside[j] && dark[j] !== 2 && luma[j] < BRIGHT && luma[j] > peak[i] - 12) {
        outside[j] = 1; depth[j] = depth[i] + 1; peak[j] = Math.max(peak[i], luma[j]); stack[tail++] = j;
      }
    }
  }

  // What is left besides the background but holds nothing bright (the floor glow's middle) is background too.
  const seen = new Uint8Array(n);
  for (let s = 0; s < n; s++) {
    if (outside[s] || seen[s]) continue;
    const members = [];
    let top = 0, lit = false;
    stack[top++] = s; seen[s] = 1;
    while (top) {
      const i = stack[--top], x = i % w;
      members.push(i);
      if (luma[i] >= BRIGHT) lit = true;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
        if (j >= 0 && j < n && !outside[j] && !seen[j]) { seen[j] = 1; stack[top++] = j; }
      }
    }
    if (!lit) for (const i of members) outside[i] = 1;
  }

  // Distance (px, chamfer 3-4) of each pixel to the nearest one where `to` is set.
  function distanceTo(to) {
    const d = new Float32Array(n);
    for (let i = 0; i < n; i++) d[i] = to[i] ? 0 : 1e9;
    for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (x > 0) d[i] = Math.min(d[i], d[i - 1] + 3);
      if (y > 0) {
        d[i] = Math.min(d[i], d[i - w] + 3);
        if (x > 0) d[i] = Math.min(d[i], d[i - w - 1] + 4);
        if (x < w - 1) d[i] = Math.min(d[i], d[i - w + 1] + 4);
      }
    }
    for (let y = w - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x;
      if (x < w - 1) d[i] = Math.min(d[i], d[i + 1] + 3);
      if (y < w - 1) {
        d[i] = Math.min(d[i], d[i + w] + 3);
        if (x < w - 1) d[i] = Math.min(d[i], d[i + w + 1] + 4);
        if (x > 0) d[i] = Math.min(d[i], d[i + w - 1] + 4);
      }
    }
    for (let i = 0; i < n; i++) d[i] /= 3 * k;
    return d;
  }
  const figure = outside.map((o) => 1 - o), fromFigure = distanceTo(figure), fromOutside = distanceTo(outside);

  // 3. The background's colour: the pixels at least 12 px from the figure, blurred (normalised, three box passes) over it.
  const planes = [0, 1, 2, 3].map(() => new Float32Array(n));
  for (let i = 0; i < n; i++) if (outside[i] && fromFigure[i] >= 12) {
    planes[0][i] = p[i * 4]; planes[1][i] = p[i * 4 + 1]; planes[2][i] = p[i * 4 + 2]; planes[3][i] = 1;
  }
  const r = Math.max(1, Math.round(24 * k)), line = new Float32Array(w);
  for (const a of planes) for (let pass = 0; pass < 3; pass++) for (const [step, stride] of [[1, w], [w, 1]]) {
    for (let o = 0; o < w; o++) {
      const base = o * stride;
      let sum = 0;
      for (let t = 0; t <= Math.min(r, w - 1); t++) sum += a[base + t * step];
      for (let t = 0; t < w; t++) {
        line[t] = sum / (2 * r + 1);
        if (t + r + 1 < w) sum += a[base + (t + r + 1) * step];
        if (t - r >= 0) sum -= a[base + (t - r) * step];
      }
      for (let t = 0; t < w; t++) a[base + t * step] = line[t];
    }
  }

  // 4. Alpha and colour. The figure is opaque but for its outermost 4 px, which blend into its glow: kept opaque, the
  //    ring's edge (mixed with the dark background in the render) would outline it in navy on a light page.
  const smooth = (e0, e1, v) => { const t = Math.max(0, Math.min(1, (v - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
  for (let i = 0; i < n; i++) {
    const solid = outside[i] ? 0 : smooth(0, 4, fromOutside[i]);
    const fade = outside[i] ? 1 - smooth(8, 40, fromFigure[i]) : 1;
    if (solid >= 1) { p[i * 4 + 3] = 255; continue; }
    if (fade <= 0) { p[i * 4 + 3] = 0; continue; }
    if (planes[3][i] < 1e-4) throw new Error(`no background about the mascot's pixel ${i % w}, ${Math.floor(i / w)} to cut it out against`);
    const bg = [0, 1, 2].map((c) => planes[c][i] / planes[3][i]);
    let least = 0;
    for (let c = 0; c < 3; c++) least = Math.max(least, (p[i * 4 + c] - bg[c]) / (255 - bg[c]));
    const alpha = Math.min(1, least + (1 - least) * solid);
    if (alpha <= 0) { p[i * 4 + 3] = 0; continue; }
    for (let c = 0; c < 3; c++) p[i * 4 + c] = Math.round(Math.max(0, Math.min(255, bg[c] + (p[i * 4 + c] - bg[c]) / alpha)));
    p[i * 4 + 3] = Math.round(255 * alpha * fade);
  }
}

function decode(png) {
  const img = PNG.sync.read(png);
  if (img.width !== MASCOT.size || img.height !== MASCOT.size) throw new Error(`the look is ${img.width} × ${img.height} px, not ${MASCOT.size} × ${MASCOT.size}`);
  return img;
}

// Mean luminance (0…255) of the pixels inside an ellipse.
function meanLuma(img, cx, cy, rx, ry) {
  let sum = 0, n = 0;
  for (let y = Math.round(cy - ry); y <= Math.round(cy + ry); y++) for (let x = Math.round(cx - rx); x <= Math.round(cx + rx); x++) {
    if (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 > 1) continue;
    const i = (y * img.width + x) * 4;
    sum += 0.2126 * img.data[i] + 0.7152 * img.data[i + 1] + 0.0722 * img.data[i + 2];
    n++;
  }
  return sum / n;
}

// The eye layer is drawn at fixed places: a look whose eyes moved would show four. Each eye's middle must glow, the
// visor beside it (left and right) and between the two must stay dark. Throws with what it measured otherwise.
export function checkEyes(png) {
  const img = decode(png), { eyes, eyeRx: rx, eyeRy: ry } = MASCOT;
  const between = meanLuma(img, (eyes[0].x + eyes[1].x) / 2, eyes[0].y, 14, ry * 0.6);
  eyes.forEach((e, i) => {
    const inner = meanLuma(img, e.x, e.y, rx * 0.55, ry * 0.55);
    const sides = [-1, 1].map((s) => meanLuma(img, e.x + s * rx * 1.75, e.y, 8, ry * 0.5));
    const side = i === 0 ? "left" : "right";
    if (inner < 120) throw new Error(`the ${side} eye is not where the figure draws it (brightness ${Math.round(inner)} at its middle, at least 120 expected)`);
    if (Math.max(...sides) > inner * 0.5) throw new Error(`the ${side} eye moved or grew: the visor beside it is lit (${sides.map(Math.round).join(", ")} against ${Math.round(inner)} in the eye)`);
  });
  if (between > 80) throw new Error(`the visor between the eyes is lit (brightness ${Math.round(between)}, at most 80 expected)`);
}

// A full look (PNG, 1024 px) → its sprite (PNG): the background cut out, the eyes painted out, as the core sprite is made.
export function spriteOf(png) {
  const img = decode(png);
  cutOut(img.data, img.width, MASCOT);
  paintOutEyes(img.data, img.width, MASCOT);
  return PNG.sync.write(img);
}

// The core look's full picture, the start of every evolution.
export const coreSource = () => fs.readFileSync(CORE_SOURCE);
