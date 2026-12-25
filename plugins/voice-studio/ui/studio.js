// The Voice studio's face: a recording in, whom to take, which version, a little polish, a name. KeplerVoiceStudio.mount(root)
// draws it anywhere — as the station in the orbit, and on a page of its own (page.html), which the setup opens. All it
// knows comes from the plugin's routes; everything under .vst.
(() => {
  const BASE = "/api/plugins/voice-studio", PLUGIN = "voice-studio";
  const ICON = '<svg width="20" height="20" viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round" aria-hidden="true"><path d="M10 28v8M20 20v24M30 10v44M40 22v20M50 16v32M58 28v8"/></svg>';
  const PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15l13-7.5z"/></svg>', PAUSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>';
  const PROMPTS = ["What did you do yesterday, from morning to evening?", "Tell me about the best trip you ever took.", "What annoys you every single day?", "Explain your job to a ten-year-old."];
  const PACES = [[0.86, "Slow"], [0.93, "Calm"], [1, "As it is"], [1.08, "Quick"]], GUIDES = [[1.5, "Freer"], [2, "Balanced"], [2.6, "Stricter"]];
  const STEPS = ["Recording", "Pick", "Polish", "Name"], STEP_OF = { needs: 0, bring: 0, listen: 0, who: 1, pick: 1, polish: 2, name: 3, done: 4 };
  const esc = (t) => String(t ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const again = (name) => `<button type="button" class="vst-b bare" data-act="fresh">${name}</button>`;

  const segment = (name, label, list, chosen) => `<div class="vst-knob"><b>${label}</b><div class="vst-seg" data-el="${name}" role="group" aria-label="${label}">${
    list.map(([v, text]) => `<button type="button" data-value="${v}" aria-pressed="${v === chosen}">${text}</button>`).join("")}</div>`;
  const MARKUP = `
  <ol class="vst-way" aria-label="Steps">${STEPS.map((s) => `<li>${s}</li>`).join("")}</ol>
  <section data-screen="needs"><h1>Before the first voice</h1><p data-el="needsText"></p><div class="vst-box" data-el="needsList"></div><p class="vst-err" data-el="needsErr" role="alert"></p>
    <button type="button" class="vst-b main" data-act="fetch">Get it all</button></section>
  <section data-screen="bring"><h1>Make your own voice</h1><p>Give me a recording or a video of someone talking. I find the best seconds in it and build the voice. Nothing leaves this computer.</p>
    <label class="vst-tick"><input type="checkbox" data-el="consent"><span>This is my own voice, or the person said I may use it.</span></label>
    <div class="vst-two"><button type="button" class="vst-b main" data-act="record">Record now</button>
      <label class="vst-b vst-file"><input type="file" data-el="file" accept="audio/*,video/*,.m4a,.mp3,.wav,.ogg,.opus,.flac,.mp4,.mov,.webm,.mkv">Choose a sound or video file</label></div>
    <div class="vst-box" data-el="recording" hidden><p class="vst-talk" data-el="prompt"></p><p class="vst-say"><span data-el="clock">0:00</span><small>A minute is best.</small></p><button type="button" class="vst-b main" data-act="stop">Done talking</button></div>
    <p class="vst-err" data-el="bringErr" role="alert"></p>
    <div class="vst-box"><h2>What works well</h2><ul class="vst-tips"><li class="y">One person, about a minute, in a quiet room.</li><li class="y">Just talking, as if to a friend. Tell what you did yesterday.</li><li class="n">Reading aloud. The voice will sound like reading, always.</li><li class="n">Loud music or people talking over each other.</li></ul></div></section>
  <section data-screen="listen"><h1>Listening to your recording</h1><p data-el="listenName"></p>
    <div class="vst-box"><div class="vst-wave tall" data-el="waveAll" aria-hidden="true"></div><div class="vst-bar" data-el="up"><i></i></div><p class="vst-say" role="status"><i class="vst-spin"></i><span data-el="note"></span></p></div></section>
  <section data-screen="who"><h1>Who should it be?</h1><p>I hear several people. Listen, and pick the one you want.</p><p class="vst-err" data-el="whoErr" role="alert"></p><div class="vst-cards" data-el="people"></div>${again("Start over with another recording")}</section>
  <section data-screen="pick"><h1>Which one do you like?</h1><p>All of them come from your recording and say the same thing. Trust your ear.</p>
    <div class="vst-box"><div class="vst-wave tall" data-el="waveFound" aria-hidden="true"></div><small data-el="found"></small></div>
    <div class="vst-cards" data-el="takes"></div><button type="button" class="vst-b" data-act="other" data-el="other" hidden>Someone else from this recording</button>${again("Start over with another recording")}</section>
  <section data-screen="polish"><h1>A little polish</h1><p>Change something, make a new version, and keep the one that sounds best.</p>
    <div class="vst-cards" data-el="versions"></div>
    <div class="vst-box">${segment("pace", "Speed", PACES, 1)}</div>${segment("guide", "Way of talking", GUIDES, 2)}<small>Freer sounds more alive, stricter stays closer to the recording. If it trembles, go freer.</small></div>
      <label class="vst-tick"><input type="checkbox" data-el="clean" checked><span>Take out the hiss</span></label>
      <label class="vst-knob"><b>Let it say</b><textarea data-el="text" maxlength="300" rows="2"></textarea></label>
      <button type="button" class="vst-b" data-act="again">Make a new version</button><p class="vst-err" data-el="polishErr" role="alert"></p></div>
    <button type="button" class="vst-b main" data-act="toName" data-el="toName">This is it</button><button type="button" class="vst-b bare" data-act="toPick">Back to the others</button></section>
  <section data-screen="name"><h1>What is it called?</h1><p>You find it under this name in Kepler.</p><input type="text" data-el="name" maxlength="30" autocomplete="off" aria-label="Name of the voice" placeholder="Anna">
    <p class="vst-err" data-el="nameErr" role="alert"></p><button type="button" class="vst-b main" data-act="keep">Add it to Kepler</button><button type="button" class="vst-b bare" data-act="toPolish">Back to polishing</button></section>
  <section data-screen="done"><h1 data-el="doneTitle"></h1><p data-el="doneText">Every session can speak with it: tap the voice next to the model there.</p><div class="vst-cards" data-el="final"></div>
    <button type="button" class="vst-b main" data-act="use" data-el="use">Let Kepler speak with it</button><p class="vst-err" data-el="doneErr" role="alert"></p><button type="button" class="vst-b" data-act="fresh">Make another voice</button><button type="button" class="vst-b bare" data-act="undo">Take it out of Kepler again</button></section>`;

  // from: "setup" — the one who opened it goes back there and picks the voice there.
  function mount(root, { from = null } = {}) {
    root.innerHTML = `<div class="vst">${MARKUP}</div>`;
    const top = root.firstElementChild, $ = (name) => top.querySelector(`[data-el="${name}"]`);
    const KEY = "kepler.voice-studio"; // the project at work, so a page loaded again goes on
    let id = null, s = null, needs = null, screen = null, chosen = null, choosing = false, timer = 0, recorder = null, playing = null;
    const down = new Set(), player = new Audio();
    try { id = localStorage.getItem(KEY); } catch { /* storage off: it starts anew */ }
    const remember = (v) => { id = v; try { if (v) localStorage.setItem(KEY, v); else localStorage.removeItem(KEY); } catch { /* storage off */ } };

    async function ask(url, method = "GET", body) {
      const r = await fetch(url.startsWith("/api") ? url : BASE + url, { method, ...(body && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw Object.assign(new Error(j.error ?? "No answer from Kepler."), { status: r.status });
      return j;
    }
    const project = (what = "", method, body) => ask(`/projects/${id}${what}`, method, body);
    // An action whose failure is said in its place.
    const trying = async (where, fn) => { $(where).textContent = ""; try { await fn(); } catch (e) { $(where).textContent = e.message; } };

    function show(name) {
      screen = name;
      for (const x of top.querySelectorAll("[data-screen]")) x.hidden = x.dataset.screen !== name;
      [...top.querySelector(".vst-way").children].forEach((li, i) => { li.className = i < STEP_OF[name] ? "was" : i === STEP_OF[name] ? "now" : ""; });
      top.scrollIntoView({ block: "start" });
      draw();
    }

    // ── drawing ──
    const put = (el, html) => { if (el.dataset.html !== html) { el.innerHTML = html; el.dataset.html = html; } }; // what plays stays in place
    const bars = (list, lit = () => "") => list.map((v, i) => `<i class="${lit(i)}" style="height:${Math.max(5, v * 100)}%"></i>`).join("");
    const nameIn = (list, v) => list.find(([x]) => x === v)?.[1].toLowerCase();
    function about(t) {
      if (t.seconds && !t.clip) return `${t.seconds} s of good talking`;
      const clip = s.clips.find((c) => c.id === t.clip), twice = s.clips.some((c) => c.id === `${t.clip}v`);
      if (!t.round) return [clip?.is, clip?.apart ? "music taken out" : twice ? "as it is" : null].filter(Boolean).join(", ");
      return [t.pace === 1 ? null : nameIn(PACES, t.pace), t.guide === 2 ? null : nameIn(GUIDES, t.guide), t.clean ? null : "with hiss"].filter(Boolean).join(", ") || "as it was";
    }
    function card(t, title, { under = "", on = false, off = false } = {}) {
      const ready = !t.state || t.state === "ready";
      const what = ready ? `<div class="vst-wave" aria-hidden="true">${bars(t.peaks)}</div>` : t.state === "failed" ? `<span class="vst-err">${esc(t.error)}</span>`
        : `<span class="vst-say"><i class="vst-spin"></i>${s.warming ? "Starting the voice, half a minute" : t.state === "speaking" ? "Speaking…" : "In line"}</span>`;
      return `<div class="vst-card${on ? " on" : ""}${off ? " off" : ""}" data-sound="${esc(t.id)}"><button type="button" class="vst-play" data-act="play" ${ready ? "" : "disabled"} aria-label="Play">${PLAY}</button>
        <div><div class="vst-name">${esc(title)}<small>${esc(about(t))}</small></div>${what}</div>${under ? `<div class="vst-under">${under}</div>` : ""}</div>`;
    }
    const small = (act, value, text, more = "") => `<button type="button" class="vst-b small" data-act="${act}" data-of="${esc(value)}"${more}>${text}</button>`;
    const inside = (t) => s.clips.some((c) => t >= c.from && t <= c.to);
    const drawing = {
      needs() {
        $("needsText").textContent = needs.support.ok === false ? `${needs.support.detail}. Without one a voice of your own cannot speak here.` : needs.ffmpeg
          ? "I need a few things, all free, all staying on this computer. You can leave this page meanwhile." : "First install ffmpeg, it opens your recordings, and restart Kepler. Then come back.";
        put($("needsList"), needs.parts.map((p) => `<div class="vst-need${p.ready ? " ok" : ""}"><span>${esc(p.label)}</span><small>${p.ready ? "there" : p.mb >= 1000 ? `about ${Math.round(p.mb / 1000)} GB` : `${p.mb} MB`}</small>${
          !p.ready && needs.fetching ? `<div class="vst-bar"><i style="width:${Math.round(p.done * 100)}%"></i></div>${p.note ? `<small>${esc(p.note)}</small>` : ""}` : ""}</div>`).join(""));
        $("needsErr").textContent = needs.error ?? "";
        const b = top.querySelector('[data-act="fetch"]');
        b.disabled = needs.fetching || needs.support.ok === false || !needs.ffmpeg;
        b.textContent = needs.fetching ? "Getting it…" : "Get it all";
      },
      listen() {
        put($("waveAll"), bars(s.peaks ?? []));
        $("waveAll").hidden = !s.peaks;
        $("note").textContent = s.note || "Almost there";
        $("listenName").textContent = s.name;
      },
      who() {
        $("whoErr").textContent = choosing ? "" : s.note;
        put($("people"), s.people.map((p, i) => card(p, `Person ${i + 1}`, { under: `<span></span>${small("who", p.id, "This one")}` })).join(""));
      },
      pick() {
        $("other").hidden = s.people.length < 2;
        put($("waveFound"), bars(s.peaks, (i) => (inside(((i + 0.5) / s.peaks.length) * s.seconds) ? "in" : "")));
        $("found").textContent = [`I picked ${s.clips.filter((c) => !c.apart).length} places from ${s.said} seconds of talking.`, ...s.notes].join(" ");
        put($("takes"), s.takes.filter((t) => !t.round).map((t) => card(t, `Voice ${parseInt(t.clip.slice(1), 10)}`, { off: down.has(t.id), under: t.state === "ready"
          ? `<span><button type="button" class="vst-b small" data-act="down" data-of="${t.id}" aria-pressed="${down.has(t.id)}" aria-label="Not this one">👎</button>${small("original", t.clip, "Hear the original")}</span>${small("take", t.id, "Take this one")}` : "" })).join(""));
      },
      polish() {
        const t = s.takes.find((x) => x.id === chosen), list = s.takes.filter((x) => x.clip === t?.clip);
        put($("versions"), list.map((x, i) => card(x, i ? `Version ${i + 1}` : "Your pick", { on: x.id === chosen, under: x.state === "ready" && list.length > 1
          ? `<small>${esc(x.text.length > 60 ? `${x.text.slice(0, 60)}…` : x.text)}</small>${small("choose", x.id, x.id === chosen ? "Chosen" : "Choose", ` aria-pressed="${x.id === chosen}"`)}` : "" })).join(""));
        $("toName").disabled = t?.state !== "ready";
      },
      done() {
        const t = s.takes.find((x) => x.id === s.saved.take);
        $("doneTitle").textContent = `${s.saved.label} is ready`;
        put($("final"), t ? card(t, s.saved.label) : "");
        if (from === "setup") { $("doneText").textContent = "Close this page and pick it in the setup."; $("use").hidden = true; }
      },
    };
    function draw() { if (screen === "needs" ? needs : s) drawing[screen]?.(); mark(); }

    // ── hearing ──
    function play(sound) {
      if (playing === sound && !player.paused) { player.pause(); return; }
      if (playing !== sound) { player.src = `${BASE}/projects/${id}/${sound}.wav`; playing = sound; }
      player.play().catch(() => {}); // another one was started before it began
    }
    function mark() {
      for (const el of top.querySelectorAll("[data-sound]")) {
        const on = playing === el.dataset.sound, going = on && !player.paused, b = el.querySelector(".vst-play"), part = on && player.duration ? player.currentTime / player.duration : 0;
        if (b.dataset.on !== String(going)) { b.dataset.on = going; b.innerHTML = going ? PAUSE : PLAY; b.setAttribute("aria-label", going ? "Pause" : "Play"); }
        el.querySelectorAll(".vst-wave i").forEach((i, n, all) => i.classList.toggle("past", on && n / all.length < part));
      }
    }
    for (const e of ["play", "pause", "ended", "timeupdate"]) player.addEventListener(e, mark);

    // ── following the server ──
    async function look() {
      clearTimeout(timer);
      if (!top.isConnected) return;
      if (!id) { await lookNeeds(); return; }
      try { s = await project(); } catch (e) { if (e.status === 404) fresh(); else timer = setTimeout(look, 3000); return; }
      if (s.step === "failed") { const why = s.note; fresh(why); return; }
      if (s.step === "listening") { if (screen !== "listen") show("listen"); else draw(); }
      else if (s.step === "who" && screen !== "who") show("who");
      else if (s.step === "pick" && [null, "bring", "listen", ...(choosing ? [] : ["who"])].includes(screen)) show("pick");
      else if (s.step === "done" && screen !== "done") show("done");
      else draw();
      if (s.step === "listening" || s.takes.some((t) => t.state === "waiting" || t.state === "speaking")) timer = setTimeout(look, 900);
    }
    async function lookNeeds() {
      try { needs = await ask("/needs"); } catch { timer = setTimeout(look, 3000); return; }
      if (needs.ready && needs.ffmpeg) { if (screen !== "bring") show("bring"); return; }
      if (screen !== "needs") show("needs"); else draw();
      if (needs.fetching || needs.support.ok === null) timer = setTimeout(look, 1500);
    }
    function fresh(why = "") {
      player.pause();
      playing = s = chosen = null;
      choosing = false;
      remember(null);
      $("file").value = "";
      screen = null;
      lookNeeds().then(() => { $("bringErr").textContent = why; });
    }

    // ── a recording in ──
    const allowed = () => { if ($("consent").checked) return true; $("bringErr").textContent = "First tick the box above: only a voice you may use."; $("consent").focus(); return false; };
    function send(blob, name) {
      s = { name, note: "Sending it", people: [], clips: [], takes: [], notes: [] };
      $("up").hidden = false;
      show("listen");
      const x = new XMLHttpRequest(), lost = (why) => { $("up").hidden = true; fresh(why); };
      x.open("POST", `${BASE}/projects?consent=1&name=${encodeURIComponent(name)}`);
      x.upload.onprogress = (e) => { if (e.lengthComputable) $("up").firstElementChild.style.width = `${(e.loaded / e.total) * 100}%`; };
      x.onerror = () => lost("That did not get through. Try again.");
      x.onload = () => {
        let j = {};
        try { j = JSON.parse(x.responseText); } catch { /* said below */ }
        if (x.status !== 200) { lost(j.error ?? "That did not get through. Try again."); return; }
        $("up").hidden = true;
        remember(j.id);
        look();
      };
      x.send(blob);
    }
    async function record() {
      if (!allowed()) return;
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) { $("bringErr").textContent = "This page may use the microphone only on the computer Kepler runs on. Choose a file instead."; return; }
      let stream;
      try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true } }); } catch { $("bringErr").textContent = "I may not use the microphone. Allow it for this page, or choose a file."; return; }
      const got = [], began = Date.now();
      recorder = new MediaRecorder(stream);
      const tick = setInterval(() => { const n = Math.floor((Date.now() - began) / 1000); $("clock").textContent = `${Math.floor(n / 60)}:${String(n % 60).padStart(2, "0")}`; }, 250);
      recorder.ondataavailable = (e) => got.push(e.data);
      recorder.onstop = () => { clearInterval(tick); for (const t of stream.getTracks()) t.stop(); $("recording").hidden = true; send(new Blob(got), "Your recording"); };
      recorder.start();
      $("bringErr").textContent = "";
      $("prompt").textContent = PROMPTS[Math.floor(Math.random() * PROMPTS.length)];
      $("recording").hidden = false;
    }
    $("file").addEventListener("click", (e) => { if (!allowed()) e.preventDefault(); });
    $("file").addEventListener("change", () => { const f = $("file").files[0]; if (f) send(f, f.name); });

    const picked = (name) => Number($(name).querySelector('[aria-pressed="true"]').dataset.value);
    const acts = {
      fetch: () => trying("needsErr", async () => { needs = await ask("/needs", "POST"); draw(); look(); }),
      record, stop: () => recorder?.stop(), fresh: () => { if (id && s?.step !== "done") project("", "DELETE").catch(() => {}); fresh(); },
      play: (b) => play(b.closest("[data-sound]").dataset.sound),
      original: (b) => play(b.dataset.of),
      down: (b) => { if (!down.delete(b.dataset.of)) down.add(b.dataset.of); draw(); },
      who: (b) => trying("whoErr", async () => { player.pause(); await project("/who", "POST", { who: b.dataset.of }); choosing = false; s.step = "listening"; s.note = ""; show("listen"); look(); }),
      other: () => { player.pause(); choosing = true; show("who"); },
      take: (b) => { chosen = b.dataset.of; $("text").value = s.takes.find((t) => t.id === chosen).text; show("polish"); },
      choose: (b) => { chosen = b.dataset.of; draw(); },
      again: () => trying("polishErr", async () => { await project("/takes", "POST", { clip: s.takes.find((t) => t.id === chosen).clip, pace: picked("pace"), guide: picked("guide"), clean: $("clean").checked, text: $("text").value }); await look(); $("versions").lastElementChild?.scrollIntoView({ block: "center", behavior: "smooth" }); }),
      toPick: () => show("pick"), toPolish: () => show("polish"), toName: () => { show("name"); $("name").focus(); },
      keep: () => trying("nameErr", async () => { s = await project("/voice", "POST", { take: chosen, name: $("name").value }); show("done"); }),
      undo: () => trying("doneErr", async () => { s = await project("/voice", "DELETE"); show("pick"); }),
      use: () => trying("doneErr", async () => { await ask("/api/settings", "PATCH", { changes: { "voice.tts.provider": "local", "voice.tts.localVoice": s.saved.id } }); $("use").textContent = "Kepler speaks with it now"; $("use").disabled = true; }),
    };
    top.addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (b?.dataset.act) acts[b.dataset.act](b);
      else if (b?.dataset.value) for (const o of b.parentElement.children) o.setAttribute("aria-pressed", String(o === b));
    });
    $("name").addEventListener("keydown", (e) => { if (e.key === "Enter") acts.keep(); });
    look();
    return { render: look };
  }
  window.KeplerVoiceStudio = { mount };

  const K = window.KeplerOrbit;
  if (!K || window.keplerApp) return; // on its own page; not in the phone's app: a voice is made at the computer
  K.registerStation({ plugin: PLUGIN, id: "studio", title: "Voice studio", icon: ICON, mount: (root) => {
    if (window.keplerCache) return mount(root);
    // A VS Code webview may not ask the server itself: the page opens in the browser.
    root.innerHTML = '<div class="vst"><h1>Voice studio</h1><p>Make your own voice out of a recording. This one needs a browser.</p><button type="button" class="vst-b main">Open it in the browser</button></div>';
    root.querySelector("button").addEventListener("click", () => K.open(`${BASE}/`));
    return { render() {} };
  } });
})();
