/* Kepler HUD — a reactor core that breathes when idle, spins up while
   thinking and speaks in light while the assistant talks. State arrives via
   postMessage from the extension host (GET /api/state, 500 ms), with the
   assistant's name. Speech has no audio here (it plays elsewhere), so the
   "voice" is a smoothed noise envelope over the estimated speaking window. */

const canvas = document.getElementById("c");
const ctx = canvas.getContext("2d");
const modeEl = document.getElementById("mode");
const subEl = document.getElementById("sub");

const ACCENT = [125, 211, 252];   // cyan
const THINK = [251, 191, 36];     // amber
const rgba = (c, a) => "rgba(" + c[0] + "," + c[1] + "," + c[2] + "," + a + ")";

let W = 0, H = 0, dpr = 1;
function resize() {
  // at most 1.5 device pixels per pixel: a full-window canvas at 2 or 3 is up to four times the GPU's fill for a glow
  dpr = Math.min(1.5, window.devicePixelRatio || 1);
  W = window.innerWidth; H = window.innerHeight;
  canvas.width = W * dpr; canvas.height = H * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
window.addEventListener("resize", () => { resize(); wake(); }); // a resize clears the canvas, even at rest
resize();

const S = { mode: "linking", text: "", since: 0, until: 0, amp: 0.15, target: 0.15, spin: 1, hue: ACCENT, lastSpokenText: "" };
const BARS = 64;
const bars = new Array(BARS).fill(0);
const barTargets = new Array(BARS).fill(0);

// Whether the HUD's tab shows, as the extension says it ({ type: "visible" }): document.hidden follows the window, not
// the tab. Hidden, nothing is drawn.
let visible = true, modeHtml = "";
window.addEventListener("message", (ev) => {
  const m = ev.data;
  if (m.type === "visible") { visible = !!m.visible; wake(); return; }
  if (m.type !== "state") return;
  const s = m.state || {}, was = S.mode;
  const name = m.assistant ? String(m.assistant).toUpperCase().replace(/[&<>"]/g, "") + " · " : "";
  S.mode = s.mode || "offline";
  if (S.mode === "speaking") {
    S.text = s.text || "";
    S.since = s.speakingSince || Date.now();
    S.until = s.speakingUntil || Date.now() + 3000;
  } else if (s.lastSpoken && s.lastSpoken.text) {
    S.lastSpokenText = s.lastSpoken.text;
  }
  const html = name + "<b>" + ({
    idle: "ONLINE", thinking: "PROCESSING", speaking: "SPEAKING", offline: "OFFLINE", linking: "LINKING", dnd: "DO NOT DISTURB",
  }[S.mode] || S.mode.toUpperCase()) + "</b>";
  if (html !== modeHtml) modeEl.innerHTML = modeHtml = html; // the state comes every 500 ms
  if (S.mode !== was) wake();
});

// smooth noise: drift each value toward a fresh random target
let lastNoise = 0;
// f: the time since the last frame in 60 fps frames, which the easing steps below were made for
function envelope(now, f) {
  if (S.mode === "speaking") {
    if (now - lastNoise > 70) {
      lastNoise = now;
      S.target = 0.35 + Math.random() * 0.65;
      for (let i = 0; i < BARS; i++) barTargets[i] = Math.random() * S.target;
    }
    S.hue = ACCENT; S.spin = 1.6;
  } else if (S.mode === "thinking") {
    S.target = 0.32 + 0.1 * Math.sin(now / 160);
    for (let i = 0; i < BARS; i++) barTargets[i] = 0.12 + 0.1 * Math.sin(now / 200 + i * 0.4);
    S.hue = THINK; S.spin = 3.2;
  } else if (S.mode === "dnd") {
    // Do-not-disturb: the core dims to an ember, rings nearly stop.
    S.target = 0.07; for (let i = 0; i < BARS; i++) barTargets[i] = 0.015;
    S.hue = [200, 110, 90]; S.spin = 0.15;
  } else if (S.mode === "offline") {
    S.target = 0.04; for (let i = 0; i < BARS; i++) barTargets[i] = 0.02;
    S.hue = [90, 100, 115]; S.spin = 0.25;
  } else {
    S.target = 0.16 + 0.05 * Math.sin(now / 900);
    for (let i = 0; i < BARS; i++) barTargets[i] = 0.05 + 0.03 * Math.sin(now / 700 + i * 0.3);
    S.hue = ACCENT; S.spin = 1;
  }
  const ka = 1 - Math.pow(0.82, f), kb = 1 - Math.pow(0.78, f);
  S.amp += (S.target - S.amp) * ka;
  for (let i = 0; i < BARS; i++) bars[i] += (barTargets[i] - bars[i]) * kb;
}

// Written only when it changed: every frame it was a layout and paint of the line.
function subtitle(now) {
  let text;
  if (S.mode === "speaking" && S.text) {
    const p = Math.min(1, Math.max(0, (now - S.since) / Math.max(1, S.until - S.since)));
    const n = Math.ceil(S.text.length * Math.min(1, p * 1.15));
    text = S.text.slice(0, n);
  } else if (S.mode === "thinking") text = "";
  else if (S.mode === "offline") text = "no link to the Kepler server";
  else if (S.mode === "dnd") text = "Holding back until you call me again.";
  else text = S.lastSpokenText ? "“" + S.lastSpokenText.slice(0, 140) + "”" : "";
  subEl.classList.toggle("live", S.mode === "speaking" && !!S.text);
  if (subEl.textContent !== text) subEl.textContent = text;
}

function ring(cx, cy, r, from, to, width, alpha, hue) {
  ctx.strokeStyle = rgba(hue, alpha);
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.arc(cx, cy, r, from, to);
  ctx.stroke();
}

// The core's glow, drawn once per colour and size into a sprite (in device pixels, as shadowBlur counts them): a
// shadowBlur of 40 to 100 on every frame was a full blur pass on the GPU each time.
let glow = null;
function glowFor(hue, base) {
  const key = hue.join() + "|" + base + "|" + dpr;
  if (glow && glow.key === key) return glow;
  const r = base * 0.555 * dpr, blur = 50, m = Math.ceil(r + blur * 1.6), off = 2 * m + 10; // as at a ≈ 0.16, idle
  const c = document.createElement("canvas");
  c.width = c.height = 2 * m;
  const g = c.getContext("2d");
  // only the shadow: the disc lies off the sprite and throws its shadow onto it
  g.shadowColor = rgba(hue, 0.9);
  g.shadowBlur = blur;
  g.shadowOffsetX = off;
  const cg = g.createRadialGradient(m - off, m, 0, m - off, m, r);
  cg.addColorStop(0, "rgba(255,255,255,0.9)");
  cg.addColorStop(0.35, rgba(hue, 0.85));
  cg.addColorStop(1, rgba(hue, 0.05));
  g.fillStyle = cg;
  g.beginPath();
  g.arc(m - off, m, r, 0, Math.PI * 2);
  g.fill();
  glow = { key, c, reach: r + blur };
  return glow;
}

function draw(now) {
  ctx.clearRect(0, 0, W, H);
  const cx = W / 2, cy = H / 2;
  const base = Math.min(W, H) * 0.19;
  const t = now / 1000;
  const a = S.amp;
  const hue = S.hue;

  // ambient bloom
  const g = ctx.createRadialGradient(cx, cy, base * 0.2, cx, cy, base * 3.2);
  g.addColorStop(0, rgba(hue, 0.10 + a * 0.12));
  g.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);

  // outer gauge ring with ticks
  ring(cx, cy, base * 2.35, 0, Math.PI * 2, 0.6, 0.14, hue);
  for (let i = 0; i < 72; i++) {
    const ang = (i / 72) * Math.PI * 2 + t * 0.05 * S.spin;
    const major = i % 6 === 0;
    const r1 = base * 2.35, r2 = r1 + (major ? 9 : 4);
    ctx.strokeStyle = rgba(hue, major ? 0.55 : 0.22);
    ctx.lineWidth = major ? 1.2 : 0.7;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(ang) * r1, cy + Math.sin(ang) * r1);
    ctx.lineTo(cx + Math.cos(ang) * r2, cy + Math.sin(ang) * r2);
    ctx.stroke();
  }

  // rotating segment rings (different radii, speeds, directions)
  const rings = [
    { r: 1.35, segs: 3, gap: 0.5, speed: 0.35, w: 2.2, al: 0.55 },
    { r: 1.62, segs: 5, gap: 0.35, speed: -0.22, w: 1.1, al: 0.35 },
    { r: 1.95, segs: 2, gap: 1.2, speed: 0.14, w: 4, al: 0.22 },
    { r: 2.12, segs: 8, gap: 0.2, speed: -0.5, w: 0.8, al: 0.3 },
  ];
  for (const rg of rings) {
    const rot = t * rg.speed * S.spin;
    const span = (Math.PI * 2) / rg.segs;
    for (let s = 0; s < rg.segs; s++) {
      const from = rot + s * span, to = from + span - rg.gap;
      ring(cx, cy, base * rg.r, from, to, rg.w, rg.al + a * 0.25, hue);
    }
  }

  // voice bars — radial spectrum between core and first ring
  const inner = base * 1.02, maxLen = base * 0.26;
  for (let i = 0; i < BARS; i++) {
    const ang = (i / BARS) * Math.PI * 2 - Math.PI / 2;
    const len = 2 + bars[i] * maxLen;
    ctx.strokeStyle = rgba(hue, 0.35 + bars[i] * 0.6);
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(ang) * inner, cy + Math.sin(ang) * inner);
    ctx.lineTo(cx + Math.cos(ang) * (inner + len), cy + Math.sin(ang) * (inner + len));
    ctx.stroke();
  }

  // core: its glow the sprite, scaled to reach as far as the shadowBlur of 40 + 60·a it stands for
  const coreR = base * (0.52 + a * 0.22);
  const gl = glowFor(hue, base), gs = (gl.c.width * (coreR * dpr + 40 + a * 60)) / gl.reach / dpr;
  ctx.drawImage(gl.c, cx - gs / 2, cy - gs / 2, gs, gs);
  const cg = ctx.createRadialGradient(cx, cy, 0, cx, cy, coreR);
  cg.addColorStop(0, "rgba(255,255,255," + (0.85 + a * 0.15) + ")");
  cg.addColorStop(0.35, rgba(hue, 0.85));
  cg.addColorStop(1, rgba(hue, 0.05));
  ctx.fillStyle = cg;
  ctx.beginPath();
  ctx.arc(cx, cy, coreR, 0, Math.PI * 2);
  ctx.fill();
  // core iris
  ring(cx, cy, coreR * 0.62, t * 0.9, t * 0.9 + Math.PI * 1.4, 1.2, 0.6, [255, 255, 255]);
  ring(cx, cy, coreR * 0.78, -t * 0.6, -t * 0.6 + Math.PI * 0.9, 0.8, 0.45, [255, 255, 255]);
}

// Some 30 frames a second, on every k-th vsync (the display's 60 to 144 drew a full-window canvas each time). Stopped
// while the tab is hidden, and at rest (offline, do not disturb) once the core has settled; a new state, a resize or
// the tab shown again starts it.
let raf = 0, tick = 0, lastT = 0, drawnT = 0, vsync = 1000 / 60;
const settled = () => (S.mode === "offline" || S.mode === "dnd")
  && Math.abs(S.target - S.amp) < 1e-3 && bars.every((b, i) => Math.abs(barTargets[i] - b) < 1e-3);
function loop(t) {
  raf = 0;
  if (!visible || document.hidden) { lastT = drawnT = 0; return; }
  // the display's refresh, from the frames themselves (a dropped one only lets it creep up)
  if (lastT) vsync = Math.max(4, Math.min(t - lastT, vsync + 0.02));
  lastT = t;
  if (tick++ % Math.max(1, Math.round(1000 / 30 / vsync)) === 0) {
    const now = Date.now();
    envelope(now, drawnT ? Math.min(100, t - drawnT) * 0.06 : 1);
    drawnT = t;
    subtitle(now);
    draw(t);
    if (settled()) { lastT = drawnT = 0; return; }
  }
  raf = requestAnimationFrame(loop);
}
function wake() { if (!raf) { tick = 0; raf = requestAnimationFrame(loop); } }
document.addEventListener("visibilitychange", wake);
wake();
