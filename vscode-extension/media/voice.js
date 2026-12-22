// media/voice.js — a session's voice (the headset in the composer, assistant/sessionHost.js setVoice). Talk: what the
// session writes is summed up and spoken here, each text once it is whole (one still waiting gives way to a newer one),
// and what it asks.
// Hands-free: that, and the microphone stays open (assistant/handsFree.js): what the owner says goes into the session
// once they pause. Only one chat speaks, the one the voice was switched on in or a message came from last (CLIENT). The
// owner beginning to speak holds the voice; words, "Ruhe" or a message end it, a cough lets it go on.
// Something over the voice lowers it until its words tell the owner from its own echo.
// The page itself records in the browser on this computer: its echo cancelling takes Kepler's voice out of the microphone.
// On the phone the app does (window.keplerApp.voice; the page may not over plain http), plays the voice — the phone cancels
// only the echo of what plays as a call — and keeps this page running with the screen off. A VS Code webview has no microphone.
//   mount({ el(id), post, key, title, onSpeak, showError }) → { client, setMeta, onItem, onTalk, cut, listening }
(function () {
  const RATE = 16000, KEEP = 10 * RATE, RETRY_MS = 15_000, LOW = 0.25, TAIL_MS = 600; // the room's echo of the voice after its end
  const SILENCE = "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=";
  // Heard and sent, for one who does not look: a soft tone (16 kHz, 8 bit).
  let tone = null;
  function sentTone() {
    if (!tone) {
      const n = 0.16 * RATE, b = new Uint8Array(44 + n), v = new DataView(b.buffer), text = (at, t) => { for (let i = 0; i < t.length; i++) b[at + i] = t.charCodeAt(i); };
      text(0, "RIFF"); v.setUint32(4, 36 + n, true); text(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
      v.setUint32(24, RATE, true); v.setUint32(28, RATE, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true); text(36, "data"); v.setUint32(40, n, true);
      for (let i = 0; i < n; i++) b[44 + i] = 128 + 26 * Math.sin((2 * Math.PI * (i < n / 2 ? 660 : 880) * i) / RATE) * Math.sin((Math.PI * i) / n);
      tone = new Audio(URL.createObjectURL(new Blob([b], { type: "audio/wav" })));
    }
    tone.currentTime = 0;
    tone.play().catch(() => {}); // the page not clicked yet: no tone
  }
  const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (x) => x.toString(16).padStart(2, "0")).join("");
  // This tab's id: a reload keeps it, another tab has its own.
  const TAB = (() => {
    try { const k = "kepler.voice"; if (!sessionStorage.getItem(k)) sessionStorage.setItem(k, newId()); return sessionStorage.getItem(k); }
    catch { return newId(); }
  })();
  const canListen = () => (window.keplerApp ? !!window.keplerApp.voice : !!window.keplerCache && window.isSecureContext && !!navigator.mediaDevices?.getUserMedia);
  // The app holds one page for one voice: the chat that has it.
  let holder = null;
  let speaker = null; // the chat of this page that speaks now: its cut()

  // What plays a sentence: load(base64), play() → rejects as an audio element's does, pause(), volume(0…1), unlock().
  function pageSound(ended) {
    const player = new Audio();
    player.addEventListener("ended", () => ended(null));
    return {
      load(audio) {
        const bytes = Uint8Array.from(atob(audio), (c) => c.charCodeAt(0));
        if (player.src.startsWith("blob:")) URL.revokeObjectURL(player.src);
        player.src = URL.createObjectURL(new Blob([bytes], { type: audio.startsWith("UklGR") ? "audio/wav" : "audio/mpeg" }));
      },
      play: () => player.play(), pause: () => player.pause(), volume(v) { player.volume = v; },
      unlock() { player.src = SILENCE; player.play().catch(() => {}); },
    };
  }
  function appSound(ended) {
    const app = window.keplerApp;
    return { load: (audio) => app.sound("load", audio), async play() { app.onVoiceEnded = ended; app.sound("play"); }, pause: () => app.sound("pause"), volume: (v) => app.sound("volume", v), unlock() {} };
  }

  function mount({ el, pane, post, key, title, onSpeak, showError }) {
    const CLIENT = `${TAB}-${pane ?? 0}`;
    const button = el("voice"), bar = el("vbar"), state = el("vState"), cutB = el("vCut"), seg = el("vSeg");
    const player = (window.keplerApp?.voice ? appSound : pageSound)((error) => { if (!playing) return; if (error) showError(`Voice: ${error}`); done(); });
    let mode = null, here = false, live = false;
    let queue = [], asked = null, clips = [], playing = false, held = false, spokeAt = 0, unlocked = false; // asked: the item being said; clips: its sentences to play
    let answerDue = false, saidTo = null; // the next text is the first after a message, never skipped; the item said last
    let mic = null, opening = false, hearing = false, heard = "";

    // ── speaking ──
    function next() {
      if (playing || (!clips.length && (asked || !queue.length))) { draw(); return; }
      if (clips.length) { play(clips.shift()); return; }
      asked = queue.shift();
      post({ type: "talk", id: asked.id, after: asked.after });
      draw();
    }
    function say(id, after = null, step = false) { queue.push({ id, after, step }); next(); }
    // A sentence of it, or its end.
    function onTalk({ key: of, id, audio, error, end }) {
      if (of !== key() || asked?.id !== id) return;
      if (error) showError(`Voice: ${error}`);
      if (audio) clips.push(audio);
      if (end) asked = null;
      next();
    }
    function play(audio) {
      if (speaker && speaker !== cut) speaker();
      speaker = cut;
      onSpeak();
      player.load(audio);
      playing = true;
      if (!hearing) start(); else held = true;
      draw();
    }
    function start() {
      held = false;
      player.play().catch((e) => {
        if (e.name === "AbortError") return;
        held = true; // the page was loaded again and not clicked yet: Listen plays it
        if (e.name !== "NotAllowedError") { cut(); showError(`Voice: ${e.message}`); }
        draw();
      });
    }
    function done() { spokeAt = Date.now(); playing = held = false; next(); }
    function cut() {
      if (asked) post({ type: "talkStop" });
      if (playing) { player.pause(); spokeAt = Date.now(); }
      queue = [];
      clips = [];
      asked = null;
      playing = held = false;
      draw();
    }
    const speaking = () => (playing && !held) || Date.now() - spokeAt < TAIL_MS;

    // An item of the session's stream, and as it was before (never one of a snapshot: that was said, or is old).
    function onItem(it, before) {
      if (!mode || !here) return;
      if (it.kind === "user" && !it.queued && (!before || before.queued)) answerDue = true;
      else if (it.kind === "text" && !it.streaming && it.text?.trim() && (!before || before.streaming)) {
        queue = queue.filter((q) => !q.step); // overtaken before its turn came
        say(it.id, null, !answerDue);
        answerDue = false;
        saidTo = it.id;
      }
      else if (it.kind === "ask" && it.state === "open" && !before) { say(it.id, saidTo); saidTo = it.id; }
      else if (it.kind === "result") { if (it.ok) say(it.id, saidTo); saidTo = null; answerDue = false; }
    }

    // ── the microphone ──
    async function listen() {
      if (mic || opening) return;
      opening = true;
      draw();
      const of = key(), id = newId();
      let source = null;
      try {
        source = await (window.keplerApp ? appSource() : pageSource());
        await ask(`/api/sessions/${encodeURIComponent(of)}/listen`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, client: CLIENT }) });
        if (of !== key()) throw new Error("the chat shows another session now");
        source.parts.length = 0; // what came while Kepler got ready
        mic = { id, of, ...source };
        pump(mic);
      } catch (e) {
        source?.off();
        showError(`Hands-free: ${e.name === "NotAllowedError" ? "this page may not use the microphone (the browser's site settings)" : e.message}`);
      } finally { opening = false; draw(); }
      return !!mic;
    }
    // A microphone: { parts: { pcm: Int16Array, voice: whether Kepler spoke over it }[] as they come, more() → with the next, off() }.
    function collector() {
      const parts = [];
      let wake = null;
      return { parts, add(pcm) { parts.push({ pcm, voice: speaking() }); wake?.(); wake = null; }, more: () => new Promise((r) => { wake = r; }) };
    }
    async function pageSource() {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
      const ctx = new AudioContext({ sampleRate: RATE }), c = collector();
      // A ScriptProcessor, not a worklet: the page's policy loads no module.
      const node = ctx.createScriptProcessor(2048, 1, 1);
      node.onaudioprocess = (e) => c.add(Int16Array.from(e.inputBuffer.getChannelData(0), (v) => Math.max(-1, Math.min(1, v)) * 32767));
      ctx.createMediaStreamSource(stream).connect(node);
      node.connect(ctx.destination); // it runs only when connected; it writes silence
      await ctx.resume();
      return { ...c, off() { node.onaudioprocess = null; ctx.close(); for (const t of stream.getTracks()) t.stop(); } };
    }
    function appSource() {
      const app = window.keplerApp, c = collector();
      return new Promise((resolve, reject) => {
        const off = () => { clearTimeout(late); app.onAudio = null; hold(); };
        const late = setTimeout(() => { off(); reject(new Error("the phone's microphone did not start")); }, 5000);
        app.onAudio = (pcm, error) => {
          if (error) {
            off();
            if (mic?.parts === c.parts) { deaf(); showError(`Hands-free stopped: ${error}`); } else reject(new Error(error));
            return;
          }
          clearTimeout(late);
          c.add(pcm);
          resolve({ ...c, off });
        };
        hold("hands");
      });
    }
    // What the app is to keep going for this chat: its voice, with the microphone or without.
    let kept = "";
    function hold(want = mode && here && live ? "talk" : "") {
      if (!window.keplerApp?.voice || (want === kept && (!want || holder === hold)) || (!want && holder !== hold)) return;
      kept = want;
      holder = want ? hold : null;
      window.keplerApp.onVoiceOff = want ? off : null;
      window.keplerApp.voice(want, title() ?? "");
    }
    const off = () => { cut(); mode = null; deaf(); set(null); };
    async function ask(url, opts) {
      const res = await fetch(url, opts);
      if (res.ok) return res.json();
      throw Object.assign(new Error((await res.json().catch(() => null))?.error ?? `${res.status} ${res.statusText}`), { status: res.status });
    }
    // One piece at a time, whatever came meanwhile in it: the order holds, a slow answer only makes the next one longer.
    // After a break in the network the next audio tries again, with the last seconds only.
    async function pump(m) {
      let failing = 0;
      const url = `/api/sessions/${encodeURIComponent(m.of)}/listen/${m.id}`;
      while (mic === m) {
        if (!m.parts.length) { await m.more(); continue; }
        for (let n = m.parts.reduce((n, p) => n + p.pcm.length, 0); n > KEEP; ) n -= m.parts.shift().pcm.length;
        const voice = m.parts[0].voice, till = m.parts.findIndex((p) => p.voice !== voice);
        const parts = m.parts.splice(0, till < 0 ? m.parts.length : till);
        const pcm = new Int16Array(parts.reduce((n, p) => n + p.pcm.length, 0));
        let at = 0;
        for (const p of parts) { pcm.set(p.pcm, at); at += p.pcm.length; }
        try {
          const { events } = await ask(`${url}?speaking=${voice ? 1 : 0}`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: pcm.buffer });
          failing = 0;
          if (mic === m) for (const e of events) onHeard(e);
        } catch (e) {
          if (mic !== m) return;
          failing ||= Date.now();
          if (e.status !== 410 && Date.now() - failing < RETRY_MS) { m.parts.unshift(...parts); await m.more(); continue; }
          deaf();
          if (e.status !== 410) showError(`Hands-free stopped: ${e.message}`);
          return;
        }
      }
    }
    function deaf() {
      const m = mic;
      mic = null;
      hearing = false;
      heard = "";
      player.volume(1);
      if (m) { m.off(); fetch(`/api/sessions/${encodeURIComponent(m.of)}/listen/${m.id}`, { method: "DELETE" }).catch(() => {}); }
      if (playing && held) start();
      draw();
    }
    function onHeard(e) {
      player.volume(e.type === "maybe" ? LOW : 1);
      if (e.type === "maybe" || e.type === "echo") return;
      if (e.type === "speech") { hearing = true; heard = ""; if (playing && !held) { held = true; player.pause(); } }
      else if (e.type === "text") heard = e.text;
      else if (e.type === "error") showError(e.error);
      else {
        hearing = false;
        heard = "";
        if (e.type === "sent") sentTone();
        if (e.type !== "nothing") cut();
        else if (playing && held) start();
      }
      draw();
    }

    // ── the bar ──
    function draw() {
      const on = !!mode && live;
      button.setAttribute("aria-pressed", String(on && here));
      button.disabled = !live;
      bar.hidden = !on;
      if (!on) return;
      const ready = mode !== "hands" || mic || opening;
      const [cls, text] = !here ? ["off", "Speaks in another window or on another device"]
        : opening ? ["busy", "Getting ready to listen…"]
        : hearing ? ["hear", heard || "Hearing you…"]
        : playing ? ["speak", held ? "Ready to speak" : "Speaking"]
        : asked ? ["busy", "Summing up…"]
        : !ready ? ["off", "The microphone is off"]
        : mode === "hands" ? ["hear", "Listening"] : ["on", "Speaks the answers"];
      bar.dataset.state = cls;
      state.textContent = text;
      state.title = text;
      const act = !here ? "here" : playing && held && !hearing ? "play" : playing || asked ? "cut" : !ready ? "listen" : null;
      cutB.hidden = !act;
      cutB.dataset.act = act ?? "";
      cutB.textContent = { here: "Speak here", play: "Play", cut: "Cut off", listen: "Listen" }[act] ?? "";
      for (const b of seg.querySelectorAll("[data-voice]")) {
        b.setAttribute("aria-checked", String(b.dataset.voice === mode));
        if (b.dataset.voice === "hands") {
          b.disabled = !canListen();
          b.title = canListen() ? "The microphone stays open: pause and it is sent. “Ruhe” cuts the voice off, “Stop” stops the session" : window.keplerApp ? "Needs a newer Kepler app" : "In the browser on this computer, or in the phone's app";
        }
      }
    }
    const unlock = () => { if (!unlocked && !playing) { unlocked = true; player.unlock(); } };
    const set = (m) => { mode = m; here = !!m; post({ type: "voice", mode: m, client: CLIENT }); if (!mic) hold(); draw(); };
    const take = () => choose(!mode || (mode === "hands" && !canListen()) ? "talk" : mode);
    async function choose(m) {
      unlock();
      if (m !== "hands") { deaf(); set(m); return; }
      if (await listen()) set("hands");
    }
    // Spoken elsewhere, the headset brings it here.
    button.addEventListener("click", () => { if (mode && here) off(); else take(); });
    el("vOff").addEventListener("click", off);
    seg.addEventListener("click", (e) => { const v = e.target.closest("[data-voice]")?.dataset.voice; if (v && (v !== mode || !here)) choose(v); });
    cutB.addEventListener("click", () => {
      const act = cutB.dataset.act;
      if (act === "cut") cut();
      else if (act === "play") start();
      else if (act) take();
      draw();
    });

    return {
      client: CLIENT,
      // The session shown, or its meta as it changed. Another session: nothing of the one before is said or heard on.
      setMeta(meta, alive) {
        live = alive;
        mode = meta?.voice ?? null;
        here = !!mode && meta.voiceAt === CLIENT;
        if (mic && (mic.of !== meta?.key || !alive || !here || mode !== "hands") && !opening) deaf();
        if ((!mode || !here || !alive) && (playing || asked || queue.length)) cut();
        if (!mic && !opening) hold();
        draw();
      },
      switched() { cut(); deaf(); mode = null; hold(); answerDue = false; saidTo = null; },
      onItem, onTalk, cut, listening: () => !!mic,
    };
  }
  window.KeplerVoice = { mount };
})();
