// The assistant large, with a HUD (the introduction, media/intro.js): its bust (media/avatar.js, drawn in full), its
// mouth moving with the voice's real level, and around it rings, the voice's waveform left and right, its name and what
// it does. Plain 2D canvas, about 30 frames a second while it shows.
//
// KeplerFigure.mount(box, { avatar, level, wave, mode, name }) → { destroy() }.
//   avatar: window.KeplerAvatar; level(): the voice's level now, 0…1; wave(): its waveform (Uint8Array of time-domain
//   bytes) or null; mode(): "idle" | "speaking" | "listening" | "thinking"; name: the assistant's name.
(function () {
  const NO_NET = { nodeScreenPos: () => null, findMention: () => null, hubKeys: () => [] };
  const ICE = "124, 200, 255", GOLD = "255, 205, 130";

  function mount(box, { avatar, level = () => 0, wave = () => null, mode = () => "idle", name = "" } = {}) {
    const fig = document.createElement("canvas"), hud = document.createElement("canvas");
    fig.className = "kh-figure";
    hud.className = "kh-hud";
    box.append(fig, hud);
    const fctx = fig.getContext("2d"), hctx = hud.getContext("2d");
    let raf = 0, last = 0;
    const t0 = performance.now();

    function frame(now) {
      raf = requestAnimationFrame(frame);
      if (now - last < 32) return;
      last = now;
      const dpr = Math.min(2, window.devicePixelRatio || 1), W = box.clientWidth, H = box.clientHeight;
      if (!W || !H) return;
      for (const c of [fig, hud]) if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
      const m = mode();
      // The voice's own level moves the mouth (the bust models one only when it has none).
      if (m === "speaking") avatar?.setLevel(Math.min(1, level() * 3.2));
      fctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      fctx.clearRect(0, 0, W, H);
      avatar?.frame(fctx, W, H, now, NO_NET, { status: false });
      drawHud(W, H, dpr, (now - t0) / 1000, m, wave(), avatar?.layout?.(W, H) ?? { hx: W / 2, hy: H * 0.4, s: Math.min(W * 0.16, H * 0.17) });
    }

    // Rings about the head (the outer one's ticks turning; faster while it thinks, brighter while it listens), the
    // waveform at the mouth's height, gold left and ice right — a faint breathing line while it is quiet —, its name and
    // state along the bottom.
    function drawHud(W, H, dpr, t, m, w, L) {
      const g = hctx;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, W, H);
      const cx = L.hx, cy = L.hy, r = L.s * 2.15;
      g.lineWidth = 1.2;
      g.strokeStyle = `rgba(${ICE}, ${m === "listening" ? 0.8 : 0.45})`;
      g.beginPath();
      g.arc(cx, cy, r, -Math.PI * 0.95 + t * 0.05, Math.PI * 0.7 + t * 0.05);
      g.stroke();
      g.strokeStyle = `rgba(${GOLD}, 0.5)`;
      g.beginPath();
      g.arc(cx, cy, r * 1.08, Math.PI * 0.15 - t * 0.08, Math.PI * 0.85 - t * 0.08);
      g.stroke();
      for (let i = 0; i < 72; i++) {
        const a = (i / 72) * Math.PI * 2 + t * (m === "thinking" ? 0.6 : 0.12), long = i % 6 === 0;
        g.strokeStyle = `rgba(${ICE}, ${long ? 0.5 : 0.22})`;
        g.beginPath();
        g.moveTo(cx + Math.cos(a) * r * 1.14, cy + Math.sin(a) * r * 1.14);
        g.lineTo(cx + Math.cos(a) * r * (long ? 1.21 : 1.17), cy + Math.sin(a) * r * (long ? 1.21 : 1.17));
        g.stroke();
      }
      const y0 = cy + L.s * 0.55, span = Math.min(W * 0.26, W / 2 - r * 1.3 - 8);
      const side = (x0, dir, col) => {
        g.strokeStyle = `rgba(${col}, 0.85)`;
        g.shadowColor = `rgba(${col}, 0.8)`;
        g.shadowBlur = 6;
        g.beginPath();
        for (let i = 0; i <= 96; i++) {
          const k = i / 96, x = x0 + dir * k * span;
          const v = w ? (w[Math.floor(k * (w.length - 1))] - 128) / 128 : Math.sin(t * 2 + k * 9) * 0.03;
          const y = y0 + v * H * 0.12 * (1 - k * 0.6);
          if (i) g.lineTo(x, y); else g.moveTo(x, y);
        }
        g.stroke();
        g.shadowBlur = 0;
      };
      if (span > 30) {
        side(cx - r * 1.3, -1, GOLD);
        side(cx + r * 1.3, 1, ICE);
      }
      g.fillStyle = `rgba(${GOLD}, 0.8)`;
      g.font = "600 12px ui-monospace, monospace";
      g.textAlign = "left";
      if (name) g.fillText(name.toUpperCase().split("").join("."), W * 0.06, H * 0.95);
      g.textAlign = "right";
      g.fillText(m === "speaking" ? "SPEAKING" : m === "listening" ? "LISTENING" : m === "thinking" ? "THINKING" : "SYSTEM ACTIVE", W * 0.94, H * 0.95);
      g.strokeStyle = `rgba(${GOLD}, 0.35)`;
      g.beginPath();
      g.moveTo(W * 0.06, H * 0.965); g.lineTo(W * 0.36, H * 0.965);
      g.moveTo(W * 0.64, H * 0.965); g.lineTo(W * 0.94, H * 0.965);
      g.stroke();
    }

    raf = requestAnimationFrame(frame);
    return { destroy() { cancelAnimationFrame(raf); fig.remove(); hud.remove(); } };
  }

  window.KeplerFigure = { mount };
})();
