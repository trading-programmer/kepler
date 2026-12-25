// The Voice studio in the phone's app: who speaks for this Kepler, and a voice of one's own from a minute of talking. The
// phone is the hand and the ear, the computer does the work: a recording goes there, the phone may be put away, and the
// voices are picked by ear. One thing per screen, the next step under the thumb; everything under .vsp. A line in the
// Kepler's sheet leads here, a line under its name says what is in the making. At the computer: ui/studio.js.
(() => {
  const K = window.KeplerOrbit, app = window.keplerApp;
  if (!K || !app) return;
  const BASE = "/api/plugins/voice-studio", PLUGIN = "voice-studio";
  const RATE = 48_000, LEAST_S = 10, BEST_S = 60, MOST_S = 300, QUIET = 0.012;
  const ASKS = ["What did you do yesterday, from morning to evening?", "Tell me about the best trip you ever took.", "What annoys you every single day?", "Explain your job to a ten-year-old."];
  const PACES = [0.86, 0.93, 1, 1.08], GUIDES = [1.5, 2, 2.6];
  const esc = (t) => String(t ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const svg = (d, full = false) => `<svg viewBox="0 0 24 24" class="${full ? "vsp-full" : "vsp-line"}" aria-hidden="true">${d}</svg>`;
  const I = {
    play: svg('<path d="M7 4.5v15l13-7.5z"/>', true), pause: svg('<path d="M6 5h4v14H6zM14 5h4v14h-4z"/>', true), next: svg('<path d="M5 5v14l10-7zM16.5 5h3v14h-3z"/>', true),
    mic: svg('<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>'), nomic: svg('<path d="M9 6a3 3 0 0 1 6 0v5M15 14a3 3 0 0 1-6-2.500V9M5.500 11a6.500 6.500 0 0 0 10.800 4.900M18.500 11a6 6 0 0 1-.5 2.400M12 17.500V21M4 3l16 18"/>'),
    check: svg('<path d="m5 12.500 4.500 4.500L19 7.500"/>'), plus: svg('<path d="M12 5v14M5 12h14"/>'), cross: svg('<path d="M6 6l12 12M18 6 6 18"/>'), pen: svg('<path d="M4 20h4L19 9l-4-4L4 16zM13 7l4 4"/>'),
    lock: svg('<rect x="5" y="11" width="14" height="9" rx="2.500"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>'), moon: svg('<path d="M20 14.500A8.500 8.500 0 1 1 9.500 4a7 7 0 0 0 10.500 10.500z"/>'), down: svg('<path d="M12 4v11m-5-4.500 5 5 5-5M5 20h14"/>'),
    file: svg('<path d="M13.500 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8.500zM13.500 3v5.500H19M9.500 14v2M12 12.500v5M14.500 14v2"/>'), other: svg('<path d="M4 12a8 8 0 0 1 13.700-5.700L20 8.500M20 4v4.500h-4.500M20 12a8 8 0 0 1-13.700 5.700L4 15.500M4 20v-4.500h4.500"/>'),
  };

  async function ask(url, method = "GET", body) {
    let r;
    try { r = await fetch(url.startsWith("/api") ? url : BASE + url, { method, ...(body && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) }); } catch { throw Object.assign(new Error("Your computer does not answer right now."), { away: true }); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error ?? "Your computer had no answer."), { status: r.status });
    return j;
  }

  // ── a recording not sent yet: kept on the phone until the computer has it ──
  const kept = (mode, use) => new Promise((resolve, reject) => {
    const open = indexedDB.open("kepler-voice-studio", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("recordings");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result, t = db.transaction("recordings", mode), r = use(t.objectStore("recordings"));
      t.oncomplete = () => { db.close(); resolve(r?.result ?? null); };
      t.onerror = () => { db.close(); reject(t.error); };
    };
  });
  const keepJob = (job) => kept("readwrite", (s) => s.put(job, "one")), keptJob = () => kept("readonly", (s) => s.get("one")), dropJob = () => kept("readwrite", (s) => { s.delete("one"); });

  // The samples as a WAV, 16 bit and mono.
  function wavOf(pieces, samples) {
    const head = new DataView(new ArrayBuffer(44)), text = (at, t) => [...t].forEach((c, i) => head.setUint8(at + i, c.charCodeAt(0)));
    text(0, "RIFF"); head.setUint32(4, 36 + samples * 2, true); text(8, "WAVEfmt "); head.setUint32(16, 16, true); head.setUint16(20, 1, true); head.setUint16(22, 1, true);
    head.setUint32(24, RATE, true); head.setUint32(28, RATE * 2, true); head.setUint16(32, 2, true); head.setUint16(34, 16, true); text(36, "data"); head.setUint32(40, samples * 2, true);
    return new Blob([head, ...pieces], { type: "audio/wav" });
  }
  const tongue = (code) => { try { return code ? new Intl.DisplayNames(["en"], { type: "language" }).of(code.slice(0, 2)) : ""; } catch { return ""; } };
  const clockOf = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s) % 60).padStart(2, "0")}`;
  const nameOf = (called) => (called ? `${called}'s voice` : "Your new voice");

  function mount(root, api) {
    root.innerHTML = '<div class="vsp"><div class="vsp-bar"></div><div class="vsp-main"></div><div class="vsp-dock"></div><div class="vsp-scrim" hidden><div class="vsp-sheet" role="dialog"></div></div><input type="file" accept="audio/*,video/*" hidden></div>';
    const top = root.firstElementChild, [bar, main, dock, scrim, picker] = top.children, sheet = scrim.firstElementChild;
    const $ = (s) => top.querySelector(s), who = () => api.who();
    let shown = false, screen = null, timer = 0, lost = false, asked = 0;
    let voices = null, needs = null, makes = line.makes, heard = null; // heard: the voice, the person or the version last tapped
    let id = null, s = null, called = "", written = "", without = true, person = null; // the voice in the making; written: its name as the page came up; without: the music
    let tick = false, instead = null; // instead: the one a new recording takes the place of
    let tune = null; // the polish: { list: [take ids], at, text, making: a word | null, error }
    let job = null, sending = null, saving = false; // a recording on its way: { blob, name, seconds, called }
    let rec = null; // { pieces, samples, bars, last: how loud lately }
    let sheetBack = null; // what a tap beside the sheet does

    // ── hearing: one player; a sound is fetched before it is wanted where it can be ──
    const player = new Audio(), sounds = new Map();
    let now = null, frame = 0; // now: { key, ready, text }
    const soundOf = (key, load) => { if (!sounds.has(key)) { const p = load().then((b) => URL.createObjectURL(b)); p.catch(() => sounds.delete(key)); sounds.set(key, p); } return sounds.get(key); };
    const wavAt = (of, name) => async () => { const r = await fetch(`${BASE}/projects/${of}/${name}.wav`); if (!r.ok) throw new Error("This one cannot be heard right now."); return r.blob(); };
    const project = (name) => [`${id}/${name}`, wavAt(id, name)];
    const helloOf = (voice) => [`hello/${voice}`, async () => { const { text, audio } = await ask(`/hello?voice=${encodeURIComponent(voice)}`); said.set(voice, text); return new Blob([Uint8Array.from(atob(audio), (c) => c.charCodeAt(0))], { type: "audio/wav" }); }];
    const said = new Map();
    function hush() { player.pause(); now = null; }
    async function hear([key, load], { again = false } = {}) {
      if (now?.key === key && now.ready && !again) { if (player.paused) player.play().catch(() => {}); else player.pause(); return; }
      if (now?.key === key && !now.ready) return;
      player.pause();
      const it = now = { key, ready: false };
      paint();
      try {
        const url = await soundOf(key, load);
        if (now !== it) return;
        it.ready = true;
        player.src = url;
        await player.play();
      } catch (e) {
        if (now !== it) return;
        if (!it.ready) { now = null; note(e.message); }
        paint();
      }
    }
    const going = (key) => now?.key === key && (!now.ready || !player.paused);
    function paint() {
      cancelAnimationFrame(frame);
      const at = now?.ready && player.duration ? player.currentTime / player.duration : 0;
      for (const w of top.querySelectorAll("[data-wave]")) w.style.setProperty("--p", now?.key === w.dataset.wave ? `${at * 100}%` : "0%");
      for (const b of top.querySelectorAll("[data-round]")) {
        const me = now?.key === b.dataset.round, html = me && !now.ready ? '<i class="vsp-spin"></i>' : going(b.dataset.round) ? I.pause : b.dataset.n && !b.closest(".vsp-row.on") ? b.dataset.n : I.play;
        if (b.dataset.html !== html) { b.dataset.html = html; b.innerHTML = html; }
      }
      const t = $(".vsp-words"), mine = t && now?.ready && now.key === t.dataset.of && !player.paused;
      if (t) {
        t.classList.toggle("rest", !mine);
        const all = [...t.children], whole = all.reduce((n, w) => n + w.textContent.length + 1, 0);
        let sum = 0;
        for (const w of all) { w.classList.toggle("s", !!mine && sum / whole <= at); sum += w.textContent.length + 1; }
      }
      const b = $("[data-playbtn]");
      if (b) { const html = going(b.dataset.playbtn) ? `${I.pause}Pause` : `${I.play}Play`; if (b.dataset.html !== html) { b.dataset.html = html; b.innerHTML = html; } }
      if (!player.paused) frame = requestAnimationFrame(paint);
    }
    for (const e of ["play", "pause", "ended"]) player.addEventListener(e, paint);

    // ── drawing: a screen is its bar, some parts and the dock; a part is touched only when it changed ──
    const put = (el, html) => { if (el.dataset.html !== html) { el.dataset.html = html; el.innerHTML = html; } };
    function page(title, parts, foot, { cross = false, cls = "" } = {}) {
      put(bar, `<button type="button" class="vsp-back${cross ? " cross" : ""}" data-act="back" aria-label="${cross ? "Stop" : "Back"}">${cross ? I.cross : ""}</button><div><b>${esc(title)}</b><span>${esc(who())}</span></div>`);
      top.dataset.screen = cls || screen;
      while (main.children.length > parts.length) main.lastElementChild.remove();
      while (main.children.length < parts.length) main.append(document.createElement("div"));
      parts.forEach((html, i) => put(main.children[i], html));
      put(dock, foot);
      paint();
    }
    const button = (text, act, cls = "", icon = "") => `<button type="button" class="vsp-b ${cls}" data-act="${act}">${icon}${text}</button>`;
    const gap = '<div class="vsp-gap"></div>';
    const bars = (list, lit = () => false) => list.map((v, i) => `<i${lit(i) ? ' class="lit"' : ""} style="height:${Math.max(6, Math.round(v * 100))}%"></i>`).join("");
    const wave = (key, peaks, h) => `<div class="vsp-wave" data-wave="${esc(key)}" style="--h:${h}px" aria-hidden="true"><div>${bars(peaks)}</div><div class="past">${bars(peaks)}</div></div>`;
    const few = (peaks, n) => Array.from({ length: n }, (_, i) => Math.max(...peaks.slice(Math.floor(i * peaks.length / n), Math.max(Math.floor(i * peaks.length / n) + 1, Math.floor((i + 1) * peaks.length / n)))));
    const words = (key, t) => `<p class="vsp-words" data-of="${esc(key)}">${t.split(/\s+/).map((w) => `<span>${esc(w)}</span>`).join(" ")}</p>`;
    const places = (h) => (s?.peaks ? `<div class="vsp-wave" style="--h:${h}px" aria-hidden="true"><div>${bars(s.peaks, (i) => s.clips.some((c) => { const t = ((i + 0.5) / s.peaks.length) * s.seconds; return t >= c.from && t <= c.to; }))}</div></div>` : "");
    const row = ({ key, n = "", title, small, cur, act, of, body = "", mark = "" }) => `<button type="button" class="vsp-row${cur ? " on" : ""}${body ? "" : " plain"}" data-act="${act}" data-of="${esc(of)}" aria-pressed="${!!cur}"><span class="vsp-round" data-round="${esc(key)}" data-n="${n}"></span><span><b>${esc(title)}</b>${small ? `<small>${esc(small)}</small>` : ""}</span>${body}${mark}</button>`;
    const trouble = (title, sign, h, p, foot, more = "") => page(title, [`<div class="vsp-lead"></div>${sign}<h1>${h}</h1><p class="vsp-p">${p}</p>${more}`], foot);
    const sign = (icon, amber = false) => `<div class="vsp-sign${amber ? " amber" : ""}">${icon}</div>`;
    const others = () => button("Use a sound or video file", "file", "", I.file);
    function note(text) {
      const el = Object.assign(document.createElement("p"), { className: "vsp-toast", textContent: text });
      el.setAttribute("role", "status");
      top.append(el);
      setTimeout(() => el.remove(), 5000);
    }
    function open(html, back = close) { sheet.innerHTML = html; sheetBack = back; scrim.hidden = false; }
    function close() { scrim.hidden = true; sheet.innerHTML = ""; sheetBack = null; }

    // ── what there is of the voice in the making ──
    const firsts = () => s.takes.filter((t) => !t.round), waits = (t) => t.state === "waiting" || t.state === "speaking";
    // The first versions, one per place in the recording: where there was music under it, without it or as it was.
    const music = () => firsts().some((t) => t.clip.endsWith("v"));
    function versions() {
      const by = new Map();
      for (const t of firsts()) { const n = parseInt(t.clip.slice(1), 10), v = t.clip.endsWith("v"); if (!by.has(n) || v === without) by.set(n, t); }
      return [...by].sort(([a], [b]) => a - b).map(([n, t]) => ({ n, t }));
    }

    const S = {
      voices() {
        const speaks = voices?.voices.find((v) => v.id === voices.speaking), cur = voices?.voices.find((v) => v.id === heard) ?? null, m = makes[0];
        page("Voice", [
          `<h1>Who speaks for ${esc(who())}?</h1>${voices && !speaks ? `<p class="vsp-p">${voices.standard ? `${esc(voices.standard)} does right now.` : "Nobody right now: speech is off."}</p>` : ""}`,
          m ? `<button type="button" class="vsp-going" data-act="resume" data-of="${esc(m.id)}"><span class="vsp-round">${I.play}</span><span><b>${esc(nameOf(m.called))}</b><small>${m.step === "failed" ? "It did not work out" : m.step === "who" ? "Pick whose voice it should be" : m.turn ? "Ready to hear" : `In the making${m.of ? `, ${m.ready} of ${m.of}` : ""}`}</small></span></button>` : "",
          voices ? `<div class="vsp-rows">${voices.voices.map((v) => row({ key: `hello/${v.id}`, title: v.label, small: [v.from, tongue(v.language)].filter(Boolean).join(", "), cur: v.id === (heard ?? voices.speaking), act: "voice", of: v.id, mark: v.id === voices.speaking ? I.check : "" })).join("")}</div>` : `<p class="vsp-p" role="status">${lost ? "Your computer does not answer right now." : "One moment…"}</p>`,
        ], `${cur && cur !== speaks ? button(`Let ${esc(who())} speak with ${esc(cur.label)}`, "speak", "go") : ""}${button("Make your own", "own", "ice", I.plus)}`);
      },
      start() {
        const may = tick ? "" : " off";
        page("New voice", [
          `<h1>Give ${esc(who())} a new voice</h1><p class="vsp-p">A minute of someone just talking is enough. I find the best seconds and build the voice from them. It all stays on your computer.</p>`, gap,
          `<div class="vsp-wave dim" style="--h:112px" aria-hidden="true"><div>${bars(FAKE)}</div></div>`, gap,
        ], `<button type="button" class="vsp-tick" role="checkbox" aria-checked="${tick}" data-act="tick"><i>${I.check}</i><span>This is my own voice, or the person said I may use it.</span></button>${
          app.record ? button("Start talking", "talk", `go${may}`, I.mic) : '<p class="vsp-small">To talk right here, the Kepler app needs an update. A file works already.</p>'}${button("Use a sound or video file", "file", app.record ? may : `go${may}`, I.file)}`);
      },
      record() {
        page("Just talk", [
          `<p class="vsp-ask">${esc(ASKS[asked])}</p><button type="button" class="vsp-pen" data-act="ask">${I.other}Another question</button>`, gap,
          `<div class="vsp-live" aria-hidden="true">${"<i></i>".repeat(46)}</div><p class="vsp-hear" role="status">I hear you well</p>`, gap,
        ], `<button type="button" class="vsp-stop" data-act="stop"><svg viewBox="0 0 132 132" aria-hidden="true"><circle cx="66" cy="66" r="61" class="vsp-track"/><circle cx="66" cy="66" r="61" class="vsp-ring" pathLength="60" stroke-dasharray="0 60"/></svg><span></span><b></b></button><p class="vsp-small vsp-hint"></p>`, { cross: true });
        level();
      },
      wait() {
        const list = s ? firsts() : [], ready = list.filter((t) => t.state === "ready").length, over = list.length > 0 && !list.some(waits);
        const h = sending ? "Sending your recording" : lost ? `${esc(who())} does not answer` : over ? `${esc(nameOf(called))} can speak` : "Making the voice";
        const says = sending ? "Stay here for a moment, until it is over." : lost ? "Nothing is lost. It goes on by itself as soon as your computer is awake." : over ? `${ready} ${ready === 1 ? "version" : "versions"} to hear.`
          : list.length ? (s.warming ? "The voice is starting, half a minute." : `I found ${list.length} good places. Voice ${ready + 1} is learning to speak.`) : s?.note || "Listening to your recording";
        page("New voice", [
          `<h1>${h}</h1>${sending ? "" : `<div class="vsp-found">${places(124)}</div>`}`,
          sending ? '<div class="vsp-load"><i></i></div>' : list.length ? `<div class="vsp-pips" aria-hidden="true">${list.map((t) => `<i class="${t.state === "ready" ? "ok" : t.state === "speaking" ? "now" : ""}"></i>`).join("")}</div>` : "",
          `<p class="vsp-p vsp-says" role="status">${esc(says)}</p>`,
          `<label class="vsp-named"><span>What should it be called?</span><input data-in="called" data-own-mic maxlength="30" autocomplete="off" placeholder="Anna" value="${esc(written)}"></label>`, gap,
        ], `${sending || lost || over ? "" : `<p class="vsp-note">${I.lock}<span>You can lock the phone. I go on, and tell you when it is ready.</span></p>`}${
          sending ? button("Stop", "unsend", "bare") : ready ? button(over ? "Hear them" : `Hear the first ${ready === 1 ? "one" : ready}`, "hear", over ? "go" : "", I.play) : ""}`);
      },
      who() {
        page("New voice", [gap, `<h1>I hear ${s.people.length} people. Who should it be?</h1><p class="vsp-small">The one you hear is the one you take.${s.note ? ` ${esc(s.note)}` : ""}</p>`,
          `<div class="vsp-rows">${s.people.map((p, i) => row({ key: `${id}/${p.id}`, n: i + 1, title: `Person ${i + 1}`, small: `${p.seconds} seconds`, cur: person === p.id, act: "person", of: p.id, body: wave(`${id}/${p.id}`, few(p.peaks, 30), 38) })).join("")}</div>`],
        `<div class="vsp-two">${button(person ? "Next" : "Play", "nextperson", "", person ? I.next : I.play)}${button(person ? `Take person ${s.people.findIndex((p) => p.id === person) + 1}` : "Take it", "takeperson", `go${person ? "" : " off"}`)}</div>`);
      },
      pick() {
        const list = versions(), cur = list.find(({ t }) => t.id === heard);
        page(called || "New voice", [
          `<h1>Which one do you like?</h1><p class="vsp-small">The one you hear is the one you take.${s.notes.length ? ` ${esc(s.notes.join(" "))}` : ""}</p>`,
          music() ? `<div class="vsp-seg" role="group" aria-label="Music under the voice"><button type="button" data-act="music" data-of="1" aria-pressed="${without}">Without the music</button><button type="button" data-act="music" data-of="" aria-pressed="${!without}">As it was</button></div>` : "",
          `<div class="vsp-rows tall">${list.map(({ n, t }) => { const key = `${id}/${t.id}`; return row({ key, n, title: `Voice ${n}`, small: t.state === "ready" ? s.clips.find((c) => c.id === t.clip)?.is : "", cur: t.id === heard, act: "version", of: t.id,
            body: t.state === "ready" ? wave(key, few(t.peaks, 30), 38) : `<span class="vsp-wait">${t.state === "speaking" ? '<i class="vsp-spin"></i>learning to speak' : t.state === "failed" ? "did not work out" : "in line"}</span>` }); }).join("")}</div>`,
          button("None of these", "none", "bare"),
        ], `<div class="vsp-two">${button(cur ? "Next" : "Play", "next", "", cur ? I.next : I.play)}${button(cur ? `Take voice ${cur.n}` : "Take it", "take", `go${cur ? "" : " off"}`)}</div>`);
      },
      tune() {
        const t = s.takes.find((x) => x.id === tune.list[tune.at]), key = `${id}/${t.id}`, two = tune.list.length > 1 || tune.making;
        const wish = (text, act, can) => `<button type="button" data-act="wish" data-of="${act}"${can && !tune.making ? "" : " disabled"}>${text}</button>`;
        page(called || "New voice", [
          `<div class="vsp-stage">${words(key, t.text)}${gap}${wave(key, few(t.peaks, 56), 72)}<button type="button" class="vsp-pen" data-act="words"${tune.making ? " disabled" : ""}>${I.pen}Other words</button></div>`,
          `<div class="vsp-seg${two ? "" : " none"}" role="group" aria-label="Compare"><button type="button" data-act="at" data-of="0" aria-pressed="${tune.at === 0 && !tune.making}">Before</button><button type="button" data-act="at" data-of="1" aria-pressed="${tune.at === 1}">${tune.making ? `<i class="vsp-spin"></i>${tune.making}…` : "Now"}</button></div>`,
          `<p class="vsp-lab">Should it be different?</p><div class="vsp-wish">${wish("Slower", "slower", t.pace > PACES[0])}${wish("Quicker", "quicker", t.pace < PACES.at(-1))}${wish("Livelier", "livelier", t.guide > GUIDES[0])}${wish("More like the recording", "closer", t.guide < GUIDES.at(-1))}${wish(t.clean ? "Less muffled" : "Less hiss", "clean", true)}</div>`,
        ], `<div class="vsp-two"><button type="button" class="vsp-b" data-act="play" data-playbtn="${esc(key)}"></button>${button("This is it", "keep", `go${tune.making ? " off" : ""}`)}</div>`);
      },
      done() {
        const v = s.saved.id, key = `hello/${v}`, t = s.takes.find((x) => x.id === s.saved.take), text = said.get(v);
        page(s.saved.label, [`<h1 class="big">${esc(s.saved.label)} is ready</h1>`,
          `<div class="vsp-stage">${text ? words(key, text) : `<p class="vsp-words rest" role="status">${now?.key === key ? "Taking a breath…" : `${esc(s.saved.label)} says hello.`}</p>`}${gap}${wave(key, few(t.peaks, 56), 72)}<button type="button" class="vsp-pen" data-act="hello">${I.play}Hear it again</button></div>`, gap],
        `${button(`Let ${esc(who())} speak with it`, "speakmade", "go")}${button("Not now", "leave", "bare")}`);
      },
      // ── when something is wrong: one sentence and one way on ──
      failed: () => trouble("New voice", `<div class="vsp-wave dim" style="--h:76px" aria-hidden="true"><div>${bars(Array(80).fill(0.05))}</div></div>`, "That did not work out", esc(s.note), s.unspoken ? button("Try again", "retry", "go") + button("Throw it away", "scrap", "bare") : `${app.record ? button("Speak again", "again", "go", I.mic) : ""}${others()}`),
      nomic: () => trouble("New voice", sign(I.nomic, true), "I may not use the microphone", "This phone has not allowed it. Switch it on under Permissions, Microphone, then come back here.", button("Open the phone's settings", "phone", "go") + others()),
      unsent: () => trouble("New voice", sign(I.moon, true), job.why ? "It was not taken" : `${esc(who())} does not answer`, job.why ? esc(job.why) : "Your recording is still here. It goes out as soon as your computer answers and this page is open.", button("Try now", "send", "go") + button("Throw it away", "unkeep", "bare"),
        `<button type="button" class="vsp-clip" data-act="clip"><span class="vsp-round" data-round="job"></span><span><b>${esc(job.name)}</b><small>${job.seconds ? `${clockOf(job.seconds)}, ` : ""}waiting to be sent</small></span></button>`),
      nocard: () => trouble("New voice", sign(I.moon), "Not on this computer", `A voice of your own needs an Nvidia graphics card, and ${esc(who())} has none that can do it. Make it on a Kepler that has one: it can lend its voice here.`, button("Back to the voices", "voices", "go")),
      needs: () => trouble("New voice", sign(I.down), `${esc(who())} has to fetch something first`, !needs.ffmpeg ? "First install ffmpeg on your computer, it opens your recordings, and restart Kepler. Then come back here." : `${esc(needs.error ?? "")} About ${gigas(needs.parts.filter((p) => !p.ready))}, once. It goes to your computer, not to this phone.`,
        (needs.ffmpeg ? button("Fetch it now", "fetch", "go", I.down) : "") + button("Not now", "voices", "bare")),
      fetching() {
        const all = needs.parts.reduce((n, p) => n + p.mb, 0), there = needs.parts.reduce((n, p) => n + p.mb * (p.ready ? 1 : p.done), 0);
        trouble("New voice", sign(I.down), `${esc(who())} is fetching`, "Your computer has to stay on. You can leave this page and come back later.", button("Back to the voices", "voices", ""), `<div class="vsp-load"><i style="width:${Math.round(there / all * 100)}%"></i></div><p class="vsp-small">${(there / 1000).toFixed(1)} of ${gigas(needs.parts)}</p>`);
      },
    };
    const gigas = (parts) => { const mb = parts.reduce((n, p) => n + p.mb, 0); return mb >= 950 ? `${Math.round(mb / 1000)} GB` : `${mb} MB`; };
    function draw() { if (shown && screen) S[screen](); }
    function go(name) {
      if (screen === "record" && name !== "record") mic(false);
      if (name !== screen) { hush(); main.scrollTop = 0; }
      close();
      if (name !== screen) written = called; // else the field would be drawn anew under the owner's fingers
      screen = name;
      draw();
      main.scrollTop = 0;
    }

    // ── following the computer ──
    async function look() {
      clearTimeout(timer);
      if (!shown) return;
      if (!app.seen()) { timer = setTimeout(look, 1500); return; } // nobody looks: the computer is not to think so, or it keeps its word that it is ready to itself
      if (screen === "fetching") { try { needs = await ask("/needs"); } catch { /* asked again */ } if (needs.ready) go("start"); else if (!needs.fetching) go("needs"); else { draw(); timer = setTimeout(look, 2500); } return; }
      if (screen === "unsent" && !job.why) { timer = setTimeout(async () => { try { await ask("/projects"); if (screen === "unsent") send(); } catch { look(); } }, 8000); return; }
      if (!id) return;
      const of = id;
      try {
        const got = await ask(`/projects/${of}`);
        if (of !== id) return;
        s = got;
        lost = false;
      } catch (e) {
        if (of !== id) return;
        if (e.status === 404) { id = s = null; await read(); go("voices"); return; }
        lost = true;
        draw();
        timer = setTimeout(look, 4000);
        return;
      }
      for (const t of s.takes) if (t.state === "ready") soundOf(...project(t.id)).catch(() => {}); // asked for again when it is tapped
      const at = screen;
      if (s.step === "failed") { if (at !== "failed") go("failed"); }
      else if (s.step === "who") { if (at !== "who") { person = null; go("who"); } }
      else if (s.step === "listening") { if (at !== "wait") go("wait"); }
      else if (["who", "failed"].includes(at)) go("wait");
      if (tune?.making) tuned();
      if (screen === at) draw();
      if (s.step === "listening" || s.takes.some(waits)) timer = setTimeout(look, 1000);
    }
    async function read() {
      try { [voices, makes] = await Promise.all([ask("/voices"), ask("/projects")]); lost = false; } catch (e) { lost = true; if (!e.away) note(e.message); }
      if (screen === "voices") draw();
    }
    // A voice in the making taken up again.
    async function resume(which) {
      const m = makes.find((x) => x.id === which);
      if (!m) return;
      if (id !== m.id) { id = m.id; s = null; heard = person = tune = null; without = true; }
      called = m.called;
      try { s = await ask(`/projects/${id}`); } catch (e) { note(e.message); return; }
      go(s.step === "pick" ? (m.turn ? "pick" : "wait") : { who: "who", failed: "failed" }[s.step] ?? "wait");
      look();
    }

    // ── talking ──
    function mic(on) {
      app.onRecorded = on ? got : null;
      app.record(on);
      app.hush?.(on); // no session speaks into it
    }
    function got(pcm, error) {
      if (error === "no-mic") { rec = null; go("nomic"); return; }
      if (error) { paused(error === "away" ? "" : `The microphone broke off. `); return; }
      let sum = 0;
      for (const v of pcm) sum += v * v;
      const loud = Math.sqrt(sum / pcm.length) / 32768;
      rec.pieces.push(pcm);
      rec.samples += pcm.length;
      rec.bars.push(loud);
      if (rec.samples / RATE >= MOST_S) { finish(); return; }
      if (screen === "record") level();
    }
    function level() {
      const s = rec.samples / RATE, last = rec.bars.slice(-46), el = [...top.querySelectorAll(".vsp-live i")], quiet = s > 3 && Math.max(...rec.bars.slice(-25)) < QUIET;
      el.forEach((x, i) => { x.style.height = `${Math.min(100, Math.max(5, Math.sqrt(last[i - el.length + last.length] ?? 0) * 190))}%`; });
      $(".vsp-stop span").textContent = clockOf(s);
      $(".vsp-stop b").textContent = s < LEAST_S ? "go on" : "Done";
      $(".vsp-stop").disabled = s < LEAST_S;
      $(".vsp-ring").setAttribute("stroke-dasharray", `${Math.min(BEST_S, s)} ${BEST_S}`);
      $(".vsp-hint").textContent = s < LEAST_S ? "Ten seconds at least." : s < BEST_S ? "A full circle is a minute. That is best." : "That is plenty.";
      $(".vsp-hear").textContent = quiet ? "I hear nothing. Come a little closer." : "I hear you well";
      $(".vsp-hear").classList.toggle("quiet", quiet);
    }
    function paused(why = "") {
      if (!rec) return;
      mic(false);
      const s = rec.samples / RATE;
      open(`<h2>${why}Paused at ${clockOf(s)}</h2>${button("Go on talking", "goon", "go", I.mic)}${s >= LEAST_S ? button("Use what I have", "stop") : ""}${button("Throw it away", "throw", "bare")}`, () => {}); // Back does not switch the microphone on again: one of the three does
    }
    function finish() {
      const r = rec;
      rec = null;
      newJob({ blob: wavOf(r.pieces, r.samples), name: "Your recording", seconds: r.samples / RATE, called: "" });
      send({ keep: true });
    }

    // ── a recording to the computer ──
    const newJob = (j) => { sounds.delete("job"); job = j; };
    async function send({ keep = false } = {}) {
      called = job.called ?? "";
      job.why = null;
      const j = job, x = sending = new XMLHttpRequest();
      id = s = null;
      heard = person = tune = null;
      without = true;
      go("wait");
      if (keep) try { await keepJob(j); } catch (e) { note(`The phone could not keep the recording: stay on this page until it is sent. ${e?.message ?? ""}`); }
      if (sending !== x) return;
      const failed = (why) => { if (sending !== x) return; sending = null; job.why = why; job.called = called; go("unsent"); look(); };
      x.open("POST", `${BASE}/projects?consent=1&from=phone&name=${encodeURIComponent(j.name)}`);
      x.upload.onprogress = (e) => { const i = $(".vsp-load i"); if (i && e.lengthComputable && sending === x) i.style.width = `${(e.loaded / e.total) * 100}%`; };
      x.onerror = () => failed(null);
      x.onload = async () => {
        let r = {};
        try { r = JSON.parse(x.responseText); } catch { /* said below */ }
        if (x.status !== 200) { failed(r.error ?? "Your computer had no answer."); return; }
        if (sending !== x) return;
        sending = job = null;
        id = r.id;
        dropJob().catch((e) => console.warn(`the sent recording is still on the phone: ${e.message}`));
        if (instead) { ask(`/projects/${instead}`, "DELETE").catch(() => {}); instead = null; }
        if (called) named();
        draw();
        look();
      };
      x.send(j.blob);
    }
    let naming = 0;
    function named() { clearTimeout(naming); if (id) ask(`/projects/${id}`, "PATCH", { called }).catch((e) => note(e.message)); }

    // ── polish ──
    async function another(word, change) {
      const t = s.takes.find((x) => x.id === tune.list[tune.at]), { clip, pace, guide, clean, text } = { ...t, ...change };
      hush();
      Object.assign(tune, { list: [t.id], at: 0, making: word, fresh: "text" in change });
      draw();
      try { tune.wanted = (await ask(`/projects/${id}/takes`, "POST", { clip, pace, guide, clean, text })).id; look(); } catch (e) { tune.making = null; draw(); note(e.message); }
    }
    function tuned() {
      const t = s.takes.find((x) => x.id === tune.wanted);
      if (!t || waits(t)) return;
      tune.making = null;
      if (t.state === "failed") { note(t.error); draw(); return; }
      Object.assign(tune, tune.fresh ? { list: [t.id], at: 0 } : { list: [tune.list[0], t.id], at: 1 }); // other words cannot be compared
      draw();
      if (screen === "tune") hear(project(t.id));
    }
    const near = (list, v, by) => list[Math.min(list.length - 1, Math.max(0, list.indexOf(v) + by))];
    const wishes = { slower: (t) => ["Slower", { pace: near(PACES, t.pace, -1) }], quicker: (t) => ["Quicker", { pace: near(PACES, t.pace, 1) }], livelier: (t) => ["Livelier", { guide: near(GUIDES, t.guide, -1) }], closer: (t) => ["Closer", { guide: near(GUIDES, t.guide, 1) }], clean: (t) => [t.clean ? "Clearer" : "Cleaner", { clean: !t.clean }] };
    async function save() {
      if (saving) return;
      saving = true;
      try { s = await ask(`/projects/${id}/voice`, "POST", { take: tune.list[tune.at], name: called }); } catch (e) { nameSheet(e.message); return; } finally { saving = false; }
      go("done");
      hello();
      read();
    }
    const nameSheet = (why = "") => { open(`<h2>What should it be called?</h2><input class="vsp-field" data-in="late" data-own-mic maxlength="30" autocomplete="off" placeholder="Anna" value="${esc(called)}">${why ? `<p class="vsp-err" role="alert">${esc(why)}</p>` : ""}${button("That is its name", "named", "go")}`); sheet.querySelector("input").focus(); };
    async function hello() { const p = hear(helloOf(s.saved.id), { again: true }); draw(); await p; draw(); }
    async function speakWith(v) {
      const lent = v.startsWith("kepler:");
      try { await ask("/api/settings", "PATCH", { changes: lent ? { "voice.tts.kepler": v.slice(7) } : { "voice.tts.kepler": "own", "voice.tts.provider": "local", "voice.tts.localVoice": v } }); } catch (e) { note(e.message); return; }
      heard = null;
      await read();
      line.read();
      note(`${who()} speaks with it from now on.`);
      if (screen !== "voices") go("voices"); else draw();
    }

    const may = () => { if (tick) return true; const t = $(".vsp-tick"); t.classList.remove("miss"); void t.offsetWidth; t.classList.add("miss"); return false; };
    const after = (list, cur) => list[(list.indexOf(cur) + 1) % list.length];
    const chosen = (list, v) => { heard = v; draw(); if (v) hear(project(v), { again: true }); };
    const acts = {
      back() { if (!escape()) api.close(); }, leave: () => api.close(), voices() { go("voices"); read(); },
      voice(b) { heard = b.dataset.of; draw(); hear(helloOf(heard)); }, speak: () => speakWith(heard), speakmade: () => speakWith(s.saved.id), resume: (b) => resume(b.dataset.of),
      async own() {
        tick = false;
        instead = null;
        $("[data-act=own]").disabled = true;
        try { needs = await ask("/needs"); } catch (e) { note(e.message); }
        $("[data-act=own]")?.removeAttribute("disabled");
        if (!needs || screen !== "voices") return;
        go(needs.support.ok === false ? "nocard" : needs.ready && needs.ffmpeg ? "start" : needs.fetching ? "fetching" : "needs");
        look();
      },
      async fetch() { try { needs = await ask("/needs", "POST"); go("fetching"); look(); } catch (e) { note(e.message); } },
      tick() { tick = !tick; draw(); }, phone() { app.phoneSettings(); go("start"); },
      talk() { if (screen !== "start" || may()) { rec = { pieces: [], samples: 0, bars: [] }; asked = Math.floor(Math.random() * ASKS.length); go("record"); mic(true); } },
      ask() { asked = (asked + 1) % ASKS.length; draw(); level(); }, goon() { close(); mic(true); }, throw() { rec = null; go("start"); },
      stop() { mic(false); finish(); },
      file() { if (screen !== "start" || may()) picker.click(); },
      send: () => send(), unsend() { sending?.abort(); sending = null; acts.unkeep(); }, unkeep() { job = null; dropJob().catch((e) => console.warn(e.message)); go("start"); },
      clip: () => hear(["job", async () => job.blob]),
      hear() { heard = null; go("pick"); look(); }, version(b) { const t = s.takes.find((x) => x.id === b.dataset.of); if (t.state !== "ready") return; if (heard === t.id) hear(project(t.id)); else chosen(null, t.id); },
      next() { const list = versions().filter(({ t }) => t.state === "ready").map(({ t }) => t.id); if (list.length) chosen(list, after(list, heard)); },
      music(b) { const n = versions().find(({ t }) => t.id === heard)?.n; without = !!b.dataset.of; const t = versions().find((v) => v.n === n)?.t; chosen(null, t?.state === "ready" ? t.id : null); },
      none: () => open(`<h2>None of these?</h2>${button("Try another recording", "again", "go", I.mic)}${s.people.length > 1 ? button("Someone else from this one", "whoagain") : ""}${button("Throw it away", "scrap", "bare")}`),
      again() { instead = id; id = s = null; tick = false; go("start"); }, whoagain() { person = null; go("who"); clearTimeout(timer); },
      async retry() { try { await ask(`/projects/${id}/retry`, "POST"); } catch (e) { note(e.message); return; } go("wait"); look(); },
      async scrap() { const was = id; id = s = null; try { await ask(`/projects/${was}`, "DELETE"); } catch (e) { note(e.message); } await read(); go("voices"); },
      person(b) { person = b.dataset.of; draw(); hear(project(person)); }, nextperson() { person = after(s.people.map((p) => p.id), person); draw(); hear(project(person), { again: true }); },
      async takeperson() { if (!person) return; try { await ask(`/projects/${id}/who`, "POST", { who: person }); s = { ...s, step: "listening", note: "Finding the best places", clips: [], takes: [] }; go("wait"); look(); } catch (e) { note(e.message); } },
      take() { if (!heard) return; tune = { list: [heard], at: 0, making: null }; const t = heard; go("tune"); hear(project(t)); },
      play: () => hear(project(tune.list[tune.at])), at(b) { if (tune.making) return; tune.at = Number(b.dataset.of); draw(); hear(project(tune.list[tune.at]), { again: true }); },
      wish(b) { another(...wishes[b.dataset.of](s.takes.find((x) => x.id === tune.list[tune.at]))); },
      words() { hush(); open(`<h2>What should it say?</h2><textarea class="vsp-field" data-in="say" data-own-mic maxlength="300">${esc(s.takes.find((x) => x.id === tune.list[tune.at]).text)}</textarea>${button("Say it", "say", "go", I.play)}`); },
      say() { const text = sheet.querySelector("textarea").value.trim(); if (!text) return; close(); another("Speaking", { text }); },
      keep() { if (tune.making) return; if (called) save(); else nameSheet(); }, named() { called = sheet.querySelector("input").value.trim(); if (called) { close(); save(); } else sheet.querySelector("input").focus(); },
      hello,
    };
    top.addEventListener("click", (e) => {
      if (e.target === scrim) { sheetBack?.(); return; }
      const b = e.target.closest("[data-act]");
      if (b && !b.disabled) acts[b.dataset.act](b);
    });
    top.addEventListener("input", (e) => { if (e.target.dataset.in === "called") { called = e.target.value.trim(); clearTimeout(naming); naming = setTimeout(named, 700); } });
    top.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.dataset.in === "late") acts.named(); else if (e.key === "Enter" && e.target.dataset.in === "called") e.target.blur(); });
    picker.addEventListener("change", () => { const f = picker.files[0]; picker.value = ""; if (f) { newJob({ blob: f, name: f.name, called: "" }); send(); } });

    // Back: true when it stayed here.
    function escape() {
      if (!scrim.hidden) { sheetBack(); return true; }
      if (screen === "record") { paused(); return true; }
      if (screen === "tune") { heard = tune.list[0]; heard = versions().find(({ t }) => t.clip === s.takes.find((x) => x.id === heard).clip)?.t.id ?? null; go("pick"); return true; }
      if (screen === "failed") { acts.scrap(); return true; }
      if (["start", "nomic", "nocard", "needs", "fetching"].includes(screen)) { if (instead) { const was = instead; instead = null; resume(was); } else acts.voices(); return true; }
      return false;
    }
    return {
      // at "busy": the line under the name, or the message that it is ready: straight to the voice in the making.
      async render(at) {
        shown = true;
        if (rec || sending) { draw(); return; }
        if (!job) try { job = await keptJob(); } catch (e) { console.warn(`a recording kept on the phone could not be read: ${e?.message}`); }
        if (job) { if (job.why) go("unsent"); else send(); return; }
        heard = null;
        id = s = null;
        go("voices");
        await read();
        if (at === "busy" && screen === "voices" && makes[0]) await resume(makes[0].id);
      },
      escape,
      close() { shown = false; clearTimeout(timer); hush(); if (rec) { mic(false); rec = null; } close(); },
      makes(list) { makes = list; if (shown && screen === "voices") draw(); },
    };
  }
  // A picture of someone talking, for the page that asks for it.
  const FAKE = Array.from({ length: 80 }, (_, i) => Math.max(0.07, Math.abs(Math.sin(i * 0.55)) * (0.35 + 0.65 * Math.abs(Math.sin(i * 1.7 + 1))) * (i % 13 < 10 ? 1 : 0.1)));

  // ── its line in the Kepler's sheet, and the word under its name ──
  const line = {
    voice: null, makes: [], known: false,
    async read() { try { const v = await ask("/voices"); Object.assign(line, { known: true, voice: v.standard }); line.makes = await ask("/projects"); } catch (e) { console.warn(`voice studio: ${e.message}`); } station.refresh(); },
    busy() {
      const m = line.makes[0];
      if (!m || (m.turn && !m.unseen)) return null; // seen: it waits in the studio
      return m.step === "failed" ? "Your recording did not work out" : m.step === "who" ? "Whose voice should it be?" : m.turn ? `${nameOf(m.called)} is ready to hear` : `Making ${m.called ? nameOf(m.called) : "your new voice"}${m.of ? `, ${m.ready} of ${m.of}` : ""}`;
    },
  };
  let inst = null;
  const station = K.registerStation({ plugin: PLUGIN, id: "studio", title: "Voice", icon: "", mount: (root, api) => (inst = mount(root, api)),
    touch: () => (line.known ? { note: line.voice ?? "off", button: "Change", busy: line.busy() } : null) });
  K.on(PLUGIN, "making", (list) => { line.makes = list; station.refresh(); inst?.makes(list); });
  line.read();
})();
