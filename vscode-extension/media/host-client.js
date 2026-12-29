// media/host-client.js — the orbit and a session tab outside VS Code: the client of their host in the server
// (assistant/orbitHost.js) in place of VS Code's webview API, for a browser (the server's /orbit and /session) and for the
// phone app's WebView (/orbit?transport=app). acquireVsCodeApi() posts to the channel and keeps the page's state in
// localStorage, beside the page's cache (window.keplerCache); what the channel sends reaches the page as a webview's
// messages do; what the host asks of its client (host:*) is answered with what the client has — a dialog of its own
// (confirm, a pick, a line of text), a new tab or the phone's browser, the clipboard; a file opens in VS Code
// (vscode://file), on the phone not at all. Loaded before the page's scripts; its script tag names the page (data-page)
// and the transport (data-transport):
//   browser — the channel: GET /api/orbit/channel (SSE) and POST /api/orbit/channel/:client
//   app     — the same channel, plus the app's bridge (window.KeplerHost) for what a page cannot do: dictate(action)
//             with the device's own speech recognition, mic(on) for Kepler's (below; the app calls window.keplerOrbit.dictation({ state, text?,
//             error? })), openUrl(url), copy(text), chrome(json) and settings() for the app's own bar, painted() once the
//             first real screen is drawn, reload(); the app calls window.keplerOrbit.visible(on) when it comes to the
//             front or goes. The touch views (media/touch.css) and a mic on every text field (fieldMic).
(() => {
  const { page, transport: kind } = document.currentScript.dataset;
  if (kind !== "browser" && kind !== "app") throw new Error(`no transport "${kind}"`);
  const app = kind === "app" ? window.KeplerHost : null;
  if (kind === "app" && !app) throw new Error("transport app without the app's bridge (window.KeplerHost)");
  const STATE = `kepler.${page}`;
  // The app's client id is kept: a reload or the app started again come back to the host the server kept for it
  // (hello { fresh: false }) — its last sessions' list sent at once, its streams warm. A browser's id is one per load:
  // two tabs with one id would take the channel from each other.
  const client = kind === "app" ? keptClient() : newId();
  function keptClient() {
    try {
      const k = `kepler.${page}.client`;
      if (!localStorage.getItem(k)) localStorage.setItem(k, newId());
      return localStorage.getItem(k);
    } catch { return newId(); } // storage off: one per load
  }
  // A random id. Not crypto.randomUUID: browsers offer it only on https or localhost, and a phone or another computer
  // reaches Kepler over plain http (the LAN, Tailscale) — there it threw and the page never started.
  function newId() {
    const b = crypto.getRandomValues(new Uint8Array(16));
    return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  }
  // What the page shows, kept to draw at once on its next load (media/orbit.js, media/session.js decide what and how
  // much): the sessions' list, a chat's last items. JSON text in, a value out; set says false when it was not kept
  // (storage off or full). VS Code's webviews have none: their host answers in milliseconds.
  const cacheKey = (name) => `kepler.cache.${name}`;
  window.keplerCache = {
    get: (name) => { try { return JSON.parse(localStorage.getItem(cacheKey(name)) ?? "null"); } catch { return null; } },
    set: (name, json) => { try { localStorage.setItem(cacheKey(name), json); return true; } catch { return false; } },
    remove: (name) => { try { localStorage.removeItem(cacheKey(name)); } catch { /* storage off */ } },
  };
  // The page's first real screen is drawn (media/orbit.js: from the cache, or the server's first list), once a load:
  // the app shows its page only then.
  let painted = false;
  window.keplerPainted = () => {
    if (painted) return;
    painted = true;
    setTimeout(() => app?.painted?.(), 0);
  };
  // A session tab's session: /session?key=… (its key changes with a Resume: the address follows).
  const tabKey = () => new URLSearchParams(location.search).get("key");
  const toPage = (m) => window.postMessage(m, location.origin);
  // A link that starts with "/" is the server's own.
  const absolute = (url) => new URL(url, location.origin).href;

  // ── to the host: the page's messages and the client's own, in order ──
  let queue = [], connected = false, wasConnected = false, sending = false;
  // They go out in batches, one at a time: one that did not get through goes again, under its number (the server takes it
  // once, assistant/orbitChannel.js), and is given up only when a minute of tries was in vain.
  const load = newId(), RETRY_MS = 1000, TRIES = 60;
  let batch = null, batches = 0; // { n, messages, tries }
  // The app's dictation: the chat's pane that asked, or the field whose mic listens ({ el, before, after }).
  let dictatingPane = null, field = null;
  // A page that only looks (?look=1: the assistant's own pictures of the orbit, plugins/own-time) leaves no trace: the
  // views it opens move no window of the owner's, and nothing it showed counts as read or pressed.
  const looking = new URLSearchParams(location.search).has("look");
  const traceless = (m) => (m.type === "orbit:deskSave" || m.type === "orbit:widgetsSave" || m.type === "orbit:teamsSeen" || (m.type === "plugin" && (m.msg === "seen" || m.msg === "pressed")) ? null
    : m.type === "orbit:teamsOpen" ? { ...m, ts: undefined } : m);
  const post = (m) => {
    if (looking && !(m = traceless(m))) return;
    queue.push(m);
    flush();
  };
  async function flush() {
    if (sending || !connected || !(batch || queue.length)) return;
    sending = true;
    if (!batch) { batch = { n: ++batches, messages: queue, tries: 0 }; queue = []; }
    let wait = 0;
    try {
      const res = await fetch(`/api/orbit/channel/${client}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ load, batch: batch.n, messages: batch.messages }) });
      batch = null;
      if (res.status === 410) reload(); // its host is gone (the server restarted)
    } catch {
      // The server is down, or the network changes: a message of the owner's would be lost without a word, and for speech
      // the page would wait for good.
      wait = RETRY_MS;
      if (++batch.tries >= TRIES) { batch = null; toPage({ type: page === "orbit" ? "orbit:error" : "error", error: "What you did last did not get through to Kepler. Please do it again." }); }
    }
    const on = () => { sending = false; flush(); };
    if (wait) setTimeout(on, wait); else on(); // no timer else: a page in the background gets its timers late
  }
  window.acquireVsCodeApi = () => ({
    postMessage: (m) => (app && m.type === "dictate" ? dictate(m) : app && m.type === "attach" ? pickPhotos(m.pane) : post(m)),
    getState: () => { try { return JSON.parse(localStorage.getItem(STATE) ?? "null"); } catch { return null; } },
    setState: (s) => { try { localStorage.setItem(STATE, JSON.stringify(s)); } catch { /* storage off: no state kept */ } },
  });
  const reload = () => (app ? app.reload() : location.reload());

  // ── from the host: hello (a new host or the one it had), then its messages ──
  function hello({ fresh }) {
    if (fresh && wasConnected) { reload(); return; } // a new host (the server restarted): the page asks again
    queue = [{ type: "host:visible", visible: seenNow() }, ...(fresh && page === "session" ? [{ type: "host:bind", meta: { key: tabKey() } }] : []), ...queue];
    connected = wasConnected = true;
    flush();
  }
  const message = (m) => (m.type.startsWith("host:") ? ask(m) : toPage(m));
  const lost = () => { connected = false; toPage(page === "orbit" ? { type: "orbit:offline" } : { type: "offline" }); };
  // Seen or not, as the client knows it — and in front again after a while away: "resumed" to the page, whose chats on
  // screen and list wait with a bar for the server's answer (media/session.js, media/orbit.js). In the app its word
  // (keplerOrbit.visible: its tabs hide a page the WebView's own visibility knows nothing of); in a browser the tab's.
  let appShown = true;
  const seenNow = () => (app ? appShown : !document.hidden);
  let away = !seenNow();
  function seen(on) {
    post({ type: "host:visible", visible: on });
    if (!on) away = true;
    else if (away) { away = false; toPage({ type: "resumed" }); }
  }

  const events = new EventSource(`/api/orbit/channel?client=${client}&page=${page}`);
  events.addEventListener("hello", (e) => hello(JSON.parse(e.data)));
  events.addEventListener("m", (e) => message(JSON.parse(e.data)));
  events.addEventListener("error", lost); // EventSource comes back by itself
  if (!app) document.addEventListener("visibilitychange", () => seen(!document.hidden));

  if (app) {
    // The touch views (media/orbit.js, media/touch.css): the phone or the tablet, by the screen's short side (600 dp,
    // Android's own line), set before the page draws. The app's bar follows the page (where it is, a detail, the counts).
    document.documentElement.dataset.device = Math.min(screen.width, screen.height) >= 600 ? "tablet" : "phone";
    const pcm = (b64) => (b64 ? new Int16Array(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer) : null);
    window.keplerApp = {
      chrome: (state) => app.chrome?.(JSON.stringify(state)),
      settings: () => app.settings?.(),
      // A session's voice on this device (media/voice.js): the app keeps the page running with the screen off, and for
      // "hands" its microphone's audio comes to onAudio(Int16Array | null, error). sound(): the app plays the voice, a
      // sentence's end or its error comes to onVoiceEnded(error | null).
      voice: app.voice ? (mode, title) => app.voice(mode, title) : null, sound: (action, data = "") => app.sound(action, String(data)), soundNext: app.soundNext ? (audio) => app.soundNext(audio) : null, onAudio: null, onVoiceOff: null, onVoiceEnded: null,
      // Several Keplers on this device (media/keplers.js): this page's name when it is not the main one's, what it tells the
      // app of itself, what the main one sends another, a Kepler's name here. hush(on): the other voices wait; more(on): this one
      // has more to say (media/voice.js).
      guest: app.guest?.() ?? "", overview: (json) => app.overview?.(json), toGuest: (id, act) => app.toGuest(id, JSON.stringify(act)), rename: (id, name) => app.renameKepler(id, name),
      hush: app.hush ? (on) => app.hush(on) : null, more: app.more ? (on) => app.more(on) : null, over: false,
      // The device's microphone in full quality (48 kHz) for a recording: record(true) → onRecorded(Int16Array | null, error),
      // error "no-mic" where the app may not, "away" when it left the front; null: an app too old for it. phoneSettings(): the
      // device's own page for the app, its permissions.
      seen: () => appShown, // the app in front, on this page's tab: a WebView runs a page's timers on behind a locked screen
      record: app.record ? (on) => app.record(on) : null, onRecorded: null, phoneSettings: () => app.phoneSettings(),
      screenOn: app.screenOn ? (on) => app.screenOn(!!on) : null, // while something plays that is to be watched
      dictate: (el) => dictateInto(el), // a field's own mic (the Teams reply's): into it, a second tap ends it
    };
    window.keplerOrbit = {
      visible: (on) => { appShown = !!on; if (!on && listening) speech("stop"); seen(appShown); if (!on) toPage({ type: "unseen" }); },
      micAudio: (b64, error) => micHeard(b64, error), // the microphone lent for Kepler's dictation
      audio: (b64, error) => window.keplerApp.onAudio?.(pcm(b64), error),
      recorded: (b64, error) => window.keplerApp.onRecorded?.(pcm(b64), error),
      voiceEnded: (error) => window.keplerApp.onVoiceEnded?.(error),
      voiceOff: () => window.keplerApp.onVoiceOff?.(),
      voiceOver: (on) => { window.keplerApp.over = on; }, // another page's voice sounds now
      guests: (d) => window.keplerTouch?.guests(d),
      act: (a) => window.keplerTouch?.act(a),
      dictation: heard,
    };
    // At rest nothing moves in the app: in a WebView any running animation composites the whole view at 60 fps (the
    // figure's breath alone kept a tablet's CPU busy). Each runs once and stays where it ended.
    document.head.append(Object.assign(document.createElement("style"), { textContent: "*, *::before, *::after { animation-iteration-count: 1 !important; }" }));
    document.addEventListener("DOMContentLoaded", fieldMic); // this script runs in the head: no body yet
  }

  // The app's dictation, not the PC's microphone; what it hears goes to the pane asking.
  function dictate(m) {
    dictatingPane = m.pane ?? null;
    speech(m.action);
  }
  // What was heard: into the field its mic belongs to, else to the chat that asked (its pane).
  function heard(d) { if (field) fieldHeard(d); else toPage({ type: "dictation", ...d, ...(dictatingPane != null ? { pane: dictatingPane } : {}) }); }

  // Who recognizes it, the server says at each start (voice.stt.phone): the device by itself, or Kepler — then the app lends
  // the page its microphone, and its sound goes there piece by piece (assistant/dictation.js createPageDictation).
  const QUIET_MS = 30_000, LONGEST_MS = 5 * 60_000; // no new words for so long, or dictated for so long: it ends by itself
  let listening = null; // { url: null until the server answered, sound: [bytes], sending: Promise | null, text, since, words, ending, over }
  async function dictation(url, o = {}) {
    const res = await fetch(url, { method: "POST", ...o }), d = await res.json().catch(() => null);
    if (!res.ok) throw new Error(d?.error ?? `the server answered ${res.status}`);
    return d;
  }
  async function speech(action) {
    const l = listening;
    if (action === "start" && app.mic) {
      const now = Date.now(), mine = listening = { url: null, sound: [], sending: null, text: "", since: now, words: now };
      app.mic(true); // at once: the first words are not lost while the server answers
      try {
        const { id, device } = await dictation("/api/dictation/page");
        if (id) mine.url = `/api/dictation/page/${id}`;
        if (listening !== mine) { if (id) fetch(mine.url, { method: "DELETE" }).catch(() => {}); return; } // ended meanwhile
        if (device) { listening = null; app.mic(false); app.dictate("start"); return; }
        heard({ state: "recording" });
        await send(mine);
      } catch (e) { broke(mine, e); }
    } else if (!l) app.dictate(action);
    else {
      if (action === "stop" && l.ending) return;
      app.mic(false);
      if (action === "stop" && l.url) {
        l.ending = true;
        try {
          while (l.sending || l.sound.length) await send(l);
          l.over = true; // sound that comes now is too late
          const { text } = await dictation(`${l.url}/stop`);
          if (listening !== l) return;
          listening = null;
          heard({ state: "idle", text });
        } catch (e) { broke(l, e); }
        return;
      }
      listening = null;
      if (l.url) fetch(l.url, { method: "DELETE" }).catch(() => {});
      heard({ state: "idle" });
    }
  }
  function broke(l, e) {
    if (listening !== l) return;
    listening = null;
    app.mic(false);
    heard({ state: "idle", error: e.message });
  }
  function micHeard(b64, error) {
    if (!listening || listening.over) return;
    if (error) { broke(listening, new Error(error)); return; }
    listening.sound.push(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
    send(listening).catch((e) => broke(listening, e));
  }
  // One piece at a time, what gathered meanwhile in one.
  function send(l) {
    if (l.sending || !l.url || !l.sound.length) return l.sending ?? Promise.resolve();
    const body = new Blob(l.sound.splice(0));
    l.sending = dictation(l.url, { headers: { "Content-Type": "application/octet-stream" }, body }).then(({ text, error }) => {
      l.sending = null;
      if (listening !== l) return;
      if (error) toast(error, "error"); // one stretch of it is lost, the rest goes on
      if (text !== l.text) { l.text = text; l.words = Date.now(); heard({ state: "live", text }); }
      if (!l.ending && (Date.now() - l.words > QUIET_MS || Date.now() - l.since > LONGEST_MS)) speech("stop"); else return send(l);
    }, (e) => { l.sending = null; throw e; });
    return l.sending;
  }

  // The chat's paper clip in the app: no paths to send (the PC's files are not here) — the device's photos, picked in
  // its own picker, into the chat's tray as a pasted screenshot goes (session.js attachImages).
  function pickPhotos(pane) {
    const input = Object.assign(document.createElement("input"), { type: "file", accept: "image/*", multiple: true });
    input.addEventListener("change", () => { if (input.files.length) window.keplerChats?.[pane ?? 0]?.attachImages([...input.files]); });
    input.click();
  }

  // A mic for every field in the app: while a text field has the focus — a Teams reply, a story, an
  // answer — a button at the field's own right end; a tap dictates into it where the caret is, the words as they come, a
  // second tap ends it. The chat's composer has its own (session.js #mic).
  function fieldMic() {
    const b = document.createElement("button");
    b.type = "button";
    b.setAttribute("aria-label", "Dictate into this field");
    b.className = "t-fieldmic";
    b.style.cssText = "position:fixed;left:0;top:0;z-index:9700;border-radius:50%;border:0;color:#9FD6FF;display:none;place-items:center;padding:0";
    b.innerHTML = '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/></svg>';
    document.body.append(b);
    const takes = (el) => el?.matches?.("textarea, input:not([type]), input[type=text], input[type=search]") && !el.matches("[id^=msg], [data-own-mic]") && !el.readOnly && !el.disabled;
    let target = null, roomy = null, was = ""; // roomy: the field whose words keep clear of the button, and its padding before
    const at = () => (field && !field.el.matches("[data-own-mic]") ? field.el : target);
    // In the field at its right end, a large one's upper corner; gone while the field is scrolled away.
    function place() {
      const el = at(), r = el?.isConnected ? el.getBoundingClientRect() : null;
      if (roomy && roomy !== el) { roomy.style.paddingRight = was; roomy = null; }
      const seen = r && r.width > 90 && r.bottom > 20 && r.top < innerHeight - 20;
      b.style.display = seen ? "grid" : "none";
      if (!seen) return;
      const size = Math.min(40, Math.max(28, r.height - 6)), y = r.height > 70 ? r.top + 5 : r.top + (r.height - size) / 2;
      b.style.width = b.style.height = `${size}px`;
      b.style.transform = `translate(${Math.round(r.right - size - 5)}px, ${Math.round(y)}px)`;
      if (roomy !== el) { roomy = el; was = el.style.paddingRight; el.style.paddingRight = `${size + 10}px`; }
    }
    const show = () => {
      place();
      b.style.background = field ? "#FF6B6B" : "none";
      b.style.color = field ? "#0A0E18" : "#9FD6FF";
      document.documentElement.classList.toggle("t-dictating", !!field); // a field's own mic shows it too
    };
    for (const [on, type] of [[document, "scroll"], [window, "resize"], [document, "input"]]) on.addEventListener(type, () => { if (at()) place(); }, { capture: true, passive: true });
    document.addEventListener("focusin", (e) => { if (takes(e.target)) { target = e.target; show(); } });
    document.addEventListener("focusout", () => setTimeout(() => { if (!takes(document.activeElement)) { target = null; show(); } }, 0));
    // A tap must not take the focus from the field (the keyboard would fold, the caret go).
    b.addEventListener("pointerdown", (e) => e.preventDefault());
    b.addEventListener("click", () => { if (field || target) dictateInto(target); });
    fieldMic.show = show;
  }
  // Dictation into a field: the words where its caret was, as they come; while one runs, the next tap ends it.
  function dictateInto(el) {
    if (field) { speech("stop"); return; }
    const at = el.selectionStart ?? el.value.length, to = el.selectionEnd ?? at;
    field = { el, before: el.value.slice(0, at), after: el.value.slice(to) };
    fieldMic.show?.();
    speech("start");
  }
  function fieldHeard(d) {
    const { el, before, after } = field;
    if (d.text != null) {
      const gap = before && !/\s$/.test(before) ? " " : "";
      el.value = before + gap + d.text + after;
      const caret = (before + gap + d.text).length;
      el.setSelectionRange?.(caret, caret);
      el.dispatchEvent(new Event("input", { bubbles: true })); // the page's drafts and forms follow the field
    }
    if (d.state === "idle") {
      if (d.error) toast(d.error, "error");
      field = null;
      fieldMic.show?.();
    }
  }

  // ── what the host asks of its client ──
  async function ask(m) {
    const reply = (value) => { if (m.rid) post({ type: "host:reply", rid: m.rid, value: value ?? null }); };
    switch (m.type) {
      case "host:confirm": reply(await choose(m.text, m.detail, m.options.map((o) => ({ label: o, value: o })))); break;
      case "host:input": reply(await choose(m.prompt, null, [], { input: m.placeholder ?? "" })); break;
      case "host:pickFolder": reply(await choose(m.placeholder, "A folder recent sessions worked in, one of your repositories, or another path.", m.folders.map((f) => ({ label: f, value: f })), { input: "a folder path" })); break;
      case "host:pickRepo": reply(await choose(m.placeholder, null, [...(m.auto ? [{ label: "Automatic (from the files it works on)", value: "auto" }] : []), ...m.repos.map((r) => ({ label: r, value: r }))], { input: "repo name" })); break;
      case "host:attach": toast("Attaching files works in VS Code — paste a screenshot instead."); reply([]); break; // the app picks photos itself (pickPhotos)
      case "host:notify":
        if (m.actions?.length) reply(await choose(m.text, null, m.actions.map((a) => ({ label: a, value: a }))));
        else { toast(m.text, m.level); reply(null); }
        break;
      case "host:status": toast(m.text); break;
      case "host:open": if (app) app.openUrl(absolute(m.url)); else window.open(absolute(m.url), "_blank", "noopener"); break;
      case "host:openFile":
        if (app) toast("That file opens on the PC.");
        else window.open(`vscode://file/${m.path.replace(/\\/g, "/")}${m.line != null ? `:${m.line + 1}` : ""}`);
        break;
      case "host:clipboard":
        if (app) app.copy(m.text);
        // navigator.clipboard too is https or localhost only.
        else (navigator.clipboard ? navigator.clipboard.writeText(m.text) : Promise.reject()).catch(() => toast("The clipboard is not allowed here.", "error"));
        break;
      case "host:title": document.title = m.title; break;
      case "host:key": if (m.key) { const q = new URLSearchParams(location.search); q.set("key", m.key); history.replaceState(null, "", `?${q}`); } break;
      case "host:openSession": if (app) toast("A new session opened — its card is in the orbit."); else window.open(`/session?key=${encodeURIComponent(m.meta.key)}`, "_blank"); break;
      case "host:command":
        if (app) toast("That opens on the PC.");
        else if (m.name === "claudePanel") window.open(`vscode://anthropic.claude-code/open?session=${encodeURIComponent(m.sessionId)}`);
        else toast("That opens in VS Code.");
        break;
      // The page again, as the media are now.
      case "host:reload": reload(); break;
      default: reply(null);
    }
  }

  // A dialog of its own (the page's palette): a question, its choices, and a line of text where one is asked for —
  // the value picked, the text entered, or null (Cancel, Esc, a click beside it).
  function choose(title, detail, options, { input = null } = {}) {
    return new Promise((resolve) => {
      const d = document.createElement("dialog");
      d.style.cssText = "width:min(480px,92vw);box-sizing:border-box;padding:28px 30px 24px;border:0;border-radius:28px;background:var(--pane,#0C1626);box-shadow:var(--pane-edge,none),0 40px 120px rgba(0,0,0,.7);color:#EAF1FB;font:400 15.5px/1.5 var(--sans,system-ui),sans-serif";
      const esc = (t) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
      const btn = "padding:11px 18px;border-radius:18px;border:0;background:rgba(140,195,255,.09);color:#DCE8F8;font:400 15.5px var(--sans,system-ui),sans-serif;cursor:pointer;text-align:left", word = "height:44px;padding:0 10px;border:0;background:none;color:#A3B6D4;font:500 16px var(--display,system-ui),sans-serif;cursor:pointer";
      d.innerHTML = `<div style="font:500 21px/1.35 var(--display,system-ui),sans-serif;margin-bottom:14px">${esc(title)}</div>${detail ? `<div style="color:#A3B6D4;margin-bottom:14px">${esc(detail)}</div>` : ""}`
        + `<div style="display:grid;gap:8px;max-height:50vh;overflow:auto">${options.map((o, i) => `<button type="button" data-i="${i}" style="${btn}">${esc(o.label)}</button>`).join("")}</div>`
        + (input != null ? `<input style="margin-top:14px;width:100%;box-sizing:border-box;height:46px;padding:0 20px;border-radius:23px;border:0;outline:0;box-shadow:inset 0 0 0 1px rgba(140,195,255,.3);background:rgba(6,12,22,.5);color:#EAF1FB;font:400 15.5px var(--sans,system-ui),sans-serif" placeholder="${esc(input)}">` : "")
        + `<div style="display:flex;justify-content:flex-end;align-items:center;gap:16px;margin-top:20px"><button type="button" data-cancel style="${word}">Cancel</button>${input != null ? `<button type="button" data-ok style="${word};padding:0 32px;border-radius:22px;background:var(--go,#A6D6FF);color:#06101F">OK</button>` : ""}</div>`;
      let value = null;
      d.addEventListener("click", (e) => {
        const b = e.target.closest("button");
        if (e.target === d) { d.close(); return; }
        if (!b) return;
        if (b.dataset.i != null) value = options[Number(b.dataset.i)].value;
        else if (b.hasAttribute("data-ok")) value = d.querySelector("input").value;
        d.close();
      });
      d.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.tagName === "INPUT") { value = e.target.value; d.close(); } });
      d.addEventListener("close", () => { d.remove(); window.keplerTouch?.dialog(false, value); resolve(value); });
      document.body.append(d);
      window.keplerTouch?.dialog(true);
      d.showModal();
      d.querySelector("input")?.focus();
    });
  }
  // A note at the bottom for a few seconds (VS Code's status bar and notifications).
  function toast(text, level) {
    const t = document.createElement("div");
    t.textContent = text;
    t.style.cssText = `position:fixed;left:50%;bottom:18px;translate:-50% 0;z-index:9600;max-width:min(640px,90vw);padding:13px 24px;border-radius:24px;font:400 15px var(--sans,system-ui),sans-serif;background:var(--pane,#0C1626);color:${level === "error" ? "#FF8B82" : "#EAF1FB"};box-shadow:var(--pane-edge,none),0 20px 60px rgba(0,0,0,.55)`;
    document.body.append(t);
    setTimeout(() => t.remove(), level === "error" ? 9000 : 5000);
  }
})();
