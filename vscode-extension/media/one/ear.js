/* This computer's microphone for Kepler One (assistant/one/ear.js), on a monitor's page: what it hears goes out piece by piece,
   the browser takes the page's own voice out of it. window.oneSpeaks(): whether that plays (one.js). */
(async () => {
  "use strict";
  const RATE = 16000, KEEP = RATE * 10, id = `ear-${Math.random().toString(36).slice(2)}`;
  const say = (message) => fetch("said", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ what: "error", message: `the microphone: ${message}`, page: JSON.parse(document.getElementById("story").textContent).page }) });
  const post = async (url, opts) => { const r = await fetch(url, { method: "POST", ...opts }); if (!r.ok) throw Object.assign(new Error(`${r.status} ${await r.text()}`), { status: r.status }); return r.json(); };
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    await post(`ear/${id}/open`);
    const ctx = new AudioContext({ sampleRate: RATE }), node = ctx.createScriptProcessor(2048, 1, 1), parts = [];
    let wake = null, failed = 0;
    node.onaudioprocess = (e) => { parts.push({ pcm: Int16Array.from(e.inputBuffer.getChannelData(0), (v) => Math.max(-1, Math.min(1, v)) * 32767), voice: window.oneSpeaks() }); wake?.(); };
    ctx.createMediaStreamSource(stream).connect(node);
    node.connect(ctx.destination); // it runs only when connected; it writes silence
    await ctx.resume();
    for (;;) {
      if (!parts.length) { await new Promise((r) => { wake = r; }); continue; }
      while (parts.length * 2048 > KEEP) parts.shift();
      const voice = parts[0].voice, till = parts.findIndex((p) => p.voice !== voice), now = parts.splice(0, till < 0 ? parts.length : till);
      const pcm = new Int16Array(now.length * 2048);
      now.forEach((p, i) => pcm.set(p.pcm, i * 2048));
      let events = [];
      try { ({ events } = await post(`ear/${id}?speaking=${voice ? 1 : 0}`, { headers: { "Content-Type": "application/octet-stream" }, body: pcm.buffer })); failed = 0; } catch (e) { if (e.status === 404 || ++failed === 5) throw e; } // one that got lost is one piece of a word
      for (const e of events) window.oneVolume(e.type === "maybe" ? 0.3 : 1); // quieter while it is not known who that was
    }
  } catch (e) { if (e.status !== 404) say(e.name === "NotAllowedError" ? "the browser may not use it" : e.message); }
})();
