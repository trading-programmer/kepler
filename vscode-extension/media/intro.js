// Getting to know the owner, in the orbit (assistant/introduction.js on the server): the assistant appears large — its
// mascot with a HUD (media/figure.js) flies in from its corner —, introduces itself, shows the orbit with a spotlight on each part,
// then talks with the owner: its questions spoken (where text-to-speech is set up) and shown, the owner's answers
// spoken (tap the microphone or Space, speak, tap again: the dictation the bar uses) or typed. At the end it writes
// the profile and shows it. The same overlay shows the profile later (Settings › General): read, edit, delete, talk
// again.
//
// mountIntro({ post, avatar }) → { start(), openProfile(), receive(m) → true when the message was its, active() }.
// post(m) to the host: orbit:intro { req, method, path, body } (its API, answered by orbit:introReply), orbit:keplerSpeak
// { id, text } (answered by orbit:keplerSpeech), orbit:keplerDictate { action } (orbit:keplerDictation). avatar: the
// page's window.KeplerAvatar (setState, frame).
function mountIntro({ post, avatar }) {
  const esc = (t) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  let el = null, st = null; // the overlay, and { script, voice, stage, talkId, asked, busy, speaking, dictating, profile }
  let reqN = 0, sayN = 0;
  const replies = new Map(), speeches = new Map();
  const voiceEl = new Audio();
  // A WAV of no samples, played within a click: a page may play sound only after one (the orbit opened by itself).
  const SILENCE = "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=";
  // Within that click also the voice's analyser (its level pulses the figure's glow, its waveform the HUD): an audio
  // context starts only after a click too.
  let audio = null; // { analyser, bytes }
  function unlock() {
    voiceEl.src = SILENCE;
    voiceEl.play().catch(() => {});
    if (audio || !window.AudioContext) return;
    try {
      const ctx = new AudioContext(), analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      ctx.createMediaElementSource(voiceEl).connect(analyser);
      analyser.connect(ctx.destination);
      audio = { analyser, bytes: new Uint8Array(analyser.fftSize) };
    } catch (e) { console.warn("[intro] no audio analyser:", e.message); }
  }
  const wave = () => { if (!audio || voiceEl.paused) return null; audio.analyser.getByteTimeDomainData(audio.bytes); return audio.bytes; };
  const level = () => {
    const w = wave();
    if (!w) return 0;
    let sum = 0;
    for (const b of w) sum += ((b - 128) / 128) ** 2;
    return Math.sqrt(sum / w.length);
  };
  // What the figure does now: the mascot (avatar.js) and the HUD's state line read it.
  let figureMode = "idle", hudView = null;
  function setMode(mode, text) { figureMode = mode; avatar?.setState(text ? { mode, text } : { mode }); }

  // ── the server, through the host ──
  function api(method, path, body) {
    const req = `i${++reqN}`;
    post({ type: "orbit:intro", req, method, path, body });
    return new Promise((resolve, reject) => replies.set(req, { resolve, reject }));
  }

  // ── speaking: the voice where there is one (its words as captions), else the words for as long as one reads them ──
  function say(text) {
    caption(text);
    setMode("speaking", text);
    const done = () => { setMode("idle"); };
    // Without a voice — none set up, or this one failed or may not play — the words stay as long as one reads them.
    const reading = (resolve) => setTimeout(() => { done(); resolve(); }, Math.max(2400, String(text).split(/\s+/).length * 380));
    if (!st.voice.tts) return new Promise(reading);
    const id = `intro:${++sayN}`;
    post({ type: "orbit:keplerSpeak", id, text });
    return new Promise((resolve) => speeches.set(id, (m) => {
      if (m.error || !m.audio) { reading(resolve); return; }
      voiceEl.src = `data:audio/${m.audio.startsWith("UklGR") ? "wav" : "mpeg"};base64,${m.audio}`;
      voiceEl.onended = () => { done(); resolve(); };
      voiceEl.onerror = () => { reading(resolve); };
      voiceEl.play().catch(() => { reading(resolve); });
    }));
  }
  function hush() { voiceEl.pause(); setMode("idle"); }
  function caption(text) { const c = el?.querySelector(".ki-caption"); if (c) { c.textContent = text; c.hidden = !text; } }

  // Where the figure stands: centre (its entrance and the welcome), aside left (the conversation), small in the corner
  // (the tour) — transforms only.
  function place(where) {
    const f = el.querySelector(".ki-figure"), W = f.offsetWidth, H = f.offsetHeight, vw = innerWidth, vh = innerHeight;
    const at = {
      centre: [vw / 2 - W / 2, vh * 0.42 - H / 2, 1],
      talk: [Math.max(16, vw * 0.27 - W * 0.4), vh * 0.44 - H * 0.4, 0.8],
      corner: [vw - W * 0.3 - 16, vh - H * 0.3 - 16, 0.3],
    }[where];
    f.style.transform = `translate(${at[0]}px, ${at[1]}px) scale(${at[2]})`;
    f.dataset.where = where;
  }

  // ── the overlay ──
  function open() {
    el = document.createElement("div");
    el.className = "ki";
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    el.setAttribute("aria-label", st.script.ui.title);
    el.innerHTML = `<div class="ki-dim"></div><div class="ki-spot" hidden></div>
      <div class="ki-figure"></div>
      <p class="ki-caption" aria-live="polite" hidden></p>
      <button type="button" class="ki-go" data-ki="go" hidden>${esc(st.script.ui.start)}</button>
      <section class="ki-talk" hidden><div class="ki-log"></div>
        <div class="ki-meta"><span class="ki-count"></span><button type="button" class="ki-link" data-ki="write" hidden>${esc(st.script.ui.writeNow)}</button></div>
        <div class="ki-compose"><textarea rows="3" placeholder="${esc(st.script.ui.typeHere)}"></textarea>
          ${st.voice.stt ? `<button type="button" class="ki-mic" data-ki="mic" title="${esc(st.script.ui.mic)} (Space)" aria-label="${esc(st.script.ui.mic)}"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg></button>` : ""}
          <button type="button" class="ki-send" data-ki="send">${esc(st.script.ui.send)}</button></div></section>
      <section class="ki-profile" hidden></section>
      <div class="ki-bar"><button type="button" class="ki-ghost" data-ki="skip">${esc(st.script.ui.skip)}</button><button type="button" class="ki-primary" data-ki="next" hidden>${esc(st.script.ui.next)}</button></div>`;
    document.body.append(el);
    el.addEventListener("click", onClick);
    el.querySelector("textarea").addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
    });
    document.addEventListener("keydown", onKey, true);
    addEventListener("resize", onResize);
    hudView = window.KeplerFigure.mount(el.querySelector(".ki-figure"), { avatar, level, wave, mode: () => figureMode, name: st.name ?? "" });
  }
  function close() {
    hush();
    if (st?.auto) api("POST", "/introduction/release").catch(() => {});
    if (st?.dictating) post({ type: "orbit:keplerDictate", action: "cancel" });
    hudView?.destroy();
    hudView = null;
    figureMode = "idle";
    document.removeEventListener("keydown", onKey, true);
    removeEventListener("resize", onResize);
    el?.remove();
    el = null;
    st = null;
  }
  const onResize = () => { const f = el?.querySelector(".ki-figure"); if (f?.dataset.where) place(f.dataset.where); if (st?.stage === "tour" && st.script.tour[st.tourAt]?.target !== "@wide") spot(st.tourAt); };
  function toast(text) {
    const t = document.createElement("div");
    t.className = "ki-toast";
    t.textContent = text;
    document.body.append(t);
    setTimeout(() => t.classList.add("out"), 6000);
    setTimeout(() => t.remove(), 6800);
  }
  const nextBtn = (show) => { const b = el.querySelector("[data-ki=next]"); b.hidden = !show; if (show) b.focus(); };
  let advance = null; // what Next does now

  // ── the entrance: from the mascot's corner to the centre ──
  async function entrance() {
    const f = el.querySelector(".ki-figure"), from = document.getElementById("oMascot")?.getBoundingClientRect();
    if (from?.width) {
      const S = f.offsetWidth;
      f.style.transition = "none";
      f.style.transform = `translate(${from.x + from.width / 2 - S / 2}px, ${from.y + from.height / 2 - S / 2}px) scale(${Math.max(0.15, from.width / S)})`;
      f.style.opacity = "0";
      f.getBoundingClientRect();
      f.style.transition = "";
    }
    requestAnimationFrame(() => { f.style.opacity = "1"; place("centre"); el.classList.add("in"); });
    await wait(1100);
  }
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  // ── the tour: a spotlight on each part that shows; spoken; Next or the end of its sentence goes on ──
  function spot(i) {
    const s = el.querySelector(".ki-spot"), step = st.script.tour[i], t = step && document.querySelector(step.target);
    const r = t?.getBoundingClientRect();
    if (!r?.width || !r.height) { s.hidden = true; return false; }
    const pad = 10;
    Object.assign(s.style, { left: `${r.x - pad}px`, top: `${r.y - pad}px`, width: `${r.width + 2 * pad}px`, height: `${r.height + 2 * pad}px` });
    s.hidden = false;
    placeCaption(r, pad);
    return true;
  }
  // The caption beside a spotlight (r, pad around it), placed by its real size — its words are set first: below the
  // spotlight if it fits whole, else above it, else left or right of it, else inside it along its bottom edge. Always
  // whole inside the window, 16 px from its edges (a guessed height put a tall spotlight's caption over the top edge).
  function placeCaption(r, pad) {
    const c = el.querySelector(".ki-caption"), m = 16, gap = pad + 14;
    c.classList.add("near");
    Object.assign(c.style, { left: "0px", top: "0px", bottom: "" });
    const w = c.offsetWidth, h = c.offsetHeight, x = r.x + r.width / 2 - w / 2, y = r.y + r.height / 2 - h / 2;
    const [left, top] = r.bottom + gap + h <= innerHeight - m ? [x, r.bottom + gap]
      : r.top - gap - h >= m ? [x, r.top - gap - h]
      : r.right + gap + w <= innerWidth - m ? [r.right + gap, y]
      : r.left - gap - w >= m ? [r.left - gap - w, y]
      : [x, r.bottom - h - 14];
    c.style.left = `${Math.max(m, Math.min(left, innerWidth - w - m))}px`;
    c.style.top = `${Math.max(m, Math.min(top, innerHeight - h - m))}px`;
  }
  // A step of the whole screen ("@wide": the wide-screen desk): no spotlight, the caption in the middle.
  function plainCaption() {
    el.querySelector(".ki-spot").hidden = true;
    const c = el.querySelector(".ki-caption");
    c.classList.remove("near");
    Object.assign(c.style, { left: "", top: "", bottom: "" });
  }
  async function tour() {
    st.stage = "tour";
    el.classList.add("touring");
    place("corner");
    await wait(700);
    for (let i = 0; i < st.script.tour.length && st; i++) {
      st.tourAt = i;
      const s = st.script.tour[i], wide = s.target === "@wide";
      // The desk: in it now (the orbit is wide: .stage.cockpit), or what a wide monitor would show.
      const text = wide && document.querySelector(".stage.cockpit") ? s.textWide : s.text;
      caption(text); // its words before its place: spot() places the caption by its size
      if (wide) plainCaption();
      else if (!spot(i)) continue;
      const step = new Promise((r) => { advance = r; nextBtn(true); });
      await Promise.race([say(text).then(() => wait(700)), step]);
      hush();
      if (!st) return;
    }
    if (!st) return;
    plainCaption();
    el.classList.remove("touring");
    nextBtn(false);
  }

  // ── the conversation ──
  function logLine(who, text) {
    const log = el.querySelector(".ki-log"), p = document.createElement("p");
    p.className = `ki-say ${who}`;
    p.textContent = text;
    log.append(p);
    log.scrollTop = log.scrollHeight;
    return p;
  }
  function counted() {
    el.querySelector(".ki-count").textContent = st.script.ui.question.replace("{n}", String(st.asked));
    el.querySelector("[data-ki=write]").hidden = st.answers < 3;
  }
  function composing(on) {
    el.querySelector(".ki-compose").classList.toggle("off", !on);
    el.querySelector("textarea").disabled = !on;
    if (on) el.querySelector("textarea").focus();
  }
  async function talk() {
    st.stage = "talk";
    el.querySelector(".ki-bar [data-ki=skip]").textContent = st.script.ui.later;
    place("talk");
    await say(`${st.script.talk} ${st.voice.stt ? st.script.talkVoice : st.script.talkText}`);
    if (!st) return;
    caption("");
    el.querySelector(".ki-talk").hidden = false;
    el.classList.add("talking");
    composing(false);
    setMode("thinking");
    try {
      const t = await api("POST", "/introduction/talk");
      st.talkId = t.id;
      await asks(t);
    } catch (e) {
      logLine("note", e.message);
    }
  }
  async function asks(t) {
    st.asked = t.asked;
    counted();
    logLine("assistant", t.say);
    await say(t.say);
    if (!st) return;
    caption("");
    if (t.done) return write();
    composing(true);
  }
  async function send() {
    const ta = el?.querySelector("textarea");
    const text = ta?.value.trim();
    if (!text || st.busy) return;
    ta.value = "";
    st.busy = true;
    st.answers = (st.answers ?? 0) + 1;
    logLine("owner", text);
    composing(false);
    setMode("thinking");
    caption(st.script.ui.thinking);
    try {
      await asks(await api("POST", `/introduction/talk/${encodeURIComponent(st.talkId)}`, { text }));
    } catch (e) {
      logLine("note", e.message);
      composing(true);
    }
    if (st) st.busy = false;
  }
  async function write() {
    hush();
    composing(false);
    caption(st.script.ui.writing);
    setMode("thinking");
    el.querySelector("[data-ki=write]").hidden = true;
    try {
      const { profile } = await api("POST", `/introduction/talk/${encodeURIComponent(st.talkId)}/profile`);
      st.profile = profile;
      el.querySelector(".ki-talk").hidden = true;
      el.classList.remove("talking");
      caption("");
      showProfile();
      say(st.script.thanks);
    } catch (e) {
      caption("");
      logLine("note", e.message);
      composing(true);
    }
  }
  // Tap to talk: the dictation runs on the server (the bar's); its live words fill the field, the second tap sends.
  function mic() {
    if (!st.voice.stt || st.busy) return;
    if (!st.dictating) {
      hush();
      st.dictating = "starting";
      post({ type: "orbit:keplerDictate", action: "start" });
    } else if (st.dictating === "recording") {
      st.dictating = "stopping";
      post({ type: "orbit:keplerDictate", action: "stop" });
    }
    drawMic();
  }
  function drawMic() {
    const b = el?.querySelector("[data-ki=mic]");
    if (!b) return;
    b.classList.toggle("on", !!st.dictating);
    b.setAttribute("aria-label", st.dictating ? st.script.ui.micStop : st.script.ui.mic);
    if (st.dictating === "recording") { setMode("listening"); caption(st.script.ui.listening); }
  }
  function dictated(m) {
    const ta = el.querySelector("textarea");
    if (m.state === "recording") st.dictating = "recording";
    if (m.state === "live" && m.text) ta.value = m.text;
    if (m.state === "idle") {
      const stopped = st.dictating === "stopping";
      st.dictating = null;
      setMode("idle");
      caption("");
      if (m.text) ta.value = m.text;
      if (m.error) logLine("note", m.error);
      if (stopped && ta.value.trim()) send();
    }
    drawMic();
  }

  // ── the profile: shown after the conversation, or opened from the settings; edited, deleted, talked again ──
  function md(text) {
    return String(text).split(/\n{2,}/).map((block) => {
      const lines = block.split("\n");
      if (/^#{1,6}\s/.test(lines[0])) return `<h3>${esc(lines[0].replace(/^#+\s*/, ""))}</h3>${lines.length > 1 ? md(lines.slice(1).join("\n")) : ""}`;
      if (lines.every((l) => /^\s*[-*]\s/.test(l))) return `<ul>${lines.map((l) => `<li>${esc(l.replace(/^\s*[-*]\s+/, ""))}</li>`).join("")}</ul>`;
      return `<p>${esc(block).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")}</p>`;
    }).join("");
  }
  function showProfile(editing = false) {
    st.stage = "profile";
    const box = el.querySelector(".ki-profile"), u = st.script.ui;
    place("corner");
    el.classList.add("profiling");
    el.querySelector(".ki-bar").hidden = true;
    box.hidden = false;
    box.innerHTML = `<h2>${esc(u.profileTitle)}</h2>
      ${editing ? `<textarea class="ki-edit" rows="18">${esc(st.profile?.text ?? "")}</textarea><p class="ki-hint">${esc(u.editHint)}</p>`
        : st.profile ? `<div class="ki-md">${md(st.profile.text)}</div>` : `<p class="ki-hint">${esc(u.noProfile)}</p>`}
      <div class="ki-acts">
        ${editing ? `<button type="button" class="ki-primary" data-ki="save">${esc(u.save)}</button>`
          : `<button type="button" class="ki-primary" data-ki="close">${esc(u.done)}</button>${st.profile ? `<button type="button" class="ki-ghost" data-ki="edit">${esc(u.edit)}</button>` : ""}`}
        <button type="button" class="ki-ghost" data-ki="again">${esc(st.profile ? u.again : u.start)}</button>
        ${st.profile && !editing ? `<button type="button" class="ki-ghost danger" data-ki="delete">${esc(u.delete)}</button>` : ""}
      </div>`;
    (box.querySelector("textarea") ?? box.querySelector(".ki-primary"))?.focus();
  }

  // ── what the buttons do ──
  async function onClick(e) {
    const b = e.target.closest("[data-ki]");
    if (!b || !st) return;
    const what = b.dataset.ki;
    if (what === "next" || what === "go") { const a = advance; advance = null; nextBtn(false); a?.(); }
    else if (what === "skip") skip();
    else if (what === "send") send();
    else if (what === "mic") mic();
    else if (what === "write") write();
    else if (what === "close") close();
    else if (what === "edit") showProfile(true);
    else if (what === "save") {
      try {
        st.profile = (await api("PUT", "/introduction/profile", { text: el.querySelector(".ki-edit").value })).profile;
        showProfile();
      } catch (err) { el.querySelector(".ki-hint").textContent = err.message; }
    } else if (what === "delete") {
      await api("DELETE", "/introduction/profile");
      toast(st.script.ui.deleted);
      close();
    } else if (what === "again") {
      const script = st.script, voice = st.voice, name = st.name;
      close();
      run({ script, voice, from: "talk", name });
    }
  }
  // Skipped (or Esc): the default holds; said once where it can be caught up on. In the middle of a conversation the
  // answers so far are not kept.
  async function skip() {
    const s = st;
    if (!s.profile && s.auto) await api("POST", "/introduction/skip").catch(() => {});
    const text = s.script.skipped;
    close();
    toast(text);
  }
  function onKey(e) {
    if (!st) return;
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); if (st.stage === "profile") close(); else skip(); return; }
    // Space speaks, where no field takes it.
    if (e.code === "Space" && st.stage === "talk" && st.voice.stt && !/^(TEXTAREA|INPUT)$/.test(document.activeElement?.tagName ?? "")) {
      e.preventDefault();
      e.stopPropagation();
      mic();
    }
  }

  // Before it speaks: a click (Let's go), which also lets the page play sound — the orbit opened by itself had none.
  function ready() {
    setMode("idle");
    caption(st.script.ui.ready);
    const go = el.querySelector("[data-ki=go]");
    go.hidden = false;
    go.focus();
    return new Promise((resolve) => { advance = () => { unlock(); go.hidden = true; caption(""); resolve(); }; });
  }

  // ── the whole: entrance, a click to begin, welcome, tour, conversation (from: "talk" starts there) ──
  async function run({ script, voice, from = "start", auto = false, name = "" }) {
    st = { script, voice, stage: "appear", asked: 0, answers: 0, auto, name };
    open();
    await entrance();
    if (!st) return;
    await ready();
    if (!st) return;
    if (from === "start") {
      for (const line of script.welcome) { await say(line); if (!st) return; await wait(250); }
      await tour();
      if (!st) return;
    }
    await talk();
  }

  return {
    // auto: the orbit's own after the setup (skipping it then is remembered); else the owner's (Settings).
    async start({ auto = false } = {}) {
      if (st) return;
      const s = await api("GET", "/introduction");
      if (auto && !s.due) return;
      // By itself on one page only (the orbit may be open in VS Code and a browser at once).
      if (auto && !(await api("POST", "/introduction/claim")).ok) return;
      run({ script: s.script, voice: s.voice, auto, name: s.assistant });
    },
    async openProfile() {
      if (st) return;
      const s = await api("GET", "/introduction");
      st = { script: s.script, voice: s.voice, stage: "profile", profile: s.profile, name: s.assistant };
      open();
      el.classList.add("in");
      el.querySelector(".ki-figure").style.opacity = "1";
      showProfile();
    },
    receive(m) {
      if (m.type === "orbit:introReply") {
        const r = replies.get(m.req);
        if (!r) return true;
        replies.delete(m.req);
        if (m.error) r.reject(new Error(m.error)); else r.resolve(m.data);
        return true;
      }
      if (m.type === "orbit:keplerSpeech" && String(m.id ?? "").startsWith("intro:")) {
        const f = speeches.get(m.id);
        speeches.delete(m.id);
        f?.(m);
        return true;
      }
      if (m.type === "orbit:keplerDictation" && st?.dictating) { dictated(m); return true; }
      return false;
    },
    active: () => !!st,
  };
}
