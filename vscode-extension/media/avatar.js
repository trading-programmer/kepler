/* Kepler avatar — the mascot (a small glowing planet with a visor, two eyes and a ring with one moon), drawn from its
   sprite (media/mascot.webp, made by scripts/build-icons.mjs with the eyes painted out) plus an eye layer, so it can
   blink and look. Calm on purpose — larger motion (swelling or darting eyes, a rocking body) read as creepy:
     • idle / listening: floats ~3% of its height on a 4 s ease, a calm glow, blinks every 2.5–5 s; listening (the
       owner talks, mobile app) lets the glow follow their mic level a little
     • thinking: the eyes at 60% height drift slowly a little to one side, the glow pulses slowly
     • speaking: one short hop as it starts, then the glow pulses with the voice level; the eyes only brighten and
       pulse slightly
     • dnd: dimmed, eyes closed, no glow; offline: dimmed further, eyes dark, no glow
     • linking: as idle, the eyes dimmer
   It looks a little towards what it talks about (state.focus, or a node named in the spoken text) in the knowledge net.
   Exposes window.KeplerAvatar; graph.js, the orbit, the introduction and the mobile app's host page call frame()
   inside their loop. Their opts.lite asks for nothing any more: a frame is one image and a few gradients. */

(function () {
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  // The sprite lies beside this script (the extension's media, the server's /media/, the app's assets).
  const script = document.currentScript;
  if (!script || !script.src) throw new Error("avatar.js must be loaded as a script file: it finds mascot.webp beside itself");
  const BUNDLED = new URL("mascot.webp", script.src).href;
  let spriteError = null;
  function loadSprite(src) {
    const img = new Image();
    img.onerror = () => { spriteError = new Error("avatar.js: the mascot did not load from " + (src.startsWith("data:") ? "the look it was given" : src)); };
    img.src = src;
    return img;
  }
  let SPRITE = loadSprite(BUNDLED);
  // A look a plugin gave the mascot (api/mascot.js, handed in by the page's host): a data URL or an address; null, the
  // bundled sprite again. The figure draws the one it has until the new one has loaded.
  function setSprite(src) {
    const next = loadSprite(src || BUNDLED);
    next.onload = () => { SPRITE = next; };
  }

  // Positions in the sprite's own 1024 px space (scripts/build-icons.mjs paints the eyes out at the same places).
  const EYES = [{ x: 410, y: 488 }, { x: 592, y: 488 }], EYE_RX = 30, EYE_RY = 46;
  const BODY = { x: 510, y: 507, r: 225 };
  const SIZE = 5.5; // the sprite's side in layout units (s): the figure with its ring is some 4 s wide

  const A = {
    mode: "linking", text: "", focus: null, dnd: false,
    env: 0, envTarget: 0, glow: 0,
    speakingKey: null, lastText: "", needsMention: false,
    enabled: true,
    level: 0, levelAt: -1e9,   // measured audio level (setLevel), 0..1
    lastNow: 0,                // the previous frame's `now`, for the time between frames
    hopAt: -1e9, nextBlink: performance.now() + 2500, blinkUntil: 0, lookX: 0, lookY: 0,
  };

  // A host that plays the audio itself (the mobile app, the introduction) or records the mic feeds the real level here;
  // while it is fresh it replaces the modelled envelope. VS Code's net never calls it and keeps the model.
  function setLevel(v) {
    A.level = clamp(Number(v) || 0, 0, 1);
    A.levelAt = performance.now();
  }
  const levelFresh = () => performance.now() - A.levelAt < 300;

  function setState(s) {
    const mode = s.mode || "offline";
    if (mode === "speaking" && A.mode !== "speaking") A.hopAt = performance.now();
    A.mode = mode;
    A.dnd = !!s.dnd;
    A.focus = s.focus || null;
    if (A.mode === "speaking" && s.text && s.text !== A.lastText) {
      A.lastText = s.text;
      A.speakingKey = null; // re-resolved by frame() against current node names
      A.needsMention = true;
    }
    if (A.mode !== "speaking") A.speakingKey = null;
  }

  // The voice level. Without a measured one (the voice companion plays the audio in its own process) it models speech
  // rhythm: ~4.6 syllables/s inside words, short gaps between them, a loudness per word — reads as talking, not noise.
  function envelope(now, f) {
    let k = 0.35;
    if (A.mode === "speaking" && levelFresh()) A.envTarget = A.level;
    else if (A.mode === "listening") A.envTarget = levelFresh() ? A.level : 0;
    else if (A.mode === "speaking") {
      if (!A.wordEnd || now > A.wordEnd) {
        A.inGap = Math.random() < 0.28;
        A.wordEnd = now + (A.inGap ? 90 + Math.random() * 170 : 260 + Math.random() * 540);
        A.wordLoud = 0.55 + Math.random() * 0.45;
      }
      const syl = Math.abs(Math.sin((now / 1000) * Math.PI * 4.6));
      A.envTarget = A.inGap ? 0.04 : A.wordLoud * (0.35 + 0.65 * syl);
    } else { A.envTarget = 0; k = 0.1; }
    A.env += (A.envTarget - A.env) * (1 - Math.pow(1 - k, f)); // k per 60 fps frame
  }

  function layout(W, H) {
    const s = Math.min(W * 0.2, H * 0.19);
    return { hx: W / 2, hy: H * 0.45, s };
  }

  // What it looks at: the entity just looked up, else one named in the sentence it speaks.
  function focusTarget(api) {
    let key = null;
    if (A.focus && api.nodeScreenPos(A.focus)) key = A.focus;
    if (!key && A.mode === "speaking") {
      if (A.needsMention) { A.speakingKey = api.findMention(A.lastText); A.needsMention = false; }
      key = A.speakingKey;
    }
    const target = key ? api.nodeScreenPos(key) : null;
    return key && target ? { key, target } : null;
  }

  // The hop as it starts to speak (0.55 s): up 6%, down, a slight squash on landing.
  function hop(now) {
    const p = (now - A.hopAt) / 550;
    if (p < 0 || p >= 1) return { y: 0, sx: 1, sy: 1 };
    if (p < 0.4) { const q = p / 0.4; return { y: -0.06 * (1 - (1 - q) * (1 - q)), sx: 1, sy: 1 }; }
    if (p < 0.75) { const q = (p - 0.4) / 0.35; return { y: -0.06 * (1 - q * q), sx: 1 + 0.02 * q, sy: 1 - 0.02 * q }; }
    const q = (p - 0.75) / 0.25;
    return { y: 0, sx: 1 + 0.02 * (1 - q), sy: 1 - 0.02 * (1 - q) };
  }

  function frame(ctx, W, H, now, api, opts = {}) {
    if (!A.enabled) return null;
    if (spriteError) throw spriteError;
    const base = layout(W, H);
    // Every motion by the time passed, not per frame: hosts draw at their own rates. f is the time since the last frame
    // in 60 fps frames; a gap (a still frame, a hidden view) counts 100 ms at most.
    const dt = A.lastNow ? clamp(now - A.lastNow, 0, 100) : 1000 / 60, f = dt * 0.06;
    A.lastNow = now;
    envelope(now, f);
    const mode = A.mode, resting = mode === "dnd" || mode === "offline";
    const thinking = mode === "thinking", speaking = mode === "speaking";
    const level = speaking ? A.env : mode === "listening" ? A.env * 0.3 : 0;
    const gaze = focusTarget(api);

    // Size and motion: k maps the sprite's 1024 px onto the page.
    const D = base.s * SIZE, k = D / 1024;
    const float = resting ? 0 : -0.032 * (0.5 - 0.5 * Math.cos((now / 4000) * Math.PI * 2));
    const h = hop(now);
    const grow = speaking && h.y === 0 && h.sx === 1 ? 1 + level * 0.025 : 1;
    const cx = base.hx, cy = base.hy + (float + h.y) * D;

    // Eyes: blink every 2.5–5 s; thinking narrows them and lets them drift; a focus pulls them a little its way.
    if (now > A.nextBlink) { A.blinkUntil = now + 140; A.nextBlink = now + 2500 + Math.random() * 2500; }
    let open = resting ? (mode === "dnd" ? 0.08 : 0.5) : now < A.blinkUntil ? 0.08 : 1;
    if (thinking) open *= 0.6;
    let tx = thinking ? Math.sin(now / 900) * 10 : 0, ty = 0;
    if (gaze) {
      tx = clamp((gaze.target.x - cx) / (base.s * 4), -1, 1) * 10;
      ty = clamp((gaze.target.y - cy) / (base.s * 4), -1, 1) * 6;
    }
    const ease = 1 - Math.pow(1 - (thinking ? 0.04 : 0.08), f);
    A.lookX += (tx - A.lookX) * ease;
    A.lookY += (ty - A.lookY) * ease;

    // Glow: calm at rest, a slow pulse thinking, the voice's level speaking; none dimmed — eased, so a new state fades in.
    const pulse = thinking ? 0.12 + 0.12 * Math.sin(now / 400) : 0;
    A.glow += ((resting ? 0 : (mode === "linking" ? 0.15 : 0.25) + level * 0.55 + pulse) - A.glow) * (1 - Math.pow(0.7, f));
    const glow = A.glow > 0.005 ? A.glow : 0;
    const spriteAlpha = mode === "offline" ? 0.45 : mode === "dnd" ? 0.6 : 1;
    const eyeAlpha = mode === "offline" ? 0.3 : mode === "dnd" ? 0.5 : (0.85 * (thinking ? 0.75 : mode === "linking" ? 0.6 : 1) + level * 0.15);
    const bright = resting ? 0 : 1 + level * 1.2;
    const m = ctx.getTransform(), px = Math.hypot(m.a, m.b); // device px per unit: shadowBlur ignores the transform

    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(h.sx * grow, h.sy * grow);
    const X = (u) => (u - 512) * k, Y = (v) => (v - 512) * k;

    // the halo behind the figure, showing about it through the sprite's cut-out background
    if (glow > 0) {
      const r = D * 0.42 * (1 + level * 0.12 + (thinking ? Math.sin(now / 400) * 0.03 : 0));
      const g = ctx.createRadialGradient(X(BODY.x), Y(BODY.y), 0, X(BODY.x), Y(BODY.y), r);
      g.addColorStop(0, "rgba(79,184,255," + Math.min(1, glow).toFixed(3) + ")");
      g.addColorStop(0.65, "rgba(79,184,255,0)");
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(X(BODY.x), Y(BODY.y), r, 0, Math.PI * 2); ctx.fill();
    }
    if (SPRITE.complete && SPRITE.naturalWidth) {
      ctx.globalAlpha = spriteAlpha;
      ctx.drawImage(SPRITE, -D / 2, -D / 2, D, D);
      ctx.globalAlpha = 1;
    }
    // the planet's rim light, added over the sprite: what makes the glow visible on the figure itself
    if (glow > 0) {
      const r0 = BODY.r * k, g = ctx.createRadialGradient(X(BODY.x), Y(BODY.y), r0 * 0.85, X(BODY.x), Y(BODY.y), r0 * 1.6);
      g.addColorStop(0, "rgba(110,200,255,0)");
      g.addColorStop(0.2, "rgba(110,200,255," + (glow * 0.32).toFixed(3) + ")");
      g.addColorStop(1, "rgba(110,200,255,0)");
      ctx.globalCompositeOperation = "lighter";
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(X(BODY.x), Y(BODY.y), r0 * 1.6, 0, Math.PI * 2); ctx.fill();
      ctx.globalCompositeOperation = "source-over";
    }

    // the eyes as the source has them: ice blue inside, a white rim, a highlight top left, a soft glow; whiter with the
    // voice. Drawn in a unit circle scaled to the eye, so a blink squeezes the shading along.
    const white = bright > 1 ? Math.min(1, (bright - 1) * 0.8) : 0;
    const tint = (c) => "rgb(" + c.map((v) => Math.round(resting ? v * 0.6 : v + (255 - v) * white)).join(",") + ")";
    ctx.globalAlpha = clamp(eyeAlpha, 0, 1);
    if (bright > 0) { ctx.shadowColor = "rgba(150,225,255,0.9)"; ctx.shadowBlur = 14 * k * px * bright; }
    for (const e of EYES) {
      ctx.save();
      ctx.translate(X(e.x + A.lookX), Y(e.y + A.lookY));
      ctx.scale(EYE_RX * k, Math.max(0.6, EYE_RY * k * open * (1 + level * 0.08)));
      const g = ctx.createRadialGradient(0, 0.1, 0, 0, 0, 1);
      g.addColorStop(0, tint([165, 222, 252])); g.addColorStop(0.7, tint([200, 238, 255])); g.addColorStop(1, tint([240, 252, 255]));
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(0, 0, 1, 0, Math.PI * 2); ctx.fill();
      if (open > 0.5 && !resting) {
        ctx.shadowBlur = 0;
        ctx.fillStyle = "rgba(255,255,255,0.75)";
        ctx.beginPath(); ctx.ellipse(-0.32, -0.55, 0.24, 0.14, -0.5, 0, Math.PI * 2); ctx.fill();
      }
      ctx.restore();
    }
    ctx.restore();

    // status readout, centred above the figure — clear of the net; its box is handed back so net labels avoid it
    const label = { idle: "LISTENING", listening: "HEARING YOU", speaking: "SPEAKING", thinking: "THINKING", dnd: "DO NOT DISTURB", offline: "OFFLINE", linking: "LINKING" }[mode] || mode.toUpperCase();
    ctx.font = "9px ui-monospace, monospace";
    ctx.textAlign = "center";
    const sy = base.hy - base.s * 1.8;
    ctx.fillStyle = mode === "dnd" ? "rgba(255,130,100,0.8)" : "rgba(95,188,255,0.8)";
    // opts.status false: no readout (the introduction and the phone's header, where the figure itself is what speaks).
    if (opts.status !== false) ctx.fillText("STATUS: " + label, base.hx, sy);
    let boxH = 12;
    if (gaze) {
      ctx.fillStyle = "rgba(255,200,110,0.75)";
      ctx.fillText("FOCUS: " + gaze.key.split(":").slice(1).join(":"), base.hx, sy + 13);
      boxH = 25;
    }
    const statusBox = { x: base.hx - 110, y: sy - 10, w: 220, h: boxH + 4 };
    return { focusKey: gaze ? gaze.key : null, layout: base, statusBox };
  }

  // The figure's screen footprint as ellipses plus a margin: the net keeps its nodes out and paints no labels over it.
  function silhouette(W, H) {
    const L = layout(W, H), s = L.s, m = 1.18;
    return [{ cx: L.hx, cy: L.hy + 0.1 * s, rx: 2.05 * s * m, ry: 1.55 * s * m }];
  }

  window.KeplerAvatar = {
    setState, setLevel, setSprite, frame, layout, silhouette,
    toggle(on) { A.enabled = on; },
    get enabled() { return A.enabled; },
  };
})();
