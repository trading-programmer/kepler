// assistant/orbitHost.js — the host side of the orbit and of a session tab, in the server, so VS Code, a browser and the
// phone app show the same pages, each through one channel (api/orbit.js): the sessions' stream for the orbit, a chat's
// stream per pane, the polls (the cockpit, the plugins' parts while their plugin runs, the backlog), the team's stream,
// the assistant's state for its mascot, the plugins' own messages (assistant/orbitPlugins.js) and every action. What only
// the client can do — ask the owner (a confirm, a pick, a line of text, files to attach), open a file or a link (a link
// starting with "/" is the server's own: the client resolves it against the server's address), the clipboard, a new
// tab, its own commands — the host asks the client for: ui.ask(type, …) answered by a host:reply, ui.tell(type, …)
// without one; both arrive at the client as host:<type>.
//
// The host reads Kepler over its own HTTP API (loopback): one code path for every client.

import fs from "node:fs";
import path from "node:path";
import { ide } from "./ide.js";
import { defaultProvider, isProviderReady } from "./sessionHost.js";
import { isPluginActive, pluginSummaries } from "../core/plugins.js";
import { assistantName, ownerFirstName } from "../core/identity.js";
import { isSetUp } from "../core/setupState.js";
import { handlePluginMessage, joinBroadcasts, toEveryPage } from "./orbitPlugins.js";
import { renameOver } from "../core/renameOver.js";
import { mediaType } from "./mediaTool.js";
import { listRepos } from "../git/repoRegistry.js";

const who = () => assistantName();
// The hosts' timers keep no process alive on their own (the HTTP server does that): a test ends when its server closes.
const every = (fn, ms) => { const t = setInterval(fn, ms); t.unref?.(); return t; };

// What the hosts keep between their clients: the provider and, per provider, the model, effort and permission mode
// last picked in a chat (a new or resumed session starts on them), the start mode of a Claude session that has none
// picked yet (the VS Code client's initialPermissionMode: an SDK session ignores the settings' defaultMode and starts in
// "default", which asks before every edit), the groups of Teams chats (host:seed: seed below), and the orbit's desk
// (deskOf).
const KEPT = path.resolve("data/orbit-host.json");
function kept() {
  try { return JSON.parse(fs.readFileSync(KEPT, "utf8")); } catch (e) { if (e.code === "ENOENT") return {}; throw e; }
}
function keep(patch) {
  const next = { ...kept(), ...patch };
  fs.writeFileSync(KEPT + ".tmp", JSON.stringify(next, null, 1));
  renameOver(KEPT + ".tmp", KEPT);
  return next;
}
const remembered = (provider) => kept().providers?.[provider] ?? {};
function remember(provider, patch) {
  const k = kept();
  keep({ providers: { ...k.providers, [provider]: { ...k.providers?.[provider], ...patch } } });
}
export function startSettings(provider) {
  // The last pick while it can still take a session here, else the chat's provider (a Copilot-only install: Copilot).
  const k = kept(), p = provider || (isProviderReady(k.provider) ? k.provider : defaultProvider()), r = remembered(p);
  const mode = r.mode || (p === "claude" ? k.initialMode : undefined);
  return { provider: p, model: r.model || undefined, effort: r.effort || undefined, permissionMode: mode || undefined };
}
// What the VS Code extension sends on each connect: the start mode as its settings have it now, and — once — the picks
// and groups it kept itself (what is kept here already wins).
export function seed({ provider, providers, initialMode, teamsGroups }) {
  const k = kept();
  if (k.seeded) { if (initialMode !== k.initialMode) keep({ initialMode: initialMode ?? undefined }); return; }
  keep({
    seeded: true, provider: k.provider ?? provider ?? undefined, initialMode: initialMode ?? undefined,
    providers: { ...providers, ...k.providers }, teamsGroups: k.teamsGroups ?? (Array.isArray(teamsGroups) ? teamsGroups : []),
  });
}

// The orbit's desks (media/desk.js — the cockpit on an ultrawide screen, the desktop on any other wide one), each its
// own layout: where each window stands and how big (w, h null: its own size), which lies on top (z), maximized or not
// (max: where it stood before); then the session each chat pane shows, the stations open — a built-in one by its key, a
// plugin's as "plugin:<plugin>:<id>" — and the widgets a desktop screen has taken out of its column. One for every
// client, kept here. A layout kept before there were two desks (rects alone) is the cockpit's.
const STATIONS = new Set(["teams", "backlog", "oncall", "knowledge", "research", "news", "settings", "holodeck", "git", "media", "marketplace"]);
const PLUGIN_STATION = /^plugin:[a-z][a-z0-9-]{1,39}:[\w-]{1,64}$/;
const WIDGET = /^(?:[a-z]{2,20}|plugin:[a-z][a-z0-9-]{1,39}:[\w-]{1,64})$/;
// The kept layout as today's, without the stations that are gone (the Workers; People, now a plugin's): saved again with one, deskOf would
// refuse it.
function keptDesk() {
  const d = kept().desk;
  return d ? deskOf({ ...d, open: d.open.filter((k) => STATIONS.has(k) || PLUGIN_STATION.test(k)) }) : null;
}

export function deskOf(d) {
  const size = (v) => v === null || Number.isFinite(v);
  const place = (r) => r && Number.isFinite(r.x) && Number.isFinite(r.y) && size(r.w) && size(r.h);
  const rectsOk = (rs) => rs && typeof rs === "object" && !Array.isArray(rs)
    && Object.values(rs).every((r) => place(r) && Number.isFinite(r.z) && (r.max === undefined || place(r.max)));
  const layouts = d?.layouts ?? (d?.rects ? { cockpit: d.rects, desktop: {} } : null);
  const ok = d && typeof d === "object" && layouts && typeof layouts === "object" && rectsOk(layouts.cockpit) && rectsOk(layouts.desktop)
    && Array.isArray(d.chats) && d.chats.every((k) => k === null || typeof k === "string")
    && Array.isArray(d.open) && d.open.every((k) => STATIONS.has(k) || PLUGIN_STATION.test(k))
    && (d.popped === undefined || (Array.isArray(d.popped) && d.popped.length <= 64 && d.popped.every((k) => typeof k === "string" && WIDGET.test(k))));
  if (!ok) throw new Error(`not a desk layout: ${JSON.stringify(d)?.slice(0, 200)}`);
  return { layouts: { cockpit: layouts.cockpit, desktop: layouts.desktop }, chats: d.chats, open: d.open, popped: d.popped ?? [] };
}

// The orbit's theme, one for every client (the screensaver's too): the built-in Earth or a plugin's ("<plugin>/<theme>",
// its manifest's themes). Kept even while its plugin is off: the orbit shows the Earth then, and the theme again once it
// is back.
const THEME = /^(?:earth|[a-z][a-z0-9-]{1,39}\/[\w-]{1,64})$/;
export function themeOf(t) {
  if (typeof t !== "string" || !THEME.test(t)) throw new Error(`not a theme: ${JSON.stringify(t)?.slice(0, 100)}`);
  return t;
}
export const orbitTheme = () => kept().theme ?? "earth";

// The blocks of a server-sent event stream. The search for a block's end goes on where the last chunk's stopped: a
// session's snapshot runs to megabytes and comes in many chunks.
async function* sseBlocks(body) {
  const decoder = new TextDecoder();
  let buf = "", from = 0;
  for await (const chunk of body) {
    buf += decoder.decode(chunk, { stream: true });
    let start = 0, i;
    while ((i = buf.indexOf("\n\n", Math.max(start, from))) >= 0) { yield buf.slice(start, i); start = i + 2; }
    buf = buf.slice(start);
    from = Math.max(0, buf.length - 1);
  }
}
// The objects of a newline-delimited JSON stream (/api/ask-deep), each as its line is complete.
async function* ndjsonLines(body) {
  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of body) {
    buf += decoder.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) yield JSON.parse(line);
    }
  }
  if (buf.trim()) yield JSON.parse(buf);
}

const PICTURE_TYPES = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".bmp": "image/bmp", ".svg": "image/svg+xml" };
const sessionTitle = (meta) => {
  const t = (meta && meta.title) || "New session";
  return t.length > 32 ? t.slice(0, 31) + "…" : t;
};

// The hosts of one Kepler: base is its own address (loopback); retryMs how soon a failed read is asked again; active(id)
// whether a plugin runs, plugins() the plugin list (core/plugins.js; a test's own).
export function createOrbitHosts({ base, retryMs = 30_000, active = isPluginActive, plugins = pluginSummaries }) {
  async function api(pathname, { method = "GET", body, timeout = 15000 } = {}) {
    const res = await fetch(base + pathname, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeout),
    });
    if (!res.ok) {
      // Kepler says why in { error } (a name taken, a repo unknown); show that. The rest it said rides along (a refused
      // save's reasons per setting).
      const body = await res.json().catch(() => null);
      throw Object.assign(new Error((body && body.error) || res.status + " " + res.statusText), { status: res.status, body });
    }
    return res.json();
  }
  // A stream of Kepler's (SSE): each block's event and its data, until the signal aborts it or it ends.
  async function* events(pathname, signal) {
    const res = await fetch(base + pathname, { signal });
    if (!res.ok) throw new Error(res.status + " " + res.statusText);
    for await (const block of sseBlocks(res.body)) {
      const event = /^event: (.+)$/m.exec(block)?.[1];
      const data = /^data: (.+)$/m.exec(block)?.[1];
      if (event && data) yield { event, data: JSON.parse(data) };
    }
  }

  // ── The assistant's state (/api/state) for its mascot: one read for every orbit, at the rate the fastest shown one wants;
  // a host hears only of a change, and of the last state when it shows again. Unreachable: { mode: "offline" }. ──
  const stateFeed = (() => {
    const subs = new Set();
    let last = null, lastKey = "", timer = null, rate = Infinity, busy = false;
    async function poll() {
      if (busy) return;
      busy = true;
      let s;
      try { s = await api("/api/state", { timeout: 3000 }); } catch { s = { mode: "offline" }; }
      finally { busy = false; }
      // `now` changes on every read: left out of the comparison.
      const key = JSON.stringify({ ...s, now: undefined });
      if (key === lastKey) return;
      lastKey = key;
      last = s;
      for (const sub of subs) if (sub.on) sub.fn(s);
    }
    function retime() {
      const ms = Math.min(...[...subs].filter((x) => x.on).map((x) => x.ms));
      if (ms === rate) return;
      clearInterval(timer);
      rate = ms;
      timer = ms === Infinity ? null : every(poll, ms);
    }
    return {
      subscribe(ms, fn) {
        const sub = { ms, fn, on: false };
        subs.add(sub);
        return {
          visible(on) { if (sub.on === on) return; sub.on = on; retime(); if (on && last) fn(last); },
          resend() { if (sub.on && last) fn(last); }, // a page loaded again
          dispose() { subs.delete(sub); retime(); },
        };
      },
    };
  })();

  // ── the backlog (media/backlog.js): what the orbit's station does ──
  const BOARD = "default";
  const BACKLOG_OPS = {
    addEpic: (m) => ["POST", `/epics`, m.body],
    editEpic: (m) => ["PATCH", `/epics/${encodeURIComponent(m.key)}`, m.body],
    removeEpic: (m) => ["DELETE", `/epics/${encodeURIComponent(m.key)}`],
    addItem: (m) => ["POST", `/items`, m.body],
    editItem: (m) => ["PATCH", `/items/${encodeURIComponent(m.id)}`, m.body],
    removeItem: (m) => ["DELETE", `/items/${encodeURIComponent(m.id)}`],
  };
  // The board, with whether Kepler has its own backlog enabled (the station shows only then).
  async function loadBoard() {
    const [boardData, meta] = await Promise.all([api(`/api/backlog-admin/${BOARD}`, { timeout: 8000 }), api("/api/backlog-admin", { timeout: 8000 })]);
    return { board: BOARD, epics: boardData.epics, items: boardData.items, enabled: meta.enabled === true };
  }
  // An edit of the board: what backlog.js takes back (opDone). Refused, with no form to show it at — a card dragged, an
  // epic deleted from its row — the client says so.
  async function backlogOp(msg, ui) {
    const [method, sub, body] = BACKLOG_OPS[msg.op](msg);
    try {
      return { type: "opDone", ok: true, keep: !!msg.keep, data: await api(`/api/backlog-admin/${BOARD}${sub}`, { method, body }), drag: !!msg.drag };
    } catch (e) {
      if (msg.drag || (!msg.id && msg.op === "removeEpic")) ui.tell("notify", { level: "error", text: `${who()} backlog: ${e.message}` });
      return { type: "opDone", ok: false, error: e.message, drag: !!msg.drag };
    }
  }
  // A new session in a folder the owner picks (the client's folders, else those recent Claude sessions ran in, then the
  // repositories under the workspace's folders: with no session yet there was nothing to pick, only a path to type — not
  // Copilot's: its look starts a process and takes seconds), on the provider and settings last picked; null when none
  // is picked. Chrome is the session's own switch since (its settings panel, sessionHost setChrome).
  async function startNewSession(ui) {
    const recent = await api("/api/sessions/recent?providers=claude", { timeout: 20000 }).then((r) => r.sessions).catch(() => []);
    const ran = [...new Set(recent.map((r) => r.cwd).filter(Boolean))].slice(0, 20), same = (p) => path.normalize(p).toLowerCase();
    const folders = [...ran, ...listRepos().filter((r) => !r.worktreeOf && !ran.some((f) => same(f) === same(r.path))).map((r) => path.normalize(r.path))].slice(0, 30);
    const cwd = await ui.ask("pickFolder", { placeholder: "Where should the session work?", folders });
    if (!cwd) return null;
    const body = Object.assign(startSettings(), { cwd });
    try { return await api("/api/sessions", { method: "POST", body, timeout: 60000 }); }
    catch (e) { ui.tell("notify", { level: "error", text: `${who()}: ${e.message}` }); return null; }
  }

  // ── one chat (media/session.js): it follows a session's stream into the page and turns what the owner does there into
  // API calls. A session tab holds one for its session; the orbit points one per pane at the session it docks (bind).
  // on.meta(meta): the session's meta changed (a tab's title); on.key(old, now): it runs under another key (Resume;
  // now null: ended); on.open(meta): a session started from this chat (a model of the other provider).
  // show(visible): the page shows or not — hidden, the chat follows no stream. ──
  function sessionBridge(post, ui, on = {}, initial = null) {
    let current = initial, ctrl = null, recording = false, dictating = null, disposed = false, visible = false;
    let talking = null; // what is being spoken for the page
    let voice = null; // the page's chat as the session's voice knows it (media/voice.js client)
    let over = false; // the stream said gone, or End ended the session: no reconnecting (bind or a reloaded page tries)
    // What the page has of the session: { key, rev, from } — its items up to the rev, from the item `from`
    // on (null: from the first) — so a stream that starts again (shown again, back after a drop, the page's own cache on
    // a bind) asks only for the rest (assistant/sessionHost.js attach). Set by what the page says it has (its bind, its
    // ready), then by what went to it; null: the page has nothing of it, the whole snapshot.
    let have = null;
    // Each bind and release counts: what was asked before a later one (a look-up that came back after the owner's
    // tap on another session) knows it is not wanted any more.
    let gen = 0;
    const key = () => encodeURIComponent(current.key);
    const call = (pathname, opts) => api(pathname, opts).catch((e) => post({ type: "error", error: e.message }));
    // The server sends a delta per token: gathered per item for 80 ms, so the chat gets a few posts a second, not dozens.
    const deltas = new Map(); // item id → text not posted yet
    let deltaTimer = null;
    let streaming = new Set(); // the ids of the texts streaming in
    // The stream's snapshot went to the page: from then on, what it sends is what changed — so a page shown
    // again while the stream ran on is told it is current (show), not left waiting for a snapshot that never comes.
    let snapped = false;
    function flushDeltas() {
      clearTimeout(deltaTimer);
      deltaTimer = null;
      for (const [id, text] of deltas) post({ type: "delta", data: { id, text }, key: current.key });
      deltas.clear();
    }
    // The stream closed: what it still had waiting goes with it (the next one starts with a snapshot).
    function stop() {
      if (ctrl) { ctrl.abort(); ctrl = null; }
      clearTimeout(deltaTimer);
      deltaTimer = null;
      deltas.clear();
      streaming.clear();
      snapped = false;
    }

    async function connect() {
      if (disposed || over || (!visible && !speaks()) || !current || !current.key || ctrl) return;
      const mine = new AbortController();
      ctrl = mine;
      snapped = false;
      const of = current.key;
      // What the page has: its rev, where its items start, the ones it holds cut (its cache's — they come whole again).
      const cursor = have?.key === current.key && new URLSearchParams({ since: have.rev, ...(have.from != null && { from: have.from }), ...(have.cut?.length && { whole: have.cut.join(",") }) });
      const since = cursor ? `?${cursor}` : "";
      try {
        for await (const { event, data: d } of events("/api/sessions/" + key() + "/stream" + since, mine.signal)) {
          // Stopped meanwhile (a bind to another session, a release): the blocks its last chunk still held
          // are not this chat's any more. Handled, the one before's items went into the new one's pane, its meta became
          // the new one's (a send to the old key), its rev the new one's cursor.
          if (mine.signal.aborted) break;
          if (event === "delta") { deltas.set(d.id, (deltas.get(d.id) ?? "") + d.text); deltaTimer ??= setTimeout(flushDeltas, 80); continue; }
          flushDeltas(); // the deltas before it go first
          if (event === "gone") over = true;
          if (event === "meta" || event === "snapshot") { current = Object.assign({}, current, d.meta || d); on.meta?.(current); }
          // A whole snapshot: the page has the session from its first item; a delta keeps where the page's items start.
          if (event === "snapshot") {
            streaming = new Set(d.items.filter((it) => it.streaming).map((it) => it.id));
            have = { key: current.key, rev: d.rev, from: d.since != null ? have.from : null };
            snapped = true;
          }
          if (event === "item") {
            if (d.streaming) streaming.add(d.id); else streaming.delete(d.id);
            if (have?.key === current.key && d.rev > have.rev) have.rev = d.rev;
          }
          // With its key: a chat drawn from the page's cache for another session takes none of it
          // (media/session.js), and one whose init got lost on the way still takes what is its own.
          post({ type: event, data: d, key: of });
          // Hidden meanwhile: the stream closes once no text streams in (a snapshot carries a streaming text empty).
          if (!visible && !streaming.size && !speaks()) { stop(); break; }
        }
      } catch {
        if (!mine.signal.aborted) { flushDeltas(); post({ type: "offline" }); }
      } finally {
        if (ctrl === mine) {
          ctrl = null;
          if (!mine.signal.aborted && !over && !disposed) setTimeout(connect, 3000);
        }
      }
    }

    // Whether this page speaks the session's answers: then its stream goes on while something covers the window.
    const speaks = () => !!voice && !!current?.voice && current.voiceAt === voice;
    // Hidden, no stream; shown again, it reconnects and starts with a snapshot. Shown while its stream still runs — a
    // text streamed in as the page went away, or the page's hidden never got here, or said again (the app says visible
    // once more after a load) — the page catching up (media/session.js: its bar) hears "current" once the snapshot went:
    // what came since went down before it, in order — unless into a stream that was dead already (a network that changed),
    // so with the rev of the last item sent: a page that is behind asks. A snapshot still on its way is that word itself.
    function show(on) {
      const was = visible;
      visible = on;
      if (!on) { if (was && !streaming.size && !speaks()) stop(); return; }
      if (ctrl) { if (snapped) post({ type: "current", key: current.key, rev: have.rev }); }
      else if (!was) connect();
    }

    // The chat follows this session from now on (the orbit's dock; a tab binds once). had: what the page has of it
    // already ({ key, rev, from } — the orbit's chat painted from its cache), only the rest comes.
    // waits: its stream only once connect() is called — the session is looked up first (restoreFocus).
    function bind(meta, had = null, { waits = false } = {}) {
      stop();
      gen++;
      over = false;
      current = meta;
      have = had?.key === meta.key ? had : null;
      post({ type: "init", meta: current });
      if (!waits) connect();
    }

    // Resume: the same session (its transcript; Copilot keeps its own) under a new key, in this chat.
    async function resume(force) {
      try {
        const m = await api("/api/sessions", { method: "POST", body: Object.assign(startSettings(current.provider || "claude"), { cwd: current.cwd, resume: current.sessionId, force: !!force }), timeout: 60000 });
        const old = current.key;
        bind(m);
        on.key?.(old, m.key);
      } catch (e) {
        if (!force && /two drivers/.test(e.message)) {
          const pick = await ui.ask("confirm", { text: "Another Claude client has this session open. Resume it here anyway? Two drivers interleave its transcript: close it there first.", options: ["Resume anyway"] });
          if (pick) return resume(true);
          return;
        }
        post({ type: "error", error: e.message });
      }
    }

    async function handle(msg) {
      // The chat's page loaded (again, after a reload of the view): it starts empty, so a fresh snapshot.
      if (msg.type === "ready") {
        voice = msg.client ?? voice;
        if (!current) return;
        stop();
        over = false;
        have = null;
        post({ type: "init", meta: current });
        connect();
        return;
      }
      if (!current) return;
      switch (msg.type) {
        // The whole session after all: the chat showed only the part it kept (its "Earlier messages").
        case "history": stop(); have = null; connect(); break;
        // From what the page has after all: it found itself lacking what went to it — an item whose rev
        // skipped one, a meta or a delta from beyond its last item: a down batch lost on the way (the relay gives one up
        // after three tries). The stream again from its own cursor; one of another session's, the whole.
        case "catchUp": stop(); have = msg.have?.key === current.key ? msg.have : null; connect(); break;
        // ide: what the editor showed as the message was sent (the VS Code extension tells the chat; session.js drawIde).
        case "send":
          voice = msg.client ?? voice;
          call("/api/sessions/" + key() + "/messages", { method: "POST", body: { text: msg.text, images: msg.images || [], files: msg.files || [], ide: msg.ide || null, ...(msg.client && { client: msg.client }) }, timeout: 30000 });
          break;
        // Files to attach: the client's picker, from the session's folder; they go by path.
        case "attach": {
          const files = await ui.ask("attach", { cwd: current.cwd ?? null });
          if (files?.length) post({ type: "attached", files });
          break;
        }
        // The session's slash commands for the composer's "/" list, once per session: labelled with the key
        // they belong to — the orbit's pane may follow another session by the time they come. Not come (Kepler away, the
        // ask timed out): commands null, so the chat asks again with its next snapshot instead of never.
        case "commands": {
          const of = current.key;
          api("/api/sessions/" + key() + "/commands", { timeout: 60000 })
            .then((r) => post({ type: "commands", data: { key: of, commands: r.commands } }))
            .catch((e) => { post({ type: "commands", data: { key: of, commands: null } }); post({ type: "error", error: e.message }); });
          break;
        }
        case "answer": call("/api/sessions/" + key() + "/asks/" + encodeURIComponent(msg.id), { method: "POST", body: msg.body }); break;
        case "interrupt": call("/api/sessions/" + key() + "/interrupt", { method: "POST" }); break;
        // A running command or sub-agent to the background (its row's button; Ctrl+B: every one) — a refusal is said
        // in the chat as its error.
        case "background": call("/api/sessions/" + key() + "/background", { method: "POST", body: { toolUseId: msg.toolUseId || null } }); break;
        case "stopTask": call("/api/sessions/" + key() + "/tasks/" + encodeURIComponent(String(msg.taskId ?? "")) + "/stop", { method: "POST" }); break;
        // A pick applies to this session and is what the next new one on this provider starts on.
        case "mode":
          call("/api/sessions/" + key() + "/mode", { method: "POST", body: { mode: msg.mode } });
          remember(current.provider || "claude", { mode: msg.mode });
          break;
        case "effort":
          call("/api/sessions/" + key() + "/effort", { method: "POST", body: { effort: msg.effort } });
          remember(current.provider || "claude", { effort: msg.effort });
          break;
        case "rename": call("/api/sessions/" + key() + "/title", { method: "POST", body: { title: msg.title } }); break;
        // A pin on a prompt or a reply, or taken off: the new list comes back on the session's stream ("bookmarks").
        case "pin": call("/api/sessions/" + key() + "/bookmarks", { method: "POST", body: { id: String(msg.id), pinned: msg.pinned === true } }); break;
        // Chrome on or off (the settings panel): the same session started again with it, under a new key in this chat —
        // as Resume does.
        case "chrome": {
          const old = current.key;
          api("/api/sessions/" + key() + "/chrome", { method: "POST", body: { on: msg.on === true }, timeout: 60000 })
            .then((m) => { if (current?.key === old) bind(m); on.key?.(old, m.key); }) // the pane may show another session by now
            .catch((e) => post({ type: "error", error: e.message }));
          break;
        }
        // Fork from here (a reply's button): the new session opens as a model switch's does; this one stays.
        case "fork":
          api("/api/sessions/" + key() + "/fork", { method: "POST", body: { id: String(msg.id) }, timeout: 60000 })
            .then((m) => on.open?.(m))
            .catch((e) => post({ type: "error", error: e.message }));
          break;
        // Read aloud (a turn's Done line): what the assistant says about the turn and its voice saying it, for the page to play —
        // labelled with the key it belongs to, as the commands are. A summary and its speech take a while: 2 min.
        case "readout": {
          const of = current.key;
          api("/api/sessions/" + key() + "/readout", { method: "POST", body: { id: String(msg.id) }, timeout: 120000 })
            .then((r) => post({ type: "readout", data: { key: of, id: msg.id, text: r.text, audio: r.audio } }))
            .catch((e) => post({ type: "readout", data: { key: of, id: msg.id, error: e.message } }));
          break;
        }
        // The session's voice (media/voice.js): its mode, and what it says of an item, sentence by sentence — until the page
        // stops it.
        case "voice":
          voice = msg.client;
          call("/api/sessions/" + key() + "/voice", { method: "POST", body: { mode: msg.mode ?? null, client: msg.client } });
          break;
        // Who speaks its answers (assistant/tts.js speakers): the choice of the panel, and one made.
        case "speakers":
          api("/api/sessions/speakers").then((data) => post({ type: "speakers", data })).catch((e) => post({ type: "error", error: e.message }));
          break;
        case "speaker": call("/api/sessions/" + key() + "/speaker", { method: "POST", body: { speaker: msg.speaker ?? null } }); break;
        case "talk": {
          talking?.abort();
          const mine = talking = new AbortController(), of = current.key, id = String(msg.id);
          const told = (data) => { if (!mine.signal.aborted) post({ type: "talk", data: { key: of, id, ...data } }); };
          (async () => {
            const res = await fetch(base + "/api/sessions/" + key() + "/talk", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, after: msg.after ?? null }), signal: mine.signal });
            if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? `${res.status} ${res.statusText}`);
            for await (const part of ndjsonLines(res.body)) told(part);
            told({ end: true });
          })().catch((e) => told({ error: e.message, end: true }));
          break;
        }
        case "talkStop": talking?.abort(); talking = null; break;
        // A round's review (assistant/roundReview.js) and an intent marked understood or not (optional).
        case "roundReview": {
          const of = current.key, q = new URLSearchParams({ from: String(msg.from) });
          if (msg.to) q.set("to", String(msg.to));
          api("/api/sessions/" + key() + "/rounds/review?" + q, { timeout: 60000 })
            .then((data) => post({ type: "roundReview", req: msg.req ?? null, data: { ...data, key: of } }))
            .catch((e) => post({ type: "roundReview", req: msg.req ?? null, data: { key: of, error: e.message } }));
          break;
        }
        case "reviewOk": {
          const of = current.key;
          api("/api/sessions/" + key() + "/rounds/review", { method: "POST", body: { to: msg.to, id: msg.id, ok: !!msg.ok }, timeout: 30000 })
            .then((data) => post({ type: "reviewOk", data: { ...data, key: of } }))
            .catch((e) => post({ type: "reviewOk", data: { key: of, id: msg.id, error: e.message } }));
          break;
        }
        // A round's map (media/sessionMap.js, assistant/sessionMap.js): asked while it shows; drawn again (Redraw).
        case "sessionMap": case "mapRedraw": {
          const of = current.key, redraw = msg.type === "mapRedraw";
          api("/api/sessions/" + key() + (redraw ? "/map/redraw" : `/map?from=${encodeURIComponent(msg.from)}&to=${encodeURIComponent(msg.to ?? msg.from)}`),
            redraw ? { method: "POST", body: { from: msg.from, to: msg.to ?? msg.from }, timeout: 30000 } : { timeout: 30000 })
            .then((data) => post({ type: "sessionMap", req: msg.req ?? null, data: { ...data, key: of } }))
            .catch((e) => post({ type: "sessionMap", req: msg.req ?? null, data: { key: of, error: e.message } }));
          break;
        }
        // A round drawn (Draw on a turn's Done line, assistant/roundSketch.js): its picture, kept with the round — a model's
        // drawing and its render take a while: 3 min.
        case "drawRound": {
          const of = current.key;
          api("/api/sessions/" + key() + "/rounds/sketch", { method: "POST", body: { id: String(msg.id) }, timeout: 180000 })
            .then((r) => post({ type: "roundSketch", data: { key: of, id: msg.id, ...r } }))
            .catch((e) => post({ type: "roundSketch", data: { key: of, id: msg.id, error: e.message } }));
          break;
        }
        // The assistant beside the session (media/aside.js, assistant/sessionAside.js): its timeline, a question, a note
        // into the session — each answered with the pane's whole state, the key and the request number. An answer takes
        // a model's while: 2 min.
        case "aside": {
          const of = current.key, op = msg.op ?? "state";
          if (!["state", "ask", "tell"].includes(op)) break;
          api("/api/sessions/" + key() + "/aside" + (op === "state" ? "" : "/" + op), op === "state" ? { timeout: 30000 } : { method: "POST", body: msg.body ?? {}, timeout: 120000 })
            .then((data) => post({ type: "aside", req: msg.req ?? null, data: { ...data, key: of } }))
            .catch((e) => post({ type: "aside", req: msg.req ?? null, data: { key: of, error: e.message } }));
          break;
        }
        case "model":
          call("/api/sessions/" + key() + "/model", { method: "POST", body: { model: msg.model } });
          remember(current.provider || "claude", { model: msg.model });
          break;
        // The other provider's models for the picker (the first look starts that provider briefly).
        case "models":
          api("/api/sessions/models?provider=" + encodeURIComponent(msg.provider) + "&cwd=" + encodeURIComponent(current.cwd || ""), { timeout: 60000 })
            .then((r) => post({ type: "models", provider: msg.provider, models: r.models }))
            .catch((e) => post({ type: "models", provider: msg.provider, models: [], error: e.message }));
          break;
        // A model of the other provider: a new session there, in this folder — this conversation stays as it is.
        case "switch":
          keep({ provider: msg.provider });
          remember(msg.provider, { model: msg.model });
          api("/api/sessions", { method: "POST", body: Object.assign(startSettings(msg.provider), { cwd: current.cwd }), timeout: 60000 })
            .then((m) => on.open?.(m))
            .catch((e) => post({ type: "error", error: e.message }));
          break;
        // Dictation: Kepler records, the realtime transcription writes; the words go into the composer as they come.
        case "dictate":
          if (dictating) { dictating.abort(); dictating = null; }
          if (msg.action === "start") {
            api("/api/dictation", { method: "POST", timeout: 20000 }) // past Kepler's own 15 s: the socket's 10, SoX's 5
              .then(() => {
                recording = true;
                post({ type: "dictation", state: "recording" });
                dictating = new AbortController();
                followDictation(dictating.signal, (text) => post({ type: "dictation", state: "live", text }));
              })
              .catch((e) => post({ type: "dictation", state: "idle", error: e.message }));
          } else if (msg.action === "stop") {
            recording = false;
            api("/api/dictation/stop", { method: "POST", timeout: 30000 })
              .then((r) => post({ type: "dictation", state: "idle", text: r.text }))
              .catch((e) => post({ type: "dictation", state: "idle", error: e.message }));
          } else {
            recording = false;
            api("/api/dictation", { method: "DELETE" }).catch(() => {}).finally(() => post({ type: "dictation", state: "idle" }));
          }
          break;
        case "resume": resume(false); break;
        case "end": {
          const pick = await ui.ask("confirm", { text: "End this session? Its transcript stays, and Resume picks it up again.", options: ["End session"] });
          if (!pick) return;
          stop();
          over = true;
          await call("/api/sessions/" + key(), { method: "DELETE" });
          on.key?.(current.key, null);
          post({ type: "meta", data: { status: "ended" } });
          break;
        }
        // A picture for the chat (a preview, the lightbox): the page reads no disk, so its file comes as a data URL. So does
        // sound and video in VS Code, whose page may not ask the server itself.
        case "image": {
          const file = path.isAbsolute(msg.path) ? msg.path : path.resolve(current.cwd || "", msg.path);
          const type = PICTURE_TYPES[path.extname(file).toLowerCase()] ?? mediaType(file);
          if (!type) { post({ type: "image", path: msg.path, error: "not a picture" }); break; }
          fs.promises.stat(file)
            .then((st) => { if (st.size > 20 * 1024 * 1024) throw new Error("larger than 20 MB"); return fs.promises.readFile(file); })
            .then((b) => post({ type: "image", path: msg.path, data: `data:${type};base64,${b.toString("base64")}` }))
            .catch((e) => post({ type: "image", path: msg.path, error: e.message }));
          break;
        }
        // A link in the chat: the client's browser (web links only).
        case "openLink":
          if (/^https?:\/\//i.test(String(msg.url))) ui.tell("open", { url: msg.url });
          break;
        // What the owner marked and copied (session.js): VS Code's own copy put nothing on the clipboard in its webview.
        case "copy":
          if (typeof msg.text === "string" && msg.text) ui.tell("clipboard", { text: msg.text });
          break;
        case "openFile": {
          const file = path.isAbsolute(msg.path) ? msg.path : path.resolve(current.cwd || "", msg.path);
          ui.tell("openFile", { path: file, line: msg.line ? Math.max(0, msg.line - 1) : null });
          break;
        }
        // An edit in VS Code's diff editor (assistant/ide.js): an open question's proposal, or a change made before. In the
        // VS Code window used last — from a browser too; with none connected the chat says so.
        case "openDiff": call("/api/sessions/" + key() + "/items/" + encodeURIComponent(msg.id) + "/diff", { method: "POST" }); break;
        // What a round changed, for the chat's diff viewer (media/diff.js): the rounds, a range's
        // files, one file whole — each answer with the key and the viewer's request number (req) it answers, an error
        // as its own (a live round reads the working tree: ~2 s in a large repository).
        case "rounds": case "roundFiles": case "roundFile": {
          const of = current.key, q = new URLSearchParams();
          if (msg.from) q.set("from", msg.from);
          if (msg.to) q.set("to", msg.to);
          if (msg.file) q.set("file", msg.file);
          const tail = msg.type === "rounds" ? "/rounds" : msg.type === "roundFiles" ? "/rounds/files?" + q : "/rounds/file?" + q;
          api("/api/sessions/" + key() + tail, { timeout: 60000 })
            .then((data) => post({ type: msg.type, req: msg.req ?? null, data: { ...data, key: of } }))
            .catch((e) => post({ type: msg.type, req: msg.req ?? null, data: { key: of, error: e.message } }));
          break;
        }
      }
    }

    function dispose() {
      disposed = true;
      stop();
      talking?.abort();
      if (dictating) dictating.abort();
      if (recording) api("/api/dictation", { method: "DELETE" }).catch(() => {}); // closed mid-recording
    }

    // The chat follows no session any more (the orbit undocked its second pane): its stream ends, a reload binds none.
    // client: the chat that let go, as the session's voice knows it. After a restart of Kepler nobody else says who speaks
    // here, and with the page out of sight its stream would rest: the voice was gone until the owner opened the chat.
    function release(client) {
      voice = client ?? voice;
      stop();
      gen++;
      current = null;
      have = null;
    }

    return { bind, connect, handle, dispose, show, release, current: () => current, gen: () => gen };
  }

  // A dictation's live text (SSE), until its stop or a cancel aborts the stream; the stop's answer carries the settled text.
  async function followDictation(signal, onText) {
    try {
      for await (const { event, data } of events("/api/dictation/stream", signal)) if (event === "text") onText(data.text);
    } catch { /* aborted at the stop or cancel */ }
  }

  // A message with pasted screenshots, as /api/teams/send takes them: multipart (`images`, ≤ 6), the draft's coaching
  // fields beside the text.
  async function teamsSendImages(msg) {
    const form = new FormData();
    form.append("chatId", msg.chatId);
    form.append("text", msg.text ?? "");
    for (const [k, v] of Object.entries(msg.draft ?? {})) if (v != null) form.append(k, String(v));
    msg.images.slice(0, 6).forEach((img, i) => form.append("images", new Blob([Buffer.from(img.data, "base64")], { type: img.type }), img.name || `screenshot-${i + 1}.png`));
    const res = await fetch(base + "/api/teams/send", { method: "POST", body: form, signal: AbortSignal.timeout(60000) });
    if (!res.ok) throw new Error((await res.json().then((j) => j && j.error).catch(() => null)) || res.status + " " + res.statusText);
    return res.json();
  }

  // ── a session tab: one chat, on the session its client binds it to (host:bind, before the page's first message: the
  // meta the client kept — after a Kepler restart its session is gone and the chat offers Resume — or a key alone,
  // looked up) ──
  function sessionPage({ send, ui }) {
    let shown = false;
    const bridge = sessionBridge(send, ui, {
      meta: (m) => ui.tell("title", { title: sessionTitle(m) }),
      key: (old, now) => ui.tell("key", { key: now }),
      open: (m) => ui.tell("openSession", { meta: m }),
    });
    let bound = null;
    function bind(meta) {
      // A tab restored without the meta it kept binds none (as before: an empty chat).
      if (!meta) { bound = Promise.resolve(null); return; }
      bound = meta.sessionId ? Promise.resolve(meta)
        : api("/api/sessions").then((r) => r.sessions.find((s) => s.key === meta.key) ?? { key: meta.key, status: "gone" });
      bound.then((m) => bridge.bind(m)).catch((e) => send({ type: "error", error: e.message }));
    }
    return {
      async handle(msg) {
        if (msg.type === "host:bind") { bind(msg.meta); return; }
        if (!bound) throw new Error("a session tab's chat before its host:bind");
        await bound;
        if (msg.type === "ready") send({ type: "visible", visible: shown });
        bridge.handle(msg);
      },
      visible(on) { shown = on; send({ type: "visible", visible: on }); bridge.show(on); },
      dispose() { bridge.dispose(); },
    };
  }

  // ── the orbit: every session at a glance (media/orbit.js) ──
  function orbitPage({ send, ui, origin }) {
    let disposed = false, feed = null, last = null, shown = false; // last: the sessions as last sent (a reloaded page gets them at once)
    const post = (m) => { if (!disposed) send(m); };
    // The plugins' broadcasts (ctx.orbit.broadcast) reach this page while it is open.
    const leaveBroadcasts = joinBroadcasts(post);
    // Who the page is of and which plugins run: their parts of the page show, their polls run, only then.
    function server() {
      const done = isSetUp();
      post({ type: "orbit:server", assistant: who(), owner: done ? ownerFirstName() : null, setUp: done });
      post({ type: "orbit:plugins", plugins: plugins() });
      post({ type: "orbit:theme", theme: orbitTheme() });
    }
    // What a poll brought; onlyNew (the timers, the orbit shown again): nothing when it is what the page has.
    const sent = new Map();
    const postPolled = (m, onlyNew) => {
      if (disposed) return;
      const json = JSON.stringify(m);
      if (onlyNew && sent.get(m.type) === json) return;
      sent.set(m.type, json);
      send(m);
    };
    // A bridge per chat pane (media/orbit.html .o-pane), made with the pane's first message: the cockpit's desk docks
    // as many chats as are opened. What a bridge posts carries its pane, and the page's messages come back with theirs.
    const bridges = [];
    function bridgeOf(msg) {
      const pane = msg.pane ?? 0;
      if (!Number.isInteger(pane) || pane < 0) throw new Error(`no chat pane ${JSON.stringify(msg.pane)}`);
      if (!bridges[pane]) {
        bridges[pane] = sessionBridge((m) => post({ ...m, pane }), ui, {
          key: (old, now) => post({ type: "orbit:rekey", from: old, to: now, pane }),
          open: (m) => post({ type: "orbit:focus", meta: m, pane }),
        });
        bridges[pane].show(shown);
      }
      return bridges[pane];
    }

    // A page's load brought back the chat it showed (media/orbit.js restoreAtLoad), its focus among the page's first
    // messages — before the sessions' stream has said a word: bound at once by the key the page kept, so what the page
    // says meanwhile (a message typed into the chat its cache drew) goes to it, never to nothing; then looked up — under
    // another key now (woken, resumed) it is bound to that (the page hears the rekey, and gets the whole snapshot), one on
    // its way (a session that had Kepler started again is woken by it: the page was faster, lost the chat, and nothing of
    // it was heard any more) is waited for, a session Kepler has no more sends the page back to its list (orbit:unfocus). A focus or release of the pane since (a
    // tap on another session) wins over the look-up's answer; a look-up that fails (Kepler in a restart's busy minutes)
    // leaves the key bound — its stream, asked only now, says whether it is there (its snapshot, or gone).
    function restoreFocus(msg) {
      const pane = msg.pane ?? 0, bridge = bridgeOf(msg), { key, sessionId } = msg.meta;
      bridge.bind(msg.meta, msg.have ?? null, { waits: true });
      const asked = bridge.gen();
      const look = () => api("/api/sessions").then(({ sessions, waking = [] }) => {
        if (bridge.gen() !== asked) return;
        const s = sessions.find((x) => x.key === key) ?? (sessionId ? sessions.find((x) => x.sessionId === sessionId && x.status !== "ended") : null);
        if (!s && waking.includes(sessionId)) { setTimeout(look, 500); return; }
        if (!s) { bridge.release(); post({ type: "orbit:unfocus", key, pane }); return; }
        if (s.key === key) { bridge.connect(); return; }
        post({ type: "orbit:rekey", from: key, to: s.key, pane });
        bridge.bind(s);
      }, () => { if (bridge.gen() === asked) bridge.connect(); });
      look();
    }

    // A page that loaded with no chat open, and a session's voice is on in it: the session is named to it (media/orbit.js
    // voiceBack), once it is awake — out of sight the page gets no sessions' list to find it in.
    function voiceBack(bridge, client) {
      const asked = bridge.gen();
      const look = () => api("/api/sessions").then(({ sessions, waking = [] }) => {
        if (bridge.gen() !== asked || bridge.current()) return; // a chat is open by now
        const s = sessions.find((x) => x.voice && x.voiceAt === client && x.status !== "ended");
        if (s) post({ type: "orbit:hear", meta: s });
        else if (waking.length) setTimeout(look, 500);
      }, () => {});
      look();
    }

    // The cockpit (api/cockpit.js): the meetings and the mails waiting, red runs, today's spend — the orbit's horizon,
    // comets and gauge. Every 30 s while the orbit shows; a missed read waits for the next.
    async function cockpit(onlyNew) {
      try { postPolled({ type: "orbit:cockpit", data: await api("/api/cockpit", { timeout: 8000 }) }, onlyNew); } catch { /* the next tick */ }
    }
    const cockpitTimer = every(() => { if (shown) cockpit(true); }, 30_000);
    // The Earth at the orbit's centre (assistant/earth.js, plugin live-earth): its newest image, sent when it is not the
    // one the page has — Kepler answers with one only then (have), and of two reads at once (the page's ready and its
    // visible) the second finds it sent. Every minute while the orbit shows; a new one comes every 15.
    let earthAt = null, mapWanted = false, mapAt = null, nightSent = false;
    async function earth() {
      if (!active("live-earth")) return;
      try {
        const { earth: e } = await api(`/api/orbit/earth?have=${encodeURIComponent(earthAt ?? "")}`, { timeout: 10000 });
        if (e && e.at !== earthAt) { earthAt = e.at; post({ type: "orbit:earth", data: e }); }
      } catch { /* the next tick */ }
      if (mapWanted) earthMap();
    }
    // The system's load (assistant/systemLoad.js, plugin system-monitor) for the System widget of a page that asked for
    // it (orbit:systemWanted — the PC's; the phone and the tablet have no widget for it): every 10 s while the orbit shows,
    // only when it changed. Kepler samples only while it is read.
    let systemWanted = false;
    async function system() {
      if (!systemWanted || !active("system-monitor")) return;
      try { postPolled({ type: "orbit:system", data: (await api("/api/orbit/system", { timeout: 8000 })).system }, true); } catch { /* the next tick */ }
    }
    const systemTimer = every(() => { if (shown) system(); }, 10_000);
    // The VPN (assistant/vpn.js, plugin vpn-forticlient) for the orbit's VPN chip: every 30 s while the orbit shows,
    // every 3 s while a login runs (its step), only when it changed. orbit:vpnLogin starts one — from the phone too.
    let vpnBusy = false;
    async function vpn() {
      if (!active("vpn-forticlient")) return;
      try {
        const data = await api("/api/orbit/vpn", { timeout: 8000 });
        vpnBusy = !!data.busy;
        postPolled({ type: "orbit:vpn", data }, true);
      } catch { /* the next tick */ }
    }
    let vpnTicks = 0;
    const vpnTimer = every(() => { if (shown && (vpnBusy || ++vpnTicks % 10 === 0)) vpn(); }, 3_000);
    // The screensaver this page started (assistant/screensaver.js, plugin screensaver): the greeting when it ends
    // (orbit:greeting), asked every 3 s while it runs — given up on another run, an end without one, or after 12 h.
    let saverTimer = null;
    async function screensaver({ x, y }) {
      let startedAt;
      try { ({ startedAt } = await api("/api/orbit/screensaver", { method: "POST", body: { x, y } })); } catch (e) {
        post({ type: "orbit:error", error: `The screensaver did not start: ${e.message}` });
        return;
      }
      clearInterval(saverTimer);
      const until = Date.now() + 12 * 3600_000;
      saverTimer = every(async () => {
        if (disposed || Date.now() > until) { clearInterval(saverTimer); return; }
        try {
          const s = await api("/api/orbit/screensaver", { timeout: 5000 });
          if (s.startedAt !== startedAt) clearInterval(saverTimer);
          else if (s.greeting && Date.parse(s.greeting.at) >= Date.parse(startedAt)) {
            clearInterval(saverTimer);
            post({ type: "orbit:greeting", text: s.greeting.text });
          } else if (!s.running && Date.now() - Date.parse(s.endedAt) > 120_000) clearInterval(saverTimer);
        } catch { /* the next tick */ }
      }, 3000);
    }
    // The whole Earth's map (assistant/earthMap.js) the globe of a desktop page turns on: only to a page that asked for it
    // (orbit:earthMapWanted — the phone's and the tablet's do not: their Earth stays the disk, spared a 1.6 MB map every
    // 30 min), only when it is not the one the page has; read along with the Earth's.
    async function earthMap() {
      try {
        const { map } = await api(`/api/orbit/earth-map?have=${encodeURIComponent(mapAt ?? "")}`, { timeout: 15000 });
        if (map && map.at !== mapAt) { mapAt = map.at; post({ type: "orbit:earthMap", data: map }); }
      } catch { /* the next tick */ }
      // The Earth at night for the globe's night side (assistant/earthMap.js nightMapImage), once a page: it never changes.
      if (!nightSent) {
        nightSent = true;
        api("/api/orbit/night-map", { timeout: 15000 }).then((n) => post({ type: "orbit:nightMap", data: n })).catch(() => { nightSent = false; });
      }
    }
    const earthTimer = every(() => { if (shown) earth(); }, 60_000);
    // The mascot's look (api/mascot.js): a plugin's sprite, as a data URL, for the page's figure (media/avatar.js
    // setSprite); null, the bundled one. The page starts with the bundled one ("base"): only a change is sent. Every
    // minute while the orbit shows; a failed read keeps what the figure has.
    let mascotAt = "base";
    async function mascot() {
      try {
        const res = await fetch(base + "/api/mascot/sprite", { headers: { "If-None-Match": `"${mascotAt}"` }, signal: AbortSignal.timeout(15000) });
        if (res.status === 304) return;
        if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
        const name = res.headers.get("X-Kepler-Mascot");
        const image = name === "base" ? null : `data:${res.headers.get("Content-Type").split(";")[0]};base64,${Buffer.from(await res.arrayBuffer()).toString("base64")}`;
        mascotAt = name;
        post({ type: "orbit:mascot", image });
      } catch (e) { console.warn(`[orbit] the mascot's look was not read: ${e.message}`); }
    }
    const mascotTimer = every(() => { if (shown) mascot(); }, 60_000);
    // The watchdog (brain/modules/onCall, plugin watchdog): the orbit's satellite and its block in the side column — the
    // whole overview for the last day's line, every 60 s while the orbit shows; { running: false } where it does not run.
    async function oncall(onlyNew) {
      if (!active("watchdog")) return;
      try { postPolled({ type: "orbit:oncall", data: await api("/api/brain/modules/onCall/overview", { timeout: 8000 }) }, onlyNew); } catch { /* the next tick */ }
    }
    // While its station shows, every 30 s.
    let oncallOpen = false, oncallTicks = 0;
    const oncallTimer = every(() => { if (shown && (oncallOpen || ++oncallTicks % 2 === 0)) oncall(true); }, 30_000);
    // The knowledge questions (assistant/factChecks.js) for the column's line: every 30 s while the orbit shows.
    async function questions(onlyNew) {
      try { postPolled({ type: "orbit:questions", data: await api("/api/fact-checks/overview", { timeout: 6000 }) }, onlyNew); } catch { /* the next tick */ }
    }
    const questionsTimer = every(() => { if (shown) questions(true); }, 30_000);
    // The Knowledge station (assistant/knowledgeOverview.js): only while it shows, every 60 s.
    let knowledgeOpen = false;
    async function knowledge(onlyNew) {
      try { postPolled({ type: "orbit:knowledge", data: await api("/api/knowledge/overview", { timeout: 15000 }) }, onlyNew); }
      catch (e) { post({ type: "orbit:error", error: "Knowledge: " + e.message }); }
    }
    const knowledgeTimer = every(() => { if (shown && knowledgeOpen) knowledge(true); }, 60_000);
    // The morning edition (assistant/edition.js, plugin morning-edition): the newest for the News widget and station,
    // every 10 min while the orbit shows (once a morning it is new); one that failed is asked again in retryMs. A day the
    // station asks for comes as its own message.
    let newsRetry = 0;
    async function news() {
      clearTimeout(newsRetry);
      if (!active("morning-edition")) return;
      try { postPolled({ type: "orbit:news", data: await api("/api/briefing/edition", { timeout: 15000 }) }, true); }
      catch { clearTimeout(newsRetry); if (!disposed) newsRetry = setTimeout(() => { if (shown) news(); }, retryMs); }
    }
    const newsTimer = every(() => { if (shown) news(); }, 600_000);
    async function newsDay(date) {
      let data = null;
      try { data = await api(`/api/briefing/edition?date=${encodeURIComponent(date)}`, { timeout: 15000 }); } catch { /* none that day: the station says so */ }
      post({ type: "orbit:newsDay", date, data });
    }
    // The Music widget (api/spotify.js, plugin spotify): the player while the orbit shows — every 5 s while it plays and
    // for a minute after (Spotify Connect loses a device now and then for a read or two while it plays on), every 30 s
    // else, never hidden; the track's liked state once per track. Not signed in yet: { connected: false, redirectUri },
    // asked again with each read (every 3 s for 3 minutes after Connect); none while the plugin is off.
    let spotifyOn = null, spotifyTrack = null, spotifyLiked = null, spotifyPlayedAt = 0, spotifyTick = 0, spotifyReading = null;
    // One read at a time, a second asker shares it: two at once (the orbit shown, the page's ask) raced, and the later
    // posted the new track without its like.
    const spotify = () => (active("spotify") ? (spotifyReading ??= readSpotify().finally(() => { spotifyReading = null; })) : null);
    async function readSpotify() {
      try {
        if (!spotifyOn) {
          const s = await api("/api/spotify/status", { timeout: 10000 });
          spotifyOn = !!s.connected;
          if (spotifyOn) postPolled({ type: "orbit:plugins", plugins: plugins() }, true); // just signed in: its account is no longer missing
          if (!spotifyOn) { postPolled({ type: "orbit:spotify", data: { connected: false, redirectUri: s.redirectUri ?? null, keys: s.keys !== false } }, true); return; }
        }
        const p = await api("/api/spotify/playback", { timeout: 10000 });
        const uri = p.state?.trackUri ?? null;
        if (uri !== spotifyTrack) {
          spotifyTrack = uri;
          spotifyLiked = uri?.startsWith("spotify:track:") ? (await api(`/api/spotify/liked?uri=${encodeURIComponent(uri)}`, { timeout: 10000 })).liked : null;
        }
        if (p.state?.isPlaying) spotifyPlayedAt = Date.now();
        post({ type: "orbit:spotify", data: { ...p, liked: spotifyLiked } });
      } catch (e) { console.warn(`[orbit] the player was not read: ${e.message}`); }
    }
    const spotifyTimer = every(() => { if (shown && (Date.now() - spotifyPlayedAt < 60_000 || ++spotifyTick % 6 === 0)) spotify(); }, 5000);
    // After Connect: the sign-in read every 3 s for 3 minutes, so the widget and the station follow at once.
    let signInWatch = 0;
    function watchSpotifySignIn() {
      clearInterval(signInWatch);
      const until = Date.now() + 180_000;
      signInWatch = setInterval(() => { if (spotifyOn || disposed || Date.now() > until) clearInterval(signInWatch); else spotify(); }, 3000);
    }
    // The widget's buttons, then the player read again: what the button did shows at once.
    const SPOTIFY_SAYS = { NO_ACTIVE_DEVICE: "No player is active: pick a device, or open Spotify on one.", PREMIUM_REQUIRED: "Spotify Premium is needed to control playback.", NOT_A_PICK: "This track is not one of the radio's picks." };
    async function spotifyCtl(msg) {
      const call = (path, body, timeout = 20000) => api(`/api/spotify/${path}`, { method: "POST", body: body ?? {}, timeout });
      if (msg.action === "radio") post({ type: "orbit:spotifyNote", text: "The radio is starting…" });
      if (msg.action === "here") post({ type: "orbit:spotifyNote", text: "Starting Spotify on this PC…" });
      try {
        const r = msg.action === "volume" ? await call("volume", { percent: msg.percent })
          : msg.action === "shuffle" ? await call("shuffle", { on: !!msg.on })
          : msg.action === "transfer" ? await call("transfer", { deviceId: msg.deviceId })
          : msg.action === "here" ? await call("here", {}, 75000) // the web player may first want a login: a minute
          : msg.action === "like" ? await call("like", { uri: msg.uri, liked: !!msg.liked })
          : msg.action === "radio" ? await call("radio/play", {}, 120000) // the curator first, when nothing waits: half a minute
          : msg.action === "rate" ? await call("rate", { uri: msg.uri, rating: msg.rating ?? null })
          : msg.action === "genres" ? await call("radio/genres", { genres: msg.genres ?? [], custom: msg.custom ?? [] })
          : msg.action === "text" ? await call("playText", { q: msg.q })
          : msg.action === "seek" ? await call("seek", { deltaMs: msg.deltaMs })
          : await call(`playback/${msg.action}`);
        if (msg.action === "like") spotifyLiked = r.liked;
        if (r.played) post({ type: "orbit:spotifyNote", text: `Playing ${r.played}` });
        if (msg.action === "here") post({ type: "orbit:spotifyNote", text: `Playing on this PC · ${r.device}` });
      } catch (e) {
        post({ type: "orbit:spotifyNote", bad: true, text: SPOTIFY_SAYS[e.message] ?? (e.message === "NOT_FOUND" ? `Nothing found for "${msg.q}".` : e.message) });
      }
      setTimeout(spotify, 700);
    }
    // Settings (api/settings.js, api/plugins.js): all of it once the station opens — the settings, the connections, the
    // plugins, the background tasks —, then while it shows the tasks and the connections (a Connect done in the browser)
    // every 15 s. A read that fails is said once per kind until it works again; the station waits for the next.
    let settingsOpen = false, settingsTicks = 0;
    const settingsWarned = new Set();
    async function settingsRead(kind, pathname, type, onlyNew, shape = (d) => d) {
      let data;
      try { data = shape(await api(pathname, { timeout: 15000 })); }
      catch (e) {
        if (!settingsWarned.has(kind)) { settingsWarned.add(kind); console.warn(`[orbit] ${kind} not read: ${e.message}`); }
        return null;
      }
      settingsWarned.delete(kind);
      postPolled({ type, data }, onlyNew);
      return data;
    }
    // A connection's action that leads into Kepler ("/api/…") stays relative: the client opens it at the server's address.
    const settingsConnections = (onlyNew) => settingsRead("the connections", "/api/settings/connections", "orbit:settingsConnections", onlyNew);
    const bgHealthRead = (onlyNew) => settingsRead("the background tasks", "/api/bg-health", "orbit:bgHealth", onlyNew);
    // The embeddings' space (the configured one against the one the stored vectors are in) and a re-embed's progress:
    // every 5 s while one runs.
    let reembedding = false;
    async function embeddingsRead(onlyNew) {
      const d = await settingsRead("the embeddings", "/api/embeddings", "orbit:embeddings", onlyNew);
      if (d) reembedding = d.reembed?.state === "running";
    }
    // The offline speech model's state: every second while it downloads.
    let sttDownloading = false, sttSoon = null;
    async function sttModelRead(onlyNew) {
      const d = await settingsRead("the offline speech model", "/api/settings/stt-model", "orbit:sttModel", onlyNew);
      const ended = sttDownloading && d && d.state !== "downloading"; // a choice that waited for it is saved by now
      if (d) sttDownloading = d.state === "downloading";
      if (ended) settingsRead("the settings", "/api/settings", "orbit:settings", false);
      clearTimeout(sttSoon);
      if (sttDownloading && settingsOpen) sttSoon = setTimeout(() => { if (shown && settingsOpen) sttModelRead(true); }, 1000);
    }
    // The offline voices, as often while one downloads. Another voice there: the settings again, whose Offline voice
    // offers it.
    let ttsDownloading = false, ttsVoicesSeen = null, ttsSoon = null;
    async function ttsVoicesRead(onlyNew) {
      const d = await settingsRead("the offline voices", "/api/settings/tts-voices", "orbit:ttsVoices", onlyNew);
      if (!d) return;
      const loaded = ttsDownloading;
      ttsDownloading = [d.phonemizer, ...d.starters].some((x) => x.state === "downloading") || d.live.state === "installing" || d.live.support.ok === null;
      clearTimeout(ttsSoon);
      if (ttsDownloading && settingsOpen) ttsSoon = setTimeout(() => { if (shown && settingsOpen) ttsVoicesRead(true); }, 1000);
      const seen = JSON.stringify(d.voices);
      if ((ttsVoicesSeen !== null && seen !== ttsVoicesSeen) || (loaded && !ttsDownloading)) settingsRead("the settings", "/api/settings", "orbit:settings", false);
      ttsVoicesSeen = seen;
    }
    // The owner's other Keplers, sooner while a pairing waits for its two confirmations. Another one there, or another
    // voice: the settings again, whose "Voice comes from" offers it.
    let keplersSeen = null, keplersSoon = null;
    async function keplersRead(onlyNew) {
      const d = await settingsRead("the other Keplers", "/api/keplers", "orbit:keplers", onlyNew);
      if (!d) return;
      const seen = JSON.stringify(d.keplers.map((k) => [k.id, k.name, k.about?.voices]));
      if (keplersSeen !== null && seen !== keplersSeen) settingsRead("the settings", "/api/settings", "orbit:settings", false);
      keplersSeen = seen;
      clearTimeout(keplersSoon);
      if (d.pairing && !d.pairing.over && settingsOpen) keplersSoon = setTimeout(() => { if (shown && settingsOpen) keplersRead(true); }, 1000);
    }
    function settingsOpened() {
      keplersRead(false);
      settingsRead("the settings", "/api/settings", "orbit:settings", false);
      settingsConnections(false);
      embeddingsRead(false);
      sttModelRead(false);
      ttsVoicesRead(false);
      server();
      bgHealthRead(false);
    }
    const settingsTimer = every(() => {
      if (!shown || !settingsOpen) return;
      settingsTicks++;
      keplersRead(true);
      if (settingsTicks % 3 === 0) { bgHealthRead(true); settingsConnections(true); }
      if (reembedding || settingsTicks % 3 === 0) embeddingsRead(true);
      if (sttDownloading || settingsTicks % 3 === 0) sttModelRead(true);
      if (ttsDownloading || settingsTicks % 3 === 0) ttsVoicesRead(true);
    }, 5000);
    // The plugin list read again — every 10 s while the Marketplace shows (orbit:marketOpen), else every minute while the
    // orbit does (a sign-in or a key saved elsewhere changes what needs the owner: the rail's badge) — and sent when it changed.
    let marketOpen = false, marketTick = 0;
    const marketTimer = every(() => { if (shown && (marketOpen || ++marketTick % 6 === 0)) postPolled({ type: "orbit:plugins", plugins: plugins() }, true); }, 10_000);
    // The Marketplace and Settings › Plugins: a plugin switched, its settings or secrets saved, its connection tested, one installed or
    // uninstalled from the marketplace — each answered with what came of it (orbit:pluginResult) and the list again.
    async function pluginAction(action, msg, call) {
      const id = String(msg.id ?? "");
      try {
        const r = await call(encodeURIComponent(id));
        post({ type: "orbit:pluginResult", id, action, ok: r?.ok !== false, detail: r?.detail ?? null, restart: r?.restart === true });
      } catch (e) {
        post({ type: "orbit:pluginResult", id, action, ok: false, error: e.message });
      }
      if (action !== "test") { post({ type: "orbit:plugins", plugins: plugins() }); settingsConnections(); }
    }
    // The same for a core connection's key: what came of it (orbit:connectionResult), then the connections again.
    async function connectionAction(action, msg, call) {
      const id = String(msg.id ?? "");
      try {
        const r = await call(encodeURIComponent(id));
        post({ type: "orbit:connectionResult", id, action, ok: r?.ok !== false, detail: r?.detail ?? null });
      } catch (e) {
        post({ type: "orbit:connectionResult", id, action, ok: false, error: e.message });
      }
      if (action !== "test") settingsConnections();
    }
    // A save: one after another, each answered with the whole state and the paths it saved — or, refused (one wrong
    // value refuses the lot), with why per setting. A switch that starts or stops a task: the tasks read again.
    let settingsSaving = Promise.resolve();
    function settingsSave(changes, wait = false) {
      const paths = Object.keys(changes);
      settingsSaving = settingsSaving.then(async () => {
        try { post({ type: "orbit:settings", data: await api("/api/settings", { method: "PATCH", body: { changes, ...(wait && { wait }) } }), saved: paths }); }
        catch (e) {
          const invalid = e.status === 400 && e.body?.error === "INVALID";
          post({ type: "orbit:settingsError", paths, errors: invalid ? e.body.errors : Object.fromEntries(paths.map((p) => [p, `Not saved — ${e.message}`])) });
          return;
        }
        bgHealthRead();
      });
    }
    // Research (assistant/research.js): one started from the page is followed until it ends — its sources' hits, its
    // write-up as it streams (every 0.7 s), a deeper run's answer (every 4 s) —, then the recent ones again.
    const followingResearch = new Map(); // id → its timer
    function followResearch(id) {
      if (followingResearch.has(id)) return;
      const tick = async () => {
        let r;
        try { r = await api("/api/research/" + encodeURIComponent(id), { timeout: 8000 }); }
        catch (e) { followingResearch.delete(id); post({ type: "orbit:error", error: "Research: " + e.message }); return; }
        post({ type: "orbit:research", data: r });
        const writing = r.status === "gathering" || r.status === "writing";
        if (!disposed && (writing || r.deep?.state === "running")) followingResearch.set(id, setTimeout(tick, writing ? 700 : 4000));
        else { followingResearch.delete(id); researchList(); }
      };
      followingResearch.set(id, setTimeout(tick, 200));
    }
    async function researchList() {
      try { post({ type: "orbit:researchList", items: (await api("/api/research", { timeout: 8000 })).items }); } catch { /* the next one */ }
    }
    // The Holodeck (assistant/holodeck/, plugin holodeck): a hologram is followed while it builds or a change streams into it — every
    // 200 ms the lines the page lacks —, then the recent ones again. again: the page wants all its lines (a hologram
    // opened anew, the page reloaded); from: the lines it had before a change.
    const followingHolo = new Map(); // id → its timer
    function followHolo(id, { again = false, from = 0 } = {}) {
      if (followingHolo.has(id)) {
        if (!again) return;
        clearTimeout(followingHolo.get(id));
      }
      let next = again ? 0 : from;
      const tick = async () => {
        let h;
        try { h = await api(`/api/holodeck/${encodeURIComponent(id)}?since=${next}`, { timeout: 8000 }); }
        catch (e) { followingHolo.delete(id); post({ type: "orbit:error", error: "Holodeck: " + e.message }); return; }
        next = h.next;
        post({ type: "orbit:holo", data: h });
        if (!disposed && (h.status === "gathering" || h.status === "writing")) followingHolo.set(id, setTimeout(tick, 200));
        else { followingHolo.delete(id); holoList(); }
      };
      followingHolo.set(id, setTimeout(tick, 100));
    }
    async function holoList() {
      if (!active("holodeck")) return;
      try { post({ type: "orbit:holoList", items: (await api("/api/holodeck", { timeout: 8000 })).items }); } catch { /* the next one */ }
      try { post({ type: "orbit:holoSettings", settings: await api("/api/holodeck/settings", { timeout: 8000 }) }); } catch { /* the next one */ }
    }
    // The builds as they start anywhere (the station, a voice or chat turn), while the orbit shows: its station opens.
    let holoFeed = null;
    async function holoEvents() {
      if (disposed || holoFeed || !shown || !active("holodeck")) return;
      const mine = new AbortController();
      holoFeed = mine;
      try {
        for await (const { event, data } of events("/api/holodeck/events", mine.signal)) {
          if (event !== "started") continue;
          post({ type: "orbit:holoShow", id: data.id, subject: data.subject });
          followHolo(data.id, { from: data.from ?? 0 });
        }
      } catch { /* connected again below */ }
      finally {
        if (holoFeed === mine) {
          holoFeed = null;
          if (!mine.signal.aborted && !disposed) setTimeout(holoEvents, 3000);
        }
      }
    }
    const holoStop = () => { if (holoFeed) { holoFeed.abort(); holoFeed = null; } };
    // The assistant's state for its mascot (idle, thinking, speaking, …): every 800 ms while the orbit shows, only when it
    // changed.
    const stateSub = stateFeed.subscribe(800, (s) => post({ type: "orbit:jstate", state: s }));
    // Teams (api/teamsTab.js, plugin teams): the orbit's station — the chats every 20 s while the orbit shows, the open
    // chat's messages every 10 s; the owner's sends, drafts in the owner's voice, the pictures in the messages.
    let teamsOpen = null;
    async function teamsChats(onlyNew) {
      if (!active("teams")) return;
      // every chat Teams lists, with what Kepler's log knows of it (Graph, read by Kepler at most every 60 s)
      try { postPolled({ type: "orbit:teams", chats: (await api("/api/teams/all-chats", { timeout: 45000 })).chats }, onlyNew); } catch { /* the next tick */ }
    }
    async function teamsThread(chatId, onlyNew) {
      if (!active("teams")) return;
      // as Teams has it now: every message, everyone's reactions
      try { postPolled({ type: "orbit:teamsThread", chatId, messages: (await api("/api/teams/messages?live=1&chatId=" + encodeURIComponent(chatId), { timeout: 20000 })).messages }, onlyNew); }
      catch (e) { post({ type: "orbit:error", error: "Teams: " + e.message }); }
    }
    const teamsTimer = every(() => { if (shown) teamsChats(true); }, 20_000);
    const threadTimer = every(() => { if (shown && teamsOpen) teamsThread(teamsOpen, true); }, 10_000);
    // The station's read of a chat, its context panel and the issues a thread names are asked by the page for what it
    // shows — nothing on a timer.
    // The Teams sign-in Microsoft waits for (core/auth.js): its code, every 5 s while the orbit shows, only when it changed
    // — the page shows it until the owner signed in. orbit:teamsSignIn copies the code and opens Microsoft's page.
    async function teamsLogin() {
      if (!active("teams")) return;
      try { postPolled({ type: "orbit:teamsLogin", login: (await api("/api/teams/login", { timeout: 5000 })).login }, true); } catch { /* the next tick */ }
    }
    const teamsLoginTimer = every(() => { if (shown) teamsLogin(); }, 5_000);
    // The Backlog station: the board every 15 s while it shows (the chat's tools and the phone change it too), every
    // minute else for its mark.
    let backlogOpen = false, boardTicks = 0;
    async function board(onlyNew) {
      try { postPolled({ type: "orbit:board", data: await loadBoard() }, onlyNew); }
      catch {
        sent.delete("orbit:board"); // the board back, even as it was, ends the offline line
        post({ type: "orbit:boardOffline" });
      }
    }
    const boardTimer = every(() => { if (shown && (backlogOpen || ++boardTicks % 4 === 0)) board(true); }, 15_000);
    // The sessions, as they change, while the orbit shows; a reconnect starts with the whole list. listed: this stream's
    // first list came (last is its, not one from before the rest).
    let listed = false;
    async function follow() {
      if (disposed || feed || !shown) return;
      const mine = new AbortController();
      feed = mine;
      listed = false;
      try {
        for await (const { event, data } of events("/api/sessions/orbit/stream", mine.signal)) {
          if (event === "sessions") { last = data; listed = true; post({ type: "orbit:sessions", data: last }); }
        }
      } catch {
        if (!mine.signal.aborted) post({ type: "orbit:offline" });
      } finally {
        if (feed === mine) {
          feed = null;
          if (!mine.signal.aborted && !disposed) setTimeout(follow, 3000);
        }
      }
    }

    // ── The assistant itself, to talk to: the bar at the orbit's bottom asks in the owner's thread (dashboard:owner)
    // through /api/ask-deep: its NDJSON lines go to the page as they come (orbit:keplerStream), the deltas gathered for
    // 80 ms as a chat's are; the thread on the panel's first opening (orbit:keplerHistory, with the ask still under way,
    // which a reloaded page picks up); a reply read aloud (/api/speak); dictation into the bar; what the assistant said
    // on its own since the page loaded, every 45 s while the orbit shows (orbit:keplerProactive). ──
    const KEPLER_CHAT = "dashboard:owner", THREAD = 40;
    let asking = null; // the ask under way: { id, question, images, tools, text, ctrl }
    let proactiveSince = new Date().toISOString(); // the newest of Kepler's own messages the page has (or its load)
    let jDictating = null, jRecording = false;
    // The thread's entries ({ question, reply } per turn, the assistant's own messages with proactive) as the page's items.
    const threadOf = (entries) => entries.flatMap((e) => (e.proactive
      ? [{ ts: e.ts, from: "proactive", text: e.message, severity: e.severity ?? null }]
      : [{ ts: e.ts, from: "owner", text: e.question }, ...(e.reply ? [{ ts: e.ts, from: "kepler", text: e.reply, ...(e.pictures?.length && { pictures: e.pictures }) }] : [])]));
    const pendingOf = () => asking && { id: asking.id, question: asking.question, images: asking.images, tools: asking.tools, text: asking.text };
    function keplerHistory() {
      api(`/api/chat/history?chatId=${encodeURIComponent(KEPLER_CHAT)}`, { timeout: 10000 })
        .then((entries) => {
          const own = entries.filter((e) => e.proactive).at(-1)?.ts;
          if (own && own > proactiveSince) proactiveSince = own;
          post({ type: "orbit:keplerHistory", items: threadOf(entries).slice(-THREAD), pending: pendingOf() });
        })
        .catch((e) => post({ type: "orbit:keplerHistory", error: e.message }));
    }
    async function keplerAsk({ id, text, images }) {
      if (asking) { post({ type: "orbit:keplerStream", id, line: { type: "error", message: `${who()} is still answering the last one.` } }); return; }
      const mine = (asking = { id, question: String(text ?? ""), images: images?.length ?? 0, tools: [], text: "", ctrl: new AbortController() });
      let delta = "", timer = null, ended = false;
      const flush = () => {
        clearTimeout(timer);
        timer = null;
        if (delta) post({ type: "orbit:keplerStream", id, line: { type: "delta", text: delta } });
        delta = "";
      };
      try {
        // A deep turn runs minutes; the page that asked may go meanwhile — the answer is kept in the thread either way.
        const res = await fetch(base + "/api/ask-deep", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sentence: mine.question, chatId: KEPLER_CHAT, senderName: ownerFirstName(), origin, images: images?.length ? images : undefined }),
          signal: AbortSignal.any([mine.ctrl.signal, AbortSignal.timeout(30 * 60_000)]),
        });
        if (!res.ok) throw new Error((await res.json().then((j) => j && j.error).catch(() => null)) || res.status + " " + res.statusText);
        for await (const line of ndjsonLines(res.body)) {
          if (line.type === "delta") {
            mine.text += line.text;
            delta += line.text;
            timer ??= setTimeout(flush, 80);
            continue;
          }
          flush();
          if (line.type === "tool") mine.tools.push({ name: line.name, detail: line.detail });
          if (line.type === "answer" || line.type === "error") ended = true;
          post({ type: "orbit:keplerStream", id, line });
        }
        if (!ended) throw new Error("the answer broke off");
      } catch (e) {
        flush();
        if (!disposed) post({ type: "orbit:keplerStream", id, line: { type: "error", message: e.message } });
      } finally {
        clearTimeout(timer);
        if (asking === mine) asking = null;
      }
    }
    // Dictation into the bar (the PC's microphone, as a chat's composer has it; the phone's page uses its own recognizer).
    function keplerDictate(action) {
      if (jDictating) { jDictating.abort(); jDictating = null; }
      const said = (m) => post({ type: "orbit:keplerDictation", ...m });
      if (action === "start") {
        api("/api/dictation", { method: "POST", timeout: 20000 })
          .then(() => {
            jRecording = true;
            said({ state: "recording" });
            jDictating = new AbortController();
            followDictation(jDictating.signal, (text) => said({ state: "live", text }));
          })
          .catch((e) => said({ state: "idle", error: e.message }));
      } else if (action === "stop") {
        jRecording = false;
        api("/api/dictation/stop", { method: "POST", timeout: 30000 })
          .then((r) => said({ state: "idle", text: r.text }))
          .catch((e) => said({ state: "idle", error: e.message }));
      } else {
        jRecording = false;
        api("/api/dictation", { method: "DELETE" }).catch(() => {}).finally(() => said({ state: "idle" }));
      }
    }
    let proactiveBusy = false; // one read at a time: two from the same time would bring the same messages twice
    async function keplerProactive() {
      if (proactiveBusy) return;
      proactiveBusy = true;
      try {
        const fresh = await api(`/api/chat/proactive-since?since=${encodeURIComponent(proactiveSince)}`, { timeout: 8000 });
        if (!fresh.length) return;
        fresh.sort((a, b) => a.ts.localeCompare(b.ts));
        proactiveSince = fresh.at(-1).ts;
        post({ type: "orbit:keplerProactive", items: fresh.map((m) => ({ ts: m.ts, from: "proactive", text: m.message, severity: m.severity ?? null })) });
      } catch { /* the next tick */ } finally { proactiveBusy = false; }
    }
    const proactiveTimer = every(() => { if (shown) keplerProactive(); }, 45_000);

    // Hidden, the orbit asks for nothing: its streams close (the server's orbit work waits for a client), the polls, the
    // state feed and the chats' streams rest. Shown again, all of it at once — the stream starts with the whole list.
    function visible(on) {
      post({ type: "orbit:visible", visible: on });
      // Shown while it shows already (the app says so once more after a load; a hidden lost on the way, its streams ran
      // on): the page catching up waits for word — each chat's (current, or its snapshot), and the list
      // its stream sent last, again (media/orbit.js); a stream still connecting brings its own.
      if (on === shown) {
        if (on) { bridges.forEach((b) => b.show(true)); if (feed && listed) post({ type: "orbit:sessions", data: last }); }
        return;
      }
      shown = on;
      stateSub.visible(shown);
      bridges.forEach((b) => b.show(shown));
      if (!shown) { if (feed) { feed.abort(); feed = null; } holoStop(); return; }
      follow();
      holoEvents();
      holoList();
      cockpit(true);
      earth();
      mascot();
      vpn();
      oncall(true);
      questions(true);
      if (knowledgeOpen) knowledge(true);
      if (settingsOpen) { bgHealthRead(true); settingsConnections(true); embeddingsRead(true); sttModelRead(true); ttsVoicesRead(true); }
      spotify();
      news();
      teamsChats(true);
      teamsLogin();
      if (teamsOpen) teamsThread(teamsOpen, true);
      board(true);
      keplerProactive();
    }

    async function handle(msg) {
      // A plugin's own message (KeplerOrbit.send): to its handler, the answer back to this page.
      if (msg.type === "plugin") return handlePluginMessage(msg, post, { origin });
      switch (msg.type) {
        case "orbit:ready":
          sent.clear(); // a page loaded again has none of it
          earthAt = null; // nor the Earth
          mascotAt = "base"; // nor the mascot's look: it draws the bundled one
          mapWanted = false; mapAt = null; nightSent = false; // nor the Earth's maps: a desktop page asks for them again (orbit:earthMapWanted)
          systemWanted = false; // nor the system's load (orbit:systemWanted)
          knowledgeOpen = false; // nor the Knowledge station: it asks again (orbit:knowledgeOpen)
          settingsOpen = false; // nor Settings (orbit:settingsOpen)
          marketOpen = false; // nor the Marketplace (orbit:marketOpen)
          proactiveSince = new Date().toISOString(); // nor the assistant's thread: it asks for it on the panel's first opening
          if (jRecording || jDictating) keplerDictate("cancel"); // nor the bar's dictation
          post({ type: "orbit:visible", visible: shown });
          server(); // who it is of and which plugins run, before anything they draw
          // The desk's layout before the sessions: its windows stand where they stood before its chats open in them.
          post({ type: "orbit:desk", desk: keptDesk() });
          if (last) post({ type: "orbit:sessions", data: last });
          // Its Teams groups are its state, not a stream: a page the app loaded behind another tab never had them (visible()
          // starts the streams only).
          if (active("teams")) post({ type: "orbit:teamsGroups", groups: kept().teamsGroups ?? [] });
          stateSub.resend(); // a reloaded page gets the state again
          if (!shown) break; // the rest once it shows
          follow();
          holoEvents();
          holoList();
          cockpit();
          earth();
          mascot();
          oncall();
          questions();
          teamsChats();
          board();
          break;
        // Teams: a chat opened (seen up to its last message; Kepler's poll asked to run now), closed, laid aside from its
        // card, a message sent (with the draft it came from, for Kepler's coaching), a draft, a picture.
        case "orbit:teamsOpen":
          teamsOpen = msg.chatId;
          teamsThread(msg.chatId);
          if (msg.ts) api("/api/teams/mark-seen", { method: "POST", body: { chatId: msg.chatId, ts: msg.ts } }).then(() => teamsChats()).catch(() => {});
          api("/api/teams/sync-now", { method: "POST" }).catch(() => {});
          break;
        case "orbit:teamsClose": teamsOpen = null; break;
        // The station's read of the chat it shows (its reply chips and topic), the context beside it, the Jira issues and
        // pull requests its thread names.
        case "orbit:teamsInsight":
          api(`/api/teams/insight?chatId=${encodeURIComponent(msg.chatId)}${msg.lastTs ? `&lastTs=${encodeURIComponent(msg.lastTs)}` : ""}${msg.lang ? `&lang=${encodeURIComponent(msg.lang)}` : ""}${msg.again ? "&again=1" : ""}${msg.ahead ? "&ahead=1" : ""}`, { timeout: 120000 })
            .then((r) => post({ type: "orbit:teamsInsight", chatId: msg.chatId, insight: r.insight }))
            .catch((e) => post({ type: "orbit:teamsInsight", chatId: msg.chatId, error: e.message }));
          break;
        case "orbit:teamsContext":
          api(`/api/teams/context?chatId=${encodeURIComponent(msg.chatId)}`, { timeout: 120000 })
            .then((r) => post({ type: "orbit:teamsContext", chatId: msg.chatId, context: r.context }))
            .catch((e) => post({ type: "orbit:teamsContext", chatId: msg.chatId, error: e.message }));
          break;
        case "orbit:teamsRefs": {
          const keys = (Array.isArray(msg.keys) ? msg.keys : []).filter((k) => typeof k === "string").slice(0, 12);
          const prs = (Array.isArray(msg.prs) ? msg.prs : []).filter((u) => typeof u === "string").slice(0, 6);
          if (!keys.length && !prs.length) break;
          const q = new URLSearchParams();
          if (keys.length) q.set("keys", keys.join(","));
          for (const u of prs) q.append("pr", u);
          api(`/api/teams/refs?${q}`, { timeout: 30000 })
            .then((r) => post({ type: "orbit:teamsRefs", jira: r.jira, prs: r.prs }))
            .catch((e) => post({ type: "orbit:teamsRefs", failed: { keys, prs }, error: e.message }));
          break;
        }
        // A Claude session from a chat: the popover's offer (its task, the checkouts, the likely one), then the start —
        // the brief read (where it works, its first prompt, its name), the session started as New session starts one
        // (the owner's last model, effort and mode), named, and the page into its chat. A failure is the popover's to say.
        // A plugin's new session (KeplerOrbit.startSession): the owner's last picks, its folder, opened as a chat.
        case "orbit:pluginSession":
          (async () => {
            if (!msg.cwd || !String(msg.prompt ?? "").trim()) throw new Error("a session needs a folder and a task");
            const files = Array.isArray(msg.files) ? msg.files.map(String) : [];
            const m = await api("/api/sessions", { method: "POST", body: Object.assign(startSettings(), { cwd: String(msg.cwd), prompt: String(msg.prompt), files }), timeout: 60000 });
            const title = msg.title ? String(msg.title).slice(0, 80) : null;
            if (title) await api("/api/sessions/" + encodeURIComponent(m.key) + "/title", { method: "POST", body: { title } })
              .catch((e) => console.warn(`[orbit] a plugin's session was not named: ${e.message}`));
            post({ type: "orbit:focus", meta: { ...m, ...(title && { title }) } });
          })().catch((e) => post({ type: "orbit:error", error: `The session did not start: ${e.message}` }));
          break;
        case "orbit:teamsSessionDraft": {
          const q = new URLSearchParams({ chatId: String(msg.chatId ?? "") });
          if (msg.pr) q.set("pr", String(msg.pr));
          if (msg.messageId) q.set("messageId", String(msg.messageId));
          api(`/api/teams/session-draft?${q}`, { timeout: 30000 })
            .then((draft) => post({ type: "orbit:teamsSessionDraft", ask: msg.ask ?? null, draft }))
            .catch((e) => post({ type: "orbit:teamsSessionDraft", ask: msg.ask ?? null, error: e.message }));
          break;
        }
        case "orbit:teamsSession":
          (async () => {
            const brief = await api("/api/teams/session-brief", { method: "POST", body: { chatId: msg.chatId, task: msg.task, repo: msg.repo || null, messageId: msg.messageId ?? undefined, pr: msg.pr ?? undefined }, timeout: 30000 });
            const m = await api("/api/sessions", { method: "POST", body: Object.assign(startSettings(), { cwd: brief.cwd, prompt: brief.prompt }), timeout: 60000 });
            await api("/api/sessions/" + encodeURIComponent(m.key) + "/title", { method: "POST", body: { title: brief.title } })
              .catch((e) => console.warn(`[orbit] the session from Teams was not named: ${e.message}`));
            post({ type: "orbit:teamsSessionStarted", ask: msg.ask ?? null });
            post({ type: "orbit:focus", meta: { ...m, title: brief.title } });
          })().catch((e) => post({ type: "orbit:teamsSessionFailed", ask: msg.ask ?? null, error: e.message }));
          break;
        case "orbit:teamsSeen":
          api("/api/teams/mark-seen", { method: "POST", body: { chatId: msg.chatId, ts: msg.ts } }).then(() => teamsChats())
            .catch((e) => post({ type: "orbit:error", error: "Teams: " + e.message }));
          break;
        // A chat off the list, in Teams too, after the owner's word: hidden (back with its next message) or, a group's or a
        // meeting's, left. Graph deletes no chat for a user.
        // A chat muted or heard again (POST /api/teams/mute): the list says so at once.
        case "orbit:teamsMute":
          api("/api/teams/mute", { method: "POST", body: { chatId: msg.chatId, muted: !!msg.muted } }).then(() => teamsChats())
            .catch((e) => post({ type: "orbit:error", error: "Teams: " + e.message }));
          break;
        case "orbit:teamsRemove": {
          const pick = await ui.ask("confirm", {
            text: `"${msg.name}": hide it in Teams (it comes back with its next message)${msg.group ? ", or leave the chat for good" : ""}? Teams lets no app delete a chat.`,
            options: msg.group ? ["Hide", "Leave chat"] : ["Hide"],
          });
          if (!pick) break;
          api(pick === "Hide" ? "/api/teams/hide" : "/api/teams/leave", { method: "POST", body: { chatId: msg.chatId }, timeout: 30000 })
            .then(() => { post({ type: "orbit:teamsGone", chatId: msg.chatId, left: pick !== "Hide" }); teamsChats(); })
            .catch((e) => post({ type: "orbit:error", error: `Teams: not ${pick === "Hide" ? "hidden" : "left"} — ${e.message}` }));
          break;
        }
        // His reaction to a message (any emoji), or taken back: Graph through Kepler (/api/teams/react).
        case "orbit:teamsReact":
          api("/api/teams/react", { method: "POST", body: { chatId: msg.chatId, messageId: msg.messageId, reaction: msg.reaction, remove: !!msg.remove }, timeout: 20000 })
            .then(() => teamsThread(msg.chatId))
            .catch((e) => { teamsThread(msg.chatId); post({ type: "orbit:error", error: "Teams: no reaction — " + e.message }); });
          break;
        // The owner's groups of chats (the list's sections, their own — Graph has no API for Teams' chat folders): kept here, for
        // every client.
        case "orbit:teamsGroupsSave":
          if (Array.isArray(msg.groups)) keep({ teamsGroups: msg.groups.filter((g) => g && typeof g.id === "string" && typeof g.name === "string") });
          break;
        case "orbit:deskSave": keep({ desk: deskOf(msg.desk) }); break;
        // A theme picked on one page: kept, and every open page (phone, tablet, the other screens) shows it.
        case "orbit:themeSet": toEveryPage({ type: "orbit:theme", theme: keep({ theme: themeOf(msg.theme) }).theme }); break;
        // Text, with pasted screenshots as the endpoint's multipart `images` (Graph hosted contents, ≤ 6); then its thread
        // and the chats read again.
        case "orbit:teamsSend":
          (msg.images?.length ? teamsSendImages(msg) : api("/api/teams/send", { method: "POST", body: { chatId: msg.chatId, text: msg.text, ...(msg.draft ?? {}) }, timeout: 30000 }))
            .then(() => {
              teamsThread(msg.chatId);
              teamsChats();
            })
            .catch((e) => { post({ type: "orbit:teamsSendFailed", chatId: msg.chatId, text: msg.text }); post({ type: "orbit:error", error: "Teams: not sent — " + e.message }); });
          break;
        case "orbit:teamsDraft":
          api("/api/teams/draft", { method: "POST", body: { chatId: msg.chatId }, timeout: 120000 })
            .then((d) => post({ type: "orbit:teamsDraft", chatId: msg.chatId, draft: d.draft, draftReplyId: d.draftReplyId, incoming: d.incoming }))
            .catch((e) => post({ type: "orbit:teamsDraft", chatId: msg.chatId, error: e.message }));
          break;
        // A picture the assistant showed in its thread (drawSketch, showPicture): as a data URL, the page reads no HTTP.
        case "orbit:keplerPicture": {
          const src = String(msg.src ?? "");
          if (!src.startsWith("/api/chat/pictures/")) break;
          fetch(base + src, { signal: AbortSignal.timeout(20000) })
            .then(async (r) => {
              if (!r.ok) throw new Error(r.status + " " + r.statusText);
              const type = (r.headers.get("content-type") || "image/png").split(";")[0];
              return `data:${type};base64,${Buffer.from(await r.arrayBuffer()).toString("base64")}`;
            })
            .then((data) => post({ type: "orbit:keplerPicture", src, data }))
            .catch(() => post({ type: "orbit:keplerPicture", src, data: null }));
          break;
        }
        // A picture in a Teams message (the attachment proxy's path): as a data URL, the page reads no HTTP.
        case "orbit:teamsImage": {
          const src = String(msg.src ?? "");
          if (!src.startsWith("/api/teams/attachment/")) break;
          fetch(base + src, { signal: AbortSignal.timeout(20000) })
            .then(async (r) => {
              if (!r.ok) throw new Error(r.status + " " + r.statusText);
              const type = (r.headers.get("content-type") || "image/png").split(";")[0];
              return `data:${type};base64,${Buffer.from(await r.arrayBuffer()).toString("base64")}`;
            })
            .then((data) => post({ type: "orbit:teamsImage", src, data }))
            .catch(() => post({ type: "orbit:teamsImage", src, data: null }));
          break;
        }
        // The Backlog station: shown (the board at once, then every 15 s) or left, an edit, a story to the concept board.
        case "orbit:backlogOpen": backlogOpen = true; board(); break;
        case "orbit:backlogClose": backlogOpen = false; break;
        case "orbit:op":
          if (!Object.hasOwn(BACKLOG_OPS, msg.op)) break;
          backlogOp(msg, ui).then((m) => post({ ...m, type: "orbit:opDone" })).finally(() => board());
          break;
        // The side column: what the assistant asks itself — Help me and Later on a fact check, its offer.
        case "orbit:help":
          api("/api/deck/cards/" + encodeURIComponent(msg.id) + "/help", { method: "POST" })
            .catch((e) => post({ type: "orbit:error", error: e.message }));
          break;
        case "orbit:later":
          api("/api/fact-checks/aside", { method: "POST" })
            .catch((e) => post({ type: "orbit:error", error: e.message }));
          break;
        case "orbit:offer":
          api("/api/cockpit/offer", { method: "POST", body: { accept: !!msg.accept }, timeout: 120000 })
            .then((r) => ui.tell("notify", { text: `${who()}: ${r.message}` }))
            .catch((e) => post({ type: "orbit:error", error: e.message }))
            .finally(cockpit);
          break;
        // On-call's station: shown (its overview at once, then every 30 s) or left; an alert taken out of the ignored.
        case "orbit:oncallOpen": oncallOpen = true; oncall(); break;
        case "orbit:knowledgeOpen": knowledgeOpen = true; knowledge(); break;
        case "orbit:researchStart":
          api("/api/research", { method: "POST", body: { q: msg.q } }).then((r) => followResearch(r.id))
            .catch((e) => post({ type: "orbit:error", error: "Research: " + e.message }));
          break;
        case "orbit:researchOpen": followResearch(msg.id); break;
        case "orbit:researchDeep":
          api("/api/research/" + encodeURIComponent(msg.id) + "/deep", { method: "POST", timeout: 30000 }).then(() => followResearch(msg.id))
            .catch((e) => post({ type: "orbit:error", error: "Research: " + e.message }));
          break;
        case "orbit:researchList": researchList(); break;
        case "orbit:earthMapWanted": mapWanted = true; if (shown) earthMap(); break;
        case "orbit:screensaver": screensaver(msg); break;
        case "orbit:systemWanted": systemWanted = true; if (shown) system(); break;
        // The Git station (media/git.js): its calls to /api/git/…, answered by its req — a pull or a sync may take
        // minutes; git's refusal comes back as its word (error) and the rest of the answer (body: unmerged).
        // The Git station's file opened in VS Code (a path in a repo, a line), and a SHA on the clipboard — the webview's
        // own clipboard puts nothing there (session.js: "copy").
        case "orbit:gitOpen":
          if (typeof msg.path === "string" && path.isAbsolute(msg.path)) ui.tell("openFile", { path: msg.path, line: msg.line ? Math.max(0, msg.line - 1) : null });
          break;
        // A file in conflict to VS Code's merge editor (the extension opens its repo there first).
        case "orbit:gitMerge":
          if (typeof msg.repo === "string" && typeof msg.path === "string" && path.isAbsolute(msg.path)) ui.tell("command", { name: "mergeEditor", repo: msg.repo, path: msg.path });
          break;
        case "orbit:gitCopy":
          if (typeof msg.text === "string" && msg.text) ui.tell("clipboard", { text: msg.text });
          break;
        case "orbit:git": {
          const p = String(msg.path ?? "");
          if (!p.startsWith("/git/")) { post({ type: "orbit:gitReply", req: msg.req, ok: false, error: "not a Git station route" }); break; }
          api(`/api${p}`, { method: msg.method ?? "GET", body: msg.body, timeout: 600_000 })
            .then((data) => post({ type: "orbit:gitReply", req: msg.req, ok: true, data }))
            .catch((e) => post({ type: "orbit:gitReply", req: msg.req, ok: false, error: e.message, status: e.status ?? null, body: e.body ?? null }));
          break;
        }
        // The Media station (media/media.js): its calls to /api/spotify/…, answered by its req — Kepler's ten more for a
        // playlist take half a minute. What changes the player has it read again, as the widget's buttons do.
        case "orbit:media": {
          const p = String(msg.path ?? ""), method = msg.method ?? "GET";
          if (!p.startsWith("/spotify/")) { post({ type: "orbit:mediaReply", req: msg.req, ok: false, error: "not a Media station route" }); break; }
          api(`/api${p}`, { method, body: msg.body, timeout: 180_000 })
            .then((data) => post({ type: "orbit:mediaReply", req: msg.req, ok: true, data }))
            .catch((e) => post({ type: "orbit:mediaReply", req: msg.req, ok: false, error: e.body?.message ?? e.message, code: e.message, status: e.status ?? null }))
            .finally(() => { if (method !== "GET" && /^\/spotify\/(play|queue|like|seek|podcasts)\b/.test(p)) setTimeout(spotify, 700); });
          break;
        }
        // Spotify's consent again (new scopes): in the browser, at Kepler's own address.
        case "orbit:mediaConnect": ui.tell("open", { url: "/api/spotify/connect" }); watchSpotifySignIn(); break;
        // Getting to know the owner (media/intro.js): its API only. Writing the profile takes the model a while.
        case "orbit:intro": {
          const p = String(msg.path ?? "");
          if (!p.startsWith("/introduction")) { post({ type: "orbit:introReply", req: msg.req, error: "not an introduction route" }); break; }
          api(`/api${p}`, { method: msg.method ?? "GET", body: msg.body, timeout: 180_000 })
            .then((data) => post({ type: "orbit:introReply", req: msg.req, data }))
            .catch((e) => post({ type: "orbit:introReply", req: msg.req, error: e.body?.error ?? e.message }));
          break;
        }
        case "orbit:vpnLogin":
          api("/api/orbit/vpn/login", { method: "POST", timeout: 15000 })
            .then((data) => { vpnBusy = !!data.busy; postPolled({ type: "orbit:vpn", data }, true); })
            .catch((e) => post({ type: "orbit:error", error: `The VPN login did not start: ${e.message}` }));
          break;
        case "orbit:teamsSignIn":
          if (typeof msg.code === "string" && msg.code) ui.tell("clipboard", { text: msg.code });
          if (/^https:\/\//.test(String(msg.url))) ui.tell("open", { url: msg.url });
          break;
        // The Holodeck: a hologram built (followed as it streams), one opened again (all its lines), the recent ones; the
        // model and thinking its pickers set (a build carries them too, so a save still under way cannot change it).
        case "orbit:holoBuild":
          api("/api/holodeck", { method: "POST", body: { subject: msg.subject, lens: msg.lens ?? "auto", model: msg.model, thinking: msg.thinking } })
            .then((r) => followHolo(r.id))
            .catch((e) => post({ type: "orbit:holoFailed", subject: msg.subject, error: e.message }));
          break;
        case "orbit:holoOpen":
          followHolo(msg.id, { again: true });
          api("/api/holodeck/" + encodeURIComponent(msg.id) + "/shown", { method: "POST", timeout: 8000 }).catch(() => { /* a voice change then goes to the last one built */ });
          break;
        // A change typed in the station (parts to add, parts to connect): it streams into the hologram shown.
        case "orbit:holoChange":
          api("/api/holodeck/" + encodeURIComponent(msg.id) + "/changes", { method: "POST", body: { change: msg.change, model: msg.model, thinking: msg.thinking } })
            .then((r) => followHolo(r.id, { from: r.from }))
            .catch((e) => post({ type: "orbit:holoChangeFailed", id: msg.id, change: msg.change, error: e.message }));
          break;
        case "orbit:holoList": holoList(); break;
        case "orbit:holoDelete":
          api("/api/holodeck/" + encodeURIComponent(msg.id), { method: "DELETE", timeout: 8000 })
            .catch((e) => post({ type: "orbit:error", error: "Holodeck: " + e.message }))
            .finally(holoList);
          break;
        // Remove on a part's card: a del line at once, followed like a change.
        case "orbit:holoRemove":
          api("/api/holodeck/" + encodeURIComponent(msg.id) + "/remove", { method: "POST", body: { part: msg.part } })
            .then((r) => followHolo(r.id, { from: r.from }))
            .catch((e) => post({ type: "orbit:holoRemoveFailed", id: msg.id, part: msg.part, error: e.message }));
          break;
        case "orbit:holoSettings":
          api("/api/holodeck/settings", { method: "PUT", body: { model: msg.model, thinking: msg.thinking } })
            .then((s) => post({ type: "orbit:holoSettings", settings: s }))
            .catch((e) => { post({ type: "orbit:error", error: "Holodeck: " + e.message }); holoList(); });
          break;
        case "orbit:knowledgeClose": knowledgeOpen = false; break;
        case "orbit:newsRead": news(); break;
        case "orbit:newsDay": newsDay(String(msg.date ?? "")); break;
        // Settings: shown (all of it at once, then its polls) or left; a save; a background task stopped or started until
        // the restart; a plugin switched, configured, tested, installed or uninstalled; the restart that applies them; the
        // phone's pairing code.
        case "orbit:settingsOpen": settingsOpen = true; settingsTicks = 0; settingsOpened(); break;
        case "orbit:settingsClose": settingsOpen = false; break;
        case "orbit:settingsSave": settingsSave(msg.changes, msg.wait === true); break;
        case "orbit:pluginPatch":
          pluginAction("patch", msg, (id) => api(`/api/plugins/${id}`, { method: "PATCH", body: { enabled: msg.enabled, settings: msg.settings, secrets: msg.secrets } }));
          break;
        case "orbit:pluginTest": pluginAction("test", msg, (id) => api(`/api/plugins/${id}/test`, { method: "POST", timeout: 60000 })); break;
        // A core connection's own key (Settings › Connections): saved or cleared ({ value: null }), or tested.
        case "orbit:connectionKey":
          connectionAction("key", msg, (id) => api(`/api/settings/connections/${id}/key`, { method: "PUT", body: { value: msg.value ?? null } }));
          break;
        case "orbit:connectionTest":
          connectionAction("test", msg, (id) => api(`/api/settings/connections/${id}/test`, { method: "POST", timeout: 30000 }));
          break;
        case "orbit:pluginInstall":
          pluginAction("install", msg, () => api("/api/plugins/install", { method: "POST", body: { id: msg.id }, timeout: 300000 }).then((r) => ({ ...r, restart: true })));
          break;
        case "orbit:pluginUninstall":
          pluginAction("uninstall", msg, (id) => api(`/api/plugins/${id}`, { method: "DELETE", timeout: 60000 }).then((r) => ({ ...r, restart: true })));
          break;
        case "orbit:pluginsRegistry":
          api("/api/plugins/registry", { timeout: 30000 })
            .then((r) => post({ type: "orbit:pluginsRegistry", plugins: r.plugins }))
            .catch((e) => post({ type: "orbit:pluginsRegistry", error: e.message }));
          break;
        // The Marketplace (media/marketplace.js): the plugins as they stand at once and then every 10 s while it shows (a
        // sign-in or a key saved elsewhere shows up there), and a plugin's README for its page.
        case "orbit:marketOpen": marketOpen = true; post({ type: "orbit:plugins", plugins: plugins() }); break;
        case "orbit:marketClose": marketOpen = false; break;
        case "orbit:pluginReadme":
          api(`/api/plugins/${encodeURIComponent(String(msg.id ?? ""))}/readme`, { timeout: 15000 })
            .then((r) => post({ type: "orbit:pluginReadme", id: msg.id, markdown: r.markdown ?? "" }))
            .catch((e) => post({ type: "orbit:pluginReadme", id: msg.id, error: e.message }));
          break;
        // The restart applies plugin changes; the page reloads when its channel finds a new host.
        case "orbit:restart":
          api("/api/system/restart", { method: "POST" })
            .then(() => post({ type: "orbit:pluginResult", id: null, action: "restart", ok: true }))
            .catch((e) => post({ type: "orbit:pluginResult", id: null, action: "restart", ok: false, error: e.message }));
          break;
        case "orbit:reembed":
          api("/api/embeddings/reembed", { method: "POST", timeout: 30000 })
            .catch((e) => post({ type: "orbit:error", error: "Re-embed: " + e.message }))
            .finally(() => embeddingsRead());
          break;
        // The offline speech model downloaded or removed; a refusal says why, the state follows either way.
        case "orbit:sttModel":
          api("/api/settings/stt-model", { method: msg.action === "remove" ? "DELETE" : "POST", timeout: 30000 })
            .catch((e) => post({ type: "orbit:sttModel", error: e.message }))
            .finally(() => sttModelRead(false));
          break;
        // The offline voices: the phonemizer or a starter voice downloaded, a starter voice removed, a sample heard.
        case "orbit:ttsVoices":
          api(`/api/settings/tts-voices${msg.action === "remove" ? `/${encodeURIComponent(msg.voice)}` : ""}`, msg.action === "remove" ? { method: "DELETE", timeout: 30000 } : { method: "POST", body: { voice: msg.voice ?? null }, timeout: 30000 })
            .catch((e) => post({ type: "orbit:ttsVoices", error: e.message }))
            .finally(() => ttsVoicesRead(false));
          break;
        // The other Keplers: searched for, paired (asked, confirmed, cancelled), what one may have done here, unpaired.
        case "orbit:keplers": {
          const at = `/api/keplers${msg.id ? `/${encodeURIComponent(msg.id)}` : ""}`;
          const [pathname, options] = { search: ["/api/keplers/search", { method: "POST" }], pair: ["/api/keplers/pair", { method: "POST", body: { address: msg.address } }], confirm: ["/api/keplers/pair/confirm", { method: "POST" }],
            cancel: ["/api/keplers/pair", { method: "DELETE" }], may: [at, { method: "PATCH", body: { may: msg.may } }], unpair: [at, { method: "DELETE" }] }[msg.action];
          api(pathname, { ...options, timeout: 20000 })
            .then((r) => { if (msg.action === "search") post({ type: "orbit:keplers", found: r.found }); })
            .catch((e) => post({ type: "orbit:keplers", error: e.message }))
            .finally(() => keplersRead(false));
          break;
        }
        // The live voices: installed, or taken off again.
        case "orbit:liveVoices":
          api("/api/settings/live-voices", { method: msg.action === "remove" ? "DELETE" : "POST", timeout: 60000 })
            .catch((e) => post({ type: "orbit:ttsVoices", error: e.message }))
            .finally(() => ttsVoicesRead(false));
          break;
        case "orbit:ttsSample":
          (msg.example ? api(`/api/settings/tts-voices/${encodeURIComponent(msg.voice)}/example`).then((r) => ({ ok: true, ...r }))
            : api("/api/setup/voice/preview", { method: "POST", body: { provider: "local", voice: msg.voice }, timeout: 150000 }))
            .then((r) => post({ type: "orbit:ttsSample", voice: msg.voice, audio: r.audio, error: r.ok ? null : r.detail }))
            .catch((e) => post({ type: "orbit:ttsSample", voice: msg.voice, error: e.message }));
          break;
        case "orbit:pair":
          api("/api/orbit/pair", { method: "POST" })
            .then((r) => post({ type: "orbit:pair", url: r.url, payload: r.payload, svg: r.svg }))
            .catch((e) => post({ type: "orbit:pair", error: e.message }));
          break;
        // The setup is not finished: the wizard, in the client's browser.
        case "orbit:openSetup": ui.tell("open", { url: "/setup" }); break;
        case "orbit:bgTask":
          if (msg.action !== "stop" && msg.action !== "restart") throw new Error(`no background task action "${msg.action}"`);
          api(`/api/bg/${encodeURIComponent(msg.name)}/${msg.action}`, { method: "POST" })
            .catch((e) => post({ type: "orbit:error", error: `${msg.name}: not ${msg.action === "stop" ? "stopped" : "restarted"} — ${e.message}` }))
            .finally(() => bgHealthRead());
          break;
        case "orbit:spotifyRead": spotify(); break;
        case "orbit:spotifyCtl": spotifyCtl(msg); break;
        case "orbit:oncallClose": oncallOpen = false; break;
        case "orbit:oncallAct":
          api(`/api/brain/modules/onCall/act/${encodeURIComponent(msg.action)}`, { method: "POST", body: msg.body ?? {} })
            .then(() => oncall())
            .catch((e) => post({ type: "orbit:error", error: "Watchdog: " + e.message }));
          break;
        case "orbit:oncallUnignore":
          api("/api/brain/modules/onCall/act/unignore", { method: "POST", body: { id: msg.id } })
            .then(() => oncall()).catch((e) => post({ type: "orbit:error", error: "Watchdog: the ignore was not taken back — " + e.message }));
          break;
        // The column: a red pipeline seen (off the cockpit until the next red run), its run opened.
        case "orbit:ack":
          api("/api/cockpit/github/ack", { method: "POST", body: { repo: msg.repo, runId: msg.runId } })
            .catch((e) => post({ type: "orbit:error", error: "Pipeline not dismissed — " + e.message })).finally(() => cockpit());
          break;
        // A pipeline muted from its card, or heard again from Settings (POST /api/github/mute): the cockpit read again.
        case "orbit:pipelineMute":
          api("/api/github/mute", { method: "POST", body: { repo: msg.repo, workflow: msg.workflow, muted: !!msg.muted } })
            .catch((e) => post({ type: "orbit:error", error: "Pipeline not muted — " + e.message })).finally(() => cockpit());
          break;
        // A link: the web's, or the server's own ("/api/…": the client resolves it against the server's address).
        case "orbit:openLink": if (/^(https?:\/\/|\/(?!\/))/.test(String(msg.url))) ui.tell("open", { url: msg.url }); break;
        // The refresh button: the page again, with the media files as they are now.
        case "orbit:reload": ui.tell("reload", {}); break;
        // The assistant itself (the bar at the orbit's bottom): the owner's thread, a question with its screenshots, a reply read
        // aloud, dictation into the bar.
        case "orbit:keplerHistory": keplerHistory(); break;
        case "orbit:keplerAsk": keplerAsk(msg); break;
        case "orbit:keplerSpeak":
          api("/api/speak", { method: "POST", body: { text: String(msg.text ?? "") }, timeout: 60000 })
            .then((r) => post({ type: "orbit:keplerSpeech", id: msg.id, audio: r.audio }))
            .catch((e) => post({ type: "orbit:keplerSpeech", id: msg.id, error: e.message }));
          break;
        case "orbit:keplerDictate": keplerDictate(msg.action); break;
        // have: what the pane painted of the session from the page's cache (media/session.js restore) — only the rest
        // comes.
        case "orbit:focus":
          if (msg.restore) restoreFocus(msg);
          else bridgeOf(msg).bind(msg.meta, msg.have ?? null);
          break;
        case "orbit:release": bridgeOf(msg).release(); break;
        // A chat pane that loaded (the page again, its client kept — the phone's — or VS Code's view
        // reloaded): it is empty and follows nothing until the orbit points it at a session again (orbit:focus — the
        // kept one from the page's cache in the same batch), not a whole snapshot of what it followed before.
        case "ready": bridgeOf(msg).release(msg.client); if (!msg.pane && msg.client) voiceBack(bridgeOf(msg), msg.client); break;
        // A permission or a handoff card answered on the card itself, without docking it.
        case "orbit:answer":
          api("/api/sessions/" + encodeURIComponent(msg.key) + "/asks/" + encodeURIComponent(msg.id), { method: "POST", body: msg.body })
            .catch((e) => post({ type: "orbit:error", error: e.message }));
          break;
        case "orbit:card":
          api("/api/deck/cards/" + encodeURIComponent(msg.id) + "/answer", { method: "POST", body: { text: msg.text } })
            .then(() => { if (msg.oncall) oncall(); })
            .catch((e) => post({ type: "orbit:error", error: e.message }));
          break;
        case "orbit:new": {
          const m = await startNewSession(ui);
          if (m) post({ type: "orbit:focus", meta: m });
          break;
        }
        // A session the Claude Code panel has open: back to it there, or Kepler takes it over — once the panel has let
        // it go, two drivers would interleave its transcript.
        case "orbit:panel": ui.tell("command", { name: "claudePanel", sessionId: msg.sessionId }); break;
        case "orbit:takeover": {
          const pick = await ui.ask("confirm", { text: `Take this session over in ${who()}? Close it in the other Claude client first: two drivers interleave its transcript.`, options: ["Take over"] });
          if (!pick) return;
          api("/api/sessions", { method: "POST", body: Object.assign(startSettings("claude"), { cwd: msg.cwd, resume: msg.sessionId, force: true }), timeout: 60000 })
            .then((m) => post({ type: "orbit:focus", meta: m }))
            .catch((e) => post({ type: "orbit:error", error: e.message }));
          break;
        }
        // × on a card: Kepler's session ended — asked first while it works or waits (an idle one is resumed as easily)
        // — or a dormant one forgotten. The transcript stays either way.
        case "orbit:end": {
          if (msg.busy) {
            const pick = await ui.ask("confirm", { text: "End this session? It is still at work. Its transcript stays, and Resume picks it up again.", options: ["End session"] });
            if (!pick) return;
          }
          api("/api/sessions/" + encodeURIComponent(msg.key), { method: "DELETE" })
            .catch((e) => { post({ type: "orbit:kept" }); post({ type: "orbit:error", error: e.message }); });
          break;
        }
        case "orbit:hide":
          api("/api/sessions/hide", { method: "POST", body: { hidden: msg.hidden } })
            .catch((e) => { post({ type: "orbit:kept" }); post({ type: "orbit:error", error: e.message }); });
          break;
        case "orbit:archive":
          api("/api/sessions/archive", { method: "POST", body: { sessionId: msg.sessionId, on: msg.on } })
            .catch((e) => { post({ type: "orbit:kept" }); post({ type: "orbit:error", error: e.message }); });
          break;
        case "orbit:unhide":
          api("/api/sessions/hide", { method: "DELETE" }).catch((e) => post({ type: "orbit:error", error: e.message }));
          break;
        case "orbit:forget":
          api("/api/sessions/dormant/" + encodeURIComponent(msg.sessionId), { method: "DELETE" })
            .catch((e) => { post({ type: "orbit:kept" }); post({ type: "orbit:error", error: e.message }); });
          break;
        // The repo a card belongs to, as the owner says: one of the client's folders (else the repos the orbit knows), or
        // back to the one Kepler reads off.
        case "orbit:label": {
          const repos = [...new Set((last?.sessions ?? []).map((s) => s.repo).filter(Boolean))].sort();
          const pick = await ui.ask("pickRepo", { placeholder: "The repo this session belongs to" + (msg.repo ? ` (now ${msg.repo})` : ""), auto: !!msg.own, repos });
          if (pick) post({ type: "orbit:labeled", id: msg.id, repo: pick === "auto" ? null : pick });
          break;
        }
        // A dormant session of Kepler's (a restart ended it): started again as it ran, then its chat.
        case "orbit:wake":
          api("/api/sessions/wake", { method: "POST", body: { sessionId: msg.sessionId }, timeout: 60000 })
            .then((m) => post({ type: "orbit:focus", meta: m }))
            .catch((e) => { post({ type: "orbit:wakeFailed" }); post({ type: "orbit:error", error: e.message }); });
          break;
        default: bridgeOf(msg).handle(msg);
      }
    }

    function dispose() {
      disposed = true;
      leaveBroadcasts();
      if (feed) { feed.abort(); feed = null; }
      clearInterval(cockpitTimer);
      clearInterval(earthTimer);
      clearInterval(mascotTimer);
      clearInterval(saverTimer);
      clearInterval(systemTimer);
      clearInterval(vpnTimer);
      clearInterval(oncallTimer);
      clearInterval(questionsTimer);
      clearInterval(knowledgeTimer);
      clearInterval(newsTimer);
      clearTimeout(newsRetry);
      clearInterval(settingsTimer);
      clearInterval(spotifyTimer);
      clearInterval(marketTimer);
      clearInterval(signInWatch);
      for (const t of followingResearch.values()) clearTimeout(t);
      for (const t of followingHolo.values()) clearTimeout(t);
      holoStop();
      stateSub.dispose();
      clearInterval(teamsTimer);
      clearInterval(teamsLoginTimer);
      clearInterval(threadTimer);
      clearInterval(boardTimer);
      bridges.forEach((b) => b.dispose());
      clearInterval(proactiveTimer);
      if (asking) asking.ctrl.abort(); // Kepler answers on and keeps the turn in the thread
      if (jDictating) jDictating.abort();
      if (jRecording) api("/api/dictation", { method: "DELETE" }).catch(() => {}); // closed mid-recording
    }

    return { handle, visible, dispose };
  }

  // A page's host: page "orbit" or "session"; send(m) posts to the page, ui asks its client. "ide" is no page: a VS Code
  // window's own channel, through which Kepler's sessions show diffs and read diagnostics (assistant/ide.js).
  // origin: where the page is, "pc" or "phone" (core/access.js requestOrigin) — work the owner orders on it is reported there.
  function createHost({ page, send, ui, origin = "pc" }) {
    if (page === "orbit") return orbitPage({ send, ui, origin });
    if (page === "session") return sessionPage({ send, ui });
    if (page === "ide") return ide.connect({ ui });
    throw new Error(`no page "${page}"`);
  }

  return { createHost };
}
