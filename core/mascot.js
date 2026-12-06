// The mascot's sprite and the look a plugin may give it. The sprite is the source picture (1024 px, on its own dark navy
// background) with its eyes painted out — media/avatar.js draws them, so they can blink and look — and its edges faded
// into the page. scripts/build-icons.mjs makes the core sprite (media/mascot.webp) in a headless browser with the same
// pixel functions (their source is put into its page); a plugin's looks are made here with pngjs. Pure: no side effects.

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

// The background faded out towards the edges: opaque inside an ellipse about the figure, transparent beyond it.
export function fadeEdges(p, w, M) {
  const k = w / M.size;
  for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) {
    const n = Math.hypot((x / k - M.figure.x) / 470, (y / k - M.figure.y) / 400);
    const t = Math.max(0, Math.min(1, (n - 0.78) / 0.22));
    p[(y * w + x) * 4 + 3] = Math.round(255 * (1 - t * t * (3 - 2 * t)));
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

// A full look (PNG, 1024 px) → its sprite (PNG): the eyes painted out, the edges faded, as the core sprite is made.
export function spriteOf(png) {
  const img = decode(png);
  paintOutEyes(img.data, img.width, MASCOT);
  fadeEdges(img.data, img.width, MASCOT);
  return PNG.sync.write(img);
}

// The core look's full picture, the start of every evolution.
export const coreSource = () => fs.readFileSync(CORE_SOURCE);
