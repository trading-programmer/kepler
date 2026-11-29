/* Kepler avatar — a holographic bust drawn from topographic contour lines of
   a real 3D head model, so turning the head is actual rotation, not a 2D
   wobble. Lives in the knowledge-net view and is wired to it:
     • it LOOKS AT what it is talking about: a node named in the spoken text,
       or the entity the assistant just looked up (state.focus), gets the gaze and a
       light beam from the face
     • speaking: the jaw drops with a voice envelope, lip contours ripple,
       rings pulse outward, the face core glows hotter
     • thinking: warmer, head tilts up, rings spin, pulses fly into the net
     • idle: breathes, sways, occasionally glances at a hub node
     • dnd / offline: dims to an ember
     • listening (mobile app): rings follow the owner's mic level, mouth shut
   Exposes window.KeplerAvatar; graph.js (and the mobile app's host page)
   call frame() inside their loop. */

(function () {
  const BLUE = [95, 188, 255], ORANGE = [255, 150, 62], GOLD = [255, 200, 110];
  const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  const rgba = (c, a) => "rgba(" + (c[0] | 0) + "," + (c[1] | 0) + "," + (c[2] | 0) + "," + a + ")";
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const smooth = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };

  // ── 3D bust model (unit space, head radius ≈ 1, +z faces the viewer) ──
  // halfWidth(y) / halfDepth(y) describe the cross-section at height y.
  function section(y) {
    if (y > -1.02) { // head
      const k = Math.sqrt(Math.max(0, 1 - Math.pow((y - 0.05) / 1.12, 2)));
      let w = 0.8 * k, d = 0.95 * k;
      if (y < -0.28) { const t = (-0.28 - y) / 0.74; w *= 1 - 0.38 * t; d *= 1 - 0.18 * t; } // jaw → chin
      return { w, d, part: "head" };
    }
    if (y > -1.55) return { w: 0.4, d: 0.38, part: "neck" };
    const s = smooth(-1.55, -2.05, y);
    return { w: 0.42 + 1.95 * s, d: 0.38 + 0.26 * s, part: "torso" };
  }
  // Facial relief on the front of the head: brow, eye sockets, nose, lips, chin.
  function relief(y, phi) {
    const front = Math.exp(-(phi * phi) / 0.09);            // narrow, centred on the face
    let r = 0;
    r += 0.07 * Math.exp(-Math.pow((y - 0.33) / 0.09, 2));   // brow ridge
    r += 0.2 * Math.exp(-Math.pow((y + 0.08) / 0.17, 2)) * Math.exp(-(phi * phi) / 0.02); // nose
    r += 0.05 * Math.exp(-Math.pow((y + 0.5) / 0.07, 2));    // lips
    r += 0.06 * Math.exp(-Math.pow((y + 0.84) / 0.1, 2));    // chin
    // eye sockets: two shallow dents beside the nose bridge
    const eyeY = Math.exp(-Math.pow((y - 0.14) / 0.09, 2));
    r -= 0.07 * eyeY * (Math.exp(-Math.pow((phi - 0.36) / 0.13, 2)) + Math.exp(-Math.pow((phi + 0.36) / 0.13, 2)));
    return r * front;
  }
  // Shoulders droop toward the arms — without this the torso rings are flat
  // discs and the bust reads as a pedestal.
  function droop(y, x, w) {
    if (y > -1.55) return 0;
    const shoulderZone = smooth(-1.55, -1.85, y) * (1 - smooth(-2.2, -2.7, y) * 0.5);
    return -0.55 * shoulderZone * Math.pow(Math.min(1, Math.abs(x) / Math.max(w, 0.01)), 1.8);
  }
  // Camera sits slightly above eye level so contour rings read as ellipses
  // (volume) instead of straight lines seen edge-on.
  const ELEV = 0.24, CE = Math.cos(ELEV), SE = Math.sin(ELEV);

  const SLICES = [];
  for (let y = 1.12; y > -1.02; y -= 0.052) SLICES.push(y);
  for (let y = -1.06; y > -1.55; y -= 0.07) SLICES.push(y);
  for (let y = -1.6; y > -2.75; y -= 0.075) SLICES.push(y);
  const SEG = 72;
  // Lite (the orbit's small bust, frame's opts.lite): every second contour, fewer segments, a third of the sparkle
  // and halo — at 200 px the rest is below a pixel, and a frame costs a third (measured).
  const LITE = { slices: SLICES.filter((_, i) => i % 2 === 0), seg: 40, sparks: 220, halo: 80 };

  // Static sparkle points glued to the surface.
  const SPARKS = Array.from({ length: 650 }, () => ({
    y: 1.1 - Math.random() * 3.8, phi: (Math.random() * 2 - 1) * Math.PI, tw: Math.random() * 6.28,
  }));
  let halo = [];
  let pulses = [];
  let synapses = [];
  let probes = [];
  let probeRetarget = 0;

  const A = {
    mode: "linking", text: "", focus: null, dnd: false,
    yaw: 0, pitch: 0, env: 0.1, envTarget: 0.1, lastNoise: 0,
    glanceKey: null, glanceUntil: 0, nextGlance: 0, speakingKey: null, lastText: "",
    enabled: true,
    level: 0, levelAt: -1e9,   // measured audio level (setLevel), 0..1
    lastNow: 0,                // the previous frame's `now`, for the time between frames
  };

  // A host that plays the audio itself (the mobile app) or records the mic
  // feeds the real level here; while it is fresh it replaces the modelled
  // envelope. VS Code never calls it and keeps the model.
  function setLevel(v) {
    A.level = clamp(Number(v) || 0, 0, 1);
    A.levelAt = performance.now();
  }
  const levelFresh = () => performance.now() - A.levelAt < 300;

  function setState(s) {
    A.mode = s.mode || "offline";
    A.dnd = !!s.dnd;
    A.focus = s.focus || null;
    if (A.mode === "speaking" && s.text && s.text !== A.lastText) {
      A.lastText = s.text;
      A.speakingKey = null; // re-resolved by frame() against current node names
      A.needsMention = true;
    }
    if (A.mode !== "speaking") A.speakingKey = null;
  }

  // Speech envelope. The audio plays in the voice companion (separate
  // process), so there is no amplitude to read — this models speech
  // rhythm instead: ~4.6 syllables/s inside words, short gaps between them,
  // a loudness per word. Reads as talking, not as noise.
  function envelope(now, f) {
    let k = 0.2;
    if (A.mode === "speaking" && levelFresh()) {
      A.envTarget = 0.06 + 0.94 * A.level;
      k = 0.5;
    } else if (A.mode === "listening") {
      // The owner is talking: the rings follow their voice, the mouth stays shut.
      A.envTarget = 0.12 + 0.75 * (levelFresh() ? A.level : 0);
      k = 0.4;
    } else if (A.mode === "speaking") {
      if (!A.wordEnd || now > A.wordEnd) {
        A.inGap = Math.random() < 0.28;
        A.wordEnd = now + (A.inGap ? 90 + Math.random() * 170 : 260 + Math.random() * 540);
        A.wordLoud = 0.55 + Math.random() * 0.45;
      }
      const syl = Math.abs(Math.sin((now / 1000) * Math.PI * 4.6));
      A.envTarget = A.inGap ? 0.08 : A.wordLoud * (0.35 + 0.65 * syl);
      k = 0.35; // follow syllables closely
    } else if (A.mode === "thinking") A.envTarget = 0.28 + 0.06 * Math.sin(now / 420);
    else if (A.mode === "dnd" || A.mode === "offline") A.envTarget = 0.03;
    else A.envTarget = 0.1 + 0.04 * Math.sin(now / 1100);
    A.env += (A.envTarget - A.env) * (1 - Math.pow(1 - k, f)); // k per 60 fps frame
  }

  // Project a model point through yaw/pitch into screen space.
  function project(x, y, z, L) {
    const cy = Math.cos(A.yaw), sy = Math.sin(A.yaw), cp = Math.cos(A.pitch), sp = Math.sin(A.pitch);
    // Only the head+neck rotate fully; the torso follows at 25% (shoulders stay put).
    const hf = y > -1.55 ? 1 : 0.25;
    const cyh = Math.cos(A.yaw * hf), syh = Math.sin(A.yaw * hf);
    let x1 = x * cyh + z * syh, z1 = -x * syh + z * cyh;
    let y1 = y, z2 = z1;
    if (y > -1.55) { y1 = y * cp - z1 * sp; z2 = y * sp + z1 * cp; }
    // camera elevation (whole figure)
    const y3 = y1 * CE - z2 * SE, z3 = y1 * SE + z2 * CE;
    const persp = 1 + z3 * 0.1;
    return { x: L.hx + x1 * L.s * persp, y: L.hy - y3 * L.s * persp, z: z3 };
    // (cy, sy unused on purpose: yaw is applied per-part via hf)
  }

  function layout(W, H) {
    const s = Math.min(W * 0.16, H * 0.17);
    return { hx: W / 2, hy: H * 0.4, s };
  }

  function steerGaze(now, L, api, f) {
    // 1) entity just looked up, 2) entity named in the sentence, 3) idle glance
    let key = null;
    if (A.focus && api.nodeScreenPos(A.focus)) key = A.focus;
    if (!key && A.mode === "speaking") {
      if (A.needsMention) { A.speakingKey = api.findMention(A.lastText); A.needsMention = false; }
      key = A.speakingKey;
    }
    if (!key && A.mode === "idle") {
      if (now > A.nextGlance) {
        const hubs = api.hubKeys();
        A.glanceKey = hubs.length ? hubs[(Math.random() * hubs.length) | 0] : null;
        A.glanceUntil = now + 2200; A.nextGlance = now + 7000 + Math.random() * 6000;
      }
      if (now < A.glanceUntil) key = A.glanceKey;
    }
    let ty = 0.22 * Math.sin(now / 2600), tp = 0.08 * Math.sin(now / 3400);
    const target = key ? api.nodeScreenPos(key) : null;
    if (target) {
      ty = clamp(Math.atan2(target.x - L.hx, L.s * 5), -0.75, 0.75);
      tp = clamp(-(target.y - L.hy) / (L.s * 7), -0.35, 0.35);
    }
    if (A.mode === "thinking" && !target) tp = -0.14;
    if (A.mode === "speaking") tp += A.env * 0.035 * Math.sin(now / 110);
    const ease = 1 - Math.pow(0.95, f);
    A.yaw += (ty - A.yaw) * ease;
    A.pitch += (tp - A.pitch) * ease;
    return key && target ? { key, target } : null;
  }

  function frame(ctx, W, H, now, api, opts = {}) {
    if (!A.enabled) return null;
    const slices = opts.lite ? LITE.slices : SLICES, seg = opts.lite ? LITE.seg : SEG;
    const sparks = opts.lite ? SPARKS.slice(0, LITE.sparks) : SPARKS, haloMax = opts.lite ? LITE.halo : 260;
    const base = layout(W, H);
    // Every motion by the time passed, not per frame: hosts draw at their own rates (the orbit 15 to 30 frames a second,
    // the net up to 60 — the steps below were made for 60). f is the time since the last frame in 60 fps frames; a gap
    // (a still frame, a hidden view) counts 100 ms at most.
    const dt = A.lastNow ? clamp(now - A.lastNow, 0, 100) : 1000 / 60, f = dt * 0.06;
    A.lastNow = now;
    envelope(now, f);
    // Breathing: the whole figure swells ~1.2% on a 4 s cycle — the idle
    // tell that it is alive, not a still image.
    const breath = Math.sin((now / 1000) * 1.5);
    const L = { ...base, s: base.s * (1 + 0.012 * breath) };
    const gaze = steerGaze(now, L, api, f);
    const dim = A.mode === "dnd" || A.mode === "offline" ? 0.35 : 1;
    const env = A.env;
    const t = now / 1000;

    // backdrop: soft dark well behind the figure so the net doesn't cut through it
    const well = ctx.createRadialGradient(L.hx, L.hy + L.s * 0.9, L.s * 0.4, L.hx, L.hy + L.s * 0.9, L.s * 3.4);
    well.addColorStop(0, "rgba(3,5,12,0.82)");
    well.addColorStop(1, "rgba(3,5,12,0)");
    ctx.fillStyle = well;
    ctx.fillRect(L.hx - L.s * 3.6, L.hy - L.s * 2.8, L.s * 7.2, L.s * 6.8);

    // rings behind the head
    //  speaking: a wave of amplitude runs outward through the rings
    //  thinking: a bright arc sweeps each ring slowly and steadily
    for (let i = 0; i < 5; i++) {
      const wave = A.mode === "speaking" || A.mode === "listening" ? env * Math.max(0, Math.sin(t * 6.5 - i * 0.9)) : 0;
      const r = L.s * (1.55 + i * 0.3) + wave * L.s * 0.09;
      const rot = t * (0.05 + i * 0.03) * (i % 2 ? -1 : 1);
      ctx.strokeStyle = rgba(BLUE, Math.min(0.9, (0.07 + 0.05 * (4 - i) / 4 + env * 0.1 + wave * 0.45)) * dim);
      ctx.lineWidth = 0.8 + wave * 1.4;
      ctx.setLineDash([2 + i * 3, 6 + i * 2]);
      ctx.lineDashOffset = rot * 60;
      ctx.beginPath(); ctx.arc(L.hx, L.hy, r, 0, Math.PI * 2); ctx.stroke();
      if (A.mode === "thinking") {
        const sweep = t * 0.45 * (i % 2 ? -1 : 1) + i * 1.3;
        ctx.setLineDash([]);
        ctx.strokeStyle = rgba(ORANGE, 0.55 - i * 0.07);
        ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.arc(L.hx, L.hy, r, sweep, sweep + 0.85); ctx.stroke();
      }
    }
    ctx.setLineDash([]);
    if (A.mode === "speaking" && Math.random() < env * 0.09 * f) pulses.push({ r: L.s * 1.2, a: 0.5 });
    pulses = pulses.filter(p => p.a > 0.02);
    for (const p of pulses) {
      p.r += L.s * 0.035 * f; p.a *= Math.pow(0.955, f);
      ctx.strokeStyle = rgba(BLUE, p.a * dim); ctx.lineWidth = 1.1;
      ctx.beginPath(); ctx.arc(L.hx, L.hy, p.r, 0, Math.PI * 2); ctx.stroke();
    }

    // contour rings — batched into colour × alpha buckets (≈30 strokes, not 4000)
    const buckets = new Map();
    const bucket = (ci, ai) => {
      const k = ci * 10 + ai;
      let b = buckets.get(k);
      if (!b) { b = { ci, ai, path: new Path2D() }; buckets.set(k, b); }
      return b;
    };
    const jaw = A.mode === "listening" ? 0.01 : env * 0.1; // mouth opening while speaking
    const thinking = A.mode === "thinking";
    // Thinking: a scan band sweeps down through the head, lighting each
    // contour as it passes — the visible "processing" pass.
    const scanY = 1.15 - ((t * 0.85) % 1) * 2.3;
    for (const y0 of slices) {
      const sec = section(y0);
      const isHead = sec.part === "head";
      let y = y0;
      if (isHead && y0 < -0.46) y -= jaw * smooth(-0.46, -0.6, y0);         // lower face drops
      const ripple = isHead && y0 < -0.36 && y0 > -0.66 ? env * 0.035 : 0;  // lips move
      const fade = sec.part === "torso" ? 1 - smooth(-2.0, -2.75, y0) : 1;  // bust dissolves downward
      const scan = thinking && isHead ? Math.exp(-Math.pow((y0 - scanY) / 0.11, 2)) : 0;
      let prev = null;
      for (let i = 0; i <= seg; i++) {
        const phi = (i / seg) * Math.PI * 2 - Math.PI;
        const rel = isHead ? relief(y0, phi) : 0;
        const wob = ripple * Math.sin(phi * 9 + t * 18);
        const x = Math.sin(phi) * (sec.w + wob);
        const z = Math.cos(phi) * (sec.d + wob) + rel;
        const p = project(x, y + droop(y0, x, sec.w), z, L);
        if (prev) {
          const front = clamp((p.z + prev.z) / 2 * 0.9 + 0.5, 0, 1);
          const warmth = isHead ? Math.max(scan, Math.pow(Math.max(0, Math.cos(phi)), 2.4) * Math.exp(-Math.pow((y0 + 0.15) / 0.55, 2))) : 0;
          const ci = Math.min(3, Math.round(warmth * 3));
          const alpha = Math.min(1, (0.08 + 0.72 * front) * fade * dim + scan * 0.55);
          const ai = Math.min(9, Math.round(alpha * 9));
          const b = bucket(ci, ai);
          b.path.moveTo(prev.x, prev.y); b.path.lineTo(p.x, p.y);
        }
        prev = p;
      }
    }
    const faceHeat = 0.55 + env * 0.45 + (A.mode === "thinking" ? 0.15 : 0);
    for (const b of buckets.values()) {
      const col = mix(BLUE, ORANGE, (b.ci / 3) * faceHeat);
      ctx.strokeStyle = rgba(col, b.ai / 9);
      ctx.lineWidth = b.ci > 1 ? 1.2 : 0.85;
      ctx.stroke(b.path);
    }

    // face core glow
    const nose = project(0, -0.1, section(-0.1).d + 0.2, L);
    const core = ctx.createRadialGradient(nose.x, nose.y, 0, nose.x, nose.y, L.s * (0.55 + env * 0.25));
    core.addColorStop(0, rgba(ORANGE, (0.28 + env * 0.3) * dim));
    core.addColorStop(1, rgba(ORANGE, 0));
    ctx.fillStyle = core;
    ctx.beginPath(); ctx.arc(nose.x, nose.y, L.s * (0.55 + env * 0.25), 0, Math.PI * 2); ctx.fill();

    // Thinking: synapses fire inside the head volume, and probe filaments
    // reach out into the net — searching. Once the assistant knows what it is after
    // (focus), every probe converges on that one node.
    if (thinking) {
      // 0.5 a frame at 60 fps: as many as the time passed holds, the remainder by chance
      for (let n = 0.5 * f; synapses.length < 16 && Math.random() < n; n--) {
        const sy = 0.9 - Math.random() * 1.6, sphi = (Math.random() * 2 - 1) * Math.PI, sr = Math.random() * 0.75;
        const ss = section(sy);
        synapses.push({ x: Math.sin(sphi) * ss.w * sr, y: sy, z: Math.cos(sphi) * ss.d * sr, life: 0, max: 180 + Math.random() * 260 });
      }
      synapses = synapses.filter(s => s.life < s.max);
      for (const s of synapses) {
        s.life += dt;
        const p = project(s.x, s.y, s.z, L);
        const a = Math.sin((s.life / s.max) * Math.PI);
        const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, 7);
        g.addColorStop(0, "rgba(255,240,210," + (0.9 * a) + ")");
        g.addColorStop(1, rgba(ORANGE, 0));
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(p.x, p.y, 7, 0, Math.PI * 2); ctx.fill();
      }
      if (now > probeRetarget) {
        probeRetarget = now + 650;
        const hubs = api.hubKeys();
        const focusPos = A.focus ? api.nodeScreenPos(A.focus) : null;
        while (probes.length < 4) probes.push({ key: null, t: Math.random() });
        const i = (Math.random() * probes.length) | 0;
        probes[i].key = focusPos ? A.focus : (hubs.length ? hubs[(Math.random() * hubs.length) | 0] : null);
        probes[i].t = 0;
        if (focusPos) for (const pr of probes) pr.key = A.focus;
      }
      const crown = project(0, 1.05, 0, L);
      for (const pr of probes) {
        const tgt = pr.key ? api.nodeScreenPos(pr.key) : null;
        if (!tgt) continue;
        pr.t = Math.min(1, pr.t + 0.035 * f);
        // filament grows out, then a spark rides it
        const ex = crown.x + (tgt.x - crown.x) * pr.t, ey = crown.y + (tgt.y - crown.y) * pr.t;
        const mx = (crown.x + ex) / 2 + (crown.y - ey) * 0.12, my = (crown.y + ey) / 2 - Math.abs(ex - crown.x) * 0.08;
        ctx.strokeStyle = rgba(ORANGE, 0.28);
        ctx.lineWidth = 0.9;
        ctx.beginPath(); ctx.moveTo(crown.x, crown.y); ctx.quadraticCurveTo(mx, my, ex, ey); ctx.stroke();
        const q = (t * 1.4 + (pr.key ? pr.key.length : 0) * 0.13) % 1 * pr.t;
        const qx = (1 - q) * (1 - q) * crown.x + 2 * (1 - q) * q * mx + q * q * ex;
        const qy = (1 - q) * (1 - q) * crown.y + 2 * (1 - q) * q * my + q * q * ey;
        ctx.fillStyle = "rgba(255,225,170,0.95)";
        ctx.beginPath(); ctx.arc(qx, qy, 1.8, 0, Math.PI * 2); ctx.fill();
      }
    } else {
      synapses = [];
      probes = [];
    }

    // surface sparkle
    for (const sp of sparks) {
      const sec = section(sp.y);
      const rel = sec.part === "head" ? relief(sp.y, sp.phi) : 0;
      const sx = Math.sin(sp.phi) * sec.w;
      const p = project(sx, sp.y + droop(sp.y, sx, sec.w), Math.cos(sp.phi) * sec.d + rel, L);
      const front = clamp(p.z * 0.9 + 0.5, 0, 1);
      const fade = sec.part === "torso" ? 1 - smooth(-2.0, -2.75, sp.y) : 1;
      const a = front * fade * (0.35 + 0.35 * Math.sin(t * 2 + sp.tw)) * dim;
      if (a < 0.05) continue;
      ctx.fillStyle = "rgba(200,232,255," + a + ")";
      ctx.fillRect(p.x, p.y, 1.3, 1.3);
    }

    // halo particles drifting off the figure
    for (let n = 0.9 * f; halo.length < haloMax && Math.random() < n; n--) {
      const y = 1.1 - Math.random() * 3.0, phi = (Math.random() * 2 - 1) * Math.PI, sec = section(y);
      halo.push({ y, phi, r: 1.02, life: 0, max: 2500 + Math.random() * 3500, sec });
    }
    halo = halo.filter(h => h.life < h.max);
    for (const h of halo) {
      h.life += dt; h.r += (0.0025 + env * 0.002) * f;
      const p = project(Math.sin(h.phi) * h.sec.w * h.r, h.y + h.life / 9000, Math.cos(h.phi) * h.sec.d * h.r, L);
      const a = Math.sin((h.life / h.max) * Math.PI) * 0.55 * dim;
      ctx.fillStyle = rgba(BLUE, a);
      ctx.fillRect(p.x, p.y, 1.1, 1.1);
    }

    // gaze beam: face → the node he is talking about / looking up
    if (gaze && (A.mode === "speaking" || A.mode === "thinking" || A.focus)) {
      const eye = project(0, 0.12, section(0.12).d + 0.08, L);
      const g = ctx.createLinearGradient(eye.x, eye.y, gaze.target.x, gaze.target.y);
      g.addColorStop(0, rgba(GOLD, 0.55 * dim));
      g.addColorStop(1, rgba(GOLD, 0.12 * dim));
      ctx.strokeStyle = g; ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.moveTo(eye.x, eye.y); ctx.lineTo(gaze.target.x, gaze.target.y); ctx.stroke();
      for (let i = 0; i < 6; i++) {
        const q = (t * 0.6 + i / 6) % 1;
        ctx.fillStyle = rgba(GOLD, 0.85 * (1 - q) * dim);
        ctx.beginPath();
        ctx.arc(eye.x + (gaze.target.x - eye.x) * q, eye.y + (gaze.target.y - eye.y) * q, 1.6, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // status readout, centred above the head inside the first ring — clear
    // of the net; its box is handed back so net labels avoid it
    const label = { idle: "LISTENING", listening: "HEARING YOU", speaking: "SPEAKING", thinking: "THINKING", dnd: "DO NOT DISTURB", offline: "OFFLINE", linking: "LINKING" }[A.mode] || A.mode.toUpperCase();
    ctx.font = "9px ui-monospace, monospace";
    ctx.textAlign = "center";
    const sy = base.hy - base.s * 1.42;
    ctx.fillStyle = rgba(A.mode === "dnd" ? [255, 130, 100] : BLUE, 0.8);
    // opts.status false: no readout (the introduction, where the figure itself is what speaks).
    if (opts.status !== false) ctx.fillText("STATUS: " + label, base.hx, sy);
    let boxH = 12;
    if (gaze) {
      ctx.fillStyle = rgba(GOLD, 0.75);
      ctx.fillText("FOCUS: " + gaze.key.split(":").slice(1).join(":"), base.hx, sy + 13);
      boxH = 25;
    }
    const statusBox = { x: base.hx - 110, y: sy - 10, w: 220, h: boxH + 4 };
    return { focusKey: gaze ? gaze.key : null, layout: base, statusBox };
  }

  // The figure's screen footprint as ellipses (head, neck, shoulders) plus a
  // margin. The net uses it as a hard exclusion zone and the label pass as a
  // no-draw zone — a plain circle can't do it, the shoulders are ~3x wider
  // than the head.
  function silhouette(W, H) {
    const L = layout(W, H), s = L.s, m = 1.18;
    return [
      { cx: L.hx, cy: L.hy - 0.05 * s, rx: 0.95 * s * m, ry: 1.2 * s * m },   // head
      { cx: L.hx, cy: L.hy + 1.3 * s,  rx: 0.6 * s * m,  ry: 0.4 * s * m },   // neck
      { cx: L.hx, cy: L.hy + 2.15 * s, rx: 2.45 * s * m, ry: 0.72 * s * m },  // shoulders
    ];
  }

  window.KeplerAvatar = {
    setState, setLevel, frame, layout, silhouette,
    toggle(on) { A.enabled = on; },
    get enabled() { return A.enabled; },
  };
})();
