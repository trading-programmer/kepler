/* Kepler knowledge net — force-directed canvas sim for the VS Code webview.
   The dashboard's particle net (public/pages.jsx, KnowledgeGraph) with the
   full codebase atlas, the avatar standing in front of it: glowing nodes on
   a pink → violet → blue night, hub filament bursts, bright co-occurrence
   paths, data comets, a particle wave floor; atlas units gather in one
   cluster per atlas cluster. Keep the look in step with the dashboard's.
   Data arrives via postMessage from the extension host. */

const vscode = acquireVsCodeApi();

const KIND_COLORS = {
  repo: "#6f8bff", ticket: "#ff5fa0", person: "#c77dff",
  service: "#9d7bff", pipeline: "#ff6b6b", topic: "#6a5f9e",
  code: "#5ec8ff",
};
const GOLD = "255,196,110";

const hexRgb = (hex) => { const v = parseInt(hex.slice(1), 16); return [v >> 16, (v >> 8) & 255, v & 255]; };
const mixRgb = (a, b, t) => a.map((c, i) => Math.round(c + (b[i] - c) * t));

// Pink → violet → blue across the screen, for the particle floor, the bokeh
// and the atlas repos.
const FLOOR_RGB = [[255, 79, 154], [154, 92, 255], [79, 107, 255]];
const paletteAt = (u) => u < 0.5 ? mixRgb(FLOOR_RGB[0], FLOOR_RGB[1], u * 2) : mixRgb(FLOOR_RGB[1], FLOOR_RGB[2], u * 2 - 1);
const FLOOR_LUT = Array.from({ length: 48 }, (_, i) => "rgb(" + paletteAt(i / 47) + ")");

function offscreenCanvas(w, h, scale, paint) {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.ceil(w * scale)); c.height = Math.max(1, Math.ceil(h * scale));
  const x = c.getContext("2d");
  x.scale(scale, scale);
  paint(x);
  return c;
}

// Soft radial glow, painted once per colour — far cheaper than shadowBlur.
function glowSprite(rgb) {
  return offscreenCanvas(64, 64, 1, (x) => {
    const g = x.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, "rgba(" + rgb + ",0.9)");
    g.addColorStop(0.18, "rgba(" + rgb + ",0.35)");
    g.addColorStop(0.5, "rgba(" + rgb + ",0.08)");
    g.addColorStop(1, "rgba(" + rgb + ",0)");
    x.fillStyle = g; x.fillRect(0, 0, 64, 64);
  });
}

// A hub's radial filament burst, painted once (oversampled for zoom); the
// frame loop only rotates it.
function burstSprite(rgb, count, reach) {
  return offscreenCanvas(reach * 2, reach * 2, 2, (x) => {
    x.translate(reach, reach);
    x.globalCompositeOperation = "lighter";
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const len = reach * (0.3 + 0.7 * Math.random() ** 1.4);
      const bend = (Math.random() - 0.5) * 0.8;
      const ex = Math.cos(a) * len, ey = Math.sin(a) * len;
      const qx = Math.cos(a + bend) * len * 0.5, qy = Math.sin(a + bend) * len * 0.5;
      const g = x.createLinearGradient(0, 0, ex, ey);
      g.addColorStop(0, "rgba(" + rgb + ",0.55)");
      g.addColorStop(1, "rgba(" + rgb + ",0)");
      x.strokeStyle = g;
      x.lineWidth = 0.45;
      x.beginPath(); x.moveTo(0, 0); x.quadraticCurveTo(qx, qy, ex, ey); x.stroke();
      // beads strung along the filament, fading outward
      for (let s = 0.2; s < 1; s += 0.12 + Math.random() * 0.18) {
        const u = 1 - s;
        x.fillStyle = "rgba(" + rgb + "," + 0.7 * (1 - s) + ")";
        x.beginPath();
        x.arc(2 * u * s * qx + s * s * ex, 2 * u * s * qy + s * s * ey, 0.5 + Math.random() * 0.6, 0, Math.PI * 2);
        x.fill();
      }
      if (Math.random() < 0.3) {
        x.fillStyle = "rgba(" + rgb + ",0.5)";
        x.beginPath(); x.arc(ex, ey, 1.1, 0, Math.PI * 2); x.fill();
      }
    }
  });
}

// Screen-space layers, repainted on resize only.
function netBackdrop(w, h, dpr) {
  return offscreenCanvas(w, h, dpr, (x) => {
    const v = x.createLinearGradient(0, 0, 0, h);
    v.addColorStop(0, "#0c0624"); v.addColorStop(0.6, "#060416"); v.addColorStop(1, "#0a0522");
    x.fillStyle = v; x.fillRect(0, 0, w, h);
    for (const [fx, fy, fr, rgb, a] of [[0.15, 0.6, 0.6, "255,70,150", 0.13],
                                        [0.5, 0.45, 0.45, "150,80,255", 0.08],
                                        [0.88, 0.3, 0.55, "80,100,255", 0.12]]) {
      const g = x.createRadialGradient(fx * w, fy * h, 0, fx * w, fy * h, fr * Math.max(w, h));
      g.addColorStop(0, "rgba(" + rgb + "," + a + ")"); g.addColorStop(1, "rgba(" + rgb + ",0)");
      x.fillStyle = g; x.fillRect(0, 0, w, h);
    }
  });
}
function netVignette(w, h, dpr) {
  return offscreenCanvas(w, h, dpr, (x) => {
    const g = x.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.35, w / 2, h / 2, Math.max(w, h) * 0.75);
    g.addColorStop(0, "rgba(2,1,8,0)"); g.addColorStop(1, "rgba(2,1,8,0.7)");
    x.fillStyle = g; x.fillRect(0, 0, w, h);
  });
}

const glows = new Map();
const glowOf = (rgb) => glows.get(rgb) ?? glows.set(rgb, glowSprite(rgb)).get(rgb);
const spark = glowSprite("235,225,255");
const floorGlows = FLOOR_RGB.map((c) => glowSprite(c.join(",")));

// Two layers: the net below, the avatar and the labels in front.
const canvas = document.getElementById("c");
const ctx = canvas.getContext("2d");
const front = document.getElementById("fg");
const fctx = front.getContext("2d");
const panel = document.getElementById("panel");
const toast = document.getElementById("toast");

const S = {
  nodes: [], edges: [], byKey: new Map(), adj: new Map(),
  pulses: [], flow: [], buckets: [], paths: [], areaCount: 0, labels: [],
  hover: null, sel: null, drag: null, pan: null, fit: true,
  tf: { x: 0, y: 0, k: 1 }, w: 0, h: 0, born: 0, boot: 0, selAt: 0,
  // heat: the simulation runs while > 0 and cools to a standstill; clock:
  // the net's animation time, which only runs while the net is live
  heat: 0, still: 0, fitting: false, liveUntil: 0, clock: 0, ground: null, groundKey: "",
  // out-of-focus depth particles, drifting with a little parallax
  bokeh: Array.from({ length: 70 }, () => {
    const x = Math.random();
    return { x, y: Math.random() * 0.75, z: 0.15 + Math.random() * 0.5, r: 1 + Math.random() * 4,
             c: Math.min(2, Math.floor(x * 3)), ph: Math.random() * Math.PI * 2 };
  }),
};

// ── frame scheduling ─────────────────────────────────────────────────
// Nothing redraws on its own (the view is open in every window, all day):
// changes mark a layer dirty and wake the loop, which sleeps again once the
// net stands still. While VS Code reports the view hidden, nothing runs.
let viewVisible = true;
let raf = 0, timer = 0, lastNet = 0, lastFront = 0;
let netDirty = true, frontDirty = true;
let avatarMode = "linking";
const ACTIVE = new Set(["speaking", "thinking", "listening"]);

function wakeIn(ms) {
  if (!viewVisible || raf) return;
  clearTimeout(timer); timer = 0;
  if (ms <= 12) raf = requestAnimationFrame(tick);
  else timer = setTimeout(() => { timer = 0; raf = requestAnimationFrame(tick); }, ms - 8);
}
const wake = () => wakeIn(0);
const redraw = () => { netDirty = true; wake(); };
// The simulation runs again — new data, a drag, a resize, the avatar's
// clearing moved; it cools down by itself.
function reheat(h) { S.heat = Math.max(S.heat, h); S.still = 0; S.fitting = true; wake(); }
// Time-driven effects (boot fade, the selection beam) animate for a while.
function animateFor(ms) { S.liveUntil = Math.max(S.liveUntil, performance.now() + ms); wake(); }

function resize() {
  const dpr = window.devicePixelRatio || 1;
  S.w = window.innerWidth; S.h = window.innerHeight;
  for (const [c, x] of [[canvas, ctx], [front, fctx]]) {
    c.width = S.w * dpr; c.height = S.h * dpr;
    x.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  S.backdrop = netBackdrop(S.w, S.h, dpr);
  S.vignette = netVignette(S.w, S.h, dpr);
  S.groundKey = "";
  netDirty = frontDirty = true;
  reheat(0.3); // the centre, the aspect and the avatar's clearing moved
}
window.addEventListener("resize", resize);
resize();

// ── data ─────────────────────────────────────────────────────────────
// ── Do not disturb ────────────────────────────────────────────────────
// Toggled in the orbit or the orb; the net only follows the state
// so it goes silent at once.
let dndOn = false;

// ── Avatar wiring ─────────────────────────────────────────────────────
const avatarBtn = document.getElementById("avatarBtn");
if (!window.KeplerAvatar) {
  // avatar.js did not load (stale extension host → unreplaced script URI).
  // Say so on the button instead of failing silently.
  avatarBtn.classList.remove("on");
  avatarBtn.lastChild.textContent = "Avatar · reload window";
  avatarBtn.title = "avatar.js could not be loaded — Developer: Reload Window";
}
avatarBtn.addEventListener("click", () => {
  if (!window.KeplerAvatar) return;
  const on = !window.KeplerAvatar.enabled;
  window.KeplerAvatar.toggle(on);
  avatarBtn.classList.toggle("on", on);
  frontDirty = true;
  reheat(0.4); // his silhouette's clearing opens or closes
});
// ── Subtitles ─────────────────────────────────────────────────────────
// The server reports the whole speaking window (text) plus the sentence that
// is audible right now (chunk: text, startedAt, ms). Earlier sentences show
// in full; the current one is revealed word by word on the playback clock,
// so the subtitle keeps pace with the voice instead of running ahead of it.
const subsEl = document.getElementById("subs");
const subsLines = document.getElementById("subsLines");
const subsBtn = document.getElementById("subsBtn");
let subsOn = (vscode.getState() || {}).subs !== false;
let subsState = null;   // last speaking state
let subsHideAt = 0;     // linger deadline after speech ended
let clockSkew = 0;      // server clock − webview clock
let subsRendered = "";

function renderSubsBtn() { subsBtn.classList.toggle("on", subsOn); }
renderSubsBtn();
subsBtn.addEventListener("click", () => {
  subsOn = !subsOn;
  vscode.setState({ ...(vscode.getState() || {}), subs: subsOn });
  renderSubsBtn();
  startSubs();
});

// Spoken text is often a chat answer — drop the markdown noise.
function plainSpeech(s) {
  return String(s || "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*_`#>]+/g, "")
    .replace(/^\s*[-•]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

function onSubsState(st) {
  if (typeof st.now === "number") clockSkew = st.now - Date.now();
  if (st.mode === "speaking" && st.text) {
    subsState = st;
    subsHideAt = 0;
  } else if (st.mode === "dnd") {
    subsState = null;       // do not disturb silences the text too, at once
  } else if (subsState && !subsHideAt) {
    subsHideAt = Date.now() + 1800;
  }
  if (subsState) startSubs();
}

function renderSubs() {
  if (subsHideAt && Date.now() > subsHideAt) { subsState = null; subsHideAt = 0; }
  if (!subsOn || !subsState) { subsEl.classList.remove("show"); return; }
  const { text, chunk } = subsState;
  let said = plainSpeech(text), now = "";
  if (chunk && chunk.text && text.endsWith(chunk.text)) {
    said = plainSpeech(text.slice(0, text.length - chunk.text.length));
    const words = plainSpeech(chunk.text).split(" ");
    // A small lead: reading lags hearing, so each word may appear ~150ms early.
    const t = Date.now() + clockSkew - chunk.startedAt + 150;
    const f = subsHideAt ? 1 : Math.max(0, Math.min(1, t / Math.max(1, chunk.ms)));
    now = words.slice(0, Math.ceil(words.length * f)).join(" ");
  }
  const key = said + "\u0001" + now;
  if (key !== subsRendered) {
    subsRendered = key;
    const saidEl = document.createElement("span");
    saidEl.className = "said";
    saidEl.textContent = said ? said + " " : "";
    const nowEl = document.createElement("span");
    nowEl.className = "now";
    nowEl.textContent = now;
    const line = document.createElement("div");
    line.append(saidEl, nowEl);
    subsLines.replaceChildren(line);
    subsLines.classList.toggle("clip", subsLines.scrollHeight > subsLines.clientHeight + 1);
  }
  subsEl.classList.toggle("show", !!(said || now));
}
// Ticks only while a subtitle shows or lingers (it ran 11×/s all day); a
// box appearing or going re-places the net's labels around it.
let subsTimer = 0;
function subsTick() {
  const was = subsEl.classList.contains("show");
  renderSubs();
  if (subsEl.classList.contains("show") !== was) { frontDirty = true; wake(); }
  subsTimer = subsState && subsOn && viewVisible ? setTimeout(subsTick, 90) : 0;
}
function startSubs() { if (!subsTimer) subsTick(); }

// ── Chat: type to the assistant ───────────────────────────────────────
// Same spoken pipeline as the voice companion — the host streams /api/voice/ask-stream with
// text instead of audio. The MP3 sentence chunks play here in order and
// every start is reported back (like the voice companion does), so avatar
// and subtitles move with the sound. The last answer stays readable as text;
// under do not disturb it is text only.
const chatEl = document.getElementById("chat");
const chatLog = document.getElementById("chatLog");
const chatInput = document.getElementById("chatInput");
const chatBtn = document.getElementById("chatBtn");
let chatOn = false;

function setChat(on, focus) {
  chatOn = on;
  chatEl.hidden = !on;
  chatBtn.classList.toggle("on", on);
  vscode.setState({ ...(vscode.getState() || {}), chat: on });
  if (on && focus) chatInput.focus();
}
setChat((vscode.getState() || {}).chat === true, false);
chatBtn.addEventListener("click", () => setChat(!chatOn, true));
document.addEventListener("keydown", (e) => {
  if (e.key === "/" && document.activeElement !== chatInput) { e.preventDefault(); setChat(true, true); }
});
chatInput.addEventListener("keydown", (e) => {
  if (e.key === "Escape") { setChat(false, false); return; }
  if (e.key !== "Enter") return;
  const text = chatInput.value.trim();
  if (!text) return;
  chatInput.value = "";
  stopSpeech();                       // a new question interrupts the old answer
  startExchange(text);
  vscode.postMessage({ type: "say", text, id: ++exchangeId });
});

let answerEl = null;
let exchangeId = 0;                   // echoed by the host on every voice event
function startExchange(q) {
  const qEl = document.createElement("div");
  qEl.className = "q";
  qEl.textContent = "› " + q;
  answerEl = document.createElement("div");
  answerEl.className = "a pending";
  answerEl.textContent = "…";
  chatLog.replaceChildren(qEl, answerEl);
}
function showAnswer(text, { append = false, error = false } = {}) {
  if (!answerEl) return;
  const pending = answerEl.classList.contains("pending");
  answerEl.classList.remove("pending");
  answerEl.classList.toggle("err", error);
  answerEl.textContent = append && !pending ? (answerEl.textContent + " " + text).trim() : text;
  chatLog.scrollTop = chatLog.scrollHeight;
}

// Sequential playback of the sentence chunks. `chunkId` guards against the
// late ended/error events of a chunk that was already stopped.
const player = new Audio();
const speechQueue = [];
let speechUrl = null;
let speaking = false;
let chunkId = 0;

function b64ToUrl(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  // An offline voice is a WAV: "RIFF" is "UklGR" in base64.
  return URL.createObjectURL(new Blob([bytes], { type: b64.startsWith("UklGR") ? "audio/wav" : "audio/mpeg" }));
}
function releaseChunk() {
  player.onloadedmetadata = player.onended = player.onerror = null;
  if (speechUrl) { URL.revokeObjectURL(speechUrl); speechUrl = null; }
  speaking = false;
}
function pumpSpeech() {
  if (speaking || !speechQueue.length) return;
  const item = speechQueue.shift();
  const id = ++chunkId;
  speaking = true;
  speechUrl = b64ToUrl(item.b64);
  const next = () => {
    if (id !== chunkId) return;
    releaseChunk();
    if (speechQueue.length) pumpSpeech();
    else vscode.postMessage({ type: "playing", done: true });
  };
  player.onloadedmetadata = () => {
    // A further piece of a sentence has no text of its own; the first said how long all of it takes.
    if (id === chunkId && item.text) vscode.postMessage({ type: "playing", text: item.text, ms: Math.max(item.ms, Math.round((player.duration || 0) * 1000)) });
  };
  player.onended = next;
  player.onerror = next;
  player.src = speechUrl;
  player.play().catch(next);
}
function stopSpeech() {
  const active = speaking || speechQueue.length > 0;
  chunkId++;
  speechQueue.length = 0;
  player.pause();
  releaseChunk();
  if (active) vscode.postMessage({ type: "playing", done: true });
}

function onVoiceEvent(ev) {
  if (ev.type === "audio") {
    if (ev.text) showAnswer(ev.text, { append: true });
    if (!dndOn && ev.base64) { speechQueue.push({ b64: ev.base64, text: ev.text || "", ms: ev.ms || 0 }); pumpSpeech(); }
  } else if (ev.type === "reply_text") {
    // The full reply is authoritative for reading (it may hold more than was spoken).
    showAnswer(ev.text || (answerEl && !answerEl.classList.contains("pending") ? answerEl.textContent : "(no answer)"));
  } else if (ev.type === "error") {
    showAnswer("Error: " + (ev.message || "request failed"), { error: true });
  }
}

let avatarErrorShown = false;
// What the avatar needs from the net: where a node is on screen, which
// nodes are worth an idle glance, and which node a sentence talks about.
const avatarApi = {
  nodeScreenPos(key) {
    const n = S.byKey.get(key);
    if (!n) return null;
    return { x: n.x * S.tf.k + S.tf.x, y: n.y * S.tf.k + S.tf.y };
  },
  hubKeys() {
    return [...S.nodes].sort((a, b) => b.factCount - a.factCount).slice(0, 14).map((n) => n.key);
  },
  findMention(text) {
    const lower = String(text || "").toLowerCase();
    let best = null;
    for (const n of S.nodes) {
      // Of the atlas only units the facts talk about: a sentence saying
      // "services" must not steer the gaze to some cluster member.
      if (n.kind === "code" && !n.factCount) continue;
      const name = String(n.name || "").toLowerCase();
      if (name.length < 4 || !lower.includes(name)) continue;
      if (!best || name.length > best.name.length) best = { key: n.key, name };
    }
    return best ? best.key : null;
  },
};

window.addEventListener("message", (ev) => {
  const m = ev.data;
  if (m.type === "visible") {
    // The host reports the view's own visibility — document.hidden follows
    // the window, so a collapsed net would keep running.
    viewVisible = !!m.visible;
    if (!viewVisible) {
      cancelAnimationFrame(raf); clearTimeout(timer); clearTimeout(subsTimer);
      raf = timer = subsTimer = 0;
      return;
    }
    netDirty = frontDirty = true;
    wake();
    startSubs();
    return;
  }
  // The assistant's name as the server has it: the chat's placeholder and the toggles' titles.
  if (m.type === "assistant") {
    if (!m.name) return;
    chatInput.placeholder = `Ask ${m.name}…`;
    document.getElementById("subsBtn").title = `Show what ${m.name} says as subtitles`;
    chatBtn.title = `Type to ${m.name} — answers come aloud (/ opens, Esc closes)`;
    return;
  }
  if (m.type === "jstate") {
    onSubsState(m.state || {});
    window.KeplerAvatar?.setState(m.state || {});
    if (typeof m.state?.dnd === "boolean") dndOn = m.state.dnd;
    if (dndOn) stopSpeech();          // do not disturb cuts the voice mid-word
    // The figure's frame rate follows his mode.
    const mode = m.state?.mode || "offline";
    if (mode !== avatarMode) { avatarMode = mode; frontDirty = true; wake(); }
    return;
  }
  if (m.type === "voice") {
    // Events of an older, already aborted stream must not leak into this exchange.
    if (m.id === exchangeId) onVoiceEvent(m.event || {});
    return;
  }
  if (m.type === "graph") return build(m.data);
  if (m.type === "facts") return renderFacts(m.key, m.facts);
  if (m.type === "error") { toast.textContent = "link failed · " + m.message; toast.style.display = "block"; }
});

function build(g) {
  if (!g || !g.nodes || !g.nodes.length) { toast.textContent = "no entities yet"; return; }
  toast.style.display = "none";
  const prev = S.byKey;
  const isRefresh = prev.size > 0;
  const now = performance.now();
  let added = 0, removed = 0;

  // Atlas units carry their repo (coloured along the palette) and area
  // (the cluster they gather in).
  const repos = [...new Set(g.nodes.map((n) => n.repo).filter(Boolean))].sort();
  const repoRgb = new Map(repos.map((r, i) => [r, paletteAt(repos.length > 1 ? i / (repos.length - 1) : 0.5)]));
  const areas = [...new Set(g.nodes.map((n) => n.area).filter(Boolean))].sort();
  S.areaCount = areas.length;
  const R = Math.min(S.w, S.h) * 0.38;

  S.nodes = g.nodes.map((n, i) => {
    const rgb = n.repo ? repoRgb.get(n.repo) : hexRgb(KIND_COLORS[n.kind] || "#8b93a1");
    const look = {
      kind: n.kind, name: n.name, factCount: n.factCount,
      repo: n.repo, area: n.area, ai: n.area ? areas.indexOf(n.area) : -1,
      r: n.repo ? Math.min(2.5 + Math.sqrt(n.factCount) * 1.3, 12) : Math.min(4 + Math.sqrt(n.factCount) * 1.6, 17),
      q: n.repo ? 0.3 : 1, // repulsion charge: atlas clusters pack tighter
      rgbA: rgb, rgb: rgb.join(","), hi: mixRgb(rgb, [255, 255, 255], 0.55).join(","),
      glow: glowOf(rgb.join(",")),
    };
    // Keep position and velocity — a refresh must not restart the
    // simulation, only update what the net now says about the node.
    const old = prev.get(n.key);
    if (old) return Object.assign(old, look);
    added++;
    // First load: entities around the centre, atlas units in their
    // cluster's sector around them. Refresh: a newcomer is placed later, next
    // to whoever it is linked to.
    const a = (i / g.nodes.length) * Math.PI * 2, rr = R * (0.4 + 0.6 * Math.random());
    const aa = (look.ai / areas.length) * Math.PI * 2;
    return Object.assign(look, {
      key: n.key,
      x: look.ai < 0 ? S.w / 2 + Math.cos(a) * rr : S.w / 2 + Math.cos(aa) * R * 1.6 + (Math.random() - 0.5) * 80,
      y: look.ai < 0 ? S.h * 0.45 + Math.sin(a) * rr : S.h * 0.45 + Math.sin(aa) * R * 1.6 + (Math.random() - 0.5) * 80,
      vx: 0, vy: 0, phase: Math.random() * Math.PI * 2,
      appear: isRefresh ? now : 0, isNew: isRefresh,
    });
  });
  removed = Math.max(0, prev.size - (S.nodes.length - added));
  S.byKey = new Map(S.nodes.map((n) => [n.key, n]));
  S.adj = new Map();
  S.edges = (g.edges || [])
    .map((e) => ({ a: S.byKey.get(e.a), b: S.byKey.get(e.b), w: e.w, rel: e.rel }))
    .filter((e) => e.a && e.b);
  for (const e of S.edges) {
    if (!S.adj.has(e.a.key)) S.adj.set(e.a.key, new Set());
    if (!S.adj.has(e.b.key)) S.adj.set(e.b.key, new Set());
    S.adj.get(e.a.key).add(e.b.key);
    S.adj.get(e.b.key).add(e.a.key);
  }
  const maxW = S.edges.reduce((m, e) => Math.max(m, e.w), 1);
  for (const e of S.edges) e.nw = e.w / maxW;
  // The strongest co-occurrence links glow as bright paths; each edge bends
  // a little. Springs: changing together packs a cluster, the other atlas edges
  // hold it loosely, a repo keeps its clusters within reach, co-occurrence
  // keeps the net's geometry (softer where it tugs at an atlas unit, so
  // the clusters hold).
  const co = S.edges.filter((e) => !e.rel);
  const pathCut = co.map((e) => e.nw).sort((x, y) => y - x)[Math.floor(co.length * 0.05)] ?? 1;
  for (const e of S.edges) {
    const rgb = mixRgb(e.a.rgbA, e.b.rgbA, 0.5);
    e.rgb = rgb.join(",");
    e.hi = mixRgb(rgb, [255, 255, 255], 0.5).join(",");
    e.bend = (Math.random() - 0.5) * 0.35;
    e.path = !e.rel && e.nw >= pathCut && e.nw > 0.3;
    e.rest = e.rel === "changes" ? 14 + e.a.r + e.b.r : e.rel === "changed" ? 140 : e.rel ? 45 : 90 - e.nw * 30;
    e.k = e.rel === "changes" ? 0.012 : e.rel === "changed" ? 0.0015 : e.rel ? 0.004
      : 0.0035 * (0.5 + e.nw) * (e.a.repo || e.b.repo ? 0.08 : 1);
  }
  // Static stroke batches — one path per colour and weight step instead of
  // one stroke per edge (the full atlas brings ~3k edges).
  const buckets = new Map();
  for (const e of S.edges) {
    if (e.path) continue;
    const step = Math.round(e.nw * 4) / 4;
    const faint = e.rel === "changes" || e.rel === "changed";
    const alpha = faint ? 0.07 : e.rel ? 0.16 : 0.1 + step * 0.3;
    const width = faint ? 0.5 : e.rel ? 0.7 : 0.5 + step * 0.8;
    const key = e.rgb + "|" + alpha + "|" + width;
    if (!buckets.has(key)) buckets.set(key, { style: "rgba(" + e.rgb + "," + alpha + ")", width, edges: [] });
    buckets.get(key).edges.push(e);
  }
  S.buckets = [...buckets.values()];
  S.paths = S.edges.filter((e) => e.path);
  // The best-connected nodes become hubs with a filament burst; a hub keeps
  // its burst across refreshes.
  const deg = (n) => S.adj.get(n.key)?.size ?? 0;
  const hubs = new Set([...S.nodes].sort((x, y) => deg(y) - deg(x))
    .slice(0, Math.min(24, Math.ceil(S.nodes.length * 0.1))).filter((n) => deg(n) >= 8));
  for (const n of S.nodes) {
    if (!hubs.has(n)) { n.burst = null; continue; }
    if (n.burst) continue;
    n.reach = Math.min(18 + n.r * 3 + deg(n) * 1.2, 100);
    n.burst = burstSprite(n.rgb, Math.min(16 + deg(n), 56), n.reach);
    n.spin = Math.random() < 0.5 ? -1 : 1;
  }
  S.flow = S.edges.filter((e) => e.rel !== "changes");
  S.pulses = [];
  for (let i = 0; i < (repos.length ? 70 : 40) && S.flow.length; i++) {
    // twice the dashboard's step: this view draws at 30 fps
    S.pulses.push({ e: S.flow[(Math.random() * S.flow.length) | 0], t: Math.random(), sp: 0.008 + Math.random() * 0.012 });
  }

  // Newcomers materialise beside a neighbour they are actually linked to,
  // so the net grows outward instead of spitting nodes from the middle.
  for (const n of S.nodes) {
    if (!n.isNew) continue;
    const anchor = [...(S.adj.get(n.key) ?? [])].map((k) => S.byKey.get(k)).find((m) => m && !m.isNew);
    if (anchor) {
      const a = Math.random() * Math.PI * 2;
      n.x = anchor.x + Math.cos(a) * 40; n.y = anchor.y + Math.sin(a) * 40;
      n.vx = n.vy = 0;
    }
    n.isNew = false;
  }

  if (!isRefresh) S.born = performance.now();
  else if (added || removed) flashSync(added, removed);
  reheat(isRefresh ? 0.4 : 1);
  animateFor(1200); // the boot fade, newcomers fading in

  document.getElementById("nNodes").textContent = S.nodes.length;
  document.getElementById("nEdges").textContent = S.edges.length;
  document.getElementById("nFacts").textContent = S.nodes.reduce((s, n) => s + n.factCount, 0);
}

let syncMsg = null;
function flashSync(added, removed) {
  const bits = [];
  if (added) bits.push("+" + added + " nodes");
  if (removed) bits.push("−" + removed);
  syncMsg = { text: "SYNCED · " + bits.join(" "), until: performance.now() + 5000 };
}

function renderFacts(key, facts) {
  const n = S.byKey.get(key);
  document.getElementById("pTitle").textContent = n ? n.name : key;
  // An atlas unit says where it lives and which cluster it is in.
  const where = n && n.repo ? " · " + n.repo + (n.area ? " / " + n.area : "") : "";
  document.getElementById("pSub").textContent = key.split(":")[0] + where + " · " + facts.length + " facts";
  document.getElementById("pFacts").innerHTML = facts.length
    ? facts.map((f) => '<div class="fact"><div class="meta">' +
        String(f.source || "?").toUpperCase() + " · " + String(f.createdAt || "").slice(0, 10) +
        "</div>" + escapeHtml(f.content) + "</div>").join("")
    : '<div class="fact">no unarchived facts</div>';
  panel.classList.add("open");
  redraw(); // the beam now ends at the panel
}
function escapeHtml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
document.getElementById("close").onclick = () => { panel.classList.remove("open"); S.sel = null; redraw(); };

// ── input ────────────────────────────────────────────────────────────
// Panning, zooming or dragging takes the camera over from the auto-fit;
// a double click hands it back.
const toWorld = (mx, my) => ({ x: (mx - S.tf.x) / S.tf.k, y: (my - S.tf.y) / S.tf.k });
function nodeAt(mx, my) {
  const p = toWorld(mx, my);
  let best = null, bd = 14 / S.tf.k;
  for (const n of S.nodes) {
    const d = Math.hypot(n.x - p.x, n.y - p.y);
    if (d < n.r + bd && (!best || d < bd)) { best = n; bd = d; }
  }
  return best;
}
const mpos = (ev) => ({ mx: ev.clientX, my: ev.clientY });

canvas.addEventListener("mousemove", (ev) => {
  const { mx, my } = mpos(ev);
  if (S.drag) {
    const p = toWorld(mx, my);
    S.drag.node.x = p.x; S.drag.node.y = p.y;
    S.drag.node.vx = S.drag.node.vy = 0;
    S.drag.moved = true;
    S.fit = false;
    reheat(0.4);
    return;
  }
  if (S.pan) {
    S.tf.x += mx - S.pan.mx; S.tf.y += my - S.pan.my; S.pan = { mx, my };
    S.fit = false;
    cameraMoved();
    return;
  }
  const hover = nodeAt(mx, my);
  canvas.style.cursor = hover ? "pointer" : "grab";
  if (hover !== S.hover) { S.hover = hover; redraw(); }
});
canvas.addEventListener("mousedown", (ev) => {
  const { mx, my } = mpos(ev);
  const n = nodeAt(mx, my);
  if (n) S.drag = { node: n, moved: false };
  else S.pan = { mx, my };
});
window.addEventListener("mouseup", () => {
  if (S.drag && !S.drag.moved) {
    S.sel = S.drag.node; S.selAt = performance.now();
    vscode.postMessage({ type: "node", key: S.drag.node.key });
    animateFor(6000); // the beam rises and runs for a while, then holds still
  }
  S.drag = null; S.pan = null;
});
canvas.addEventListener("wheel", (ev) => {
  ev.preventDefault();
  const { mx, my } = mpos(ev);
  const k2 = Math.min(2.6, Math.max(0.2, S.tf.k * (ev.deltaY < 0 ? 1.12 : 0.89)));
  S.tf.x = mx - (mx - S.tf.x) * (k2 / S.tf.k);
  S.tf.y = my - (my - S.tf.y) * (k2 / S.tf.k);
  S.tf.k = k2;
  S.fit = false;
  cameraMoved();
}, { passive: false });
canvas.addEventListener("dblclick", () => { S.fit = true; reheat(0.2); });
// The avatar's clearing is fixed on screen: with him on, moving the camera
// moves it through the net, which has to step to make room.
function cameraMoved() {
  if (avatarOn()) reheat(0.2);
  else redraw();
}

// ── simulation ───────────────────────────────────────────────────────
function step() {
  const N = S.nodes;
  const cx = S.w / 2, cy = S.h * 0.45; // a little high, clear of the particle floor
  // The side bar view is wide: a stiffer vertical pull spreads the net
  // sideways around the figure instead of into a disc behind him.
  const aspect = Math.max(1, S.w / S.h), kx = 0.0012 / aspect, ky = 0.0012 * aspect;
  for (const n of N) { n.ox = n.x; n.oy = n.y; }
  for (let i = 0; i < N.length; i++) {
    const a = N[i];
    for (let j = i + 1; j < N.length; j++) {
      const b = N[j];
      let dx = a.x - b.x, dy = a.y - b.y;
      let d2 = dx * dx + dy * dy;
      if (d2 < 1) { dx = Math.random() - 0.5; dy = Math.random() - 0.5; d2 = 1; }
      const f = 1900 * a.q * b.q / d2;
      const d = Math.sqrt(d2);
      const fx = (dx / d) * f, fy = (dy / d) * f;
      a.vx += fx; a.vy += fy; b.vx -= fx; b.vy -= fy;
    }
    // gentle centering (no idle drift: a settled net stands still)
    a.vx += (cx - a.x) * kx;
    a.vy += (cy - a.y) * ky;
  }
  for (const e of S.edges) {
    const dx = e.b.x - e.a.x, dy = e.b.y - e.a.y;
    const d = Math.hypot(dx, dy) || 1;
    const f = (d - e.rest) * e.k;
    const fx = (dx / d) * f, fy = (dy / d) * f;
    e.a.vx += fx; e.a.vy += fy; e.b.vx -= fx; e.b.vy -= fy;
  }
  // Atlas units gather around their cluster's centroid, and the clusters
  // push each other apart as wholes, so the clusters keep their gaps.
  if (S.areaCount) {
    const A = S.areaCount;
    const ax = new Float64Array(A), ay = new Float64Array(A), an = new Float64Array(A);
    for (const n of N) if (n.ai >= 0) { ax[n.ai] += n.x; ay[n.ai] += n.y; an[n.ai]++; }
    for (let i = 0; i < A; i++) { ax[i] /= an[i] || 1; ay[i] /= an[i] || 1; }
    const px = new Float64Array(A), py = new Float64Array(A);
    for (let i = 0; i < A; i++) {
      for (let j = i + 1; j < A; j++) {
        const dx = ax[i] - ax[j], dy = ay[i] - ay[j];
        const d2 = Math.max(dx * dx + dy * dy, 100), d = Math.sqrt(d2);
        const f = 40000 / d2;
        px[i] += (dx / d) * f; py[i] += (dy / d) * f;
        px[j] -= (dx / d) * f; py[j] -= (dy / d) * f;
      }
    }
    for (const n of N) {
      if (n.ai < 0) continue;
      n.vx += (ax[n.ai] - n.x) * 0.008 + px[n.ai];
      n.vy += (ay[n.ai] - n.y) * 0.008 + py[n.ai];
    }
  }
  // With the avatar on, his silhouette is a clearing: nodes inside are eased
  // out toward its outline, so the net wraps around the figure instead of
  // cluttering his face. A partial correction per frame, not a wall — the
  // springs of a heavy hub may hold it just inside.
  if (avatarOn()) {
    for (const el of window.KeplerAvatar.silhouette(S.w, S.h)) {
      const ec = toWorld(el.cx, el.cy);
      const ea = el.rx / S.tf.k, eb = el.ry / S.tf.k;
      for (const n of N) {
        if (S.drag && S.drag.node === n) continue;
        const dx = n.x - ec.x, dy = n.y - ec.y;
        const q = Math.hypot(dx / ea, dy / eb);
        if (q >= 1) continue;
        if (q < 0.001) { n.x += ea * 0.1; continue; }
        const s = (1 / q - 1) * 0.12;
        n.x += dx * s; n.y += dy * s;
      }
    }
  }
  // Cooling: full motion while hot, easing to a halt as the heat runs out
  // (~15 s from a cold start); it stops early once no node moves visibly.
  const cool = Math.min(1, S.heat * 3);
  let moved = 0;
  for (const n of N) {
    if (S.drag && S.drag.node === n) continue;
    n.vx *= 0.86; n.vy *= 0.86;
    n.x += n.vx * cool; n.y += n.vy * cool;
    moved = Math.max(moved, Math.abs(n.x - n.ox), Math.abs(n.y - n.oy));
  }
  S.still = moved * S.tf.k < 0.05 ? S.still + 1 : 0;
  S.heat = S.still >= 10 ? 0 : Math.max(0, S.heat - 1 / 450);
  if (!S.heat) for (const n of N) n.vx = n.vy = 0;
}

// Until the user pans, zooms or drags, the view eases toward fitting the
// net — its 3rd–97th percentile box, so a few flung-out nodes don't shrink it.
function fit() {
  if (!S.fit || S.nodes.length < 2) { S.fitting = false; return; }
  const xs = S.nodes.map((n) => n.x).sort((p, q) => p - q);
  const ys = S.nodes.map((n) => n.y).sort((p, q) => p - q);
  const lo = Math.floor(xs.length * 0.03), hi = Math.ceil(xs.length * 0.97) - 1;
  const bw = Math.max(xs[hi] - xs[lo], 1), bh = Math.max(ys[hi] - ys[lo], 1);
  const k = Math.min(1.2, Math.max(0.2, Math.min(S.w * 0.88 / bw, S.h * 0.8 / bh)));
  const x = S.w / 2 - ((xs[lo] + xs[hi]) / 2) * k;
  const y = S.h * 0.45 - ((ys[lo] + ys[hi]) / 2) * k;
  // Within half a pixel it is there: the easing's endless tail would keep
  // the net redrawing.
  S.fitting = Math.abs(k - S.tf.k) > 0.001 || Math.abs(x - S.tf.x) > 0.5 || Math.abs(y - S.tf.y) > 0.5;
  S.tf.k += (k - S.tf.k) * 0.05;
  S.tf.x += (x - S.tf.x) * 0.05;
  S.tf.y += (y - S.tf.y) * 0.05;
}

// ── rendering ────────────────────────────────────────────────────────
// Particle floor: rows of dots riding two sine waves over a slow hill line,
// in perspective (dense and faint at the horizon, coarse up front).
function drawFloor(c, t) {
  const { w, h } = S;
  const horizon = h * 0.62, rows = 26, shift = S.tf.x * 0.15;
  for (let i = 0; i < rows; i++) {
    const p = i / (rows - 1);
    const y0 = horizon + (h * 1.05 - horizon) * p * p;
    const gap = 4.5 + p * 8, amp = 5 + p * 60, size = 0.8 + p * 1.4, fade = 0.12 + p * 0.75;
    const off = ((shift % gap) + gap) % gap;
    for (let x = -off; x < w; x += gap) {
      const wx = x + shift;
      const hill = 0.55 + 0.45 * Math.sin(wx * 0.0035 + i * 0.08 + 1.2);
      const wave = Math.sin(wx * 0.009 + t * 0.55 + i * 0.32) * 0.6 + Math.sin(wx * 0.023 - t * 0.8 + i * 0.18) * 0.4;
      c.globalAlpha = fade * (0.25 + 0.375 * (wave + 1));
      c.fillStyle = FLOOR_LUT[Math.max(0, Math.min(FLOOR_LUT.length - 1, ((x / w) * FLOOR_LUT.length) | 0))];
      c.fillRect(x, y0 - (wave * 0.5 + hill) * amp, size, size);
    }
  }
  c.globalAlpha = 1;
}

function drawBokeh(c, t) {
  const span = S.w + 60;
  for (const b of S.bokeh) {
    const x = (((b.x * S.w + S.tf.x * b.z * 0.35 + t * 3 * b.z) % span) + span) % span - 30;
    const y = b.y * S.h + S.tf.y * b.z * 0.35 + Math.sin(t * 0.3 + b.ph) * 6;
    const s = b.r * (2 + 4 * b.z);
    c.globalAlpha = (0.18 + 0.35 * b.z) * (0.6 + 0.4 * Math.sin(t * 0.8 + b.ph));
    c.drawImage(floorGlows[b.c], x - s, y - s, s * 2, s * 2);
  }
  c.globalAlpha = 1;
}

// Backdrop, bokeh and particle floor as one still layer (a frozen moment of
// the waves): repainted on resize and when panning shifts their parallax by
// a few pixels, not with every frame of the net.
function paintGround() {
  const key = S.w + "," + S.h + "," + Math.round(S.tf.x / 4) + "," + Math.round(S.tf.y / 4);
  if (key === S.groundKey) return;
  S.groundKey = key;
  const dpr = window.devicePixelRatio || 1;
  const g = S.ground || (S.ground = document.createElement("canvas"));
  g.width = Math.max(1, Math.ceil(S.w * dpr)); g.height = Math.max(1, Math.ceil(S.h * dpr));
  const x = g.getContext("2d");
  x.setTransform(dpr, 0, 0, dpr, 0, 0);
  x.drawImage(S.backdrop, 0, 0, S.w, S.h);
  x.globalCompositeOperation = "lighter";
  drawBokeh(x, 0);
  drawFloor(x, 0);
}

function drawBeam(n, t) {
  const age = Math.min(1, (performance.now() - S.selAt) / 500);
  const sx = n.x * S.tf.k + S.tf.x, sy = n.y * S.tf.k + S.tf.y;
  const tx = S.w - (panel.classList.contains("open") ? 340 : 0);
  const spread = 60 + 24 * Math.sin(t * 0.7);
  ctx.save();
  ctx.setTransform(window.devicePixelRatio || 1, 0, 0, window.devicePixelRatio || 1, 0, 0);
  const grad = ctx.createLinearGradient(sx, sy, tx, sy);
  grad.addColorStop(0, "rgba(" + GOLD + "," + (0.35 * age) + ")");
  grad.addColorStop(0.4, "rgba(" + GOLD + "," + (0.10 * age) + ")");
  grad.addColorStop(1, "rgba(" + GOLD + ",0)");
  ctx.fillStyle = grad;
  ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(tx, S.h * 0.2 - spread); ctx.lineTo(tx, S.h * 0.8 + spread); ctx.closePath(); ctx.fill();
  for (let i = 0; i < 12; i++) {
    const p = (t * 0.22 + i / 12) % 1;
    const yy = sy + (S.h * 0.5 - sy) * p + Math.sin(t * 2 + i) * 16 * p;
    const xx = sx + (tx - sx) * p;
    ctx.fillStyle = "rgba(" + GOLD + "," + (0.7 * (1 - p) * age) + ")";
    ctx.beginPath(); ctx.arc(xx, yy, 1.1 + p, 0, Math.PI * 2); ctx.fill();
  }
  ctx.restore();
}

const avatarOn = () => !!(window.KeplerAvatar && window.KeplerAvatar.enabled);

// The figure's sprite fades out at its edge; a soft dark body along its silhouette lets it
// stand in front of the net — links passing behind him fade out.
function drawBody() {
  for (const e of window.KeplerAvatar.silhouette(S.w, S.h)) {
    fctx.save();
    fctx.translate(e.cx, e.cy);
    fctx.scale(1, e.ry / e.rx);
    const g = fctx.createRadialGradient(0, 0, 0, 0, 0, e.rx);
    g.addColorStop(0, "rgba(5,3,16,0.8)");
    g.addColorStop(0.7, "rgba(5,3,16,0.6)");
    g.addColorStop(1, "rgba(5,3,16,0)");
    fctx.fillStyle = g;
    fctx.beginPath(); fctx.arc(0, 0, e.rx, 0, Math.PI * 2); fctx.fill();
    fctx.restore();
  }
}

// Screen rects that labels must never cover: the HUD panels (read from the
// DOM so CSS changes can't desync) plus the avatar's status readout. Measured
// once per layout change, not per frame (each read forces a layout).
const hudEls = ["hudTL", "hudTR", "avatarBtn", "subs"].map((id) => document.getElementById(id)).filter(Boolean);
let hudCache = null;
function hudRects() {
  if (!hudCache) {
    hudCache = [];
    for (const el of hudEls) {
      const r = el.getBoundingClientRect();
      if (r.width) hudCache.push({ el, x: r.left - 6, y: r.top - 6, w: r.width + 12, h: r.height + 12 });
    }
  }
  return hudCache.filter((r) => r.el !== subsEl || subsEl.classList.contains("show"));
}
const hudMoved = () => { hudCache = null; frontDirty = true; wake(); };
window.addEventListener("resize", hudMoved);
const hudObserver = new ResizeObserver(hudMoved);
for (const el of hudEls) hudObserver.observe(el);
const overlap = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

// Greedy label placement: highest priority first, skip any label whose box
// would hit an already placed label or a HUD rect.
function drawLabels(labels, statusBox) {
  if (!labels.length) return;
  const blocked = hudRects();
  if (statusBox) blocked.push(statusBox);
  // No labels painted over the figure (checked against its real silhouette).
  const sil = avatarOn() ? window.KeplerAvatar.silhouette(S.w, S.h) : [];
  const onFigure = (x, y) => sil.some(e => Math.hypot((x - e.cx) / e.rx, (y - e.cy) / e.ry) < 1);
  labels.sort((a, b) => b.prio - a.prio);
  fctx.textAlign = "center";
  for (const l of labels) {
    fctx.font = l.size + "px ui-monospace, monospace";
    const w = fctx.measureText(l.text).width;
    const box = { x: l.sx - w / 2 - 3, y: l.sy - l.size - 1, w: w + 6, h: l.size + 5 };
    if (box.x < 0 || box.x + box.w > S.w || box.y < 0 || box.y + box.h > S.h) continue;
    if (blocked.some(b => overlap(box, b))) continue;
    if (onFigure(box.x, box.y + box.h / 2) || onFigure(box.x + box.w, box.y + box.h / 2) || onFigure(l.sx, l.sy)) continue;
    blocked.push(box);
    fctx.fillStyle = l.color;
    fctx.fillText(l.text, l.sx, l.sy);
  }
}

// flow: the net's clock advanced since the last frame — the data pulses move.
function draw(flow) {
  const t = S.clock / 1000;
  const k = S.tf.k;
  paintGround();
  ctx.globalCompositeOperation = "source-over";
  ctx.drawImage(S.ground, 0, 0, S.w, S.h);
  ctx.globalCompositeOperation = "lighter";
  if (!S.nodes.length) { ctx.globalCompositeOperation = "source-over"; return; }
  const labels = [];
  S.boot = Math.min(1, (performance.now() - S.born) / 1100);
  const B = S.boot;

  const hov = S.hover || S.sel;
  const neigh = hov ? S.adj.get(hov.key) : null;
  const dimmed = !!hov;
  const lit = (n) => !dimmed || n === hov || (neigh && neigh.has(n.key));
  // Nodes that arrived with a refresh fade in over ~800ms.
  const fadeIn = (n) => n.appear ? Math.min(1, (performance.now() - n.appear) / 800) : 1;

  if (S.sel && S.byKey.has(S.sel.key)) drawBeam(S.sel, t);

  ctx.save();
  ctx.translate(S.tf.x, S.tf.y);
  ctx.scale(k, k);

  for (const n of S.nodes) {
    if (!n.burst) continue;
    ctx.globalAlpha = (lit(n) ? 0.9 : 0.12) * B * fadeIn(n);
    ctx.save();
    ctx.translate(n.x, n.y);
    ctx.rotate(n.phase + t * 0.025 * n.spin);
    ctx.drawImage(n.burst, -n.reach, -n.reach, n.reach * 2, n.reach * 2);
    ctx.restore();
  }

  // Links: the batched net, the bright paths on top; hover lights a node's
  // links, and whatever the avatar is looking at shows its links too, so you
  // see in which context the assistant is thinking.
  for (const e of S.edges) {
    e.cx = (e.a.x + e.b.x) / 2 - (e.b.y - e.a.y) * e.bend;
    e.cy = (e.a.y + e.b.y) / 2 + (e.b.x - e.a.x) * e.bend;
  }
  const curve = (e) => { ctx.moveTo(e.a.x, e.a.y); ctx.quadraticCurveTo(e.cx, e.cy, e.b.x, e.b.y); };
  ctx.globalAlpha = (dimmed ? 0.2 : 1) * B;
  for (const b of S.buckets) {
    ctx.strokeStyle = b.style;
    ctx.lineWidth = b.width / k;
    ctx.beginPath();
    for (const e of b.edges) curve(e);
    ctx.stroke();
  }
  ctx.globalAlpha = B;
  for (const e of S.paths) {
    ctx.beginPath();
    curve(e);
    if (dimmed) {
      ctx.strokeStyle = "rgba(" + e.rgb + ",0.025)";
      ctx.lineWidth = 1 / k;
      ctx.stroke();
      continue;
    }
    ctx.strokeStyle = "rgba(" + e.rgb + ",0.07)";
    ctx.lineWidth = 5 / k;
    ctx.stroke();
    ctx.strokeStyle = "rgba(" + e.hi + ",0.55)";
    ctx.lineWidth = 1.1 / k;
    ctx.stroke();
  }
  const focusNode = S.avatarFocus ? S.byKey.get(S.avatarFocus) : null;
  if (hov || focusNode) {
    for (const e of S.edges) {
      const on = hov && (e.a === hov || e.b === hov);
      if (!on && !(focusNode && (e.a === focusNode || e.b === focusNode))) continue;
      const a = on ? 0.9 : 0.6;
      ctx.beginPath();
      curve(e);
      const g = ctx.createLinearGradient(e.a.x, e.a.y, e.b.x, e.b.y);
      g.addColorStop(0, "rgba(" + e.a.rgb + "," + a + ")");
      g.addColorStop(1, "rgba(" + e.b.rgb + "," + a + ")");
      ctx.strokeStyle = g;
      ctx.lineWidth = 1.5 / k;
      ctx.globalAlpha = B;
      ctx.stroke();
      ctx.globalAlpha = 0.18 * B;
      ctx.lineWidth = 5 / k;
      ctx.stroke();
    }
  }

  // data pulses: a glowing head with a short trail along the curve
  for (const p of S.pulses) {
    if (flow) p.t += p.sp;
    if (p.t >= 1) {
      p.t = 0;
      p.e = S.flow[(Math.random() * S.flow.length) | 0];
      continue;
    }
    const e = p.e;
    if (dimmed && e.a !== hov && e.b !== hov) continue;
    for (let i = 5; i >= 0; i--) {
      const tt = p.t - i * 0.018;
      if (tt < 0) continue;
      const u = 1 - tt;
      const x = u * u * e.a.x + 2 * u * tt * e.cx + tt * tt * e.b.x;
      const y = u * u * e.a.y + 2 * u * tt * e.cy + tt * tt * e.b.y;
      if (i === 0) {
        const s = 9 / k;
        ctx.globalAlpha = 0.9 * B;
        ctx.drawImage(spark, x - s, y - s, s * 2, s * 2);
      }
      const s = (1.8 - i * 0.22) / k;
      ctx.globalAlpha = 0.85 * (1 - i / 6) * B;
      ctx.fillStyle = "rgb(" + e.hi + ")";
      ctx.fillRect(x - s / 2, y - s / 2, s, s);
    }
  }

  for (const n of S.nodes) {
    const isHov = n === hov;
    const alpha = (lit(n) ? 1 : 0.15) * B * fadeIn(n);
    ctx.globalAlpha = alpha;
    const gr = n.r * (isHov ? 5.5 : 4.2) * (0.85 + 0.15 * Math.sin(t * 1.3 + n.phase));
    ctx.drawImage(n.glow, n.x - gr, n.y - gr, gr * 2, gr * 2);
    if (n.r >= 8 || isHov) {
      ctx.strokeStyle = "rgba(" + n.rgb + ",0.5)";
      ctx.lineWidth = 0.7 / k;
      ctx.beginPath(); ctx.arc(n.x, n.y, n.r * 1.5, 0, Math.PI * 2); ctx.stroke();
    }
    if (n.burst || isHov) {
      ctx.setLineDash([1.5 / k, 3.5 / k]);
      ctx.lineDashOffset = -t * 4 / k;
      ctx.strokeStyle = "rgba(" + n.rgb + ",0.4)";
      ctx.beginPath(); ctx.arc(n.x, n.y, n.r * 2.3, 0, Math.PI * 2); ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.fillStyle = "rgb(" + n.rgb + ")";
    ctx.beginPath(); ctx.arc(n.x, n.y, n.r * 0.45, 0, Math.PI * 2); ctx.fill();
    if (n.r >= 5 || isHov) {
      ctx.fillStyle = "rgb(" + n.hi + ")";
      ctx.beginPath(); ctx.arc(n.x, n.y, n.r * 0.22, 0, Math.PI * 2); ctx.fill();
    }

    if (n === S.sel || n.key === S.avatarFocus) {
      ctx.strokeStyle = "rgba(" + GOLD + ",0.8)";
      ctx.lineWidth = (n.key === S.avatarFocus ? 1.6 : 1) / k;
      ctx.beginPath(); ctx.arc(n.x, n.y, n.r * 1.5 + 8 + Math.sin(t * 2.2) * 1.6, 0, Math.PI * 2); ctx.stroke();
    }
    // Labels are collected, not drawn: a declutter pass in screen space
    // places them by priority and drops any that would collide. Atlas
    // units are named once zoomed in.
    const isNeigh = neigh && neigh.has(n.key);
    const isFocus = n.key === S.avatarFocus;
    if (isHov || isNeigh || isFocus || n === S.sel || n.factCount >= 14 || (n.repo && k >= 1.6)) {
      labels.push({
        text: n.name.slice(0, 26),
        sx: n.x * k + S.tf.x, sy: (n.y - n.r * 1.5) * k + S.tf.y - 6,
        prio: isHov ? 1000 : n === S.sel ? 900 : isFocus ? 850 : isNeigh ? 400 : n.factCount,
        color: isHov || isFocus ? "rgba(244,238,255,0.95)" : "rgba(204,194,236," + (0.75 * alpha) + ")",
        size: isHov || isFocus ? 10.5 : 8.5,
      });
    }
  }
  ctx.restore();
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";
  ctx.drawImage(S.vignette, 0, 0, S.w, S.h);
  S.labels = labels;
}

// Front layer, every frame: the figure, the net's labels and the sync note.
function drawFront() {
  fctx.clearRect(0, 0, S.w, S.h);
  if (!S.nodes.length) return;
  if (avatarOn()) drawBody();

  // Avatar in front of the net, in screen space (pan/zoom move the net only).
  let statusBox = null;
  if (window.KeplerAvatar) {
    // An avatar bug must never kill the render loop (and with it the net).
    try {
      const res = window.KeplerAvatar.frame(fctx, S.w, S.h, performance.now(), avatarApi);
      const focus = res ? res.focusKey : null;
      // The net lights what he looks at: a new gaze redraws it once.
      if (focus !== S.avatarFocus) { S.avatarFocus = focus; netDirty = true; }
      statusBox = res ? res.statusBox : null;
    } catch (e) {
      if (!avatarErrorShown) {
        avatarErrorShown = true;
        console.error("[avatar]", e);
        toast.textContent = "avatar error · " + e.message;
        toast.style.display = "block";
      }
    }
  }

  drawLabels(S.labels, statusBox);

  if (syncMsg) {
    if (performance.now() > syncMsg.until) syncMsg = null;
    else {
      const left = (syncMsg.until - performance.now()) / 5000;
      fctx.font = "9px ui-monospace, monospace";
      fctx.textAlign = "right";
      fctx.fillStyle = "rgba(" + GOLD + "," + Math.min(0.85, left * 2) + ")";
      fctx.fillText(syncMsg.text, S.w - 18, 96);
    }
  }
}

// The side bar view is open all day: the net (~800 nodes, ~3.5k links with
// the full atlas) steps and redraws at 30 fps while it settles, eases its
// camera or animates a change, once per hover/selection/gaze change, and not
// at all when it stands still. The avatar in front runs ~30 fps while he
// speaks, thinks or listens, ~12 otherwise (his motion is time-based); the
// front also redraws with every net frame, for the labels.
const netHot = () => S.nodes.length > 0 && (S.heat > 0 || S.fitting);
function tick(now) {
  raf = 0;
  if (!viewVisible) return;
  const hot = netHot(), live = hot || now < S.liveUntil;
  if ((netDirty || live) && now - lastNet >= 29) {
    const dt = live ? Math.min(now - lastNet, 100) : 0;
    S.clock += dt;
    lastNet = now;
    netDirty = false;
    if (hot) { if (S.heat > 0) step(); fit(); }
    draw(dt > 0);
    frontDirty = true;
  }
  const every = !S.nodes.length ? 0 : avatarOn() ? (ACTIVE.has(avatarMode) ? 33 : 83) : syncMsg ? 83 : 0;
  if (frontDirty || (every && now - lastFront >= every - 4)) {
    lastFront = now;
    frontDirty = false;
    drawFront();
  }
  let next = Infinity;
  if (netDirty || netHot() || now < S.liveUntil) next = lastNet + 29;
  if (every) next = Math.min(next, lastFront + every - 4);
  if (next < Infinity) wakeIn(next - now);
}

vscode.postMessage({ type: "ready" });
