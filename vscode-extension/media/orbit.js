// media/orbit.js — the orbit (extension.js openOrbit): every session at a glance, each on a seat of
// its own around the sun; what it needs of the owner shows in its colours and, waiting for the owner, a tether. A click on one of Kepler's
// sessions zooms into its chat (media/session.js, loaded after this, shares this webview's API through
// window.keplerVscode); one another Claude client has open opens a sheet: back to that client, or take it over.
(() => {
  const vscode = (window.keplerVscode = acquireVsCodeApi());
  // Who the page is of, as the server says (orbit:server): the assistant's name for what the page says about it, the
  // owner's first name to tell their own Teams messages; whether the setup is finished.
  let assistant = "the assistant", owner = null, setUp = true;
  const Who = () => assistant.charAt(0).toUpperCase() + assistant.slice(1);
  const offText = () => "The server is not reachable. Reconnecting…";
  // The plugins that run (orbit:plugins, core/plugins.js): a built-in part whose plugin is off does not show, and a
  // plugin's own widgets and stations (KeplerOrbit, below) come only from the active ones.
  const plugOn = new Set();
  const on = (id) => plugOn.has(id);
  const pluginStations = new Map(); // "plugin:<plugin>:<id>" → { plugin, id, title, icon, mount, inst, win, root }
  const pluginWidgets = new Map();  // "plugin:<plugin>:<id>" → { plugin, id, title, render, events, state }
  const $ = (id) => document.getElementById(id);
  const stage = $("stage"), orbit = $("oOrbit"), rings = $("oRings"), focusEl = $("oFocus"), rail = $("oRail"), sheet = $("oSheet");
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const narrowQ = matchMedia("(max-width: 760px), (max-height: 520px)");
  // An ultrawide (21:9 and wider, 3000 px and more): the cockpit — the chat docks beside the orbit (orbit.html .cockpit).
  const cockpitQ = matchMedia("(min-width: 3000px) and (min-aspect-ratio: 21/9)");
  // A desktop screen (the PC, 1200 px and wider, short of the cockpit): the desk too, but the rail stays on the left and
  // the widgets' column on the right, the orbit in the middle between them (orbit.html .desktop); chats and stations are
  // windows over it, and a widget taken out of the column is one as well.
  const desktopQ = matchMedia("(min-width: 1200px)");
  // The touch views (screens of their own for the phone and the tablet, media/touch.css): "phone" or
  // "tablet" in the app (media/host-client.js says which), null on the PC, whose views stay as they are.
  const device = document.documentElement.dataset.device ?? null;
  let touchTop = null, needN = 0; // the list's head on touch (you, Kepler's chips); how many need him
  let offline = false; // the server away (orbit:offline until its next list)
  const cockpitOn = () => stage.classList.contains("cockpit"), desktopOn = () => stage.classList.contains("desktop");
  // Which desk the stage is (its layout is kept per desk: a desktop screen's windows are not the ultrawide's), null: none.
  const deskMode = () => (cockpitOn() ? "cockpit" : desktopOn() ? "desktop" : null);
  const docked = () => deskMode() != null;
  // The rail shows beside a zoomed chat, and always on a desktop screen.
  const railShown = () => !focusEl.hidden || desktopOn();
  // The orbit under a chat, blurred and still: zoomed, but not on a desk (there it stays in use beside the chats).
  const under = () => stage.classList.contains("zoomed") && !docked();
  // The app's other Keplers beside this one, or this page as one of them (media/keplers.js).
  const many = window.KeplerMany({
    app: device ? window.keplerApp : null, esc: (t) => esc(t), own: () => overview(), redraw: () => { if (visible) show(); else missed = true; if (focused === "settings") settingsStation.news(); },
    sheet(html, label) {
      if (html === null) { closeSheet(); return; }
      sheetKey = null;
      sheetKind = "box";
      sheet.setAttribute("aria-label", label);
      sheet.innerHTML = html;
      delete sheet.dataset.kbox;
      sheet.hidden = false;
    },
  });
  if (many.guest) { document.documentElement.classList.add("t-guest"); document.documentElement.style.setProperty("--guest", JSON.stringify(`${many.guest} · `)); }
  let sessions = [], focused = vscode.getState()?.orbit?.focused ?? null, restored = !focused, sheetKey = null, sheetKind = null;
  // The desk (the cockpit, media/desk.js): the session each chat pane shows (null: a free pane), the stations open on it,
  // and what its kept layout has still to open (once the sessions are known, once a station has its data).
  let deskChats = [], deskWant = null, sessionsIn = false;
  const deskOpen = new Set();
  // Each desk's layout (desk.js rects, by deskMode), and the widgets a desktop screen has out of its column on the orbit.
  // As this page left them, until Kepler's come (deskHeard); a layout kept before there were two desks is the cockpit's.
  const deskKept = vscode.getState()?.desk;
  let deskLayouts = { cockpit: deskKept?.layouts?.cockpit ?? deskKept?.rects ?? null, desktop: deskKept?.layouts?.desktop ?? null };
  let popped = new Set(deskKept?.popped ?? []);
  let cockpit = null; // api/cockpit.js: { meetings, mail } — the horizon and the comets
  // The side column's: what Kepler asks himself (the stream's asks), on-call's overview (null where it does not run).
  let researchItems = []; // the recent research (assistant/research.js): the widget's last three, the station's list
  let holoItems = []; // the recent holograms (assistant/holodeck/): the widget's last three, the station's list
  let newsSum = null; // the newest morning edition and the days there are (assistant/edition.js): the News widget and station
  let music = null, musicAt = 0, musicNote = null; // the Spotify player (api/spotify.js): the Music widget; null: not connected
  let marketNeeds = 0; // the plugins that need the owner (media/marketplace.js): the Marketplace's badge on the rail
  let asks = [], oncallO = null, questions = null; // questions: the knowledge questions' overview (assistant/factChecks.js)
  // Whether the orbit's tab shows, as the extension says it (orbit:visible): document.hidden follows the window, not
  // the tab. Hidden, nothing is drawn; what came meanwhile is drawn when it shows again (`missed`: the sessions).
  let visible = true, missed = false, quotas = {};
  // Background work on Claude held (assistant/claudeReserve.js): { kind: budget | rate-limit | billing, spentUsd?,
  // limitUsd?, reset, since, cause } — the bar says so.
  let reserve = null;
  const reserveLabel = (r) => (r.kind === "budget" ? `Budget spent · $${Number(r.spentUsd ?? 0).toFixed(2)} of $${Number(r.limitUsd ?? 0).toFixed(2)}`
    : r.kind === "requests" ? `Budget spent · ${+Number(r.usedRequests ?? 0).toFixed(2)} of ${r.limitRequests} requests`
    : r.kind === "billing" ? "Claude: billing" : "Claude: rate limit");
  const reserveTitle = (r) => (r.kind === "budget" ? "Today's background budget is spent: background work on Claude waits until it resets; your own chats and sessions go on."
    : r.kind === "requests" ? "Today's Copilot premium requests for background work are used: background work waits until it resets; your own chats and sessions go on."
    : `Claude refuses background work for now (${r.cause ?? r.kind}): it waits; your own chats and sessions go on.`);
  const HORIZON = device ? 0 : 92; // px the horizon takes at the bottom (orbit.html --horizon); touch has none
  const shown = () => sessions;
  const slots = new Map(); // key → { slot, card }
  // Taken off the orbit with ×: Kepler's own session is ended, a dormant one forgotten, and one of
  // the panel's hidden by Kepler on every device until it is used again (assistant/orbitHidden.js; hiddenN of them now).
  // `all` is what Kepler sends, `sessions` what the orbit shows of it. What this page hid itself before
  // goes to the owner once.
  let hiddenHere = vscode.getState()?.orbit?.hidden ?? null, hiddenN = 0, all = [], everything = [];
  // The archive (assistant/orbitArchive.js): `known` is every session, `sessions` those of the side shown — the active ones or
  // the archived.
  let known = [], archiveOn = false, archiveFind = "";
  // The assistant's own session (assistant/ownerSession.js) is none of the owner's: no card, nothing to end, archive or forget. It has
  // a button of its own (assistantButton): in the ask bar, on touch in the head of the list, of several Keplers in each one's.
  let assistants = [];
  const assistantButton = (s, cls = "") => window.keplerAssistantButton(s, { esc, cls, state: stateOf(s) });
  const openAssistant = (key) => { const s = assistants.find((x) => x.key === key); if (s) open(s, null); };
  // The repo the owner says a session belongs to (a click on its repo: a session may run in one repo and work for
  // another): session id → repo name, over the one Kepler read off.
  let labels = vscode.getState()?.orbit?.labels ?? {};
  const idOf = (s) => s.sessionId ?? s.key;
  // Each session's seat in the orbit (seatAll): key → { i, seen }.
  let seats = vscode.getState()?.orbit?.seats ?? {}, seatsSaved = 0;
  const seatOf = (s) => seats[s.key]?.i ?? 1e9;

  const esc = (t) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  // innerHTML only when it changed: a push rewrote every card, the rings and the bar, each a style, layout and paint
  // pass (and every running animation in it restarted). True when it wrote; a part changed in place drops its entry.
  const painted = new WeakMap();
  let vpnState = null; // his VPN as Kepler last told (drawVpn) — up here: a cached list may draw the phone's chips before
  let signIn = null; // the Teams sign-in Microsoft waits for (drawSignIn) — up here for the same reason
  const setHTML = (el, html) => { if (painted.get(el) === html) return false; painted.set(el, html); el.innerHTML = html; return true; };
  const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
  const dur = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`; };
  const ago = (ms) => { const m = Math.round(ms / 60000); return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
  // A repo keeps its colour: one of six hues that are not the states' amber, green and red, handed out in the order
  // the repos come (by hash two of three repos shared one).
  const HUES = ["#8EA2FF", "#C59CFF", "#F28FB8", "#6FD6D0", "#9FD6FF", "#E6EBF2"];
  const hues = new Map();
  const colorOf = (repo) => {
    const r = repo ?? "";
    if (!hues.has(r)) hues.set(r, HUES[hues.size % HUES.length]);
    return hues.get(r);
  };
  const stateOf = (s) => (s.status === "waiting" ? "waiting" : s.status === "working" ? "working" : s.status === "ended" || s.status === "gone" ? "ended" : s.status === "dormant" ? "dormant" : s.status === "asks" ? "asks" : "idle");
  const ringOf = (s) => ({ waiting: 0, working: 1 }[stateOf(s)] ?? 2);
  const LABEL = { waiting: "Needs you", working: "Working", idle: "Idle", ended: "Ended", dormant: "Asleep", asks: "Asks you" };
  // By seat: a card keeps its place and its number key whatever its state.
  const ordered = () => shown().sort((a, b) => seatOf(a) - seatOf(b));
  const byKey = (k) => sessions.find((s) => s.key === k) ?? assistants.find((s) => s.key === k) ?? null;
  // What the zoom shows when it is no session's chat: a station's pane (Teams, the Backlog, On-call).
  const PLUG_ICON = '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M6 2.5v3M10 2.5v3M4.5 5.5h7v2.5a3.5 3.5 0 0 1-7 0zM8 11.5v2"/></svg>';
  const GIT_ICON = '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="4.5" cy="3.5" r="1.7"/><circle cx="4.5" cy="12.5" r="1.7"/><circle cx="11.5" cy="5.5" r="1.7"/><path d="M4.5 5.2v5.6M11.5 7.2c0 2.6-3.5 2.3-6 4"/></svg>';
  const MK_ICON = '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M2.5 5.5h11l-1 8h-9z"/><path d="M5.5 5.5V4a2.5 2.5 0 0 1 5 0v1.5"/></svg>';
  const isStation = (k) => k === "teams" || k === "backlog" || k === "oncall" || k === "knowledge" || k === "research" || k === "news" || k === "settings" || k === "holodeck" || k === "git" || k === "media" || k === "marketplace" || pluginStations.has(k);
  // "claude-opus-5-5[1m]" or Copilot's "claude-opus-5.5" → "Opus 5.5"; "gpt-6.1-sol" → "GPT 6.1".
  function shortModel(s) {
    const id = String(s.model ?? s.modelChoice ?? "").replace(/\[1m\]$/i, "").replace(/^claude-/, "");
    const x = /^([a-z]+)-(\d+)(?:[-.](\d{1,2}))?(?:-|$)/i.exec(id);
    return x ? `${x[1].length <= 3 ? x[1].toUpperCase() : cap(x[1])} ${x[2]}${x[3] ? `.${x[3]}` : ""}` : id || null;
  }
  const costOf = (s) => (s.kind === "panel" ? null : s.provider !== "claude" ? (s.requests ? `${+s.requests.toFixed(2)} req` : null) : s.costUsd ? `$${s.costUsd.toFixed(2)}` : null);
  const save = () => vscode.setState({ ...(vscode.getState() ?? {}), orbit: { focused, seats, labels, teamsSel, teamsChip, teamsCtx: teamsCtxPref } });
  // A session without a prompt yet: a panel session as one.
  const titleOf = (s) => s.title || (s.kind === "panel" ? "Claude session" : "New session");

  // Its sub-agents at work (sessionHost digest's agents): how many, and how long the longest has run.
  const agentsChip = (s) => (s.agents?.running ? `<span class="o-agents" title="Sub-agents at work: open the chat for their details"><i></i>${s.agents.running} agent${s.agents.running === 1 ? "" : "s"} · ${Math.max(0, Math.floor((Date.now() - Date.parse(s.agents.since)) / 60_000))}m</span>` : "");

  // ── the cards ──
  function cardHTML(s, n) {
    const st = stateOf(s);
    // kepler: Kepler drives it for the owner (a task he gave by voice or chat, assistant/operator.js).
    const flags = [s.kind === "panel" ? "panel" : null, s.operator ? "kepler" : null, s.provider === "copilot" ? "copilot" : null].filter(Boolean);
    let mid = "";
    if (s.ask) {
      mid = `<div class="o-q">${esc(s.ask.question)}</div>${inAreas() && s.ask.detail ? `<div class="o-cmd">${esc(s.ask.detail)}</div>` : ""}<div class="o-opts">${s.ask.options
        ? '<button type="button" data-do="allow">Allow</button><button type="button" data-do="deny">Deny</button>'
        : '<button type="button" data-do="open">Answer…</button>'}</div>`;
    } else if (s.card) {
      const h = s.help, rec = h?.state === "done" && h.verified ? String(h.recommend ?? "") : "";
      const lean = h?.state === "done" ? `<div class="o-lean${h.verified ? "" : " not"}">${h.verified ? "Recommends" : "Leans"} ${esc(ADVICE[h.recommend] ?? h.recommend)}${h.verified ? " · verified" : " · not verified"}</div>`
        : h?.state === "running" ? '<div class="o-lean not">Help me reads the sources…</div>' : "";
      mid = `<div class="o-q">${esc(s.card.question)}</div>${lean}<div class="o-opts">${(s.card.options ?? []).slice(0, 3).map((o) => `<button type="button" data-card="${esc(o)}"${rec && rec === o.toLowerCase() ? ' class="rec"' : ""}>${esc(o)}</button>`).join("")}</div>`;
    } else if (s.tail && (s.kind !== "dormant" || inAreas())) mid = `<div class="o-tail${st === "working" ? " live" : ""}">${esc(s.tail)}</div>`;
    const foot = s.kind === "ask" ? (s.askKind === "fact" ? "a click: Help me, Later, your own words" : "a click opens it with its context") : [shortModel(s), s.kind === "panel" ? "in another Claude client" : s.kind === "dormant" ? "a click wakes it" : null, costOf(s)].filter(Boolean).join(" · ");
    const x = s.kind === "kepler" ? "End this session (its transcript stays)" : s.kind === "dormant" ? "Forget this session (its transcript stays)"
      : s.askKind === "fact" ? "Later: laid aside until tomorrow" : s.kind === "ask" ? "Hide it here" : "Hide it here until it is used again";
    const of = inAreas() && st === "waiting" ? `<span class="o-of">${esc(s.of?.name)}</span>` : "";
    return `<div class="o-top"><i class="o-dot"></i>${of}<span class="o-repo" data-do="label" title="The repo this session belongs to: click to set it">${esc(placeOf(s))}</span>${flags.map((f) => `<span class="o-flag">${f}</span>`).join("")}<span class="o-key">${n}</span><button type="button" class="o-x" data-do="remove" title="${x} (Del)" aria-label="${x}">×</button></div>
      <div class="o-title">${esc(titleOf(s))}</div>
      <div class="o-state"><span class="pill ${st}">${LABEL[st]}</span>${agentsChip(s)}<span class="o-el" data-since="${esc(s.since ?? "")}" data-kind="${st}"></span></div>
      ${mid}${foot ? `<div class="o-foot">${esc(foot)}</div>` : ""}${st === "working" ? '<i class="o-scan" aria-hidden="true"></i>' : ""}`;
  }
  // Of several Keplers (the phone's list, media/keplers.js) a card has its Kepler's name and colour.
  // Not in the list: there each Kepler has its area.
  const placeOf = (s) => [stage.classList.contains("list") ? null : s.of?.name, s.repo].filter(Boolean).join(" · ");
  const tintOf = (s) => s.of?.color ?? colorOf(s.repo);
  function ensureSlot(s) {
    let o = slots.get(s.key);
    if (o) return o;
    const slot = document.createElement("div"), card = document.createElement("div");
    slot.className = "o-slot";
    card.tabIndex = 0;
    card.setAttribute("role", "button");
    card.addEventListener("pointerdown", (e) => grab(e, s.key, slot, card));
    card.addEventListener("pointermove", haul);
    card.addEventListener("pointerup", drop);
    card.addEventListener("pointercancel", drop);
    card.addEventListener("click", (e) => {
      if (Date.now() - dropped < 300) return;
      const cur = byKey(s.key) ?? s, b = e.target.closest("button");
      if (b?.dataset.do === "remove") { e.stopPropagation(); remove(cur); return; }
      // (Touch: the repo's name is no target of its own — a thumb hit it for the card and got the repo's question.)
      if (!device && e.target.closest("[data-do=label]") && cur.kind !== "ask") { e.stopPropagation(); vscode.postMessage({ type: "orbit:label", id: idOf(cur), repo: cur.repo ?? null, own: !!labels[idOf(cur)] }); return; }
      if (b?.dataset.do === "allow" || b?.dataset.do === "deny") {
        e.stopPropagation();
        const allow = b.dataset.do === "allow";
        if (many.away(cur)) many.send(cur, { do: "answer", key: cur.ownKey, id: cur.ask.id, allow });
        else vscode.postMessage({ type: "orbit:answer", key: cur.key, id: cur.ask.id, body: { allow } });
        b.parentElement.querySelectorAll("button").forEach((x) => { x.disabled = true; });
        painted.delete(card); // the next push draws it as it is then
        return;
      }
      if (b?.dataset.card !== undefined) {
        e.stopPropagation();
        if (many.away(cur)) many.send(cur, { do: "card", key: cur.ownKey, text: b.dataset.card });
        else if (cur.offer) vscode.postMessage({ type: "orbit:offer", accept: b.dataset.card === "Yes" });
        else vscode.postMessage({ type: "orbit:card", id: cur.card.id, text: b.dataset.card, oncall: cur.askKind === "oncall" });
        b.parentElement.querySelectorAll("button").forEach((x) => { x.disabled = true; });
        painted.delete(card);
        return;
      }
      open(cur, card);
    });
    card.addEventListener("keydown", (e) => {
      if (e.target !== card) return;
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(byKey(s.key) ?? s, card); }
      if (e.key === "Delete") { e.preventDefault(); remove(byKey(s.key) ?? s); }
    });
    slot.append(card);
    orbit.append(slot);
    o = { slot, card };
    slots.set(s.key, o);
    return o;
  }
  function drawCards() {
    const order = ordered(), keys = new Set(order.map((s) => s.key)), hid = under();
    // Under a chat the orbit is blurred, and every change there blurred again: zoomOut draws it once.
    for (const [key, o] of slots) if (!hid && !keys.has(key)) { o.slot.remove(); slots.delete(key); }
    if (!hid) order.forEach((s, i) => {
      const { card } = ensureSlot(s);
      const cls = `ocard ${stateOf(s)}${s.kind === "panel" ? " panel" : ""}${card === waking ? " waking" : ""}${docked() && deskChats.includes(s.key) ? " docked" : ""}`, c = tintOf(s);
      const label = `${placeOf(s)}: ${s.title ?? "session"}, ${LABEL[stateOf(s)]}`;
      if (card.className !== cls) card.className = cls;
      if (card.style.getPropertyValue("--c") !== c) card.style.setProperty("--c", c);
      if (card.getAttribute("aria-label") !== label) card.setAttribute("aria-label", label);
      if (setHTML(card, cardHTML(s, i < 9 ? i + 1 : "")) && card === waking) card.querySelector(".pill")?.replaceChildren("Waking…");
    });
    // A change of state wakes the stage from still; a working session's output alone does not.
    const state = order.map((s) => `${s.key}:${stateOf(s)}${s.ask || s.card ? "?" : ""}`).join() + keplerNeeds();
    if (state !== stateWas) { stateWas = state; stir(); }
    const n = [0, 0, 0], off = hiddenN;
    for (const s of order) if (s.kind !== "ask") n[ringOf(s)]++;
    n[0] += keplerNeeds(); // an on-call alert, a report's handover (their cards are not counted above)
    needN = n[0];
    setHTML($("oSum"), `<span class="o-chip need${n[0] ? "" : " zero"}" id="oNeed"><i></i>${n[0]} ${n[0] === 1 ? "needs" : "need"} you</span><span class="o-chip work"><i></i>${n[1]} working</span><span class="o-chip idle"><i></i>${n[2]} idle</span>`
      + (off ? `<span class="o-chip hid" id="oHid" role="button" tabindex="0" title="Show the hidden sessions again">${off} hidden</span>` : "")
      + (archivedN() || archiveOn ? `<span class="o-chip hid" id="oArc" role="button" tabindex="0" title="${archiveOn ? "Back to the active sessions" : "Show the archived sessions"}">${archiveOn ? "Archive · back" : `${archivedN()} archived`}</span>` : "")
      + (reserve ? `<span class="o-chip reserve" title="${esc(reserveTitle(reserve))}"><i></i>${esc(reserveLabel(reserve))}${reserve.reset ? ` · until ${hm(Date.parse(reserve.reset))}` : ""}</span>` : ""));
    const wait = n[0] ? `${n[0]} waiting` : "nothing waiting";
    if ($("oWait").textContent !== wait) { $("oWait").textContent = wait; $("oWait").className = n[0] ? "" : "none"; }
    $("oEmpty").hidden = order.length > 0;
    const empty = archiveOn ? archiveFind.trim() ? "Nothing found." : "Nothing here. A session goes into the archive with a swipe to the left, or by itself after a week untouched." : "No sessions yet. Start one with New session; sessions open in other Claude clients show up here too.";
    if ($("oEmpty").textContent !== empty) $("oEmpty").textContent = empty;
    times();
    if (device) { drawTouch(); reportChrome(); }
  }
  // Each second; a text only where it changed (a write is a layout and paint of its card), and none while the orbit is
  // hidden or blurred under a chat (zoomOut counts again).
  function times() {
    if (!visible || document.hidden || under()) return;
    const now = Date.now();
    document.querySelectorAll(".o-el[data-since]").forEach((el) => {
      const t = Date.parse(el.dataset.since), k = el.dataset.kind;
      const text = !t ? "" : k === "waiting" ? `${inAreas() ? "" : "waiting "}${dur(now - t)}` : k === "working" ? dur(now - t) : inAreas() ? ago(now - t).replace(/ ago$/, "") : ago(now - t); // short in the Keplers' areas
      if (el.textContent !== text) el.textContent = text;
    });
  }

  // ── where the cards stand (cards that changed rings with their state were restless to the eye):
  // each session keeps the seat it got when it came — the inner ring first, each ring filled spread around it — and
  // its state shows in its colours and its tether to the sun, not in its place. Seats are kept over reloads; one whose
  // session has been gone 10 minutes is free again. Overlapping cards push each other apart. ──
  const SEAT_HOLD_MS = 10 * 60_000;
  // Seats for the sessions shown; true when one was given or freed, or a minute passed (`seen` is kept over a reload).
  function seatAll(list) {
    const now = Date.now(), here = new Set(list.map((s) => s.key));
    let changed = now - seatsSaved > 60_000;
    for (const [k, v] of Object.entries(seats)) if (!here.has(k) && now - v.seen > SEAT_HOLD_MS) { delete seats[k]; changed = true; }
    const held = new Set(Object.values(seats).map((v) => v.i));
    for (const s of list) {
      const own = seats[s.key];
      if (own) { own.seen = now; if (s.sessionId && own.sid !== s.sessionId) { own.sid = s.sessionId; changed = true; } continue; }
      // The same session under a new key (woken, taken over from the panel): its seat and its place go with it.
      const before = s.sessionId ? Object.keys(seats).find((k) => !here.has(k) && seats[k].sid === s.sessionId) : null;
      if (before) { seats[s.key] = { ...seats[before], seen: now }; delete seats[before]; changed = true; continue; }
      let i = 0;
      while (held.has(i)) i++;
      held.add(i);
      seats[s.key] = { i, seen: now, sid: s.sessionId ?? null };
      changed = true;
    }
    if (changed) seatsSaved = now;
    return changed;
  }
  // The order a ring's n places fill in: each next one in the widest gap left (0, n/2, n/4, 3n/4, …).
  function spread(n) {
    const out = [];
    for (let k = 0; out.length < n; k++) {
      let f = 0;
      for (let x = k, d = 0.5; x; x >>= 1, d /= 2) if (x & 1) f += d;
      const p = Math.floor(f * n);
      if (!out.includes(p)) out.push(p);
    }
    return out;
  }
  // Seat i → [ring, degrees]: as many places on a ring as its cards fit around it (orbit.html .o-slot.ring0–2 widths);
  // more sessions than places sit on the outer ring between its places.
  const WIDTH = [272, 238, 208], BASE = [180, 300, 90];
  function placesFor(n, R) {
    const perim = ([a, b]) => Math.PI * (3 * (a + b) - Math.sqrt((3 * a + b) * (a + 3 * b)));
    const cap = R.map((r, i) => Math.max(2, Math.floor(perim(r) / (WIDTH[i] + 36))));
    const out = [];
    cap.forEach((c, r) => spread(c).forEach((p) => out.push([r, BASE[r] + (p * 360) / c])));
    const outer = spread(cap[2]);
    for (let j = 0; out.length < n; j++) out.push([2, BASE[2] + ((outer[j % cap[2]] + 0.5) * 360) / cap[2]]);
    return out;
  }
  function resolve(rs, W, H) {
    const gap = 14, pad = 12;
    for (let it = 0; it < 160; it++) {
      let moved = false;
      for (let i = 0; i < rs.length; i++) for (let j = i + 1; j < rs.length; j++) {
        const a = rs[i], b = rs[j];
        const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) + gap, oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) + gap;
        if (ox <= 0 || oy <= 0) continue;
        moved = true;
        const wa = a.fixed ? 0 : b.fixed ? 1 : 0.5, wb = b.fixed ? 0 : a.fixed ? 1 : 0.5;
        if (ox < oy) { const d = a.x + a.w / 2 >= b.x + b.w / 2 ? 1 : -1; a.x += d * ox * wa; b.x -= d * ox * wb; }
        else { const d = a.y + a.h / 2 >= b.y + b.h / 2 ? 1 : -1; a.y += d * oy * wa; b.y -= d * oy * wb; }
      }
      for (const r of rs) if (!r.fixed) { r.x = Math.max(pad, Math.min(W - pad - r.w, r.x)); r.y = Math.max(pad, Math.min(H - pad - r.h, r.y)); }
      if (!moved) break;
    }
  }
  const heads = ["Needs you", "Working", "Idle", ...(device ? ["Asleep"] : [])].map((t) => { const h = document.createElement("div"); h.className = "o-ghead"; h.textContent = t; orbit.append(h); return h; });
  // The list's groups: on touch the asleep apart from the idle, each group one block of rows (its first and last round).
  const groupOf = (s) => (device && stateOf(s) === "dormant" ? 3 : ringOf(s));
  // Several Keplers on the phone: an area each, always in the same place; in it what works, then the rest by when it was last
  // at work, the last few and a line that names the others. The question that waits longest stands at the bottom, under the
  // thumb, whichever Kepler asks; the others wait on top of their area.
  const FEW = 3;
  const secs = new Map(); // Kepler's id → { el, head, none, more }
  const unfolded = new Set(); // the Keplers whose others show
  const make = (tag, cls) => Object.assign(document.createElement(tag), { className: cls });
  const dock = make("div", "t-dock");
  const inAreas = () => many.on() && stage.classList.contains("list");
  function areaOf(k) {
    let sec = secs.get(k.id);
    if (!sec) {
      sec = { el: make("div", "t-sec"), head: make("div", "t-sech"), none: make("div", "t-none"), more: make("button", "t-more") };
      sec.more.type = "button";
      sec.more.addEventListener("click", () => { if (!unfolded.delete(k.id)) unfolded.add(k.id); layoutAreas(ordered()); });
      sec.el.append(sec.head, sec.none, sec.more);
      secs.set(k.id, sec);
    }
    return sec;
  }
  function layoutAreas(order) {
    const last = (s) => Date.parse(s.lastAt) || 0;
    const asking = order.filter((s) => stateOf(s) === "waiting").sort((a, b) => (Date.parse(a.since) || 0) - (Date.parse(b.since) || 0))[0] ?? null;
    const areas = many.keplers().map((k) => {
      const own = order.filter((s) => s !== asking && s.of?.id === k.id).sort((a, b) => ringOf(a) - ringOf(b) || (ringOf(a) === 2 ? last(b) - last(a) : 0));
      const rest = own.filter((s) => ringOf(s) === 2), folds = !archiveOn && rest.length > FEW + 1;
      // The repo most of them work in goes without saying.
      const n = {};
      for (const s of own) if (s.repo) n[s.repo] = (n[s.repo] ?? 0) + 1;
      const usual = Object.keys(n).filter((r) => n[r] > 1).sort((a, b) => n[b] - n[a])[0] ?? null;
      return { k, own, usual, folds, away: new Set(folds && !unfolded.has(k.id) ? rest.slice(FEW) : []) };
    });
    for (const { k, own, folds, away } of areas) {
      const sec = areaOf(k);
      sec.el.style.setProperty("--k", k.color);
      setHTML(sec.head, many.head(k));
      sec.none.textContent = archiveOn ? (archiveFind ? "Nothing found" : "Nothing archived") : asking?.of?.id === k.id ? "Nothing else here" : "No sessions";
      sec.none.hidden = own.length > 0;
      sec.more.hidden = !folds;
      sec.more.setAttribute("aria-expanded", String(!away.size));
      setHTML(sec.more, !folds ? "" : away.size ? `<b>${away.size} more</b><span>${esc([...away].map(titleOf).join(", "))}</span><i></i>` : "<b>Show fewer</b><span></span><i></i>");
    }
    const sig = `areas|${asking?.key}|${areas.map(({ k, own, usual, away }) => `${k.id}:${usual}:${own.map((s) => `${s.key}${away.has(s) ? "-" : ""}`).join(",")}`).join("|")}`;
    if (sig === placed) return;
    placed = sig;
    if (orbit.firstChild !== touchTop) orbit.prepend(touchTop); // moved, the archive's search would lose the keyboard
    for (const h of heads) h.hidden = true;
    for (const [id, sec] of secs) if (!areas.some(({ k }) => k.id === id)) { sec.el.remove(); secs.delete(id); }
    const put = (s, into, cls = "", hidden = false) => {
      const { slot } = slots.get(s.key);
      slot.className = `o-slot${cls}`;
      slot.hidden = hidden;
      slot.style.left = slot.style.top = "";
      into.append(slot);
    };
    for (const { k, own, usual, away } of areas) {
      const { el, more } = areaOf(k);
      for (const s of own) put(s, el, s.repo === usual ? " usual" : "", away.has(s));
      el.append(more);
      orbit.append(el);
    }
    dock.hidden = !asking;
    if (asking) { dock.style.setProperty("--k", asking.of.color); put(asking, dock); }
    orbit.append(dock);
    rings.innerHTML = ringsWas = "";
  }
  let placed = ""; // the stage's size and each card's seat at the last placing: a change of state alone moves nothing
  let coreWas = 0; // the Earth's box as last set (--core)
  let earthMap = null; // the whole Earth's map the globe turns on, its pixels read once a map: { px, w, h, at, from } (drawGlobe)
  let nightMap = null; // the Earth at night for its night side (orbit:nightMap), read once a page: { px, w, h }
  let sysView = null; // the system's load as last read (orbit:system, systemWidget)
  function layout(instant = false) {
    const list = narrowQ.matches, order = ordered(), was = deskMode(), turned = list !== stage.classList.contains("list");
    stage.classList.toggle("list", list);
    orbit.classList.toggle("list", list);
    stage.classList.toggle("cockpit", cockpitQ.matches && !list);
    stage.classList.toggle("desktop", !device && desktopQ.matches && !cockpitQ.matches && !list);
    // Touch: the sun is the list's head as long as the list shows; else it is the orbit's centre again.
    if (touchTop) {
      const core = $("oCore");
      if (list && core.parentNode !== touchTop) { touchTop.prepend(core); touchTop.append(touchChips); }
      if (!list && touchChips.parentNode !== touchHead.parentNode) { stage.insertBefore(core, stage.querySelector(".o-scroller")); touchHead.after(touchChips); }
    }
    // Onto the desk, what was open becomes a window of it; off it, its first chat is the zoom (the cards go under it);
    // from one desk to the other, the windows take the other's layout.
    const now = deskMode();
    if (was !== now) {
      if (was && now) deskSwitch(was);
      else if (now) deskEnter();
      else deskLeave(was);
      drawCards();
      drawAside();
      drawRail();
    }
    if (turned && many.on()) drawCards(); // a card names its Kepler only off the list
    // Under a chat only the form above follows (the chat's own layout depends on it): the orbit there is blurred, and
    // its cards wait for zoomOut (drawCards draws none meanwhile).
    if (under()) return;
    if (secs.size && !(list && many.on())) { // back to one list, or the orbit: the cards out of the Keplers' areas
      for (const { slot } of slots.values()) { slot.hidden = false; orbit.append(slot); }
      for (const sec of secs.values()) sec.el.remove();
      dock.remove();
      secs.clear();
      placed = "";
    }
    if (list && many.on()) { layoutAreas(order); return; }
    if (list) {
      // grouped again only when a card came, went or changed its group
      const sig = `list|${order.map((s) => `${s.key}@${groupOf(s)}`).join(",")}`;
      if (sig === placed) return;
      placed = sig;
      if (touchTop) orbit.prepend(touchTop);
      for (const r of heads.keys()) {
        const inRing = order.filter((s) => groupOf(s) === r);
        heads[r].hidden = !inRing.length;
        orbit.append(heads[r]);
        inRing.forEach((s, i) => {
          const { slot } = slots.get(s.key);
          slot.className = `o-slot${device && i === 0 ? " first" : ""}${device && i === inRing.length - 1 ? " last" : ""}`;
          slot.style.left = slot.style.top = "";
          orbit.append(slot);
        });
      }
      rings.innerHTML = ringsWas = "";
      return;
    }
    // The planet's horizon (the day) takes the bottom band: the orbit is laid out above it.
    const W = orbit.clientWidth, H = orbit.clientHeight - HORIZON, cx = W / 2, cy = H / 2, R = radii(W, H), pad = 12;
    const core = coreSize(R);
    if (core !== coreWas) { coreWas = core; stage.style.setProperty("--core", `${core}px`); if (earthMap) requestAnimationFrame(drawGlobe); }
    const size = `${W}x${H}`, sig = `${size}|${order.map((s) => `${s.key}@${seatOf(s)}${seats[s.key]?.at ? `:${seats[s.key].at}` : ""}`).join(",")}`;
    if (sig !== placed) {
      // A card stands where it stood on a stage of this size (its seat keeps it: over a reload, and for a session that
      // came back under a new key); a card that came or went pushed its neighbours along. A new one finds room around
      // them; a new size places them all afresh. A card the owner put somewhere (`at`: its top left as a share of the
      // stage — the top, so a card grown by a question stays put) stands there.
      placed = sig;
      if (instant) { orbit.classList.add("instant"); requestAnimationFrame(() => requestAnimationFrame(() => orbit.classList.remove("instant"))); }
      const places = placesFor(Math.max(0, ...order.map(seatOf)) + 1, R);
      // The Earth with its gauges, "You" and the usage line below, as they stand (an estimate let a card cover the line).
      const cr = $("oCore").getBoundingClientRect(), or = orbit.getBoundingClientRect();
      const rects = [{ x: cr.left - or.left - 6, y: cr.top - or.top - 6, w: cr.width + 12, h: cr.height + 12, fixed: true }];
      // The on-call satellite, where it shows, is no place for a card either.
      const sat = $("oSat");
      for (const el of [sat, $("oStation")]) if (!el.hidden) { const r = el.getBoundingClientRect(); rects.push({ x: r.left - or.left - 6, y: r.top - or.top - 6, w: r.width + 12, h: r.height + 12, fixed: true }); }
      for (const s of order) {
        const { slot } = slots.get(s.key), [r, deg] = places[seatOf(s)], a = (deg * Math.PI) / 180, seat = seats[s.key], was = seat?.px;
        slot.style.transition = "none";
        slot.className = `o-slot ring${r}`;
        const w = slot.offsetWidth, h = slot.offsetHeight;
        slot.style.transition = "";
        const box = { key: s.key, slot, w, h, fixed: !!(seat?.at || was?.size === size) };
        if (seat?.at) Object.assign(box, { x: Math.max(pad, Math.min(W - pad - w, seat.at[0] * W)), y: Math.max(pad, Math.min(H - pad - h, seat.at[1] * H)) });
        else if (was?.size === size) Object.assign(box, { x: was.x, y: was.y });
        else Object.assign(box, { x: cx + R[r][0] * Math.cos(a) - w / 2, y: cy + R[r][1] * Math.sin(a) - h / 2 });
        rects.push(box);
      }
      resolve(rects, W, H);
      for (const q of rects) {
        if (!q.slot) continue;
        q.slot.style.left = `${Math.round(q.x)}px`;
        q.slot.style.top = `${Math.round(q.y)}px`;
        seats[q.key].px = { size, x: Math.round(q.x), y: Math.round(q.y) };
      }
      save();
    }
    drawRings(order);
  }
  const radii = (W, H) => [[0.21, 0.2], [0.34, 0.33], [0.45, 0.42]].map(([a, b]) => [a * W, b * H]);
  // The rings and the tethers, as the cards stand now (a dragged card's tether follows it); drawn again only when a ring
  // or a tether moved, or one came or went.
  let ringsWas = "";
  function drawRings(order = ordered()) {
    const W = orbit.clientWidth, H = orbit.clientHeight - HORIZON, cx = W / 2, cy = H / 2;
    let svg = radii(W, H).map(([rx, ry], i) => `<ellipse class="r${i}" cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}"/>`).join("");
    // A session that needs the owner is tied to the sun, wherever it sits.
    for (const s of order) {
      if (stateOf(s) !== "waiting") continue;
      const { slot } = slots.get(s.key);
      svg += `<line class="tether" x1="${cx}" y1="${cy}" x2="${parseFloat(slot.style.left) + slot.offsetWidth / 2}" y2="${parseFloat(slot.style.top) + slot.offsetHeight / 2}"/>`;
    }
    const box = `0 0 ${W} ${H + HORIZON}`; // the svg spans the stage, horizon band included
    if (box + svg === ringsWas) return;
    ringsWas = box + svg;
    rings.setAttribute("viewBox", box);
    rings.innerHTML = svg;
  }
  // Laid out at once, not moving there (a push, a resize); a placing only when the stage's size or a seat
  // changed. Nothing while the orbit is hidden (it may measure 0): orbit:visible lays it out.
  function relayout() {
    if (!visible || !stage.clientWidth) return;
    layout(true);
  }

  // ── arranging: a card dragged stays where it is dropped — its place kept with its seat, over
  // reloads, as a share of the stage so a resize keeps the picture. A press without a drag is a click. ──
  let drag = null, dropped = 0;
  function grab(e, key, slot, card) {
    if (e.button !== 0 || e.target.closest("button") || orbit.classList.contains("list")) return;
    drag = { key, slot, card, id: e.pointerId, x0: e.clientX, y0: e.clientY, left: parseFloat(slot.style.left) || 0, top: parseFloat(slot.style.top) || 0, moved: false };
  }
  function haul(e) {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x0, dy = e.clientY - drag.y0;
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < 5) return;
      drag.moved = true;
      drag.card.setPointerCapture(drag.id);
      drag.slot.classList.add("dragging");
    }
    const { slot } = drag, W = orbit.clientWidth, H = orbit.clientHeight - HORIZON, pad = 12;
    slot.style.left = `${Math.round(Math.max(pad, Math.min(W - pad - slot.offsetWidth, drag.left + dx)))}px`;
    slot.style.top = `${Math.round(Math.max(pad, Math.min(H - pad - slot.offsetHeight, drag.top + dy)))}px`;
    drawRings();
  }
  function drop(e) {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag;
    drag = null;
    if (!d.moved) return;
    d.slot.classList.remove("dragging");
    dropped = Date.now(); // the click that ends a drag opens nothing
    const W = orbit.clientWidth, H = orbit.clientHeight - HORIZON;
    seats[d.key].at = [parseFloat(d.slot.style.left) / W, parseFloat(d.slot.style.top) / H];
    save();
    layout();
  }

  // ── zooming in and out ──
  const rectOf = (el) => el.getBoundingClientRect();
  const metaOf = (s) => ({ key: s.key, provider: s.provider, sessionId: s.sessionId, cwd: s.cwd, title: s.title, status: s.status, ...(s.voice && { voice: s.voice, voiceAt: s.voiceAt }) });
  // A card: Kepler's session zooms in, the panel's opens its sheet; a dormant one (a Kepler restart ended it) is woken
  // on its transcript as it ran, and its chat opens from its card once it runs (orbit:focus).
  let waking = null;
  function open(s, from) {
    if (s.archived) { archiveOn = false; setArchived(s, false); } // opened, it is active again
    if (many.away(s)) { many.send(s, { do: "open", key: s.ownKey }); return; } // its Kepler's page comes to the front
    if (s.kind === "panel") { openSheet(s); return; }
    if (s.kind === "ask") { openKeplerSheet(); return; } // with its context, Help me, Later, his own words
    if (s.kind === "dormant") {
      if (waking) return;
      waking = from ?? slots.get(s.key)?.card ?? null;
      waking?.classList.add("waking");
      waking?.querySelector(".pill")?.replaceChildren("Waking…");
      vscode.postMessage({ type: "orbit:wake", sessionId: s.sessionId });
      return;
    }
    zoomIn(metaOf(s), from);
  }
  function zoomIn(meta, from, hint) {
    // The desk: a window of its own (hint: the pane the host names).
    if (docked()) { deskZoom(meta, hint); return; }
    if (device) queueMicrotask(reportChrome); // the app's bar: where the page is now, a detail or not
    const switching = !focusEl.hidden;
    if (focused !== meta.key) leaveStation();
    focused = meta.key;
    save();
    closeSheet();
    focusEl.classList.toggle("teams", meta.station === "teams");
    focusEl.classList.toggle("backlog", meta.station === "backlog");
    focusEl.classList.toggle("oncall", meta.station === "oncall");
    focusEl.classList.toggle("knowledge", meta.station === "knowledge");
    focusEl.classList.toggle("research", meta.station === "research");
    focusEl.classList.toggle("holodeck", meta.station === "holodeck");
    focusEl.classList.toggle("news", meta.station === "news");
    focusEl.classList.toggle("settings", meta.station === "settings");
    focusEl.classList.toggle("git", meta.station === "git");
    focusEl.classList.toggle("marketplace", meta.station === "marketplace");
    focusEl.classList.toggle("media", meta.station === "media");
    focusEl.classList.toggle("pstation", pluginStations.has(meta.station));
    for (const [k, st] of pluginStations) st.root.classList.toggle("on", k === meta.station);
    if (!meta.station) focusChat(meta, 0); // a station's pane binds no session
    drawAside();
    drawRail();
    const dock = () => {
      if (!reduce) (pluginStations.get(meta.station)?.root ?? focusEl.querySelector(meta.station ? `.o-${meta.station}` : ".chat"))?.animate([{ opacity: 0, transform: "translateY(8px)" }, { opacity: 1, transform: "none" }], { duration: 240, easing: "ease-out" });
      if (!device) setTimeout(() => window.keplerChat?.focus(), 50); // on touch the keyboard comes with a tap in the field
    };
    if (switching) { dock(); return; }
    focusEl.hidden = false;
    stage.classList.add("zoomed");
    // Touch: the next screen slides in (a short push, transform and opacity only); no flight from the card.
    if (device) { if (!reduce) focusEl.animate([{ opacity: 0, transform: "translateX(28px)" }, { opacity: 1, transform: "none" }], { duration: 200, easing: "ease-out" }); return; }
    const to = rectOf(focusEl), card = from ?? slots.get(meta.key)?.card;
    if (!reduce && card) {
      const f = rectOf(card);
      focusEl.animate([
        { transform: `translate(${f.left - to.left}px, ${f.top - to.top}px) scale(${f.width / to.width}, ${f.height / to.height})`, borderRadius: "14px" },
        { transform: "none", borderRadius: "0px" },
      ], { duration: 520, easing: "cubic-bezier(.2,.8,.2,1)" });
      for (const c of focusEl.children) c.animate([{ opacity: 0 }, { opacity: 0, offset: 0.45 }, { opacity: 1 }], { duration: 520 });
    } else focusEl.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180 });
    setTimeout(() => window.keplerChat?.focus(), reduce ? 0 : 460);
  }
  // A chat pane pointed at a session: drawn at once from the page's cache where its chat has it (media/session.js
  // restore), and the host told what it has — only the rest comes; without, as before (the host's init).
  // restore: the page's load brings back the chat it showed before Kepler's list came (restoreAtLoad).
  let restoreFocus = false;
  function focusChat(meta, pane) {
    const kept = window.keplerChats?.[pane]?.restore?.(meta);
    const m = kept ? metaOf({ ...kept.meta, ...meta }) : meta;
    vscode.postMessage({ type: "orbit:focus", meta: m, ...(pane ? { pane } : {}), ...(kept && { have: kept.have }), ...(restoreFocus && { restore: true }) });
  }
  // A page's load (on the phone the chat came three relay round trips after the page — the sessions'
  // list first, then the focus, then its snapshot): the session it showed is zoomed into at once, from the page's cache
  // (its chat's, else its row in the cached list), and its orbit:focus goes with the page's first messages — the host
  // binds it by its key or its session id and answers orbit:unfocus when Kepler has it no more. Not on the desk (it
  // restores its own chats once the sessions are in), nor for a station (it opens once its data is there).
  function restoreAtLoad() {
    if (!cache || restored || !focused || isStation(focused) || docked()) return;
    const s = byKey(focused);
    const meta = cache.get(`chat.${focused}`)?.meta ?? (s?.kind === "kepler" ? s : null);
    if (!meta) return;
    restored = true;
    restoreFocus = true;
    try { zoomIn(metaOf({ ...meta, key: focused })); } finally { restoreFocus = false; }
  }
  // Once media/session.js has mounted the chats: the chat back, then — drawn from the cache — the page has its first
  // real screen: the app may swap it in (media/host-client.js keplerPainted, once a load).
  document.addEventListener("DOMContentLoaded", () => {
    restoreAtLoad();
    if (stale) window.keplerPainted?.("cache");
  });
  // Each pane's × (the desk's only): its window closes, its stream ends.
  function undockButton(p) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "o-undock";
    b.title = "Close (Esc)";
    b.setAttribute("aria-label", "Close this chat");
    b.textContent = "×";
    b.addEventListener("click", () => deskChatClose(Number(p.dataset.pane)));
    p.querySelector("header .h-side")?.append(maxButton(`chat-${p.dataset.pane}`), b);
  }
  focusEl.querySelectorAll(".o-pane").forEach(undockButton);
  // A station left: the extension's quick polls for it end (the open Teams chat's, the board's), the team's stream too.
  const LEFT = { teams: "orbit:teamsClose", backlog: "orbit:backlogClose", oncall: "orbit:oncallClose", knowledge: "orbit:knowledgeClose", settings: "orbit:settingsClose", marketplace: "orbit:marketClose" };
  function leaveStation(k = focused) {
    if (LEFT[k]) vscode.postMessage({ type: LEFT[k] });
    pluginStations.get(k)?.inst?.close?.();
  }
  // Whether a station shows: its window on the desk, else the zoom.
  const stationOpen = (k) => (docked() ? deskOpen.has(k) : focused === k && !focusEl.hidden);
  // The chat pane an element is in; outside them (the column, the page) the first's — as media/session.js counts it.
  const paneOf = (el) => Number(el?.closest?.(".o-pane")?.dataset.pane ?? 0);
  function zoomOut() {
    if (focusEl.hidden) return;
    stage.classList.remove("zoomed");
    drawCards(); // what changed under the chat, drawn once
    relayout();
    const card = focused && slots.get(focused)?.card;
    focusEl.classList.remove("aside-open");
    leaveStation();
    const done = () => { focusEl.hidden = true; card?.focus({ preventScroll: true }); };
    focused = null;
    save();
    drawAside();
    if (device) { $("oTeams").classList.remove("chat-open"); done(); reportChrome(); return; } // touch: back at once
    if (reduce || !card) { done(); return; }
    const to = rectOf(card), from = rectOf(focusEl);
    const fades = [...focusEl.children].map((c) => c.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, fill: "forwards" }));
    const a = focusEl.animate([
      { transform: "none", opacity: 1 },
      { opacity: 1, offset: 0.75 },
      { transform: `translate(${to.left - from.left}px, ${to.top - from.top}px) scale(${to.width / from.width}, ${to.height / from.height})`, borderRadius: "14px", opacity: 0 },
    ], { duration: 420, easing: "cubic-bezier(.5,0,.2,1)", fill: "forwards" });
    a.onfinish = () => { done(); a.cancel(); fades.forEach((f) => f.cancel()); };
  }
  // A click on the free space beside the chat — the orbit shows through it — goes back to the orbit (:
  // not always the button). Free: the zoom's own background, the column's between its cards, the stage under them. Only
  // a click that began there too: a text selected in the chat and let go outside is no click on the orbit.
  let downFree = false;
  const isFree = (t) => t === focusEl || t === $("oAside") || t === stage;
  stage.addEventListener("pointerdown", (e) => { downFree = isFree(e.target); });
  stage.addEventListener("click", (e) => {
    // The cockpit keeps its chat docked: the orbit beside it is the orbit itself.
    if (!downFree || !isFree(e.target) || focusEl.hidden || docked()) return;
    if (focusEl.classList.contains("aside-open")) focusEl.classList.remove("aside-open"); // narrow: the column first
    else zoomOut();
  });
  // The rail: Kepler's sessions to switch between without the orbit; the panel's are the orbit's. At its foot, on a
  // narrow stage, J opens Kepler's column over the chat, with how much waits there. On a desk it marks each window open.
  const isOn = (k) => (docked() ? deskChats.includes(k) || deskOpen.has(k) : k === focused);
  function drawRail() {
    if (device === "tablet") { setHTML(rail, tabletList()); return; }
    const there = asks.length + (cockpit?.offer ? 1 : 0) + sessions.filter((s) => s.key !== focused && (s.ask || s.card)).length;
    setHTML(rail, '<button type="button" class="o-home" data-home title="Back to the orbit (Esc)" aria-label="Back to the orbit">◎</button>'
      + ordered().filter((s) => s.kind === "kepler").map((s) => `<button type="button" class="o-rb ${stateOf(s)}${isOn(s.key) ? " on" : ""}" style="--c: ${colorOf(s.repo)}" data-key="${esc(s.key)}" title="${esc(`${s.repo ?? ""}: ${s.title ?? ""}`)}" aria-label="${esc(`${s.repo ?? ""}: ${s.title ?? ""}`)}">${esc((s.repo ?? "?").slice(0, 2).toUpperCase())}</button>`).join("")
      + (teamsChats.length ? `<button type="button" class="o-tbtn${isOn("teams") ? " on" : ""}" data-teams title="Teams" aria-label="Teams"><svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>${teamsNeed() ? `<span class="o-badge">${teamsNeed()}</span>` : ""}</button>` : "")
      + (blOn ? `<button type="button" class="o-tbtn bl${isOn("backlog") ? " on" : ""}" data-backlog title="Backlog" aria-label="Backlog"><svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M2.5 2.5h3v11h-3zM6.5 2.5h3v8h-3zM10.5 2.5h3v5h-3z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg></button>` : "")
      + (oncallO?.status ? `<button type="button" class="o-tbtn oc${isOn("oncall") ? " on" : ""}" data-oncall title="On-call" aria-label="On-call"><svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M8 8l3.2-3.2" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/><circle cx="8" cy="8" r="1.1" fill="currentColor"/></svg></button>` : "")
      + (questions ? `<button type="button" class="o-tbtn kn${isOn("knowledge") ? " on" : ""}" data-knowledge title="Knowledge" aria-label="Knowledge">${KN_ICON}</button>` : "")
      + `<button type="button" class="o-tbtn rs${isOn("research") ? " on" : ""}" data-research title="Research" aria-label="Research">${RS_ICON}</button>`
      + (!device && on("holodeck") ? `<button type="button" class="o-tbtn holo${isOn("holodeck") ? " on" : ""}" data-holodeck title="Holodeck" aria-label="Holodeck">${HD_ICON}</button>` : "")
      + (newsOn() ? `<button type="button" class="o-tbtn nw${isOn("news") ? " on" : ""}" data-news title="News" aria-label="News">${NW_ICON}</button>` : "")
      + (!device ? `<button type="button" class="o-tbtn gx-t${isOn("git") ? " on" : ""}" data-git title="Git" aria-label="Git">${GIT_ICON}</button>` : "")
      + (!device ? `<button type="button" class="o-tbtn mk-t${isOn("marketplace") ? " on" : ""}" data-market title="Marketplace" aria-label="Marketplace">${MK_ICON}${marketNeeds ? `<span class="o-badge">${marketNeeds}</span>` : ""}</button>` : "")
      + (mediaOn() ? `<button type="button" class="o-tbtn ms-t${isOn("media") ? " on" : ""}" data-media title="Media" aria-label="Media">${MS_ICON}</button>` : "")
      + [...pluginStations].map(([k, st]) => `<button type="button" class="o-tbtn ps${isOn(k) ? " on" : ""}" data-pstation="${esc(k)}" title="${esc(st.title)}" aria-label="${esc(st.title)}">${st.icon}</button>`).join("")
      + `<button type="button" class="o-jbtn" data-aside title="${esc(Who())}: the watchdog, its questions, who waits" aria-label="${esc(Who())}">${esc(Who().slice(0, 1))}${there ? `<span class="o-badge">${there}</span>` : ""}</button>`);
  }
  // The tablet's master beside a chat (the design's): every session by what it does, the open one marked — a tap opens
  // one as its card does; Orbit back to the rings, + a new session.
  function tabletList() {
    const now = Date.now(), order = ordered();
    const when = (s) => { const st = stateOf(s), t = Date.parse(s.since ?? s.lastAt); return !t ? "" : st === "working" ? dur(now - t).replace(/ \d+s$/, "") : ago(now - t).replace(" ago", "").replace(" min", "m").replace(" h", "h").replace(" d", "d"); };
    const row = (s) => `<button type="button" class="t-row ${stateOf(s)}${s.key === focused ? " on" : ""}" data-key="${esc(s.key)}" style="--c: ${tintOf(s)}"><i></i>`
      + `<span class="t-rt"><b>${esc(titleOf(s))}</b><small>${esc(stateOf(s) === "working" && s.tail ? s.tail : [placeOf(s), s.kind === "panel" ? "in the panel" : null].filter(Boolean).join(" · "))}</small></span><span class="t-ra">${esc(when(s))}</span></button>`;
    return '<div class="t-lhead"><button type="button" class="t-orbit" data-home>Orbit</button><b>Sessions</b>' + assistants.map((s) => assistantButton(s, "t-own")).join("") + '<button type="button" class="t-add" data-new aria-label="New session">+</button></div>'
      + ["Needs you", "Working", "Idle", "Asleep"].map((name, g) => { const xs = order.filter((s) => groupOf(s) === g); return xs.length ? `<div class="t-lgh">${name}</div>${xs.map(row).join("")}` : ""; }).join("");
  }
  rail.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.hasAttribute("data-new")) { $("oNew").click(); return; }
    if (b.hasAttribute("data-home")) { zoomOut(); return; }
    if (b.dataset.assistant) { if (b.dataset.assistant !== focused) openAssistant(b.dataset.assistant); return; }
    if (device === "tablet" && b.dataset.key) { const s = byKey(b.dataset.key); if (s && s.key !== focused) open(s, null); return; }
    if (b.hasAttribute("data-aside")) { focusEl.classList.toggle("aside-open"); return; }
    if (b.hasAttribute("data-teams")) { if (focused !== "teams") zoomTeams(); return; }
    if (b.hasAttribute("data-backlog")) { if (focused !== "backlog") zoomBacklog(); return; }
    if (b.hasAttribute("data-oncall")) { if (focused !== "oncall") zoomOncall(); return; }
    if (b.hasAttribute("data-knowledge")) { if (focused !== "knowledge") zoomKnowledge(); return; }
    if (b.hasAttribute("data-research")) { if (focused !== "research") zoomResearch(); return; }
    if (b.hasAttribute("data-holodeck")) { if (focused !== "holodeck") zoomHolodeck(); return; }
    if (b.hasAttribute("data-news")) { if (focused !== "news") zoomNews(); return; }
    if (b.hasAttribute("data-git")) { if (focused !== "git") zoomGit(); return; }
    if (b.hasAttribute("data-market")) { if (focused !== "marketplace") zoomMarket(); return; }
    if (b.hasAttribute("data-media")) { if (focused !== "media") zoomMedia(); return; }
    if (b.dataset.pstation) { if (focused !== b.dataset.pstation) zoomPluginStation(b.dataset.pstation); return; }
    const s = byKey(b.dataset.key);
    if (s && s.key !== focused) zoomIn(metaOf(s));
  });

  // ── a session another Claude client (VS Code's Claude panel, a terminal) has open: back to it there, or take it over ──
  function openSheet(s) {
    sheetKey = s.key;
    sheetKind = "panel";
    sheet.setAttribute("aria-label", "A session in another Claude client");
    sheet.innerHTML = `<h2>${esc(titleOf(s))}</h2>
      <p>${esc([s.repo, LABEL[stateOf(s)]].filter(Boolean).join(" · "))}${s.tail ? `<br>${esc(s.tail)}` : ""}</p>
      <p>Another Claude client drives this session. ${esc(Who())} can take it over once that client has let it go: two drivers would interleave its transcript.</p>
      <div class="o-acts"><button type="button" class="go" data-sheet="panel">Open in the Claude panel</button><button type="button" data-sheet="takeover">Take over here</button><button type="button" data-sheet="close">Close</button></div>`;
    sheet.hidden = false;
    sheet.querySelector(".go").focus();
  }
  function closeSheet() { if (sheetKind === "box") many.closed(); sheet.hidden = true; sheetKey = null; sheetKind = null; if (device) reportChrome(); }

  // × on a card: Kepler's session ends (the extension asks first while it works or waits), a dormant one is forgotten,
  // one of the panel's Kepler hides on every device until it moves on — each leaves with Kepler's next list.
  function remove(s) {
    if (s.owner) return;
    if (many.away(s)) { many.send(s, { do: "remove", key: s.ownKey }); return; }
    if (s.kind === "kepler") { vscode.postMessage({ type: "orbit:end", key: s.key, busy: s.status === "working" || s.status === "waiting" }); return; }
    if (s.kind === "dormant") { slots.get(s.key)?.card.classList.add("leaving"); vscode.postMessage({ type: "orbit:forget", sessionId: s.sessionId }); return; }
    if (s.askKind === "fact") { slots.get(s.key)?.card.classList.add("leaving"); vscode.postMessage({ type: "orbit:later" }); return; }
    slots.get(s.key)?.card.classList.add("leaving");
    vscode.postMessage({ type: "orbit:hide", hidden: { [s.key]: Date.parse(s.lastAt) || Date.now() } });
  }
  function setArchived(s, on) {
    if (many.away(s)) { many.send(s, { do: "archive", key: s.ownKey, on }); return; }
    vscode.postMessage({ type: "orbit:archive", sessionId: s.sessionId, on });
  }
  const archivedN = () => known.filter((s) => s.archived).length;
  function showArchive(on) {
    archiveOn = on;
    archiveFind = "";
    if (touchFind) touchFind.value = "";
    show();
  }
  const labelled = (s) => (labels[idOf(s)] ? { ...s, repo: labels[idOf(s)] } : s);
  function show() {
    // A waiting Teams chat is no card (the owner, 2026-12-01: "not every message should pop up in the orbit"): the Teams
    // station's badge counts them, its head names them. On touch what Kepler asks is in the owner's chips.
    everything = device ? [...all] : [...all, ...askCards()];
    const merged = many.merge(everything.map(labelled));
    assistants = merged.filter((s) => s.owner);
    known = merged.filter((s) => !s.owner);
    drawAsker();
    const find = archiveOn ? archiveFind.trim().toLowerCase() : "";
    sessions = known.filter((s) => !!s.archived === archiveOn && (!find || `${titleOf(s)} ${s.repo ?? ""}`.toLowerCase().includes(find)));
    if (seatAll(sessions)) save();
    drawCards();
    relayout();
    drawStation();
    drawAside(); // who waits changed with the list (a Teams chat opened)
    if (railShown()) drawRail();
  }
  sheet.addEventListener("focusout", (e) => { if (sheetKind === "box") many.rename(e); }); // changed or not: the field goes
  sheet.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.matches("[data-kname]")) e.target.blur(); });
  // A Kepler's sheet goes as a phone's sheets do: pulled down by its head, or by a tap beside it.
  let pull = null;
  sheet.addEventListener("pointerdown", (e) => { if (e.target.closest(".t-bh") && !e.target.closest("input")) pull = { id: e.pointerId, y: e.clientY, at: e.timeStamp, dy: 0 }; });
  sheet.addEventListener("pointermove", (e) => {
    if (pull?.id !== e.pointerId) return;
    pull.dy = Math.max(0, e.clientY - pull.y);
    if (pull.dy > 6) { if (!pull.on) { pull.on = true; sheet.setPointerCapture(e.pointerId); } sheet.style.transition = "none"; sheet.style.transform = `translateY(${pull.dy}px)`; }
  });
  const letGo = (e) => {
    if (pull?.id !== e.pointerId) return;
    const { on, dy, at } = pull;
    pull = null;
    if (!on) return;
    sheet.style.transition = "";
    if (e.type === "pointerup" && (dy > 110 || dy / Math.max(1, e.timeStamp - at) > 0.6)) { sheet.style.transform = "translateY(105%)"; setTimeout(() => { closeSheet(); sheet.style.transform = ""; }, 170); } else sheet.style.transform = "";
  };
  sheet.addEventListener("pointerup", letGo);
  sheet.addEventListener("pointercancel", letGo);
  document.addEventListener("click", (e) => { if (device && sheetKind === "box" && !sheet.hidden && !sheet.contains(e.target) && e.target.isConnected) { e.preventDefault(); e.stopPropagation(); closeSheet(); } }, true);
  sheet.addEventListener("click", (e) => {
    if (sheetKind === "kepler" && asideClick(e)) return;
    if (sheetKind === "box") {
      const his = e.target.closest("[data-assistant]");
      if (his) { closeSheet(); openAssistant(his.dataset.assistant); return; }
      const own = many.click(e);
      if (own?.do === "typing") { const f = sheet.querySelector("[data-kname]"); f.focus(); f.select(); return; }
      if (own) act(own);
    }
    const does = e.target.closest("[data-sheet]")?.dataset.sheet, s = byKey(sheetKey);
    if (!does) return;
    if (does === "panel" && s) vscode.postMessage({ type: "orbit:panel", sessionId: s.sessionId });
    if (does === "takeover" && s) vscode.postMessage({ type: "orbit:takeover", sessionId: s.sessionId, cwd: s.cwd });
    closeSheet();
  });

  // ── the bar, the centre, the keys ──
  const nextWaiting = () => [...ordered(), ...assistants].find((s) => stateOf(s) === "waiting");
  function drawAsker() {
    const s = device ? null : assistants[0];
    setHTML($("oAkOwn"), s ? assistantButton(s) : "");
    $("oAsk").classList.toggle("owns", !!s);
  }
  $("oAkOwn").addEventListener("click", (e) => { const b = e.target.closest("[data-assistant]"); if (b) openAssistant(b.dataset.assistant); });
  // The next one that needs the owner: a session, else what Kepler needs of the owner (an on-call alert, a report).
  const openNext = () => { const s = nextWaiting(); if (s) open(s, slots.get(s.key)?.card); else if (keplerNeeds() || (device && stationLines().length)) openKeplerSheet(); };
  $("oCore").addEventListener("click", openNext);
  $("oSum").addEventListener("click", (e) => {
    if (e.target.closest("#oNeed")) openNext();
    if (e.target.closest("#oHid")) vscode.postMessage({ type: "orbit:unhide" });
    if (e.target.closest("#oArc")) showArchive(!archiveOn);
  });
  $("oNew").addEventListener("click", () => { if (many.on()) many.openNew(); else vscode.postMessage({ type: "orbit:new" }); });
  // A session with the owner's Chrome as its browser (a colleague's questionnaire gone through for the owner).
  $("oReload").addEventListener("click", () => vscode.postMessage({ type: "orbit:reload" }));
  // The screensaver (; assistant/screensaver.js): every screen black, the turning Earth on the one this
  // orbit is on — its window's middle, in screen coordinates, says which.
  $("oSaver").addEventListener("click", () => vscode.postMessage({
    type: "orbit:screensaver", x: Math.round(window.screenX + window.outerWidth / 2), y: Math.round(window.screenY + window.outerHeight / 2),
  }));
  // The greeting when it ends, at the stage's top for a minute (a click closes it).
  let greetTimer = null;
  function greet(text) {
    const el = $("oGreet");
    el.textContent = text;
    el.dataset.who = Who();
    el.classList.remove("fading");
    el.hidden = false;
    clearTimeout(greetTimer);
    greetTimer = setTimeout(() => { el.classList.add("fading"); greetTimer = setTimeout(() => { el.hidden = true; }, 700); }, 60_000);
  }
  $("oGreet").addEventListener("click", () => { clearTimeout(greetTimer); $("oGreet").hidden = true; });
  // Esc: the sheet, then — when the chat does not take it (its panel, a dictation, a turn to stop) — back to the orbit.
  const closedPicture = () => { const c = Object.values(window.keplerChats ?? {}).find((x) => x.pictureOpen()); c?.closePicture(); return !!c; }; // a chat's large picture first
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (closedPicture()) { e.preventDefault(); e.stopImmediatePropagation(); return; }
      if (sess) { e.preventDefault(); e.stopImmediatePropagation(); closeSession(); return; } // the Teams session popover, and only it
      if (!sheet.hidden) { e.preventDefault(); closeSheet(); return; }
      if (docked()) { deskEscape(e); return; }
      if (focused === "teams" && !focusEl.hidden) { e.preventDefault(); e.stopImmediatePropagation(); zoomOut(); return; }
      // The Backlog: its epic form or sheet first, then back to the orbit — never on to the chat hidden under it (an Esc
      // there stops its turn).
      if (focused === "backlog" && !focusEl.hidden) { e.preventDefault(); e.stopImmediatePropagation(); if (!backlog.escape()) zoomOut(); return; }
      if (focused === "holodeck" && !focusEl.hidden) { e.preventDefault(); e.stopImmediatePropagation(); if (!holoStation.escape()) zoomOut(); return; }
      if (focused === "git" && !focusEl.hidden) { e.preventDefault(); e.stopImmediatePropagation(); if (!gitStation.escape()) zoomOut(); return; }
      if (focused === "marketplace" && !focusEl.hidden) { e.preventDefault(); e.stopImmediatePropagation(); if (!marketStation.escape()) zoomOut(); return; }
      if (focused === "media" && !focusEl.hidden) { e.preventDefault(); e.stopImmediatePropagation(); if (!mediaStation.escape()) zoomOut(); return; }
      if ((focused === "oncall" || focused === "knowledge" || focused === "research" || focused === "news" || focused === "settings") && !focusEl.hidden) { e.preventDefault(); e.stopImmediatePropagation(); zoomOut(); return; }
      if (pluginStations.has(focused) && !focusEl.hidden) { e.preventDefault(); e.stopImmediatePropagation(); if (!pluginStations.get(focused).inst?.escape?.()) zoomOut(); return; }
      if (focusEl.classList.contains("aside-open") && !window.keplerChat?.takesEscape()) { e.preventDefault(); focusEl.classList.remove("aside-open"); return; }
      const pane = paneOf(document.activeElement);
      if (!focusEl.hidden && !window.keplerChats?.[pane]?.takesEscape()) { e.preventDefault(); zoomOut(); }
      return;
    }
    if ((!focusEl.hidden && !docked()) || e.target.closest?.("input, textarea, select") || e.ctrlKey || e.metaKey || e.altKey) return;
    if (/^[1-9]$/.test(e.key)) { const s = ordered()[Number(e.key) - 1]; if (s) open(s, slots.get(s.key)?.card); }
  });

  // A sessions' list (orbit:sessions, or the cache's): the sessions, how many he hid, Kepler's asks, the gauges.
  function takeSessions(d) {
    all = d.sessions;
    hiddenN = d.hidden ?? 0;
    asks = d.asks ?? [];
    quotas = d.quotas ?? {};
    reserve = d.reserve ?? null;
  }
  // The list in the page's cache (the phone's orbit opened on skeleton rows for two relay round
  // trips; media/host-client.js keplerCache, per Kepler instance, none in VS Code): drawn at once on the next load,
  // "updating…" beside it (stale) until Kepler's own comes; kept as the owner's come — the first at once, then at most every
  // 5 s (it changes with every step a session takes), and as the page goes to the background. Up to 300k characters.
  const cache = window.keplerCache ?? null;
  let stale = false, keptList = null, keepListTimer = 0, keptOnce = false;
  function keepSessions(d) {
    if (!cache) return;
    keptList = d;
    if (!keptOnce) { keptOnce = true; keepListNow(); return; }
    keepListTimer ||= setTimeout(keepListNow, 5000);
  }
  function keepListNow() {
    clearTimeout(keepListTimer);
    keepListTimer = 0;
    if (!keptList) return;
    const json = JSON.stringify(keptList);
    keptList = null;
    if (json.length <= 300_000) cache.set("sessions", json);
  }
  document.addEventListener("visibilitychange", () => { if (document.hidden && keptList) keepListNow(); });
  window.addEventListener("pagehide", () => { if (keptList) keepListNow(); });
  function drawStale() {
    $("oUpd").hidden = !stale;
    if (device) drawTouchHead();
  }
  // The list catching up (back on the phone after a while, a progress bar while it updates): while
  // Kepler's first list after the cache's (a load) or after the page came back to the front (resumed: media/host-client.js)
  // is on its way, the chats' bar (media/session.js syncStart) along the top of the list — after LIST_SHOW, for LIST_MIN
  // at least, over with the owner's list (assistant/orbitHost.js sends the last one again when its stream ran on), Kepler offline
  // (its line says so), or after LIST_GIVE_UP.
  const LIST_SHOW = 250, LIST_MIN = 300, LIST_GIVE_UP = 25_000;
  const listBar = $("oSync");
  let listWaits = false, listBarAt = 0, listShowT = 0, listHideT = 0, listGiveUpT = 0;
  function listSyncStart() {
    listWaits = true;
    clearTimeout(listHideT); // a bar about to go stays
    listHideT = 0;
    if (listBar.hidden && !listShowT) listShowT = setTimeout(() => { listShowT = 0; listBar.hidden = false; listBarAt = performance.now(); }, LIST_SHOW);
    clearTimeout(listGiveUpT);
    listGiveUpT = setTimeout(listSyncEnd, LIST_GIVE_UP);
  }
  function listSyncEnd() {
    if (!listWaits) return;
    listWaits = false;
    clearTimeout(listShowT);
    clearTimeout(listGiveUpT);
    listShowT = 0;
    if (!listBar.hidden) listHideT = setTimeout(() => { listHideT = 0; listBar.hidden = true; }, Math.max(0, listBarAt + LIST_MIN - performance.now()));
  }

  // What Kepler sent last, drawn (show draws the column too): as it comes, and when the orbit shows again if it came
  // while hidden. cached: the list the page's cache kept, drawn on a load before the owner's — nothing opened or closed for it.
  function drawSessions(cached = false) {
    drawGauges(quotas);
    show();
    if (cached) return;
    if (!sheet.hidden && sheetKind === "panel" && !byKey(sheetKey)) closeSheet();
    deskRestore(); // the desk's chats, as it kept them
    // After a reload: back into the session that was open, once it is known.
    if (!restored && focused && !isStation(focused)) { restored = true; const s = byKey(focused); if (s && s.kind === "kepler") zoomIn(metaOf(s)); else { focused = null; save(); } }
    else if (!restored && focused === "oncall" && (device || oncallO)) { restored = true; if (device) { focused = null; save(); } else zoomOncall(); }
    else if (!restored && focused === "knowledge") { restored = true; zoomKnowledge(); }
    else if (!restored && focused === "research") { restored = true; zoomResearch(); }
    else if (!restored && focused === "holodeck" && !device && on("holodeck")) { restored = true; zoomHolodeck(); }
    else if (!restored && pluginStations.has(focused)) { restored = true; if (device) { focused = null; save(); } else zoomPluginStation(focused); } // on the phone it would come to the front by itself
    else if (!restored && focused === "news") { restored = true; zoomNews(); }
    else if (!restored && focused === "settings") { restored = true; if (device) { focused = null; save(); } else zoomSettings(); }
    else if (!restored && focused === "git") { restored = true; zoomGit(); }
    else if (!restored && focused === "marketplace" && !device) { restored = true; zoomMarket(); }
    else if (!restored && focused === "media" && mediaOn()) { restored = true; zoomMedia(); }
    voiceBack();
  }
  // A session whose voice is on here is heard in the orbit too, its chat behind it. After a load — Kepler started again —
  // no chat has it: it is given to the first one again, unseen, as soon as the session is there under its new key. The host
  // says so too (orbit:hear): out of sight the page gets no list.
  function voiceBack(from = [...sessions, ...assistants].filter((s) => s.kind === "kepler")) {
    const chat = window.keplerChats?.[0];
    if (docked() || !focusEl.hidden || !chat) return;
    const here = from.filter((s) => s.voice && s.voiceAt === chat.voiceClient && s.status !== "ended");
    if (!here.length || here.some((s) => s.key === chat.key())) return;
    focusChat(metaOf(here.sort((a, b) => String(b.lastAt ?? "").localeCompare(String(a.lastAt ?? "")))[0]), 0);
  }
  // Getting to know the owner (media/intro.js): its replies, its speech and its dictation are its own while it runs.
  const intro = mountIntro({ post: (m) => vscode.postMessage(m), avatar: window.KeplerAvatar });
  let introAsked = false;
  window.addEventListener("message", ({ data: m }) => {
    if (intro.receive(m)) return;
    switch (m.type) {
      case "orbit:sessions":
        if (hiddenHere) { if (Object.keys(hiddenHere).length) vscode.postMessage({ type: "orbit:hide", hidden: hiddenHere }); hiddenHere = null; save(); }
        document.documentElement.classList.remove("t-loading");
        const first = !sessionsIn;
        takeSessions(m.data);
        sessionsIn = true;
        offline = false;
        $("oOff").hidden = true;
        if (stale) { stale = false; drawStale(); }
        listSyncEnd();
        keepSessions(m.data);
        // The first is drawn even hidden (a page the app loads behind the one it shows): it is the page's first screen.
        if (visible || first) drawSessions(); else missed = true;
        window.keplerPainted?.("fresh"); // the first real screen where the cache had none (once a load)
        break;
      case "orbit:visible":
        visible = !!m.visible;
        stage.classList.toggle("away", !visible || document.hidden);
        if (!visible) break;
        if (missed) { missed = false; drawSessions(); } else relayout();
        if (earthMap) drawGlobe(); // turned on while the orbit did not show
        times();
        drawDay();
        stir();
        keplerNow();
        holoStation.render(); // its hologram turns again (hidden, it stood still)
        break;
      case "orbit:focus": zoomIn({ ...m.meta }, slots.get(m.meta.key)?.card ?? (waking?.isConnected ? waking : null), m.pane); waking = null; break;
      // The session the load brought back is Kepler's no more (restoreAtLoad): back to the list, its chat out of the cache.
      case "orbit:hear": voiceBack([m.meta]); break;
      case "orbit:unfocus": {
        const p = m.pane ?? 0;
        window.keplerChats?.[p]?.forget?.(m.key);
        if (docked()) { if (deskChats[p] === m.key) deskChatClose(p); }
        else if (focused === m.key) zoomOut();
        break;
      }
      case "orbit:wakeFailed": wanted = false; reportChrome(); waking?.classList.remove("waking"); painted.delete(waking); waking = null; drawCards(); break;
      case "orbit:kept": drawCards(); break; // an end he declined, a forget that failed: the card as it was
      case "orbit:labeled": if (m.repo) labels[m.id] = m.repo; else delete labels[m.id]; save(); show(); break;
      case "orbit:rekey":
        if (docked()) { const p = m.pane ?? 0; if (m.to && deskChats[p] === m.from) { deskChats[p] = m.to; deskSave(); } }
        else if (focused === m.from && m.to) { focused = m.to; save(); drawRail(); }
        break;
      case "orbit:cockpit": {
        // What it adds to "need you" (the owner's offer, a red pipeline) changed: the count and the cards drawn again.
        const needs = (c) => JSON.stringify([c?.offer?.id ?? null, (c?.github ?? []).map((g) => g.runId)]);
        const was = needs(cockpit), mutedWas = JSON.stringify(cockpit?.githubMuted ?? []);
        cockpit = m.data;
        if (needs(cockpit) !== was) { if (visible) show(); else missed = true; }
        if (JSON.stringify(cockpit?.githubMuted ?? []) !== mutedWas) settingsStation.render(); // its muted pipelines
        drawDay();
        drawMailChip();
        drawAside();
        break;
      }
      case "orbit:oncall":
        oncallO = m.data?.status ? m.data : null;
        drawAside();
        oncallStation.receive(m.data);
        if (!oncallO && stationOpen("oncall")) { if (docked()) deskStationClose("oncall"); else zoomOut(); } // the module stopped running here
        deskRestore();
        reportChrome(); // its tab and its badge
        break;
      case "orbit:questions": questions = m.data; drawAside(); break;
      // Settings: its state (a save's answer names the paths saved), a save refused, the connections, the embeddings, the
      // background tasks, the plugins and the marketplace, the pairing code, and the extension's word about the service.
      case "orbit:settings": settingsStation.receive(m.data, m.saved); break;
      case "orbit:gitReply": gitStation.receive(m); break;
      case "orbit:mediaReply": mediaStation.receive(m); break;
      case "orbit:settingsError": settingsStation.error(m.errors, m.paths); break;
      case "orbit:settingsConnections": settingsStation.connections(m.data); break;
      case "orbit:embeddings": settingsStation.embeddings(m.data); break;
      case "orbit:sttModel": settingsStation.sttModel(m.data, m.error); break;
      case "orbit:ttsVoices": settingsStation.ttsVoices(m.data, m.error); break;
      case "orbit:keplers": settingsStation.keplers(m); break;
      case "orbit:ttsSample": settingsStation.ttsSample(m); break;
      case "orbit:pluginsRegistry": marketStation.registry(m); break;
      case "orbit:pluginResult": settingsStation.pluginResult(m); marketStation.result(m); break;
      case "orbit:connectionResult": settingsStation.connectionResult(m); break;
      case "orbit:pluginReadme": marketStation.readme(m); break;
      case "orbit:pair": settingsStation.pair(m); break;
      // Who the page is of, and which plugins run (before anything they draw).
      case "orbit:server": serverHeard(m); break;
      case "orbit:plugins": pluginsHeard(m.plugins ?? []); break;
      case "orbit:theme": themeKept = m.theme; drawTheme(); break;
      // A plugin's answer to its UI, and what it says to every page (KeplerOrbit).
      case "plugin:reply": pluginReply(m); break;
      case "plugin:event": pluginEvent(m); break;
      case "orbit:bgHealth": settingsStation.bgHealth(m.data); break;
      case "ext:service": settingsStation.service(m); break;
      case "orbit:knowledge": knowledgeStation.receive(m.data); break;
      case "orbit:research": researchStation.receive(m.data); break;
      case "orbit:researchList": researchItems = m.items ?? []; researchStation.list(researchItems); drawAside(); break;
      // The Holodeck: a hologram's lines as they stream, the recent ones, a build started anywhere (its station opens), the
      // model and thinking its pickers show, a build refused.
      case "orbit:holo": holoStation.receive(m.data); break;
      case "orbit:holoList": holoItems = m.items ?? []; holoStation.list(holoItems); drawAside(); break;
      case "orbit:holoShow": if (!device && on("holodeck")) { zoomHolodeck(); holoStation.show(m.id, m.subject); } break;
      case "orbit:holoSettings": holoStation.settings(m.settings); break;
      case "orbit:holoFailed": holoStation.failed(m.subject, m.error); break;
      case "orbit:holoChangeFailed": holoStation.changeFailed(m.id, m.change, m.error); break;
      case "orbit:holoRemoveFailed": holoStation.removeFailed(m.id, m.error); break;
      case "orbit:news": newsSum = m.data; newsStation.receive(m.data); drawAside(); drawRail(); break;
      case "orbit:newsDay": newsStation.day(m); break;
      case "orbit:earth": takeEarth(m.data); break;
      case "orbit:mascot": window.KeplerAvatar?.setSprite(m.image); break;
      case "orbit:earthMap": takeEarthMap(m.data); break;
      case "orbit:nightMap": takeNightMap(m.data); break;
      case "orbit:greeting": greet(m.text); break;
      case "orbit:system": takeSystem(m.data); break;
      case "orbit:vpn": vpnState = m.data; drawVpn(); drawTouch(); break;
      case "orbit:teamsLogin": signIn = m.login; drawSignIn(); drawTouch(); break;
      case "orbit:spotify": { const was = mediaOn(); music = m.data; musicAt = Date.now(); drawAside(); mediaStation.player(music); musicTick(); if (was !== mediaOn()) drawRail(); break; }
      case "orbit:spotifyNote": musicNote = { text: m.text, bad: !!m.bad, until: Date.now() + 6000 }; drawAside(); mediaStation.note(m.text, !!m.bad); setTimeout(() => { if (musicNote && Date.now() >= musicNote.until) { musicNote = null; drawAside(); } }, 6100); break;
      // The desk's layout as Kepler keeps it (data/orbit-host.json), sent before the sessions.
      case "orbit:desk": deskHeard(m.desk); break;
      case "orbit:teams": case "orbit:teamsThread": case "orbit:teamsSendFailed": case "orbit:teamsDraft": case "orbit:teamsImage":
      case "orbit:teamsGroups": case "orbit:teamsGone": case "orbit:teamsSent": case "orbit:teamsInsight": case "orbit:teamsContext":
      case "orbit:teamsRefs": onTeams(m); break;
      case "orbit:teamsSessionDraft": case "orbit:teamsSessionStarted": case "orbit:teamsSessionFailed": onSession(m); break;
      case "orbit:board": case "orbit:boardOffline": case "orbit:opDone": onBacklog(m); break;
      case "orbit:keplerHistory": case "orbit:keplerStream": case "orbit:keplerProactive": case "orbit:keplerSpeech": case "orbit:keplerDictation": case "orbit:keplerPicture": onKepler(m); break;
      // The commands Kepler: Open Backlog, Open On-call: that station.
      case "orbit:station":
        ({ teams: zoomTeams, backlog: zoomBacklog, oncall: zoomOncall, knowledge: zoomKnowledge, research: zoomResearch, news: zoomNews, settings: zoomSettings, holodeck: zoomHolodeck, git: zoomGit, media: zoomMedia, marketplace: zoomMarket })[m.station]();
        break;
      case "orbit:jstate": {
        if (!intro.active()) window.KeplerAvatar?.setState(m.state ?? {});
        const was = jmode;
        jmode = m.state?.mode ?? "offline";
        if (jmode !== was) { jsettle = performance.now() + SETTLE_MS; stir(); keplerNow(); }
        break;
      }
      case "orbit:offline": offline = true; many.tell(); $("oOff").hidden = false; listSyncEnd(); break;
      // The page in front again (media/host-client.js): the list waits for Kepler's.
      case "resumed": listSyncStart(); break;
      case "orbit:error": $("oOff").textContent = m.error; $("oOff").hidden = false; setTimeout(() => { $("oOff").hidden = true; $("oOff").textContent = offText(); }, 8000); break;
    }
  });

  // ── space: painted once (and again after a resize), so it costs nothing while it shows. A fixed seed: the same sky
  // after every reload. Stars only (the made-up Milky Way, nebulae and galaxy went with the sun) ──
  function rng(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), a | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const blob = (g, x, y, rad, inner, outer) => {
    const gr = g.createRadialGradient(x, y, 0, x, y, rad);
    gr.addColorStop(0, inner);
    gr.addColorStop(1, outer);
    g.fillStyle = gr;
    g.fillRect(x - rad, y - rad, rad * 2, rad * 2);
  };
  // Stars as they are: mostly white and blue-white, some yellow, fewer orange and red.
  const STAR = [["207,224,255", 0.25], ["255,255,255", 0.35], ["255,241,200", 0.22], ["255,210,160", 0.13], ["255,178,150", 0.05]];
  // The sky's photo: NASA/Goddard SVS Deep Star Maps 2020, the galactic centre in the band behind the
  // Earth (CLAUDE.md: how it was made). One per stage shape (the canvas's data-*: the phone's page has only its own) —
  // from 2.4 the cockpit's, upright the phone's, else the desk's — decoded once, drawn cover-fit and centred, SKY_DIM
  // darker so the cards and the text over it stay readable; the drawn stars until it is decoded and if it does not load.
  const SKY_DIM = 0.3;
  const skyPick = (aspect, has) => [aspect > 2.4 ? "wide" : aspect < 1 ? "phone" : "desk", "phone"].find((n) => has[n]);
  const skies = {};
  function skyPhoto(W, H) {
    const has = $("oSky").dataset, url = has[skyPick(W / H, has)];
    if (!url) return null;
    if (!skies[url]) {
      const img = new Image(), sky = (skies[url] = { img, ready: false });
      img.src = url;
      img.decode().then(() => { sky.ready = true; paintSky(); }, () => {});
    }
    return skies[url].ready ? skies[url].img : null;
  }
  function paintSky() {
    const c = $("oSky"), W = stage.clientWidth, H = stage.clientHeight, dpr = Math.min(2, window.devicePixelRatio || 1);
    if (!W || !H || device) return; // the app has a plain background (touch.css): no photo to decode
    c.width = Math.round(W * dpr);
    c.height = Math.round(H * dpr);
    const g = c.getContext("2d"), r = rng(20261030), M = Math.min(W, H);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const photo = skyPhoto(W, H);
    if (photo) {
      const s = Math.max(W / photo.naturalWidth, H / photo.naturalHeight), w = photo.naturalWidth * s, h = photo.naturalHeight * s;
      g.imageSmoothingQuality = "high";
      g.drawImage(photo, (W - w) / 2, (H - h) / 2, w, h);
      g.fillStyle = `rgba(2,3,8,${SKY_DIM})`;
      g.fillRect(0, 0, W, H);
      return;
    }
    const deep = g.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, Math.hypot(W, H) / 2);
    deep.addColorStop(0, "#0a1020");
    deep.addColorStop(0.5, "#050813");
    deep.addColorStop(1, "#020308");
    g.fillStyle = deep;
    g.fillRect(0, 0, W, H);
    // The stars; the brightest with a halo and fine spikes.
    const n = Math.round((W * H) / 650);
    const tint = () => { let x = r(); for (const [c, w] of STAR) if ((x -= w) <= 0) return c; return STAR[1][0]; };
    for (let i = 0; i < n; i++) {
      const x = r() * W, y = r() * H, bright = r() < 0.012, col = tint();
      const rad = bright ? 0.9 + r() * 0.8 : 0.22 + r() ** 2 * 0.75, a = bright ? 0.95 : 0.22 + r() * 0.6;
      if (bright) {
        blob(g, x, y, rad * 7, `rgba(${col},.22)`, `rgba(${col},0)`);
        g.strokeStyle = `rgba(${col},.28)`;
        g.lineWidth = 0.5;
        g.beginPath();
        g.moveTo(x - rad * 7, y); g.lineTo(x + rad * 7, y);
        g.moveTo(x, y - rad * 7); g.lineTo(x, y + rad * 7);
        g.stroke();
      }
      g.fillStyle = `rgba(${col},${a})`;
      g.beginPath();
      g.arc(x, y, rad, 0, Math.PI * 2);
      g.fill();
    }
    const vignette = g.createRadialGradient(W / 2, H / 2, M * 0.35, W / 2, H / 2, Math.hypot(W, H) / 2);
    vignette.addColorStop(0, "rgba(0,0,0,0)");
    vignette.addColorStop(1, "rgba(0,0,0,.55)");
    g.fillStyle = vignette;
    g.fillRect(0, 0, W, H);
  }
  // ── the Earth at the centre (the live Meteosat 0° image for the sun — first the same day as a
  // horizon along the bottom, where the owner's large screens showed its pixels): the whole disk (orbit:earth, assistant/earth.js),
  // shown once decoded — until then the dark sphere under it (orbit.html .o-earth). Whose image it is and when it was
  // taken: its title ──
  // While Live Earth runs and no picture shows yet: the globe waits visibly (orbit.html .wait); after 3 min it says so
  // and stands still. Without Live Earth the dark sphere is all there is.
  const EARTH_WAIT_MS = 3 * 60_000, pageAt = Date.now();
  function drawEarthWait() {
    const el = $("oEarthWait"), shown = !$("oEarth").hidden || !$("oEarthMap").hidden;
    el.hidden = shown || !on("live-earth");
    const stuck = Date.now() - pageAt > EARTH_WAIT_MS;
    if (el.classList.contains("stuck") !== stuck) {
      el.classList.toggle("stuck", stuck);
      el.querySelector("span").textContent = stuck ? "No picture yet" : "Fetching the Earth…";
    }
  }
  setTimeout(drawEarthWait, EARTH_WAIT_MS + 1000);
  function takeEarth(d) {
    const img = $("oEarth"), day = new Date(d.at).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
    img.src = d.image;
    // Only the whole disk, a square: a Kepler not yet restarted still sends the horizon's wide strip, which drawn round
    // is squashed — the dark sphere stays until the disk comes. Under the turning globe it stays hidden.
    img.decode().then(() => { img.hidden = !!earthMap || img.naturalWidth !== img.naturalHeight; drawEarthWait(); });
    if (!earthMap) $("oGlobe").title = `Meteosat (EUMETSAT) · GeoColor via CIRA/RAMMB SLIDER · ${day}, ${hm(d.at)}\n${SKY_CREDIT}`;
  }
  const SKY_CREDIT = "Milky Way: NASA/Goddard SVS, Deep Star Maps 2020";
  // ── the Earth turning (Africa all day drove the owner mad — one turn a day): on the PC the globe is drawn
  // from the whole Earth's map (orbit:earthMap, assistant/earthMap.js: the five geostationary satellites' newest pictures
  // put together every 30 min), lit as the Sun stands now and seen from a satellite on a 12-hour orbit (the owner,
  //; media/globe.js): the day side, the night side with its city lights (orbit:nightMap), and the Sun where
  // the satellite sees it (#oSun, placed where draw says; under the globe when the Earth hides it). Drawn again every
  // 30 s (the satellite moves half a degree a minute): no animation, 25–40 ms a draw. The phone and the tablet never
  // ask for the map (the page's start): theirs stays the Meteosat disk. ──
  function takeEarthMap(d) {
    const img = new Image();
    img.onload = () => {
      earthMap = { ...window.KeplerGlobe.readMap(img), at: d.at, from: d.from };
      drawGlobe();
    };
    img.src = d.image;
  }
  function takeNightMap(d) {
    const img = new Image();
    img.onload = () => { nightMap = window.KeplerGlobe.readMap(img); if (earthMap) drawGlobe(); };
    img.src = d.image;
  }
  // The globe (media/globe.js) into its canvas at the box's device pixels, and the Sun where it stands beside it.
  function drawGlobe() {
    const c = $("oEarthMap"), box = $("oGlobe"), sun = $("oSun");
    if (!earthMap || !box.clientWidth || stage.dataset.theme) return;
    const at = window.KeplerGlobe.draw(c, earthMap, Math.round(box.clientWidth * Math.min(2, window.devicePixelRatio || 1)), Date.now(), nightMap);
    // The Sun where the satellite sees it, in the globe's radii (media/globe.js sunScreen): behind the satellite not
    // drawn; seen sideways, at 3.5 radii in its direction (past the core, on the stage); behind the Earth its disk is
    // under the globe, its glow at the limb.
    const R = box.clientWidth / 2;
    sun.hidden = at.state === "behind-you";
    if (!sun.hidden) {
      sun.style.setProperty("--ox", `${(at.x * R).toFixed(1)}px`);
      sun.style.setProperty("--oy", `${(at.y * R).toFixed(1)}px`);
      sun.classList.toggle("near", at.r < 1.4);
    }
    c.hidden = false;
    $("oEarth").hidden = true;
    drawEarthWait();
    const day = new Date(earthMap.at).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
    box.title = `GOES-East, GOES-West, Himawari-9, Meteosat 0° and IODC · GeoColor via CIRA/RAMMB SLIDER · ${day}, ${hm(earthMap.from)}–${hm(earthMap.at)}\nFrom a satellite on a 12-hour orbit (26,560 km, 30° inclined), lit as the Sun stands now · Night: NASA Earth Observatory, Black Marble 2016\n${SKY_CREDIT}`;
  }
  setInterval(() => { if (earthMap && visible && !document.hidden) drawGlobe(); }, 30_000);
  // Its box with the gauges around it (the Earth 76 % of it, ~200 px on a desktop stage — twice the sun it replaced, so
  // continents and clouds show): as large as the inner ring leaves room for, 160 to 395 px.
  const coreSize = ([[rx, ry]]) => Math.round(Math.max(160, Math.min(395, 2 * (Math.min(rx, ry) - 18))));
  // ── what runs out: a gauge around the Earth — today's background spend against the daily budget (config
  // budget.dailyUsd, assistant/claudeReserve.js budgetQuota) — a 300° arc with its gap under the Earth for "You", ice until
  // 80 % (amber) and 95 % (red); nearly spent, the Earth's air glows hot. The numbers in a line under "You", the reset
  // on hover. ──
  const GAUGES = [{ label: "Today", r: 88, color: "#7CC8FF", src: "claude", of: (q) => q, name: "Background spend today" }];
  const START = 120, SPAN = 300;
  const at = (deg, r) => [r * Math.cos((deg * Math.PI) / 180), r * Math.sin((deg * Math.PI) / 180)];
  const arc = (r, from, sweep) => {
    const [x0, y0] = at(from, r), [x1, y1] = at(from + sweep, r);
    return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r} ${r} 0 ${sweep > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
  };
  function resetIn(iso) {
    const t = Date.parse(iso);
    if (!t) return "";
    const ms = t - Date.now();
    if (ms <= 0) return "resets now";
    if (ms < 86_400_000) return `resets in ${ms >= 3_600_000 ? `${Math.floor(ms / 3_600_000)} h ` : ""}${Math.floor((ms % 3_600_000) / 60_000)} min`;
    return `resets ${new Date(t).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })}`;
  }
  function drawGauges(quotas) {
    const shown = GAUGES.map((g) => {
      const src = quotas[g.src];
      if (!src) return null;
      if (src.error) return { ...g, src, q: null };
      const q = g.of(src);
      return q && Number.isFinite(Number(q.percentUsed)) ? { ...g, src, q } : null;
    }).filter(Boolean);
    const tone = (p) => (p >= 95 ? "#FF6B6B" : p >= 80 ? "#FFB86B" : null);
    setHTML($("oGauges"), shown.map((g) => {
      if (!g.q) return `<path class="track unknown" d="${arc(g.r, START, SPAN)}"/>`;
      const p = Math.max(0, Math.min(100, Number(g.q.percentUsed))), col = tone(p) ?? g.color, sweep = (SPAN * p) / 100;
      return `<path class="track" d="${arc(g.r, START, SPAN)}"/>${p > 0.5 ? `<path class="glow" stroke="${col}" d="${arc(g.r, START, sweep)}"/><path class="fill" stroke="${col}" d="${arc(g.r, START, sweep)}"/>` : ""}`;
    }).join(""));
    setHTML($("oUse"), shown.map((g) => {
      if (!g.q) return `<span class="unknown"><i></i>${g.label} ?</span>`;
      const p = Number(g.q.percentUsed), cls = [p >= 95 ? "over" : p >= 80 ? "warn" : "", g.src.failed ? "stale" : ""].join(" ").trim();
      return `<span class="${cls}"><i style="background: ${tone(p) ?? g.color}"></i>${g.label} ${Math.round(p)}%</span>`;
    }).join(""));
    const lines = shown.map((g) => {
      if (!g.q) return `${g.name}: not read yet — ${g.src.error}`;
      const q = g.q, amount = q.unit === "usd" ? ` ($${Number(q.used).toFixed(2)} of $${Number(q.entitlement).toFixed(2)})` : "";
      const asOf = g.src.failed && g.src.readAt ? `, as of ${hm(g.src.readAt)} — the last read failed: ${g.src.failed}` : "";
      return `${g.name}: ${Math.round(Number(q.percentUsed))} % used${amount}, ${resetIn(q.reset)}${asOf}`;
    });
    $("oCore").title = lines.join("\n");
    $("oCore").classList.toggle("hot", Number(quotas.claude?.percentUsed) >= 85);
  }
  // ── the day: the horizon of a planet below — its rim the hours, 07:00 to 20:00 or wider for an
  // earlier or later meeting; today's meetings on it, "now" a light on it — and the next meeting in the bar with its
  // countdown, amber within 15 minutes ──
  const hm = (t) => new Date(t).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  const inMin = (ms) => { const m = Math.max(0, Math.round(ms / 60000)); return m < 60 ? `in ${m} min` : `in ${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`; };
  const cut = (t, n) => (String(t ?? "").length > n ? `${String(t).slice(0, n - 1)}…` : String(t ?? ""));
  function drawDay() {
    const now = Date.now(), day0 = new Date();
    day0.setHours(0, 0, 0, 0);
    const d0 = day0.getTime(), d1 = d0 + 86_400_000;
    // The whole of today (the cockpit's `today`, its past meetings too) and what comes after it (`meetings`, from now).
    const seen = new Set();
    const meetings = [...(cockpit?.today ?? []), ...(cockpit?.meetings ?? [])]
      .filter((m) => { const k = `${m.startAt}|${m.subject}`; if (seen.has(k)) return false; seen.add(k); return true; })
      .map((m) => ({ ...m, s: Date.parse(m.startAt), e: Date.parse(m.endAt) }))
      .sort((a, b) => a.s - b.s);
    const today = meetings.filter((m) => !m.isAllDay && m.s < d1 && m.e > d0);
    const allDay = meetings.filter((m) => m.isAllDay && m.s < d1 && m.e > d0);
    const tomorrow = meetings.find((m) => !m.isAllDay && m.s >= d1);
    const current = today.find((m) => m.s <= now && now < m.e), next = today.find((m) => m.s > now);
    // The bar: the meeting on now, else the next today, else tomorrow's first.
    const chip = $("oMeet");
    chip.className = "o-meet";
    if (current) { chip.textContent = `Now · ${current.subject} · until ${hm(current.e)}`; chip.classList.add("now"); }
    else if (next) { chip.textContent = `${hm(next.s)} · ${next.subject} · ${inMin(next.s - now)}`; if (next.s - now <= 15 * 60000) chip.classList.add("soon"); }
    else if (tomorrow) chip.textContent = `Tomorrow ${hm(tomorrow.s)} · ${tomorrow.subject}`;
    chip.hidden = !(current || next || tomorrow);
    chip.title = (current ?? next ?? tomorrow)?.location ?? "";

    // The horizon: a circle's top through the apex (W/2, top) and the two edges just off the bottom corners.
    const svg = $("oHorizon"), W = stage.clientWidth, Hs = 150;
    if (!W) return;
    // The rim stays above the bottom edge all along (lower, the hours at its ends fell off the view).
    const top = Hs - 78, edge = Hs - 24, half = W / 2 + 24, sag = edge - top, R = (half * half + sag * sag) / (2 * sag), cyc = top + R;
    const rimY = (x) => cyc - Math.sqrt(Math.max(0, R * R - (x - W / 2) ** 2));
    const hours = (t) => (t - d0) / 3_600_000;
    // 07:00 to 20:00, wider for an earlier or later meeting, and for now (in the evening "now" had no place on it).
    const from = Math.max(0, Math.min(7, Math.floor(hours(now)), ...today.map((m) => Math.floor(hours(m.s)))));
    const to = Math.min(24, Math.max(20, Math.ceil(hours(now)), ...today.map((m) => Math.ceil(hours(m.e)))));
    // The day ends before Kepler at the bottom right (the mascot stands on the rim there).
    const x0 = W * 0.05, x1 = Math.min(W * 0.95, W - (jcan.offsetWidth ? jcan.offsetWidth + 20 : 0));
    const xOf = (t) => x0 + ((x1 - x0) * (Math.min(to, Math.max(from, hours(t))) - from)) / (to - from);
    const along = (xa, xb) => { let p = ""; for (let x = xa; x < xb; x += 3) p += `${p ? "L" : "M"}${x.toFixed(1)} ${rimY(x).toFixed(1)}`; return `${p}L${xb.toFixed(1)} ${rimY(xb).toFixed(1)}`; };
    const arcPath = `M -24 ${edge} A ${R.toFixed(1)} ${R.toFixed(1)} 0 0 1 ${W + 24} ${edge}`;
    let out = `<defs><linearGradient id="oPlanet" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0e1a33"/><stop offset=".5" stop-color="#060b18"/><stop offset="1" stop-color="#020309"/></linearGradient></defs>
      <path d="${arcPath} L ${W + 24} ${Hs + 40} L -24 ${Hs + 40} Z" fill="url(#oPlanet)"/><path class="haze" d="${arcPath}"/><path class="rim" d="${arcPath}"/>`;
    const step = to - from > 16 ? 3 : 2;
    for (let hr = Math.ceil(from); hr <= Math.floor(to); hr++) {
      const x = xOf(d0 + hr * 3_600_000), y = rimY(x);
      out += `<line class="tick" x1="${x}" y1="${y}" x2="${x}" y2="${y + (hr % step ? 3 : 6)}"/>`;
      if (hr % step === 0) out += `<text class="hour" x="${x}" y="${y + 15}" text-anchor="middle">${String(hr).padStart(2, "0")}</text>`;
    }
    // The meetings: arcs along the rim; their labels above, in two rows so they do not run into each other.
    const rows = [-Infinity, -Infinity];
    for (const m of today) {
      const xa = xOf(m.s), xb = Math.max(xa + 4, xOf(m.e));
      const state = m.e <= now ? "past" : m.s <= now ? "now" : m.s - now <= 15 * 60000 ? "soon" : "later";
      out += `<path class="meet ${state}" d="${along(xa, xb)}"><title>${esc(`${hm(m.s)}–${hm(m.e)} ${m.subject}${m.location ? ` · ${m.location}` : ""}`)}</title></path>`;
      // A label ends where the day ends: a late meeting's ran into the mascot.
      const text = `${hm(m.s)} ${cut(m.subject, 28)}`, w = text.length * 6.2, lx = Math.max(x0, Math.min(xa, x1 - w));
      const row = rows.findIndex((end) => end < lx - 8);
      if (row < 0) continue;
      rows[row] = lx + w;
      // Above the rim's highest point under the label: on a curve its left end alone let the rows touch.
      const base = Math.min(rimY(lx), rimY(Math.min(lx + w, x1)), rimY(Math.max(lx, Math.min(W / 2, lx + w))));
      out += `<text class="label ${state}" x="${lx}" y="${base - 10 - row * 16}">${esc(text)}</text>`;
    }
    if (allDay.length) out += `<text class="note" x="${x0}" y="${rimY(x0) - 44}">${esc(`All day · ${cut(allDay[0].subject, 40)}${allDay.length > 1 ? ` (+${allDay.length - 1})` : ""}`)}</text>`;
    if (!current && !next && tomorrow) out += `<text class="note" x="${x1}" y="${rimY(x1) - 44}" text-anchor="end">${esc(`Tomorrow ${hm(tomorrow.s)} · ${cut(tomorrow.subject, 34)}`)}</text>`;
    // Now: a light on the rim, while the day's span holds it.
    if (hours(now) >= from && hours(now) <= to) {
      const x = xOf(now), y = rimY(x);
      out += `<line class="nowline" x1="${x}" y1="${y - 30}" x2="${x}" y2="${y}"/><circle class="nowglow" cx="${x}" cy="${y}" r="9"/><circle class="nowdot" cx="${x}" cy="${y}" r="3.2"><title>Now, ${hm(now)}</title></circle>`;
    }
    svg.setAttribute("viewBox", `0 0 ${W} ${Hs}`);
    svg.innerHTML = out;
  }

  // ── the mails waiting for the owner: a chip in the bar ("2 mails for you"; amber with a deadline, one handed over or an
  // important one); a click opens the Mail station (the mail-calendar plugin's) ──
  const MAIL_STATION = "plugin:mail-calendar:mail";
  function drawMailChip() {
    const list = cockpit?.mail ?? [], chip = $("oMail");
    chip.hidden = !list.length;
    chip.classList.toggle("urgent", list.some((m) => m.importance === "high" || m.pinned || m.due));
    chip.textContent = `${list.length} ${list.length === 1 ? "mail" : "mails"} for you`;
  }
  $("oMail").addEventListener("click", () => { if (pluginStations.has(MAIL_STATION)) zoomPluginStation(MAIL_STATION); });

  // ── His VPN (; assistant/vpn.js): a chip in the bar — until when the VPN gateway lets the session run,
  // the login under way, or off: a click logs in (FortiClient's SAML Login; Duo's push on the owner's phone). The phone and the
  // tablet show it among their chips while it is not up — a login from the road. ──
  const VPN_STEPS = { starting: "starting", gui: "starting FortiClient", clicked: "logging in", password: "confirm Duo on your phone", page: "logging in" };
  const hhmm = (ms) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  function vpnView(v) {
    if (!v?.available) return null;
    if (v.busy) {
      const n = v.busy.tries > 1 ? ` (${v.busy.attempt}/${v.busy.tries})` : "";
      return { cls: "busy", text: `VPN · ${VPN_STEPS[v.busy.step] ?? "logging in"}${n}…`, title: v.busy.auto ? `The session ended: ${Who()} logs in again` : `${Who()} logs in through FortiClient` };
    }
    if (v.connected) return { cls: "up", text: v.endsAt ? `VPN · until ${hhmm(v.endsAt)}` : "VPN · on", title: `Connected since ${hhmm(v.since)}${v.endsAt ? `; the VPN gateway ends the session at ${hhmm(v.endsAt)}` : ""}` };
    return { cls: "off", text: "VPN off · connect", title: v.lastError ? `The last login did not connect: ${v.lastError.detail}` : "Log in through FortiClient; confirm Duo on your phone" };
  }
  function drawVpn() {
    const el = $("oVpn"), v = vpnView(vpnState);
    el.hidden = !!device || !v;
    if (!v) return;
    el.className = `o-chip vpn ${v.cls}`;
    el.title = v.title;
    setHTML(el, `<i></i>${esc(v.text)}`);
  }
  const vpnLogin = () => { if (vpnState?.available && !vpnState.connected && !vpnState.busy) vscode.postMessage({ type: "orbit:vpnLogin" }); };
  $("oVpn").addEventListener("click", vpnLogin);

  // ── The Teams sign-in (; core/auth.js): Microsoft ended Kepler's Teams session, and the code it waits
  // for stood only in the log. At the stage's top until he signed in — the button copies the code and opens Microsoft's
  // page; the phone and the tablet show it among their chips (the code works in any browser). ──
  function drawSignIn() {
    const el = $("oSignIn");
    el.hidden = !!device || !signIn;
    if (!signIn) return;
    setHTML(el, `<div class="k">Teams · sign in again</div>
      <div class="t">Microsoft ended the Teams session. Enter this code at ${esc(signIn.url.replace(/^https:\/\//, ""))}:</div>
      <span class="code">${esc(signIn.code)}</span><button type="button" data-signin>Copy code &amp; open</button>
      <div class="until">valid until ${hhmm(signIn.expiresAt)}</div>`);
  }
  const teamsSignIn = () => { if (signIn) vscode.postMessage({ type: "orbit:teamsSignIn", code: signIn.code, url: signIn.url }); };
  $("oSignIn").addEventListener("click", (e) => { if (e.target.closest("[data-signin]")) teamsSignIn(); });

  // ── Kepler's side column (the chat needs only its reading width): beside a session's chat what is no
  // session — on-call (brain/modules/onCall: its overview, orbit:oncall), what Kepler asks himself (a fact check, a
  // report's handover: the stream's `asks`; the owner's offer: the cockpit's), the other sessions waiting for the owner (the day's
  // meetings stay in sight on the horizon below). Over the orbit, on-call is a satellite and a question of Kepler's a moon by the sun; either opens the same
  // as a sheet. An on-call alert and a report count as needing the owner; a fact check does not (it blocks no work). ──
  const RCLS = { running: "run", quiet: "ok", held: "alert", kept: "alert", alerted: "alert", failed: "fail", unreached: "dim" };
  const ADVICE = { true: "True", false: "False", backlog: "Backlog", text: "In other words", unknown: "Don't know" };
  const drafts = {}; // ask id → what he typed, over the redraws
  const keplerNeeds = () => asks.filter((a) => a.kind === "oncall" || a.kind === "report").length + (cockpit?.github?.length ?? 0);
  // What Kepler asks himself, as cards in the orbit too (in the column alone he never saw them over
  // the orbit): an alert or a report waits for the owner (amber, counted once in keplerNeeds); a fact check and the owner's offer ask
  // (ice, counted nowhere). A click opens them in the Kepler sheet; their options answer on the card.
  const ASK_TITLE = { fact: "Fact check", oncall: "On-call alert", report: "Report" };
  const askCards = () => [
    ...(cockpit?.offer ? [{
      key: `ask:offer:${cockpit.offer.id}`, kind: "ask", askKind: "offer", offer: true, repo: Who(), title: "Offer", status: "asks",
      since: cockpit.offer.expiresAt, lastAt: cockpit.offer.expiresAt, card: { id: `offer-${cockpit.offer.id}`, question: cockpit.offer.message, options: ["Yes", "No"] },
    }] : []),
    // A question Kepler hands on from a session he drives (operator): that session's own card carries it in the orbit.
    ...asks.filter((a) => a.kind !== "operator").map((a) => ({
      key: `ask:${a.id}`, kind: "ask", askKind: a.kind, repo: a.kind === "oncall" ? "Watchdog" : Who(), title: a.title ?? ASK_TITLE[a.kind] ?? a.label ?? `${Who()} asks`,
      status: a.kind === "fact" ? "asks" : "waiting", since: a.createdAt, lastAt: a.createdAt, help: a.help,
      card: { id: a.id, question: a.question, options: a.options },
    })),
  ];
  const whenText = (iso) => {
    const t = Date.parse(iso), d = new Date(t);
    return d.toDateString() === new Date().toDateString() ? hm(t) : `${d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })} ${hm(t)}`;
  };
  // What on-call is at (as the deck's On-call tab says it, media/oncall.js J.oncallStatus).
  function ocState(o) {
    const s = o.status;
    if (s.alert) return { cls: "alert", short: s.alert.notice ? "notice" : "alert", head: s.alert.notice ? "Notice" : "Alert", sub: `${s.alert.scope ? `${s.alert.scope}: ` : ""}${s.alert.title}` };
    if (s.round) return { cls: "run", short: "round", head: "Round running", sub: `A ${s.round.kind} round looks into the environment, since ${hm(Date.parse(s.round.createdAt))}.` };
    if (s.signals === 0) return { cls: "blind", short: "nothing to watch", head: "Nothing to watch", sub: `No signal is set up yet: the last survey says what it lacked.${s.planFull ? ` The next waits: background budget (${s.planFull.window}) at ${Math.round(s.planFull.percentUsed)} %.` : ""}` };
    if (!s.reachable) {
      const since = s.reachedAt ? whenText(s.reachedAt) : null;
      return { cls: "blind", short: since ? `blind since ${since}` : "blind", head: since ? `Blind since ${since}` : "Blind", sub: "Its sources do not answer (the network or this PC was offline): no round starts until a pass reaches them." };
    }
    const missed = Object.keys(s.lastPass?.missedBy ?? {}), f = s.planFull;
    return { cls: "ok", short: "watching", head: "Watching", sub: [s.watchAt ? `last pass ${hm(Date.parse(s.watchAt))}` : "no pass yet", `rounds today ${s.roundsToday}${f ? `, waiting: Claude ${f.window} at ${Math.round(f.percentUsed)} %` : ""}`, missed.length ? `not reached: ${missed.join(", ")}` : ""].filter(Boolean).join(" · ") };
  }
  // The last day on one line: the time it was blind, its rounds, the changes it found.
  function ocLine(o) {
    const now = Date.parse(o.now), from = now - 86_400_000, x = (ms) => `${Math.max(0, Math.min(100, ((ms - from) / 86_400_000) * 100)).toFixed(1)}%`;
    let h = "";
    if (!o.status.reachable) h += `<i class="band" style="left:${x(Math.max(from, Date.parse(o.status.reachedAt) || from))};right:0"></i>`;
    for (const e of o.events ?? []) { const at = Date.parse(e.at); if (at >= from) h += `<i class="ev" style="left:${x(at)}" title="${esc(`${hm(at)} ${e.name}: ${e.title ?? ""}`)}"></i>`; }
    for (const r of o.rounds ?? []) {
      const at = Date.parse(r.createdAt);
      if (at >= from) h += `<i class="dot ${RCLS[r.state] ?? "dim"}" style="left:${x(at)}" title="${esc(`${hm(at)} ${r.kind} round · ${r.state}${r.verdict?.title ? ` — ${r.verdict.title}` : ""}`)}"></i>`;
    }
    return `<div class="o-tl" aria-label="On-call, the last 24 hours">${h}</div>`;
  }
  const free = (pre, a, hint) => `<input class="j-free" id="${pre}${esc(a.id)}" data-draft="${esc(a.id)}" placeholder="${hint} — Enter sends" value="${esc(drafts[a.id] ?? "")}" autocomplete="off">`;
  function askCard(a, pre) {
    return `<div class="j-card amber" data-ask="${esc(a.id)}"${a.kind === "oncall" ? " data-oncall" : ""}>
      ${a.kind !== "oncall" && a.label ? `<div class="lb">${esc(a.label)}</div>` : ""}${a.result ? `<div class="ctx">${esc(a.result)}</div>` : ""}
      <div class="q">${esc(a.question)}</div>
      ${a.options.length ? `<div class="j-opts">${a.options.map((o) => `<button type="button" data-ans="${esc(o)}">${esc(o)}</button>`).join("")}</div>` : ""}
      ${free(pre, a, "or in your words")}</div>`;
  }
  function factCard(a, pre) {
    const h = a.help, rec = h?.state === "done" && h.verified ? h.recommend : null;
    let adv = "";
    if (h?.state === "running") adv = '<div class="j-adv run">Help me reads the sources…</div>';
    else if (h?.state === "failed") adv = `<div class="j-adv fail">${esc(h.error ?? "Help me failed")}</div>`;
    else if (h?.state === "done") {
      adv = `<div class="j-adv${h.verified ? "" : " lean"}"><span><b>${h.verified ? "Recommends" : "Leans"} ${esc(ADVICE[h.recommend] ?? h.recommend)}</b> · ${h.verified ? "verified" : "not verified"}</span>`
        + `${h.reason ? `<span>${esc(h.reason)}</span>` : ""}${h.source ? `<span class="src">${esc(h.source)}</span>` : ""}`
        + `${h.recommend === "text" && h.text ? `<span class="words">${esc(h.text)}</span><span class="j-acts"><button type="button" data-use>Use these words</button></span>` : ""}</div>`;
    }
    return `<div class="j-card ice" data-ask="${esc(a.id)}">
      <div class="lb">Fact check</div><div class="q">${esc(a.question)}</div>${a.result ? `<div class="ctx">${esc(a.result)}</div>` : ""}${adv}
      <div class="j-opts">${a.options.map((o) => `<button type="button" data-ans="${esc(o)}"${rec === o.toLowerCase() ? ' class="rec"' : ""}>${esc(o)}</button>`).join("")}</div>
      ${free(pre, a, "or what is right")}
      <div class="j-acts">${h?.state === "idle" || h?.state === "failed" ? '<button type="button" data-help>Help me</button>' : ""}<button type="button" class="quiet" data-later title="Lay it aside until tomorrow">Later</button></div></div>`;
  }
  const offerCard = (o) => `<div class="j-card ice"><div class="lb">Offer · expires ${esc(inMin(Date.parse(o.expiresAt) - Date.now()))}</div><div class="q">${esc(o.message)}</div>
      <div class="j-opts"><button type="button" data-offer="yes">Yes</button><button type="button" data-offer="no">No</button></div></div>`;
  function waitCard(s) {
    const opts = s.ask?.options ? s.ask.options.map((o) => `<button type="button" data-sans="${o === "Allow" ? "allow" : "deny"}">${esc(o)}</button>`).join("")
      : s.card ? (s.card.options ?? []).slice(0, 4).map((o) => `<button type="button" data-cans="${esc(o)}">${esc(o)}</button>`).join("") : "";
    return `<div class="j-card amber" data-skey="${esc(s.key)}"><div class="lb"><i style="background: ${colorOf(s.repo)}"></i>${esc(`${s.repo ?? ""} · ${titleOf(s)}`)}</div>
      <div class="q">${esc(s.ask?.question ?? s.card?.question ?? s.tail ?? "")}</div><div class="j-opts">${opts}<button type="button" class="quiet" data-go>Open</button></div></div>`;
  }
  // The column's sections, [widget, html]: a widget each on the desk. Over the orbit (the sheet) only on-call and what
  // Kepler asks — the rest is the orbit itself.
  function asideParts(pre, overOrbit = false) {
    const parts = [];
    // Research: a term or a question, Enter looks it up (the station opens); the last three again.
    if (!overOrbit) parts.push(["research", `<div class="k">Research<button type="button" class="go" data-research-open>open</button></div>
      <input class="j-free" id="${pre}research" data-draft="research" placeholder="A term or a question — Enter looks it up" value="${esc(drafts.research ?? "")}" autocomplete="off">
      ${researchItems.slice(0, 3).map((i) => `<button type="button" class="j-recent" data-research-id="${esc(i.id)}" title="${esc(i.q)}">${esc(i.q)}</button>`).join("")}`]);
    // Holodeck: a system or a thing, Enter builds it (the station opens); the last three again. Not on touch yet.
    if (!overOrbit && !device && on("holodeck")) parts.push(["holodeck", `<div class="k">Holodeck<button type="button" class="go" data-holo-open>open</button></div>
      <input class="j-free" id="${pre}holodeck" data-draft="holodeck" placeholder="A system or a thing — Enter builds it" value="${esc(drafts.holodeck ?? "")}" autocomplete="off">
      ${holoItems.slice(0, 3).map((i) => `<button type="button" class="j-recent" data-holo-id="${esc(i.id)}" title="${esc(i.subject)}">${esc(i.title || i.subject)}</button>`).join("")}`]);
    // Music: what Spotify plays — its controls, the volume, the device, a like, Kepler Radio with its genres and a
    // rating, a free text played.
    if (!overOrbit && music) parts.push(["music", musicWidget(pre)]);
    // System: the PC's load and Kepler's part of it (the PC only: orbit:system comes to the page that asked).
    if (!overOrbit && sysView) parts.push(["system", systemWidget()]);
    // News: the newest edition's front page and desks, a headline each, in the language the station shows (the station
    // opens on the page clicked); today's not out yet though due: a line saying so over the last one's.
    if (!overOrbit && newsOn() && newsSum) {
      const e = newsSum.edition, de = newsStation.lang() === "de", side = e ? e[newsStation.lang()] ?? e.de : { pages: [] };
      const pending = newsSum.pending && (newsSum.pending === "network"
        ? (de ? "Heutige Ausgabe wartet auf journalistischen Input" : "Today's edition awaits journalistic input")
        : (de ? "Heutige Ausgabe im Druck" : "Today's edition is at the press"));
      parts.push(["news", `<div class="k">News<button type="button" class="go" data-news-open>open</button></div>
        ${pending ? `<div class="j-npend">${esc(pending)}</div>` : ""}
        ${e ? `<div class="j-ndate">${esc(new Date(`${e.date}T12:00:00`).toLocaleDateString([], { weekday: "long", day: "numeric", month: "short" }))} · ${side.pages.length} page${side.pages.length === 1 ? "" : "s"}</div>` : newsSum.next && !pending ? `<div class="j-ndate">${esc(de ? "Noch keine Ausgabe — die erste erscheint" : "No edition yet — the first comes out")} ${esc(new Date(newsSum.next).toLocaleString([], { weekday: "long", hour: "2-digit", minute: "2-digit" }))}</div>` : ""}
        ${side.pages.map((p) => `<button type="button" class="j-nrow${p.key === "front" ? " lead" : ""}" data-news-page="${esc(p.key)}" title="${esc(`${p.title}: ${p.headline}`)}"><span class="k2">${esc(p.title)}</span><span class="h">${esc(p.headline)}</span></button>`).join("")}`]);
    }
    // On touch on-call has no place of its own: the alerts to answer are all of it there, each of them, and with or without
    // its overview (not read yet, or on-call has stopped since).
    const alerts = asks.filter((a) => a.kind === "oncall"), oc = oncallO?.status ? ocState(oncallO) : null;
    if (device ? alerts.length : oc) {
      parts.push(["oncall", `<div class="k">On-call${device ? "" : '<button type="button" class="go" data-oncall-open>open</button>'}</div>
        ${oc ? `<div class="o-oc ${oc.cls}"><div class="st"><i></i>${esc(oc.head)}</div><div class="sub">${esc(oc.sub)}</div>${ocLine(oncallO)}</div>` : ""}${(device ? alerts : alerts.slice(0, 1)).map((a) => askCard(a, pre)).join("")}`]);
    }
    // Red pipelines: in the sheet only — on the orbit they pop up over the Earth (pipelinesHTML, #oAlarm), where a
    // widget slot behind the others would hide them.
    const red = pipelinesHTML();
    if (overOrbit && red) parts.push(["pipelines", red]);
    const know = knowledgeCard();
    if (know) parts.push(["knowledge", `<div class="k">Knowledge<button type="button" class="go" data-knowledge-open>open</button></div>${know}`]);
    const mine = asks.filter((a) => a.kind !== "oncall"), offer = cockpit?.offer;
    if (mine.length || offer) parts.push(["asks", `<div class="k">${esc(Who())} asks</div>${offer ? offerCard(offer) : ""}${mine.map((a) => (a.kind === "fact" ? factCard(a, pre) : askCard(a, pre))).join("")}`]);
    if (!overOrbit) {
      // Once each (one question three times): what Kepler asks has its own section above, the owner's card
      // stands for the question of a session he drives.
      const shown = (k) => (docked() ? deskChats.includes(k) : k === focused);
      const waiting = sessions.filter((s) => !shown(s.key) && s.kind !== "ask" && !(s.operator && s.ask)
        && (s.ask || s.card));
      if (waiting.length) parts.push(["waiting", `<div class="k">Waiting for you<span class="n">${waiting.length}</span></div>${waiting.map(waitCard).join("")}`]);
    }
    // The plugins' widgets (KeplerOrbit.registerWidget): each its own HTML, shown while it has some; a plugin with a
    // station has its "open" in the head, as the built-in widgets do.
    if (!overOrbit) for (const [k, w] of pluginWidgets) {
      let html = "";
      try { html = String(w.render(w.state) ?? ""); } catch (e) { console.error(`[plugin:${w.plugin}] widget ${w.id}: ${e.message}`); html = `<div class="j-hint">This widget failed: ${esc(e.message)}</div>`; }
      const st = [...pluginStations].find(([, s]) => s.plugin === w.plugin)?.[0];
      const open = st ? `<button type="button" class="go" data-pstation-open="${esc(st)}">open</button>` : "";
      if (html) parts.push([k, `<div class="k">${esc(w.title)}${open}</div><div class="o-pw" data-pw="${esc(k)}">${html}</div>`]);
    }
    return parts;
  }
  // Red pipelines (the cockpit's GitHub runs): open the run, or seen — off the list until the next red one.
  function pipelinesHTML() {
    const red = cockpit?.github ?? [];
    return red.length ? `<div class="k">Pipelines<span class="n">${red.length} red</span></div>${red.map((g) => `<div class="j-card red">
        <div class="lb">CI · ${esc(g.repo)}</div><div class="q">${esc(g.name || "workflow")} is red</div><div class="ctx">${esc([g.branch, g.cause || "cause not parsed yet"].filter(Boolean).join(" · "))}</div>
        <div class="j-acts">${g.url ? `<button type="button" data-ci-open="${esc(g.url)}">Open</button>` : ""}<button type="button" class="quiet" data-ack="${esc(g.repo)}" data-run="${esc(g.runId)}" title="Seen — off the list">Seen</button>${g.name ? `<button type="button" class="quiet" data-mute-repo="${esc(g.repo)}" data-mute-wf="${esc(g.name)}" title="Mute this pipeline — it never pops up again (Settings › GitHub hears it again)">Mute</button>` : ""}</div></div>`).join("")}` : "";
  }
  const asideHTML = (pre, overOrbit = false) => asideParts(pre, overOrbit).map(([, h]) => `<section class="o-as">${h}</section>`).join("");
  // The knowledge questions (assistant/factChecks.js): Kepler researches each itself and settles it; only an important one
  // no source decides waits for the owner (on the deck, one at a time). The card opens the Knowledge station.
  function knowledgeCard() {
    const q = questions;
    if (!q) return "";
    const line = [q.forOwner && `${q.forOwner} for you`, q.checking && `${q.checking} being researched`, q.queued && `${q.queued} queued${q.waitsFor ? ` (waits for ${q.waitsFor})` : ""}`, q.settledToday && `${q.settledToday} settled today`].filter(Boolean).join(" · ");
    return `<button type="button" class="j-card ice" data-knowledge-open title="The knowledge net, the fact checks, the atlas"><div class="q">${esc(line || "Nothing open")}</div></button>`;
  }
  const keplerSheetHTML = () => `<h2>${esc(Who())}</h2><div class="o-aside">${asideHTML("js-", true) || `<p>Nothing from the watchdog or ${esc(assistant)} right now.</p>`}</div>${device ? stationLines().map((l) => `<div class="t-kl"><div>${esc(l.title)}${l.note ? `<small>${esc(l.note)}</small>` : ""}</div><button type="button" data-pstation-open="${esc(l.id)}">${esc(l.button)}</button></div>`).join("") : ""}<div class="o-acts"><button type="button" data-sheet="close">Close</button></div>`;
  function openKeplerSheet() {
    sheetKey = null;
    sheetKind = "kepler";
    sheet.setAttribute("aria-label", Who());
    sheet.innerHTML = keplerSheetHTML();
    sheet.hidden = false;
  }
  // Drawn again when what it shows changed (the satellite and the moon draw from the same); what he types and where the owner's
  // cursor is stay. A click in it may change it in place (a button disabled): drawn afresh the next time then.
  let asideWas = null;
  function drawAside() {
    if (railShown()) drawRail();
    const parts = asideParts("ja-"), html = parts.map(([, h]) => `<section class="o-as">${h}</section>`).join("");
    const jsheet = !sheet.hidden && sheetKind === "kepler" ? keplerSheetHTML() : "";
    const alarm = device ? "" : pipelinesHTML();
    const was = `${deskMode()}|${[...popped].join(",")}|${html}${jsheet}${alarm}`;
    if (was === asideWas) return;
    asideWas = was;
    const act = document.activeElement, keep = act?.dataset?.draft ? { id: act.id, at: act.selectionStart } : null;
    const bare = focusEl.classList.contains("bare");
    if (cockpitOn()) drawWidgets(parts);
    else if (desktopOn()) drawColumn(parts);
    else { $("oFloat").replaceChildren(); $("oAside").innerHTML = html; }
    // On a desktop screen the column takes no room while it has nothing (or everything is out on the orbit): the middle
    // grows, and a maximized window with it.
    focusEl.classList.toggle("bare", desktopOn() ? !parts.some(([id]) => !popped.has(id)) : !html);
    if (bare !== focusEl.classList.contains("bare")) requestAnimationFrame(() => { relayout(); desk.fit(); });
    if (jsheet) sheet.innerHTML = jsheet;
    const alarmEl = $("oAlarm");
    alarmEl.hidden = !alarm;
    alarmEl.innerHTML = alarm;
    if (keep) { const i = document.getElementById(keep.id); if (i) { i.focus(); i.setSelectionRange(keep.at, keep.at); } }
    // Over the orbit: the satellite.
    const sat = $("oSat");
    sat.hidden = !oncallO?.status;
    if (!sat.hidden) {
      const st = ocState(oncallO);
      sat.className = `o-sat ${st.cls}`;
      sat.querySelector(".t").textContent = `On-call · ${st.short}`;
      sat.title = `On-call: ${st.head} — ${st.sub}`;
    }
    if (device) drawTouch();
  }
  function answerAsk(card, text) {
    const t = String(text ?? "").trim();
    if (!t) return;
    card.querySelectorAll("button, input").forEach((x) => { x.disabled = true; });
    asideWas = null;
    delete drafts[card.dataset.ask];
    vscode.postMessage({ type: "orbit:card", id: card.dataset.ask, text: t, oncall: card.hasAttribute("data-oncall") });
  }
  // A click in the column or the sheet; true when it was the column's.
  function asideClick(e) {
    const b = e.target.closest("button");
    if (!b || b.disabled) return false;
    asideWas = null;
    if (b.dataset.pop) { popWidget(b.dataset.pop); return true; }
    const card = b.closest("[data-ask]"), sk = b.closest("[data-skey]");
    const off = () => b.closest(".j-card")?.querySelectorAll("button, input").forEach((x) => { x.disabled = true; });
    if (b.hasAttribute("data-oncall-open")) { closeSheet(); zoomOncall(); return true; }
    if (b.hasAttribute("data-knowledge-open")) { closeSheet(); zoomKnowledge(); return true; }
    if (b.dataset.pstationOpen) { closeSheet(); zoomPluginStation(b.dataset.pstationOpen, b); return true; }
    if (b.hasAttribute("data-research-open")) { zoomResearch(); return true; }
    if (b.dataset.researchId) { zoomResearch(); vscode.postMessage({ type: "orbit:researchOpen", id: b.dataset.researchId }); return true; }
    if (b.hasAttribute("data-holo-open")) { zoomHolodeck(); return true; }
    if (b.dataset.holoId) { zoomHolodeck(); holoStation.open(b.dataset.holoId); return true; }
    if (b.dataset.mu) { musicButton(b.dataset.mu); return true; }
    if (b.dataset.muRate) { musicRate(Number(b.dataset.muRate)); return true; }
    if (b.hasAttribute("data-mu-find")) { musicFind = !musicFind; drawAside(); if (musicFind) document.querySelector("[data-draft=music]")?.focus(); return true; }
    if (b.hasAttribute("data-media-open")) { zoomMedia(); return true; }
    if (b.hasAttribute("data-mu-connect")) { vscode.postMessage({ type: "orbit:mediaConnect" }); return true; }
    if (b.hasAttribute("data-mu-setup")) { zoomMarket(); marketStation.show("spotify"); return true; }
    if (b.hasAttribute("data-media-pods")) { zoomMedia(); mediaStation.open("pnew"); return true; }
    if (b.dataset.muSeek) { vscode.postMessage({ type: "orbit:spotifyCtl", action: "seek", deltaMs: Number(b.dataset.muSeek) }); return true; }
    if (b.hasAttribute("data-news-open")) { zoomNews(); return true; }
    if (b.dataset.newsPage) { zoomNews(); newsStation.open(b.dataset.newsPage); return true; }
    if (b.dataset.ciOpen) { vscode.postMessage({ type: "orbit:openLink", url: b.dataset.ciOpen }); return true; }
    if (b.dataset.ack) { off(); vscode.postMessage({ type: "orbit:ack", repo: b.dataset.ack, runId: Number(b.dataset.run) }); return true; } // the run id a number, as the cockpit has it
    if (b.dataset.muteRepo) { off(); vscode.postMessage({ type: "orbit:pipelineMute", repo: b.dataset.muteRepo, workflow: b.dataset.muteWf, muted: true }); return true; }
    if (b.dataset.ans !== undefined && card) { answerAsk(card, b.dataset.ans); return true; }
    if (b.hasAttribute("data-help") && card) { b.disabled = true; vscode.postMessage({ type: "orbit:help", id: card.dataset.ask }); return true; }
    if (b.hasAttribute("data-later")) { off(); vscode.postMessage({ type: "orbit:later" }); return true; }
    if (b.hasAttribute("data-use") && card) {
      const words = asks.find((a) => a.id === card.dataset.ask)?.help?.text, input = card.querySelector(".j-free");
      if (words && input) { input.value = words; drafts[card.dataset.ask] = words; input.focus(); }
      return true;
    }
    if (b.dataset.offer) { off(); vscode.postMessage({ type: "orbit:offer", accept: b.dataset.offer === "yes" }); return true; }
    if (sk) {
      const s = byKey(sk.dataset.skey);
      if (!s) return true;
      if (b.dataset.sans && s.ask) { off(); vscode.postMessage({ type: "orbit:answer", key: s.key, id: s.ask.id, body: { allow: b.dataset.sans === "allow" } }); }
      else if (b.dataset.cans !== undefined && s.card) { off(); vscode.postMessage({ type: "orbit:card", id: s.card.id, text: b.dataset.cans }); }
      else if (b.hasAttribute("data-go")) { closeSheet(); open(s, slots.get(s.key)?.card); }
      return true;
    }
    return false;
  }
  const asideKey = (e) => {
    const i = e.target.closest?.("[data-draft]");
    if (!i || e.key !== "Enter") return;
    e.preventDefault();
    if (i.dataset.draft === "research") { research(i.value); drafts.research = ""; i.value = ""; return; }
    if (i.dataset.draft === "holodeck") { holodeck(i.value); drafts.holodeck = ""; i.value = ""; return; }
    if (i.dataset.draft === "music") { if (i.value.trim()) vscode.postMessage({ type: "orbit:spotifyCtl", action: "text", q: i.value.trim() }); drafts.music = ""; i.value = ""; return; }
    answerAsk(i.closest("[data-ask]"), i.value);
  };
  const asideInput = (e) => { const i = e.target.closest?.("[data-draft]"); if (i) drafts[i.dataset.draft] = i.value; };
  // The column, the sheet, and the widgets a desktop screen has taken out onto the orbit (#oFloat).
  for (const el of [$("oAside"), $("oFloat"), sheet]) { el.addEventListener("keydown", asideKey); el.addEventListener("input", asideInput); }
  // The Music widget's slider and device list: the volume once the slider is let go, the device as it is picked.
  const asideChange = (e) => {
    if (e.target.matches?.("[data-mu-vol]")) vscode.postMessage({ type: "orbit:spotifyCtl", action: "volume", percent: Number(e.target.value) });
    if (e.target.matches?.("[data-mu-dev]") && e.target.value) vscode.postMessage(e.target.value === "here" ? { type: "orbit:spotifyCtl", action: "here" } : { type: "orbit:spotifyCtl", action: "transfer", deviceId: e.target.value });
  };
  for (const el of [$("oAside"), $("oFloat")]) { el.addEventListener("change", asideChange); el.addEventListener("click", asideClick); }
  $("oAlarm").addEventListener("click", asideClick);
  $("oSat").addEventListener("click", () => zoomOncall($("oSat")));
  // ── On-call (the Kepler view's tab, a station now): the module's whole overview (media/oncall.js),
  // the host's poll of it (every 30 s while the station shows, every minute else for the satellite). ──
  const ocKept = () => vscode.getState()?.oncall ?? {};
  const oncallStation = mountOncall({
    root: $("oOncall"),
    post: (m) => vscode.postMessage({ ...m, type: "orbit:oncall" + cap(m.type) }),
    state: ocKept(),
    keep: (patch) => vscode.setState({ ...(vscode.getState() ?? {}), oncall: { ...ocKept(), ...patch } }),
    active: () => stationOpen("oncall"),
  });
  function zoomOncall(from) {
    zoomIn({ key: "oncall", station: "oncall" }, from);
    vscode.postMessage({ type: "orbit:oncallOpen" });
    oncallStation.render();
  }

  // ── Knowledge: the knowledge net, the fact checks, the atlas, their care and use (media/knowledge.js)
  // — from the Knowledge widget or the rail; the host polls it every 60 s while it shows. ──
  const KN_ICON = '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><circle cx="4" cy="4.5" r="1.7" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="12" cy="5.5" r="1.7" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="7.5" cy="12" r="1.7" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M5.6 5l4.7.4M5 6l1.8 4.4M11.2 7l-2.6 3.6" stroke="currentColor" stroke-width="1.2"/></svg>';
  const knowledgeStation = mountKnowledge({ root: $("oKnowledge"), active: () => stationOpen("knowledge") });
  function zoomKnowledge(from) {
    zoomIn({ key: "knowledge", station: "knowledge" }, from);
    vscode.postMessage({ type: "orbit:knowledgeOpen" });
    knowledgeStation.render();
  }

  // ── Research ("like the Google widget on the phones"): a term or a question looked up in every
  // source this PC has, written up (media/research.js, assistant/research.js) — from the Research widget or the rail. ──
  const RS_ICON = '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><circle cx="7" cy="7" r="4.2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M10.2 10.2l3.3 3.3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
  const researchStation = mountResearch({ root: $("oResearch"), post: (m) => vscode.postMessage(m), active: () => stationOpen("research") });
  function zoomResearch(from) {
    zoomIn({ key: "research", station: "research" }, from);
    vscode.postMessage({ type: "orbit:researchList" });
    researchStation.render();
  }
  // A question from the widget: the station opens on it.
  function research(q) {
    if (!String(q ?? "").trim()) return;
    zoomResearch();
    researchStation.search(q);
  }

  // ── The Holodeck ("a super fast 3D object renderer", Tony Stark's hologram workshop): a system or a
  // thing, streamed part by part and drawn as each part arrives (media/holodeck.js, assistant/holodeck/), the owner's own systems
  // from the atlas and the knowledge net — from the Holodeck widget, the rail, a voice or chat turn (orbit:holoShow). ──
  const HD_ICON = '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M8 1.8l5.4 3.1v6.2L8 14.2l-5.4-3.1V4.9z M2.6 4.9L8 8l5.4-3.1M8 8v6.2" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>';
  const holoStation = mountHolodeck({ root: $("oHolodeck"), post: (m) => vscode.postMessage(m), active: () => stationOpen("holodeck") && visible });
  function zoomHolodeck(from) {
    zoomIn({ key: "holodeck", station: "holodeck" }, from);
    vscode.postMessage({ type: "orbit:holoList" });
    holoStation.render();
  }
  // A subject from the widget: the station opens and builds it.
  function holodeck(subject) {
    if (!String(subject ?? "").trim()) return;
    zoomHolodeck();
    holoStation.build(subject);
  }

  // ── Music (a Spotify widget): what plays, on which device, its controls; the host reads the player
  // every 5 s while it plays (30 s else). The progress runs on here between reads, the bar alone redrawn. ──
  const MU_ICON = {
    previous: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M4 3v10M13 3.5v9L6 8z" fill="currentColor" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>',
    next: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M12 3v10M3 3.5v9L10 8z" fill="currentColor" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>',
    play: '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M5 3l8 5-8 5z" fill="currentColor"/></svg>',
    pause: '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M4.5 3h2.5v10H4.5zM9 3h2.5v10H9z" fill="currentColor"/></svg>',
    shuffle: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M2 4h3l6 8h3M2 12h3l1.6-2.1M9.4 6.1L11 4h3M12.5 2.5L14 4l-1.5 1.5M12.5 10.5L14 12l-1.5 1.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    like: '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M8 13.5S2.5 10 2.5 6.2A2.7 2.7 0 0 1 8 5a2.7 2.7 0 0 1 5.5 1.2C13.5 10 8 13.5 8 13.5z" fill="currentColor"/></svg>',
  };
  const mmss = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
  // Compact since the Media station: what plays and its controls; the radio's genres, the search and
  // the playlists are the station's ("open"); "What should play?" folds behind the magnifier, Enter plays it as before.
  let musicFind = false;
  const MU_FIND = '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><circle cx="7" cy="7" r="4.4" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M10.4 10.4l3.2 3.2" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
  const MU_DEVICE = '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="4.4" y="1.6" width="7.2" height="12.8" rx="1.6"/><circle cx="8" cy="9.8" r="2"/></svg>';
  const MU_MIC = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><rect x="6" y="1.8" width="4" height="7.6" rx="2"/><path d="M3.7 7.6a4.3 4.3 0 0 0 8.6 0M8 11.9v2.4"/></svg>';
  MU_ICON.back = '<svg viewBox="0 0 16 16" width="17" height="17" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M3 8.2a5 5 0 1 0 1.6-3.7"/><path d="M2.6 2.4v2.8h2.8"/><text x="8.2" y="10.4" font-size="5.2" text-anchor="middle" fill="currentColor" stroke="none" font-family="Arial" font-weight="700">15</text></svg>';
  MU_ICON.fwd = '<svg viewBox="0 0 16 16" width="17" height="17" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M13 8.2a5 5 0 1 1-1.6-3.7"/><path d="M13.4 2.4v2.8h-2.8"/><text x="7.8" y="10.4" font-size="5.2" text-anchor="middle" fill="currentColor" stroke="none" font-family="Arial" font-weight="700">30</text></svg>';
  function musicWidget(pre) {
    // Not signed in to Spotify yet: the way there (the browser's consent on the PC), nothing else — without the app's keys
    // first those, on the plugin's page in the Marketplace.
    if (music.connected === false && music.keys === false) return `<div class="k">Music</div>
      <div class="mu-idle"><span>${device ? "Spotify needs its app's keys — set them up on the PC" : "Spotify needs its app's keys first"}</span>${device ? "" : '<button type="button" class="mu-conn" data-mu-setup title="The Spotify plugin\'s page in the Marketplace">Set up</button>'}</div>`;
    if (music.connected === false) return `<div class="k">Music${device ? "" : '<button type="button" class="go" data-media-open>open</button>'}</div>
      <div class="mu-idle"><span>${device ? "Spotify is not connected — connect it on the PC" : "Spotify is not connected yet"}</span>${device ? "" : '<button type="button" class="mu-conn" data-mu-connect title="Sign in to Spotify in your browser">Connect</button>'}</div>`;
    const st = music.state, devices = music.devices ?? [];
    const active = devices.find((d) => d.isActive);
    const vol = active?.volumePercent ?? null;
    const radio = music.radio;
    const radioBtn = radio ? `<button type="button" class="mu-radio${radio.on ? " on" : ""}" data-mu="radio" title="${radio.on ? "The radio plays: the next songs are picked as you listen" : "The radio: the next song always, picked for your taste"}${radio.picking ? " — picking now" : ""}">Radio</button>` : "";
    const head = `<div class="k">Music<button type="button" class="go mu-find" data-mu-find title="What should play?" aria-label="What should play?">${MU_FIND}</button><button type="button" class="go" data-media-open>open</button></div>`;
    const find = musicFind ? `<input class="j-free mu-free" id="${pre}music" data-draft="music" placeholder="What should play? — Enter plays it" value="${esc(drafts.music ?? "")}" autocomplete="off">` : "";
    const note = musicNote && Date.now() < musicNote.until ? `<div class="mu-note${musicNote.bad ? " bad" : ""}">${esc(musicNote.text)}</div>` : "";
    // New podcast episodes (the station's Podcasts, from Kepler's last read of the owner's shows): one amber line while any wait.
    const pc = music.podcasts, more = pc ? pc.shows.length - 2 : 0;
    const pods = pc?.newCount ? `<button type="button" class="mu-pod" data-media-pods title="Open the new episodes">${MU_MIC}<span><b>${pc.newCount} new episode${pc.newCount === 1 ? "" : "s"}</b> · ${esc(pc.shows.slice(0, 2).join(", "))}${more > 0 ? ` +${more}` : ""}</span><span class="go">›</span></button>` : "";
    // The device list, this PC in it (api/spotify.js here): named so while its Spotify runs, else offered to start it.
    const here = music.here, offerHere = here && !here.deviceId;
    const where = devices.length || offerHere
      ? `<label class="mu-devw" title="Plays on: ${esc(active ? (active.id === here?.deviceId ? `This PC · ${active.name}` : active.name) : "pick a device")}">${MU_DEVICE}<select data-mu-dev aria-label="Device">${active ? "" : '<option value="">Pick a device</option>'}${devices.map((d) => `<option value="${esc(d.id)}"${d.isActive ? " selected" : ""}>${esc(d.id === here?.deviceId ? `This PC · ${d.name}` : d.name)}</option>`).join("")}${offerHere ? '<option value="here">This PC — start Spotify</option>' : ""}</select></label>`
      : "";
    if (!st?.trackName) return `${head}${find}<div class="mu-idle"><span>${devices.length ? "Nothing playing" : "No Spotify device is open"}</span>${where}${radioBtn}</div>${pods}${note}`;
    const episode = st.itemType === "episode";
    const now = `<div class="mu-now">${st.albumImageUrl ? `<img class="mu-cover" src="${esc(st.albumImageUrl)}" alt="">` : '<div class="mu-cover none">♪</div>'}
        <div class="mu-t"><b title="${esc(st.trackName)}">${esc(st.trackName)}</b><span title="${esc(st.artistName ?? "")}">${esc(st.artistName ?? "")}${radio?.on ? ' · <span class="mu-jv">✦ Radio</span>' : ""}</span></div>
        ${st.trackUri?.startsWith("spotify:track:") ? `<button type="button" class="mu-btn mu-like${music.liked ? " on" : ""}" data-mu="like" title="${music.liked ? "In your liked songs" : "Add to your liked songs"}" aria-label="Like">${MU_ICON.like}</button>` : ""}</div>
      <div class="mu-prog"><span data-mu-at></span><div class="mu-bar"><i></i></div><span>${mmss(st.durationMs ?? 0)}</span></div>`;
    const play = `<button type="button" class="mu-btn mu-play" data-mu="${st.isPlaying ? "pause" : "play"}" title="${st.isPlaying ? "Pause" : "Play"}" aria-label="${st.isPlaying ? "Pause" : "Play"}">${st.isPlaying ? MU_ICON.pause : MU_ICON.play}</button>`;
    // An episode: back 15 s and on 30 s where a track has shuffle and its neighbours.
    const ctl = `<div class="mu-ctl">${episode
      ? `<button type="button" class="mu-btn" data-mu-seek="-15000" title="Back 15 s" aria-label="Back 15 seconds">${MU_ICON.back}</button>${play}
        <button type="button" class="mu-btn" data-mu-seek="30000" title="On 30 s" aria-label="Forward 30 seconds">${MU_ICON.fwd}</button>`
      : `<button type="button" class="mu-btn${st.shuffleState ? " on" : ""}" data-mu="shuffle" title="Shuffle ${st.shuffleState ? "on" : "off"}" aria-label="Shuffle">${MU_ICON.shuffle}</button>
        <button type="button" class="mu-btn" data-mu="previous" title="Previous" aria-label="Previous">${MU_ICON.previous}</button>${play}
        <button type="button" class="mu-btn" data-mu="next" title="Next" aria-label="Next">${MU_ICON.next}</button>`}
        ${vol != null ? `<input type="range" class="mu-vol" min="0" max="100" value="${vol}" data-mu-vol title="Volume" aria-label="Volume">` : ""}<span class="mu-sp"></span>${where}${radioBtn}
      </div>`;
    return `${head}${find}${now}${ctl}${musicRating()}${pods}${note}`;
  }
  // ── System (; assistant/systemLoad.js): the PC's CPU (the last 10 min as a curve, Kepler's part in it)
  // and RAM, Kepler's part — the owner's server with its helpers, the owner's sessions, this orbit — and the three busiest programs
  // besides the owner. The orbit measures itself (the process drawing it is VS Code's or the browser's, not to be told from
  // outside): its long tasks' time on the machine's cores, and its JS heap; Kepler's line adds it (so VS Code or the
  // browser, in "Also busy", counts it as well). ──
  const orbitSelf = { busyMs: 0, since: performance.now() };
  new PerformanceObserver((list) => { for (const e of list.getEntries()) orbitSelf.busyMs += e.duration; }).observe({ type: "longtask" });
  function takeSystem(v) {
    if (v) {
      const t = performance.now(), cores = navigator.hardwareConcurrency || v.cores;
      v.orbit = { cpu: ((orbitSelf.busyMs / Math.max(1, t - orbitSelf.since)) * 100) / cores, ram: performance.memory?.usedJSHeapSize ?? 0 };
      orbitSelf.busyMs = 0;
      orbitSelf.since = t;
    }
    sysView = v;
    drawAside();
  }
  const sysPct = (x) => `${x < 10 ? x.toFixed(1) : Math.round(x)} %`;
  const sysBytes = (b) => (b >= 2 ** 30 ? `${(b / 2 ** 30).toFixed(1)} GB` : `${Math.round(b / 2 ** 20)} MB`);
  // The last 10 min, newest at the right: the system's CPU, Kepler's part over it — up to the next 10 % over the
  // window's highest, at least 20 % (on 0–100 a PC at 15–25 % was a flat line, Kepler's part a pixel).
  function sysSpark(history) {
    const pts = history.slice(-60), w = 200, h = 30, step = w / 59;
    const top = Math.max(20, Math.ceil((Math.max(0, ...pts.map((p) => p.total)) * 1.1) / 10) * 10);
    const x = (i) => (w - (pts.length - 1 - i) * step).toFixed(1), y = (v) => (h - (Math.min(top, v) / top) * h).toFixed(1);
    const area = (key) => (pts.length < 2 ? "" : `M${x(0)},${h} ${pts.map((p, i) => `L${x(i)},${y(p[key])}`).join(" ")} L${w},${h} Z`);
    return `<svg class="sy-spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><title>CPU, the last 10 min (0–${Math.min(100, top)} %): all, and Kepler's part</title><path class="all" d="${area("total")}"/><path class="j" d="${area("kepler")}"/></svg>`;
  }
  function systemWidget() {
    const v = sysView, o = v.orbit ?? { cpu: 0, ram: 0 };
    const jCpu = v.cpu.kepler + o.cpu, jRam = v.ram.kepler + o.ram;
    const share = v.cpu.total > 0 ? Math.min(100, (jCpu / v.cpu.total) * 100) : 0;
    const usedPct = (v.ram.used / v.ram.total) * 100, jPct = Math.min(usedPct, (jRam / v.ram.total) * 100);
    const row = (cls, name, cpu, ram) => `<div class="sy-r${cls}"><span class="n">${esc(name)}</span><span class="c">${sysPct(cpu)}</span><span class="m">${sysBytes(ram)}</span></div>`;
    return `<div class="k">System<span class="sy-every">every 10 s</span></div>
      <div class="sy-row"><span class="sy-l">CPU</span><span class="sy-v">${Math.round(v.cpu.total)}<small>%</small></span>${sysSpark(v.history)}</div>
      <div class="sy-sub">Kepler <b>${sysPct(jCpu)}</b> · ${Math.round(share)} % of the load</div>
      <div class="sy-row"><span class="sy-l">RAM</span><span class="sy-v">${(v.ram.used / 2 ** 30).toFixed(1)}<small>GB</small></span>
        <div class="sy-bar" title="${sysBytes(v.ram.used)} of ${sysBytes(v.ram.total)} in use"><i class="j" style="width: ${jPct.toFixed(1)}%"></i><i class="o" style="width: ${(usedPct - jPct).toFixed(1)}%"></i></div></div>
      <div class="sy-sub" title="What Kepler holds — in RAM or paged out">of ${(v.ram.total / 2 ** 30).toFixed(1)} · Kepler holds <b>${sysBytes(jRam)}</b></div>
      <div class="sy-tree">
        ${row(" top", "Kepler", jCpu, jRam)}
        ${row(" in", "Server", v.kepler.server.cpu, v.kepler.server.ram)}
        ${row(" in", `Sessions (${v.kepler.sessions.count})`, v.kepler.sessions.cpu, v.kepler.sessions.ram)}
        ${row(" in", "Orbit (this view)", o.cpu, o.ram)}
        ${v.top.length ? `<div class="sy-k2">Also busy</div>${v.top.map((t) => row("", t.name, t.cpu, t.ram)).join("")}` : ""}
      </div>`;
  }
  // A track Kepler picked and not rated yet: the owner's 1 to 10 for it, what the radio learns the owner's taste from (changing it later
  // is the station's); none says nothing.
  function musicRating() {
    const pick = music.pick;
    if (!pick || pick.rating) return "";
    const why = pick.reason ? `Why the radio picked it: ${pick.reason}` : "Rate it: the radio learns your taste";
    return `<div class="mu-rate" title="${esc(why)}"><span>Rate pick</span>${Array.from({ length: 10 }, (_, i) => i + 1).map((n) =>
      `<button type="button" class="mu-r" data-mu-rate="${n}" aria-label="Rate ${n} of 10">${n}</button>`).join("")}</div>`;
  }
  // The bar and the clock between the host's reads: the progress it read, plus the time since, while it plays.
  function musicTick() {
    const st = music?.state;
    if (!st?.durationMs) return;
    const at = Math.min(st.durationMs, (st.progressMs ?? 0) + (st.isPlaying ? Date.now() - musicAt : 0));
    for (const bar of document.querySelectorAll(".mu-bar i")) bar.style.width = `${(at / st.durationMs) * 100}%`;
    for (const t of document.querySelectorAll("[data-mu-at]")) t.textContent = mmss(at);
  }
  setInterval(() => { if (visible && music?.state?.isPlaying) musicTick(); }, 1000);
  function musicRate(n) {
    const pick = music?.pick, uri = music?.state?.trackUri;
    if (!pick || !uri) return;
    const rating = pick.rating === n ? null : n; // his rating again takes it back
    music.pick = { ...pick, rating };
    drawAside();
    vscode.postMessage({ type: "orbit:spotifyCtl", action: "rate", uri, rating });
  }
  function musicButton(action) {
    const st = music?.state;
    if (action === "like") vscode.postMessage({ type: "orbit:spotifyCtl", action, uri: st?.trackUri, liked: !music.liked });
    else if (action === "shuffle") vscode.postMessage({ type: "orbit:spotifyCtl", action, on: !st?.shuffleState });
    else vscode.postMessage({ type: "orbit:spotifyCtl", action });
  }

  // ── News (plugin morning-edition): the morning edition — the front page, a page per
  // area of work (media/news.js, assistant/edition.js) — from the News widget or the rail, once there is one. ──
  const NW_ICON = '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M2.5 3.5h9v9.5h-8a1 1 0 0 1-1-1zM11.5 6h2v6a1 1 0 0 1-2 0" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M4.5 6h5M4.5 8.5h5M4.5 11h3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>';
  const newsOn = () => on("morning-edition"); // with the plugin, before its first edition too (the station says when it comes)
  const newsStation = mountNews({ root: $("oNews"), post: (m) => vscode.postMessage(m), active: () => stationOpen("news"), changed: () => drawAside() });
  function zoomNews(from) {
    zoomIn({ key: "news", station: "news" }, from);
    newsStation.render();
  }

  // ── Settings: every setting Kepler reads, the plugins and the marketplace, the connections, pairing a phone, the
  // service on this PC (VS Code only: the extension runs it), the muted Teams chats, the background tasks
  // (media/settings.js) — from the gear. The host reads it while it shows; "Show advanced" and the group are kept. On
  // touch a screen a level, the app's own settings (keplerApp.settings) its first row; another Kepler's on its page. ──
  const inVsCode = !device && !document.querySelector("script[data-transport]");
  const stKept = () => vscode.getState()?.settings ?? {};
  const settingsStation = mountSettings({
    intro: { start: () => intro.start(), profile: () => intro.openProfile() },
    root: $("oSettingsStation"),
    post: (m) => vscode.postMessage(m),
    state: stKept(),
    keep: (patch) => vscode.setState({ ...(vscode.getState() ?? {}), settings: { ...stKept(), ...patch } }),
    active: () => stationOpen("settings"),
    inVsCode,
    mutedChats: () => teamsChats.filter((c) => c.muted).map((c) => ({ id: c.chatId, name: chatName(c) })),
    unmute: (id) => teamsMute(chatOf(id)),
    mutedPipelines: () => cockpit?.githubMuted ?? [],
    unmutePipeline: (repo, workflow) => vscode.postMessage({ type: "orbit:pipelineMute", repo, workflow, muted: false }),
    openMarket: (id) => { zoomMarket(); if (id) marketStation.show(id); },
    themes: () => themeChoice(),
    touch: device ? { name: () => many.name(), others: () => many.settings(), goto: (id) => many.openSettings(id), device: many.guest ? null : () => window.keplerApp?.settings(), leave: () => closeSettings() } : null,
  });
  let settingsOver = null; // on touch the tab they opened over: Back goes there
  function zoomSettings(from) {
    if (device && focused !== "settings") settingsOver = destOf();
    zoomIn({ key: "settings", station: "settings" }, from);
    vscode.postMessage({ type: "orbit:settingsOpen" });
    if (device) settingsStation.home(); else settingsStation.render();
  }
  function closeSettings() {
    zoomOut();
    if (settingsOver !== "sessions") window.keplerTouch.go(settingsOver);
  }
  $("oSettings").hidden = !!device;
  // ── Git ("EGit is the only good tool to manage repos — build one for the orbit, with sync jobs"):
  // every repo under the repo folders, its branches, its sync (media/git.js, git/ in Kepler) — from the bar and the rail.
  const gitStation = mountGit({ root: $("oGitStation"), post: (m) => vscode.postMessage(m), active: () => stationOpen("git") });
  function zoomGit(from) {
    zoomIn({ key: "git", station: "git" }, from);
    gitStation.render();
  }
  $("oGit").hidden = !!device; // the PC's repos
  $("oGit").addEventListener("click", () => zoomGit($("oGit")));
  // ── Marketplace ("like an online shop where I put my Kepler together, not an endless list"): the plugins on and to
  // get, each one's page with its setup as a checklist (media/marketplace.js) — from the bag in the bar and the rail, the
  // PC's. A plugin's own station opens from its page; its settings stay in Settings › Plugins. ──
  // The station a plugin brings, where it can open now: the built-in ones by their plugin, a plugin's own (KeplerOrbit).
  function pluginStationOf(id) {
    const own = { teams: ["Teams", teamsChats.length > 0, () => zoomTeams(teamsSel)], spotify: ["Media", mediaOn(), () => zoomMedia()],
      holodeck: ["Holodeck", !device && on("holodeck"), () => zoomHolodeck()], "morning-edition": ["News", newsOn(), () => zoomNews()],
      watchdog: ["On-call", !!oncallO?.status, () => zoomOncall()] }[id];
    if (own) return own[1] ? { title: own[0], open: own[2] } : null;
    const k = [...pluginStations.keys()].find((x) => pluginStations.get(x).plugin === id);
    return k ? { title: pluginStations.get(k).title, open: () => zoomPluginStation(k) } : null;
  }
  const marketStation = mountMarketplace({
    root: $("oMarketStation"),
    post: (m) => vscode.postMessage(m),
    active: () => stationOpen("marketplace"),
    who: () => Who(),
    station: (id) => pluginStationOf(id)?.title ?? null,
    openStation: (id) => { const st = pluginStationOf(id); if (!st) return false; st.open(); return true; },
    openSettings: (id) => { zoomSettings(); settingsStation.showPlugin(id); },
  });
  function zoomMarket(from) {
    zoomIn({ key: "marketplace", station: "marketplace" }, from);
    vscode.postMessage({ type: "orbit:marketOpen" });
    marketStation.render();
  }
  $("oMarket").hidden = !!device;
  $("oMarket").addEventListener("click", () => zoomMarket($("oMarket")));
  // ── Media ("the Spotify widget smaller, and a Media station with more"): Kepler Radio, playlists
  // Kepler builds, every playlist, search, the player (media/media.js, api/spotify.js) — from the Music widget's open
  // and the rail, where Spotify is connected; the PC's for now, as the widget was. ──
  const MS_ICON = '<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M6 12.2V3.6l7-1.6v8.6"/><circle cx="4.4" cy="12.2" r="1.8"/><circle cx="11.4" cy="10.6" r="1.8"/></svg>';
  const mediaOn = () => !device && !!music;
  const mediaStation = mountMedia({ root: $("oMedia"), post: (m) => vscode.postMessage(m), active: () => stationOpen("media"), setUp: () => { zoomMarket(); marketStation.show("spotify"); } });
  function zoomMedia(from) {
    zoomIn({ key: "media", station: "media" }, from);
    mediaStation.player(music);
    mediaStation.render();
  }
  $("oSaver").hidden = true; // the PC's screens only, while the screensaver plugin runs (orbit:plugins)
  $("oSettings").addEventListener("click", () => zoomSettings($("oSettings")));

  // ── Teams: a station in the sky's top left; a 1:1 waiting for the owner's answer a card in the orbit (it needs
  // the owner) until he opened it; zoomed, a pane like the chat's — the chats on its left, the open one with its messages and a
  // composer: he sends; Kepler only drafts in the owner's voice (api/teamsTab.js /teams/draft). The poll is Kepler's (30 s). ──
  // The audit log keeps one row per incoming message by what Kepler did with it: skipped-manual (no auto-reply), dry-run
  // — still unanswered; the owner's own messages are owner-replied (Teams) and manual-reply (sent from Kepler).
  // What came in (every message is to reach the owner, a group's too): a 1:1's unanswered rows, a group's
  // message or mention; the owner's own are owner-replied and manual-reply.
  const INCOMING = new Set(["skipped-manual", "dry-run", "group-message", "group-mention", "channel-mention"]), MINE = new Set(["manual-reply", "owner-replied"]);
  let teamsChats = [], teamsSel = vscode.getState()?.orbit?.teamsSel ?? null, teamsDraftMeta = null, teamsSending = [];
  let teamsChip = vscode.getState()?.orbit?.teamsChip ?? "all"; // touch: what the list shows (drawTeamsList)
  const teamsMsgs = new Map(), teamsPics = new Map(), teamsSeen = {};
  // The station grown by what Teams itself cannot do (media/teams.js the message helpers): the Context column (null: by the
  // pane's width); per chat the read of it (its reply chips and topic, api/teamsTab.js /teams/insight) and its context,
  // each for the last message it was asked at; the Jira issues and pull requests the threads name (null: none Kepler can
  // resolve).
  const KT = window.KeplerTeams;
  let teamsCtxPref = vscode.getState()?.orbit?.teamsCtx ?? null, teamsWide = false, teamsCtxPhone = false;
  const teamsInsights = new Map(), teamsContexts = new Map(); // chatId → { key, busy } | { key, insight | context } | { key, error }
  const teamsRefs = { jira: new Map(), prs: new Map() }, refsAsked = new Map(); // what was asked, when (asked again after 2 min)
  const chatOf = (id) => teamsChats.find((c) => c.chatId === id) ?? null;
  const chatName = (c) => (c?.isGroup ? c.title || c.contactName : c?.contactName || c?.title) || "Unknown";
  // A chat whose last message is someone else's, of the last day, not opened since.
  // A muted chat (the header's Mute) never waits: no dot, no badge, no card, no "need you".
  const teamsWaits = (c) => !c.muted && INCOMING.has(c.lastAction) && Date.now() - Date.parse(c.lastTs) < 86_400_000
    && !(c.lastSeenTs && c.lastSeenTs >= c.lastTs) && !(teamsSeen[c.chatId] >= c.lastTs);
  const teamsNeed = () => teamsChats.filter(teamsWaits).length;
  const mineMsg = (m) => (owner && m.sender === owner) || MINE.has(m.action);
  // A message sent from here comes back as two rows (manual-reply, then the poll's owner-replied): the poll's stays.
  function teamsThreadOf(id) {
    const list = teamsMsgs.get(id) ?? [];
    return list.filter((m) => !(m.action === "manual-reply" && list.some((k) => k.action === "owner-replied"
      && (k.message || "").trim() === (m.message || "").trim() && Math.abs(Date.parse(k.ts) - Date.parse(m.ts)) < 300_000)));
  }
  const dayOf = (iso) => new Date(iso).toDateString();
  // His groups of chats (as in Teams — a group made, chats dragged into it): [{ id, name, open, chats }],
  // kept by the extension (orbit:teamsGroups); a chat in no group stands under Chats. Not drawn again while a chat is
  // dragged or a name typed.
  let teamsGroups = [], listBusy = false, dragChat = null;
  const saveGroups = () => vscode.postMessage({ type: "orbit:teamsGroupsSave", groups: teamsGroups });
  // In the list: the time today, the weekday this week, else the date (a whole date cut the names short).
  function listWhen(iso) {
    const t = Date.parse(iso), d = new Date(t), now = new Date();
    if (d.toDateString() === now.toDateString()) return hm(t);
    if (now - d < 6 * 86_400_000) return d.toLocaleDateString("en-GB", { weekday: "short" });
    return d.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  }
  const avatar = (name, cls = "") => `<span class="tl-av${cls ? ` ${cls}` : ""}" style="--av:${KT.colorOf(name)}" aria-hidden="true">${esc(KT.initials(name))}</span>`;
  const chatItem = (c) => `<button type="button" class="tl-item${c.chatId === teamsSel ? " on" : ""}" data-chat="${esc(c.chatId)}" draggable="true">
      ${avatar(chatName(c))}<b>${teamsWaits(c) ? "<i></i>" : ""}<span class="nm">${esc(chatName(c))}</span>${c.isGroup ? '<span class="g">GROUP</span>' : ""}${c.muted ? '<span class="g mu" title="Muted: it never waits for you">MUTED</span>' : ""}</b><span class="w">${esc(listWhen(c.lastTs))}</span>
      <span class="s">${esc(c.lastMessage || "")}</span></button>`;
  const byNeed = (a, b) => Number(teamsWaits(b)) - Number(teamsWaits(a)) || b.lastTs.localeCompare(a.lastTs);
  function drawTeamsList() {
    drawTeamsStories();
    if (listBusy) return;
    const inGroup = new Set(teamsGroups.flatMap((g) => g.chats));
    const sec = (g, chats) => {
      const open = !g || g.open !== false, waits = chats.filter(teamsWaits).length;
      const head = g
        ? `<header class="tl-gh" data-toggle="${esc(g.id)}" draggable="true" title="A click folds it; drag it to move the group"><span class="car">${open ? "▾" : "▸"}</span><b data-rename="${esc(g.id)}">${esc(g.name)}</b><span class="n">${chats.length}</span>${waits ? `<i class="wt" title="${waits} waiting"></i>` : ""}<button type="button" class="tl-ren" data-ren="${esc(g.id)}" title="Rename the group" aria-label="Rename the group">✎</button><button type="button" class="tl-del" data-del="${esc(g.id)}" title="Delete the group (its chats go back to Chats)" aria-label="Delete the group">×</button></header>`
        : `<header class="tl-gh"><span class="car"></span><b>Chats</b><span class="n">${chats.length}</span></header>`;
      return `<section class="tl-sec" data-drop="${g ? esc(g.id) : ""}">${head}${open ? (g ? chats : chats.sort(byNeed)).map(chatItem).join("") || '<div class="tl-hint">Drag chats here</div>' : ""}</section>`;
    };
    const sections = teamsGroups.map((g) => sec(g, g.chats.map(chatOf).filter(Boolean))).join("")
      + sec(null, teamsChats.filter((c) => !inGroup.has(c.chatId)).slice(0, 80));
    if (!teamsChats.length) { $("oTList").innerHTML = '<div class="tl-empty">No Teams chats yet.</div>'; return; }
    if (!device) {
      $("oTList").innerHTML = '<div class="tl-tools"><button type="button" data-newgroup title="A group of your own for chats; drag chats into it">+ Group</button></div>' + sections;
      return;
    }
    // On touch (the design's): chips over the list — all of it (the owner's groups as its sections), what waits, one
    // group, each with what waits in it — and no "+ Group" (a group is made and filled by dragging, on the PC).
    const groupChats = (g) => g.chats.map(chatOf).filter(Boolean);
    const unread = teamsChats.filter(teamsWaits);
    const chips = [["all", "All", 0], ["unread", "Unread", unread.length], ...teamsGroups.map((g) => [g.id, g.name, groupChats(g).filter(teamsWaits).length])];
    if (!chips.some(([id]) => id === teamsChip)) teamsChip = "all";
    const only = teamsChip === "all" ? null : teamsChip === "unread" ? unread : groupChats(teamsGroups.find((g) => g.id === teamsChip));
    $("oTList").innerHTML = `<div class="t-tchips" role="tablist" aria-label="Show">${chips.map(([id, name, n]) => `<button type="button" role="tab" aria-selected="${id === teamsChip}" data-tchip-t="${esc(id)}">${esc(name)}${n ? `<span>${n}</span>` : ""}</button>`).join("")}</div>`
      + (only ? only.sort(byNeed).map(chatItem).join("") || `<div class="tl-empty">${teamsChip === "unread" ? "Nothing unread." : "No chats in this group."}</div>` : sections);
  }
  // A group named: a new one (id null) or a rename, in a field in the list; Enter or leaving it keeps the name, Esc not.
  function editGroupName(id) {
    const g = teamsGroups.find((x) => x.id === id) ?? null;
    listBusy = true;
    const input = document.createElement("input");
    input.className = "tl-name";
    input.value = g?.name ?? "";
    input.placeholder = "Group name — Enter keeps it";
    (g ? $("oTList").querySelector(`[data-toggle="${CSS.escape(g.id)}"]`) : $("oTList").querySelector(".tl-tools")).after(input);
    input.focus();
    input.select();
    let ended = false;
    const end = (keep) => {
      if (ended) return;
      ended = true;
      const name = input.value.replace(/\s+/g, " ").trim().slice(0, 60);
      if (keep && name) {
        if (g) g.name = name;
        else teamsGroups.push({ id: `g${Date.now().toString(36)}`, name, open: true, chats: [] });
        saveGroups();
      }
      listBusy = false;
      drawTeamsList();
    };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); end(true); }
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); end(false); }
    });
    input.addEventListener("blur", () => end(true));
  }
  // A message's words from its HTML when it has one — Teams' emoji live there only (the plain text of "Same 🤣" was
  // "Same") —, read in an inert document: nothing of it is shown as HTML. A picture or a GIF is no word (it was its alt
  // text, "Lets Go GIF by 1huddle (GIF Image)"): it shows as itself (media/teams.js picturesIn). Kept per row.
  const parser = new DOMParser(), words = new Map();
  function textOf(m) {
    if (!m.messageHtml) return (m.message || "").trim();
    if (words.has(m.id)) return words.get(m.id);
    const doc = parser.parseFromString(m.messageHtml, "text/html");
    for (const e of doc.querySelectorAll("emoji, img")) {
      if (e.tagName !== "EMOJI" && KT.pictureKind(e.getAttribute("src"))) e.remove();
      else e.replaceWith(e.getAttribute("alt") ?? "");
    }
    for (const b of doc.querySelectorAll("br")) b.replaceWith("\n");
    for (const el of doc.querySelectorAll("p, div, li, tr, blockquote")) el.append("\n");
    const t = doc.body.textContent.replace(/ /g, " ").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim() || (m.message || "").trim();
    words.set(m.id, t);
    return t;
  }
  // The Graph id a reaction goes to: the row's message, or the last of those the poll took at once.
  const midOf = (m) => m.messageId ?? (Array.isArray(m.messageIds) ? m.messageIds.at(-1) : null);
  // Reactions: everyone's as Teams has them (the live thread), the owner's set and taken back through Kepler
  // (Graph setReaction) — shown at once, the next read confirms them.
  const REACT = ["👍", "❤️", "😂", "😮", "😢", "🙏"];
  const EMOJI = "👍 ❤️ 😂 😮 😢 🙏 👏 🎉 🔥 ✅ ❌ 👀 🤔 😅 😊 😉 😎 🙂 🙃 😬 🤝 💪 🚀 ⚠️ 💡 ☕ 🍻 👋 🤷 🙈 😴 🤯 🥳 💯 📌 🐛 🙌 😇 🤓 😤".split(" ");
  function react(mid, r, remove) {
    const m = (teamsMsgs.get(teamsSel) ?? []).find((x) => midOf(x) === mid);
    if (m) {
      const rs = (m.reactions ?? []).filter((x) => !(x.mine && x.type === r));
      m.reactions = remove ? rs : [...rs, { type: r, by: "You", mine: true }];
    }
    vscode.postMessage({ type: "orbit:teamsReact", chatId: teamsSel, messageId: mid, reaction: r, remove: !!remove });
    drawTeamsThread();
  }
  // The emoji panel: into the composer at the cursor, or as a reaction to a message.
  let pickFor = null;
  function openPicker(target) {
    pickFor = target;
    const p = $("oTPick");
    p.innerHTML = EMOJI.map((e) => `<button type="button" data-emo="${e}">${e}</button>`).join("");
    p.hidden = false;
  }
  const closePicker = () => { $("oTPick").hidden = true; pickFor = null; };
  function insertAtCaret(t) {
    const box = $("oTMsg"), a = box.selectionStart ?? box.value.length, b = box.selectionEnd ?? a;
    box.value = box.value.slice(0, a) + t + box.value.slice(b);
    box.focus();
    box.setSelectionRange(a + t.length, a + t.length);
  }
  // What waits for him, as stories along the station's top ("wie bei Instagram mit den Stories"): every chat whose last
  // message is someone else's, of the last day, not opened since — a mention first, then a 1:1, then a group, the newest
  // first. A tap opens the chat; opened, it waits no more and leaves the row. Nothing waits: no row.
  const TEAMS_MENTION = new Set(["group-mention", "channel-mention"]);
  const chatUrgency = (c) => (TEAMS_MENTION.has(c.lastAction) ? 0 : c.isGroup ? 2 : 1);
  function drawTeamsStories() {
    const waits = teamsChats.filter(teamsWaits).sort((a, b) => chatUrgency(a) - chatUrgency(b) || b.lastTs.localeCompare(a.lastTs));
    const story = (x) => {
      const name = chatName(x), at = TEAMS_MENTION.has(x.lastAction);
      const said = x.lastMessage ? `\n${x.isGroup && x.lastSender ? `${x.lastSender}: ` : ""}${x.lastMessage}` : "";
      return `<button type="button" class="tl-story${at ? " at" : x.isGroup ? " grp" : ""}" data-story="${esc(x.chatId)}" title="${esc(`${name} · ${hm(Date.parse(x.lastTs))}${said}`)}">`
        + `<span class="ring">${avatar(name, "lg")}${at ? "<i>@</i>" : ""}</span><span class="nm">${esc(x.isGroup ? name : name.split(/\s+/)[0])}</span></button>`;
    };
    setHTML($("oTStories"), waits.map(story).join(""));
    readAhead(waits);
  }
  // The first stories' reply chips read ahead while the station shows, once per chat and last message: opened, a chat
  // that waits has them at once, not after the model's 5–40 s.
  const READ_AHEAD = 6, readAsked = new Set();
  function readAhead(waits) {
    if (!stationOpen("teams")) return;
    for (const c of waits.slice(0, READ_AHEAD)) {
      const k = `${c.chatId} ${c.lastTs}`;
      if (readAsked.has(k) || teamsInsights.get(c.chatId)?.busy) continue;
      readAsked.add(k);
      vscode.postMessage({ type: "orbit:teamsInsight", chatId: c.chatId, lastTs: c.lastTs, ahead: true }); // background work: holds apply
    }
  }
  // The Context column by the pane's width unless the owner chose (its button), on the phone over the chat when asked.
  const ctxShown = () => (device === "phone" ? teamsCtxPhone : teamsCtxPref ?? teamsWide);
  function layoutTeams() {
    const t = $("oTeams"), on = ctxShown(), w = t.clientWidth;
    t.classList.toggle("with-ctx", on && device !== "phone");
    t.classList.toggle("ctx-phone", on && device === "phone");
    t.classList.toggle("no-list", on && device !== "phone" && w > 0 && w < 900);
  }
  new ResizeObserver(() => {
    const w = $("oTeams").clientWidth;
    if (!w) return; // not shown
    const wide = w >= 1080;
    if (wide !== teamsWide) { teamsWide = wide; drawTeamsHead(); teamsWant(); drawTeamsCtx(); }
    layoutTeams();
  }).observe($("oTeams"));
  function drawTeamsHead() {
    const c = chatOf(teamsSel);
    const ctxBtn = `<button type="button" class="tl-ctxbtn" data-ctx aria-pressed="${ctxShown()}" title="What ${esc(Who())} knows about this chat: its topic, facts, code, the issues it names, the person">Context</button>`;
    $("oTHead").innerHTML = (device === "phone" ? '<button type="button" class="t-back" data-tback aria-label="Back to the chats"></button>' : "")
      + (c ? `${avatar(chatName(c), "lg")}<div class="tl-ht"><b>${esc(chatName(c))}</b><span title="${esc(c.isGroup ? "Group chat" : `1:1${c.contactRole ? ` · ${c.contactRole}` : ""}`)}">${c.isGroup ? "Group chat" : `1:1${c.contactRole ? ` · ${esc(c.contactRole)}` : ""}`}</span></div>`
          + (device === "phone" ? '<button type="button" class="tl-more" data-tmore aria-label="More: context, session, mute, hide">⋯</button>' : "")
          + `<div class="tl-hbtns">${ctxBtn}`
          + `<button type="button" class="tl-sessbtn" data-tsession title="A Claude session on this chat: its messages go along">Session</button>`
          + `<button type="button" class="tl-mute${c.muted ? " on" : ""}" data-mute title="${c.muted ? "Muted: it never waits for you and wakes nothing. Click to hear it again" : "Mute: it stays here, but never waits for you and wakes nothing"}">${c.muted ? "Muted" : "Mute"}</button>`
          + `<button type="button" class="tl-rm" data-remove title="${c.isGroup ? "Hide the chat in Teams, or leave it" : "Hide the chat in Teams"}">${c.isGroup ? "Hide / leave…" : "Hide…"}</button></div>` : "<b>Teams</b>");
  }
  // The day over a run: today, yesterday, else its date.
  function dayLabel(iso) {
    const d = new Date(iso), now = new Date(), y = new Date(now - 86_400_000);
    return d.toDateString() === now.toDateString() ? "Today" : d.toDateString() === y.toDateString() ? "Yesterday"
      : d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
  }
  // A Jira issue or a pull request named in a message, as a card with its status (null: none Kepler could resolve —
  // the key stays plain text).
  function jiraCard(r) {
    if (!r) return "";
    const tone = KT.statusTone(r);
    return `<div class="tm-card ${tone}"${r.url ? ` data-href="${esc(r.url)}"` : ""}${r.from === "sync" ? ` title="As Kepler's sync last read it${r.syncedAt ? `, ${esc(listWhen(r.syncedAt))}` : ""}"` : ""}>`
      + `<div class="k">${esc(r.key)}${r.status ? `<span class="tm-st ${tone}">${esc(r.status)}</span>` : ""}</div>`
      + (r.title ? `<div class="ttl">${esc(r.title)}</div>` : "")
      + (r.assignee ? `<div class="meta">${esc(r.assignee)}</div>` : "") + "</div>";
  }
  function prPills(p) {
    const ci = p.ci ?? { total: 0 };
    return (ci.total ? `<span class="tm-st ${ci.failed ? "bad" : ci.running ? "prog" : "ok"}" title="${ci.passed} passed, ${ci.failed} failed, ${ci.running} running">CI ${ci.passed}/${ci.total}</span>` : "")
      + (p.state === "merged" ? '<span class="tm-st ok">Merged</span>' : p.state === "closed" ? '<span class="tm-st bad">Closed</span>' : p.draft ? '<span class="tm-st">Draft</span>' : "");
  }
  function prCard(p) {
    if (!p) return "";
    const meta = [p.repo.split("/").pop(), p.additions != null ? `+${p.additions} −${p.deletions}` : null, p.createdAt ? `opened ${listWhen(p.createdAt)}` : null].filter(Boolean);
    return `<div class="tm-card pr${p.ci?.failed ? " bad" : ""}" data-href="${esc(p.url)}"><div class="k">PR #${esc(p.number)}${prPills(p)}</div>`
      + `<div class="ttl">${esc(p.title)}</div><div class="meta">${meta.map(esc).join(" · ")}</div>${prSessionButton(p)}</div>`;
  }
  const prSessionButton = (p) => `<button type="button" class="tl-prsess" data-prsession="${esc(p.url)}" title="A Claude session reviews it: its branch, its diff, what the tests miss">Review in a session</button>`;
  // One message: its words (the owner's mentions, resolved Jira keys), its pictures and GIFs, the cards of what it names,
  // the reactions; the time on hover (the run's head has the first).
  function messageHtml(m) {
    const text = textOf(m), mid = midOf(m);
    const pics = KT.picturesIn(m.messageHtml).map((p) => (p.kind === "attachment"
      ? `<img class="pv" data-tpic="${esc(p.src)}"${teamsPics.get(p.src) ? ` src="${teamsPics.get(p.src)}"` : ""} alt="${esc(p.alt || "picture")}">`
      : `<img class="pv${p.kind === "gif" ? " gif" : ""}" src="${esc(p.src)}" alt="${esc(p.alt || (p.kind === "gif" ? "GIF" : "picture"))}" title="${esc(p.alt ?? "")}" loading="lazy">`)).join("")
      + (m.thumbs ?? []).map((u) => `<img class="pv" src="${u}" alt="screenshot">`).join("");
    const named = KT.refsIn([text]);
    const cards = [...named.keys.map((k) => jiraCard(teamsRefs.jira.get(k))), ...named.prs.map((u) => prCard(teamsRefs.prs.get(u)))].filter(Boolean).slice(0, 3).join("");
    // Reactions per emoji: how many, by whom, the owner's among them.
    const rx = new Map();
    for (const r of m.reactions ?? []) { const e = rx.get(r.type) ?? { n: 0, mine: false, by: [] }; e.n++; e.mine ||= r.mine; if (r.by) e.by.push(r.mine ? "You" : r.by); rx.set(r.type, e); }
    const bar = mid && !m.pending ? `<div class="tm-react">${REACT.map((r) => `<button type="button" data-react="${r}" title="React with ${r}">${r}</button>`).join("")}<button type="button" data-react-more title="More">＋</button>`
      + `<button type="button" class="tm-sess" data-msession title="A Claude session on this message">Session from here</button></div>` : "";
    return `<div class="tm${mineMsg(m) ? " mine" : ""}${m.pending ? " pending" : ""}"${mid ? ` data-mid="${esc(mid)}"` : ""} title="${esc(hm(Date.parse(m.ts)))}">${bar}`
      + (text ? `<div class="tm-b">${KT.richText(text, { mentions: m.mentionsMe ?? [], refs: teamsRefs.jira })}</div>` : "")
      + (pics ? `<div class="tm-pics">${pics}</div>` : "") + cards + (m.pending ? '<span class="tm-pend">sending…</span>' : "")
      + `${rx.size ? `<div class="tm-rs">${[...rx].map(([t, e]) => `<button type="button" class="tm-r${e.mine ? " mine" : ""}" ${e.mine ? `data-unreact="${t}"` : `data-react="${t}"`} title="${esc((e.by.length ? e.by.join(", ") : `${e.n}`) + (e.mine ? " — a click takes yours back" : " — a click adds yours"))}">${t}${e.n > 1 ? ` <span>${e.n}</span>` : ""}</button>`).join("")}</div>` : ""}</div>`;
  }
  // The thread stays at its end while he reads there, whatever moves it: a message drawn, the reply cards coming in
  // under it after the message (the log's box shrinks — computed at the next draw, he no longer stood "at the end" and
  // the next message stayed hidden under the cards), a picture loading. Scrolled up, it stays where he is.
  let teamsPinned = true;
  const pinTeamsLog = () => { if (teamsPinned) { const log = $("oTLog"); log.scrollTop = log.scrollHeight; } };
  $("oTLog").addEventListener("scroll", () => { const log = $("oTLog"); teamsPinned = log.scrollHeight - log.scrollTop - log.clientHeight < 60; }, { passive: true });
  new ResizeObserver(pinTeamsLog).observe($("oTLog"));
  $("oTLog").addEventListener("load", (e) => { if (e.target.tagName === "IMG") pinTeamsLog(); }, true);
  function drawTeamsThread() {
    drawTeamsHead();
    layoutTeams();
    const log = $("oTLog");
    // Runs: one sender's messages in a row under one name, time and face; the owner's on the right.
    const runs = KT.runsOf([...teamsThreadOf(teamsSel), ...teamsSending.filter((p) => p.chatId === teamsSel)], { mine: mineMsg, who: (m) => (mineMsg(m) ? "You" : m.sender || "Unknown") });
    let day = null, h = "";
    for (const r of runs) {
      if (dayOf(r.ts) !== day) { day = dayOf(r.ts); h += `<div class="tl-day">${esc(dayLabel(r.ts))}</div>`; }
      h += `<div class="tl-run${r.mine ? " mine" : ""}">${r.mine ? "" : avatar(r.sender)}<div class="tl-rb"><div class="tl-who">${esc(r.sender)} <span>${esc(hm(Date.parse(r.ts)))}</span></div>`
        + `<div class="tl-msgs">${r.msgs.map(messageHtml).join("")}</div></div></div>`;
    }
    // Only when it changed: a GIF drawn again would start over.
    setHTML(log, h || `<div class="tl-empty">${teamsMsgs.has(teamsSel) ? "No messages in the last weeks." : "Loading…"}</div>`);
    for (const img of log.querySelectorAll("img[data-tpic]:not([src])")) {
      const src = img.dataset.tpic;
      if (teamsPics.has(src)) continue;
      teamsPics.set(src, "");
      vscode.postMessage({ type: "orbit:teamsImage", src });
    }
    pinTeamsLog();
    drawTeamsChips();
    drawTeamsCtx();
  }
  // ── What the station reads for what it shows (api/teamsTab.js): the open chat's read — its replies in the owner's
  // voice while the last message is someone else's — and its context while the column shows, each once per last
  // message; the Jira issues and pull requests its thread names. Nothing for a chat that is not on screen. ──
  const keyOfMsg = (m) => m?.id ?? m?.messageId ?? m?.ts ?? null;
  function teamsWant() {
    if (!teamsSel || !stationOpen("teams") || (device === "phone" && !$("oTeams").classList.contains("chat-open"))) return;
    const list = teamsMsgs.get(teamsSel);
    if (!list?.length) return; // its thread first
    const last = list.at(-1), key = keyOfMsg(last);
    // asked for this last message already (a failure: again after two minutes)
    const had = (st) => st && (st.busy || (st.key === key && !(st.error && Date.now() - st.at > 120_000)));
    const ins = teamsInsights.get(teamsSel);
    if (repliesDue(last) && !had(ins)) {
      teamsInsights.set(teamsSel, { key, busy: true });
      vscode.postMessage({ type: "orbit:teamsInsight", chatId: teamsSel });
    }
    const cx = teamsContexts.get(teamsSel);
    if (ctxShown() && !had(cx)) {
      teamsContexts.set(teamsSel, { key, busy: true });
      vscode.postMessage({ type: "orbit:teamsContext", chatId: teamsSel });
    }
    askRefs(list.map(textOf));
  }
  function askRefs(texts) {
    const { keys, prs } = KT.refsIn(texts), now = Date.now();
    const due = (map, k) => !map.has(k) && now - (refsAsked.get(k) ?? 0) > 120_000;
    const k2 = keys.filter((k) => due(teamsRefs.jira, k)).slice(0, 12), p2 = prs.filter((u) => due(teamsRefs.prs, u)).slice(0, 6);
    if (!k2.length && !p2.length) return;
    for (const k of [...k2, ...p2]) refsAsked.set(k, now);
    vscode.postMessage({ type: "orbit:teamsRefs", keys: k2, prs: p2 });
  }
  // The reply cards over the composer: while the last message is someone else's and not older than three days, its three
  // replies in the owner's voice, side by side, each labelled with what it does. A click or Alt+1–3 fills the composer
  // (he sends — the draft's coaching follows what he does with it); DE · EN asks them in that language, ↻ three others.
  const REPLY_DAYS = 3, REPLY_KIND = { answer: "Answer", ask: "Ask back", take: "Take it", pass: "Hand on" };
  const LANGS = [["German", "DE"], ["English", "EN"]];
  const repliesDue = (last) => !!last && !mineMsg(last) && Date.now() - Date.parse(last.ts) < REPLY_DAYS * 86_400_000;
  function drawTeamsChips() {
    const el = $("oTChips"), last = (teamsMsgs.get(teamsSel) ?? []).at(-1), st = teamsInsights.get(teamsSel);
    let h = "";
    if (repliesDue(last) && st && !teamsSending.some((p) => p.chatId === teamsSel)) {
      const ins = st.insight;
      if (st.error) h = `<div class="tl-rhead"><span class="lbl">In your voice</span><span class="wait">no replies: ${esc(st.error)}</span></div>`;
      else if (ins?.replies?.length) {
        const who = ins.incoming?.sender ?? chatName(chatOf(teamsSel)), about = ins.why || ins.topic;
        const langs = LANGS.map(([lang, short]) => `<button type="button" data-lang="${lang}"${ins.lang === lang ? ' class="on" aria-pressed="true"' : ""}${st.busy ? " disabled" : ""} title="The replies in ${lang}">${short}</button>`).join("");
        h = `<div class="tl-rhead"><span class="lbl">In your voice</span><span class="who">${st.busy ? "writing new ones…" : `${esc(who)} waits${about ? ` · <b>${esc(about)}</b>` : ""}`}</span>`
          + `<span class="tl-rlang">${langs}</span><button type="button" class="tl-ragain" data-again${st.busy ? " disabled" : ""} title="Three other replies" aria-label="Three other replies">↻</button></div>`
          + `<div class="tl-cards${st.busy ? " busy" : ""}">${ins.replies.map((r, i) => `<button type="button" class="tl-card" data-reply="${i}"${st.busy ? " disabled" : ""}>`
          + `<span class="k">${esc(REPLY_KIND[r.kind] ?? "Reply")}<i>Alt+${i + 1}</i></span><span class="tx">${esc(r.text)}</span><span class="full">${esc(r.text)}</span></button>`).join("")}</div>`;
      } else if (st.busy) h = '<div class="tl-rhead"><span class="lbl">In your voice</span><span class="wait">reading the chat…</span></div>';
    }
    el.hidden = !h;
    setHTML(el, h);
  }
  // The whole reply over its card on hover, only where its two lines cut it (measured then: a hidden station has no height).
  $("oTChips").addEventListener("mouseover", (e) => {
    const c = e.target.closest(".tl-card"), tx = c?.querySelector(".tx");
    if (tx) c.classList.toggle("cut", tx.scrollHeight > tx.clientHeight + 1);
  });
  // A reply into the composer, as a draft: sent as it is, it was right; edited, his words correct it (api/teamsTab.js
  // /teams/send's coaching).
  function takeReply(i) {
    const st = teamsInsights.get(teamsSel), r = st?.insight?.replies?.[i];
    if (!r || st.busy) return false;
    $("oTMsg").value = r.text;
    composed();
    $("oTMsg").focus();
    teamsDraftMeta = { draftReplyId: r.id, draftOriginal: r.text, draftIncoming: st.insight.incoming?.message ?? "", draftIncomingSender: st.insight.incoming?.sender ?? null };
    $("oTNote").textContent = "In your voice — edit it if you like, then send";
    return true;
  }
  // The replies asked again — in a language, or three others: the cards stay, dimmed, until the new ones come.
  function askReplies({ lang = null, again = false }) {
    const st = teamsInsights.get(teamsSel), last = (teamsMsgs.get(teamsSel) ?? []).at(-1);
    if (!st?.insight || st.busy) return;
    teamsInsights.set(teamsSel, { key: keyOfMsg(last), busy: true, insight: st.insight });
    vscode.postMessage({ type: "orbit:teamsInsight", chatId: teamsSel, lang: lang ?? st.insight.lang ?? undefined, again });
    drawTeamsChips();
  }
  // What the assistant knows about the chat, beside it: the topic, the net's facts by trust, the code, what it names,
  // the person. A section with nothing is left out.
  const TRUST_DOT = { confirmed: "confirmed", plain: "unchecked", doubtful: "doubtful" };
  const shortDate = (iso) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  function drawTeamsCtx() {
    if (!ctxShown()) return;
    const box = $("oTCtx"), c = chatOf(teamsSel), st = teamsContexts.get(teamsSel);
    const head = device === "phone" ? '<div class="tl-ctxhead"><button type="button" data-ctxclose>← Back to the chat</button></div>' : "";
    if (!c || (!st && !teamsMsgs.has(teamsSel))) { setHTML(box, `${head}<div class="wait">Open a chat to see what ${esc(Who())} knows about it.</div>`); return; }
    if (!st || st.busy) { setHTML(box, `${head}<div class="wait">${esc(Who())} reads what it knows about this chat…</div>`); return; }
    if (st.error) { setHTML(box, `${head}<div class="wait">No context: ${esc(st.error)}</div>`); return; }
    const x = st.context, parts = [];
    if (x.topic) parts.push(`<div class="tl-topic"><b>${esc(x.topic.title)}</b><span>${esc(x.topic.about)} · from the knowledge net and the atlas</span></div>`);
    if (x.facts.length) parts.push(`<section><h3>What the net knows <em>${x.facts.length} fact${x.facts.length === 1 ? "" : "s"}</em></h3>${x.facts.map((f) => `<div class="tl-fact"><i class="${esc(f.trust)}" title="${esc(TRUST_DOT[f.trust] ?? f.trust)}"></i><div><div class="tx" title="A click shows all of it">${factHTML(f.text)}</div>`
      + `<div class="src">${[f.source, f.at && shortDate(f.at), f.said].filter(Boolean).map(esc).join(" · ")}</div></div></div>`).join("")}</section>`);
    if (x.code.length) parts.push(`<section><h3>In the code</h3>${x.code.map((u) => `<div class="tl-mini" title="${esc(u.key)}"><div class="k"><span>${esc(u.where)}</span></div><div class="ttl">${esc(u.name)}</div>${u.summary ? `<div class="sub">${esc(cut(u.summary, 160))}</div>` : ""}</div>`).join("")}</section>`);
    const named = [...x.mentioned.jira.map((r) => `<div class="tl-mini"${r.url ? ` data-href="${esc(r.url)}"` : ""}><div class="k"><span>${esc(r.key)}</span>${r.status ? `<span class="tm-st ${KT.statusTone(r)}">${esc(r.status)}</span>` : ""}</div>${r.title ? `<div class="ttl">${esc(r.title)}</div>` : ""}</div>`),
      ...x.mentioned.prs.map((p) => `<div class="tl-mini" data-href="${esc(p.url)}"><div class="k"><span>PR #${esc(p.number)}</span><span>${prPills(p)}</span></div><div class="ttl">${esc(p.title)}</div>${prSessionButton(p)}</div>`)];
    if (named.length) parts.push(`<section><h3>Mentioned here</h3>${named.join("")}</section>`);
    const p = x.person;
    if (p) {
      const oneOnOne = c.isGroup ? teamsChats.find((o) => !o.isGroup && KT.nameKey(chatName(o)) === KT.nameKey(p.name)) : null;
      const line = [p.role, p.owns?.length ? `owns ${p.owns.join(", ")}` : null].filter(Boolean).join(" · ");
      const stats = (p.commitsWeek ? `<span><b>${p.commitsWeek}</b> commit${p.commitsWeek === 1 ? "" : "s"} this week</span>` : "")
        + (p.openCount ? `<span title="${esc(p.openTickets.map((t) => `${t.key} ${t.title}`).join("\n"))}"><b>${p.openCount}</b> open ticket${p.openCount === 1 ? "" : "s"}</span>` : "")
        + (oneOnOne ? `<span>last 1:1 · ${esc(listWhen(oneOnOne.lastTs))}</span>` : "");
      if (line || stats) parts.push(`<section><h3>${esc(p.name)}</h3><div class="tl-person">${avatar(p.name, "lg")}<b>${esc(p.name)}</b><span>${esc(line || (c.isGroup ? "wrote last here" : "1:1"))}</span></div>${stats ? `<div class="tl-stats">${stats}</div>` : ""}</section>`);
    }
    setHTML(box, head + (parts.join("") || `<div class="wait">${esc(Who())} knows nothing more about this chat.</div>`));
  }
  $("oTChips").addEventListener("click", (e) => {
    const b = e.target.closest("[data-reply], [data-lang], [data-again]");
    if (!b || b.disabled) return;
    if (b.dataset.reply != null) takeReply(Number(b.dataset.reply));
    else if (b.dataset.lang) { if (!b.classList.contains("on")) askReplies({ lang: b.dataset.lang }); }
    else askReplies({ again: true });
  });
  // Alt+1–3 takes a reply while the Teams station shows its cards — also from the composer.
  document.addEventListener("keydown", (e) => {
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !/^[1-3]$/.test(e.key) || !stationOpen("teams") || $("oTChips").hidden) return;
    if (takeReply(Number(e.key) - 1)) e.preventDefault();
  });
  // A fact as the notes write it: its **bold** and `code` drawn, nothing else (escaped first, so no markup of its own).
  const factHTML = (t) => esc(t).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/`([^`\n]+)`/g, "<code>$1</code>");
  // ── A Claude session from the chat (api/teamsTab.js /teams/session-draft, /teams/session-brief): the head's Session, a
  // pull request's "Review in a session", a message's "Session from here". The popover offers the task and the
  // repository Kepler thinks it belongs to; Start (Enter) has the host start it as New session does and the page goes
  // into its chat; Esc closes the popover and nothing else. A failure stays in the popover. ──
  let sess = null; // { ask, chatId, pr, messageId, typed, busy }
  function openSession({ pr = null, messageId = null } = {}) {
    if (!teamsSel) return;
    sess = { ask: `s${Date.now().toString(36)}`, chatId: teamsSel, pr, messageId, typed: false, busy: false };
    const el = $("oTSess");
    el.innerHTML = `<div class="ov" data-sessbg><div class="ovbox" role="dialog" aria-modal="true" aria-label="Start a Claude session">`
      + `<div class="ovhead"><span class="ovt">${pr ? "Review in a session" : "Start a session"}</span><button type="button" class="ib bare" data-sessclose aria-label="Close (Esc)" title="Close (Esc)">×</button></div>`
      + `<div class="ovbody"><label>Task<textarea id="oTSessTask" rows="5" placeholder="Reading the chat…"></textarea></label>`
      + `<label>Repository<select id="oTSessRepo" disabled><option value="">Reading…</option></select></label>`
      + `<p class="hint">The chat's last 40 messages go along, as data${pr ? ", and the pull request's facts" : ""}. It starts on your last model, effort and mode. Enter starts, Shift+Enter is a new line.</p></div>`
      + `<div class="ovfoot"><span class="err" id="oTSessErr"></span><button type="button" class="btn" data-sessclose>Cancel</button><button type="button" class="btn primary" data-sessgo disabled>Start</button></div></div></div>`;
    el.hidden = false;
    $("oTSessTask").addEventListener("input", () => { if (sess) sess.typed = true; });
    $("oTSessTask").focus();
    vscode.postMessage({ type: "orbit:teamsSessionDraft", ask: sess.ask, chatId: teamsSel, pr, messageId });
  }
  function closeSession() {
    sess = null;
    $("oTSess").hidden = true;
    $("oTSess").innerHTML = "";
  }
  function startSession() {
    if (!sess || sess.busy) return;
    const task = $("oTSessTask").value.trim();
    if (!task) { $("oTSessErr").textContent = "Say what the session should do."; return; }
    sess.busy = true;
    const go = $("oTSess").querySelector("[data-sessgo]");
    go.disabled = true;
    go.textContent = "Starting…";
    $("oTSessErr").textContent = "";
    vscode.postMessage({ type: "orbit:teamsSession", ask: sess.ask, chatId: sess.chatId, task, repo: $("oTSessRepo").value || null, messageId: sess.messageId, pr: sess.pr });
  }
  function onSession(m) {
    if (!sess || m.ask !== sess.ask) return; // one closed meanwhile, or another's
    if (m.type === "orbit:teamsSessionStarted") { closeSession(); return; }
    const err = $("oTSessErr"), go = $("oTSess").querySelector("[data-sessgo]");
    if (m.type === "orbit:teamsSessionFailed") { sess.busy = false; go.disabled = false; go.textContent = "Start"; err.textContent = `Not started: ${m.error}`; return; }
    // the draft: the task (unless he typed already), the checkouts, the likely one
    if (m.error) { err.textContent = `No draft: ${m.error}`; go.disabled = false; $("oTSessRepo").disabled = false; $("oTSessRepo").innerHTML = '<option value="">None — the first repository folder</option>'; return; }
    const d = m.draft, box = $("oTSessTask"), sel = $("oTSessRepo");
    if (!sess.typed) { box.value = d.task; box.placeholder = "What should the session do?"; }
    sel.innerHTML = '<option value="">None — the first repository folder</option>'
      + d.repos.map((r) => `<option value="${esc(r.path)}"${r.path === d.repo ? " selected" : ""} title="${esc(r.path)}">${esc(r.label)}</option>`).join("");
    sel.disabled = false;
    go.disabled = false;
  }
  $("oTSess").addEventListener("click", (e) => {
    if (e.target.closest("[data-sessgo]")) { startSession(); return; }
    if (e.target.closest("[data-sessclose]") || e.target.hasAttribute?.("data-sessbg")) closeSession();
  });
  $("oTSess").addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeSession(); return; }
    if (e.key === "Enter" && !e.shiftKey && (e.target.id === "oTSessTask" || e.target.id === "oTSessRepo")) { e.preventDefault(); startSession(); }
  });
  $("oTCtx").addEventListener("click", (e) => {
    const prs = e.target.closest("[data-prsession]");
    if (prs) { openSession({ pr: prs.dataset.prsession }); return; }
    if (e.target.closest("[data-ctxclose]")) { teamsCtxPhone = false; layoutTeams(); drawTeamsHead(); return; }
    const fact = e.target.closest(".tl-fact .tx");
    if (fact) { fact.classList.toggle("open"); return; }
    const a = e.target.closest("[data-href]");
    if (a) vscode.postMessage({ type: "openLink", url: a.dataset.href });
  });
  function drawStation() {
    const st = $("oStation"), n = teamsNeed();
    st.hidden = !teamsChats.length;
    st.classList.toggle("need", n > 0);
    st.querySelector(".o-badge").hidden = !n;
    if (st.querySelector(".o-badge").textContent !== String(n)) st.querySelector(".o-badge").textContent = n; // each push: a repaint of the sky's corner
    st.title = n ? `Teams: ${n} ${n === 1 ? "chat waits" : "chats wait"} for your answer` : "Teams";
    const bl = $("oBlStation");
    bl.hidden = !blOn;
    if (bl.querySelector(".o-n").textContent !== blMark) bl.querySelector(".o-n").textContent = blMark;
    bl.title = blMark ? `Backlog: ${blMark}` : "Backlog";
  }
  // The Teams pane, on a chat (else the one open last, else the latest that waits for nothing): what waits is in the
  // stories, not opened (and so read) unasked.
  function zoomTeams(chatId, from) {
    const latest = teamsChats.slice().sort((a, b) => b.lastTs.localeCompare(a.lastTs)), first = latest.find((c) => !teamsWaits(c)) ?? latest[0];
    // the zoom first, from the card while it stands: opened, the chat is read and its card goes
    zoomIn({ key: "teams", station: "teams" }, from);
    // The phone: the list first, a chat when one is asked for (its own screen); touch: no keyboard unasked.
    if (device === "phone") { if (chatId) openTeamsChat(chatId); else { $("oTeams").classList.remove("chat-open"); drawTeamsList(); } return; }
    pickChat(chatId ?? teamsSel ?? first?.chatId ?? null);
    if (!device && !restoring) setTimeout(() => $("oTMsg").focus(), reduce ? 0 : 460); // not when the desk reopens it
  }
  // The phone's Teams: a chat over the list, Back to the list.
  function openTeamsChat(id) { pickChat(id); $("oTeams").classList.add("chat-open"); reportChrome(); teamsWant(); }
  const closeTeamsChat = () => { $("oTeams").classList.remove("chat-open"); teamsCtxPhone = false; layoutTeams(); closePicker(); document.activeElement?.blur?.(); drawTeamsList(); reportChrome(); };
  function pickChat(id) {
    if (teamsSel !== id) { teamsDraftMeta = null; $("oTNote").textContent = ""; teamsImages = []; drawTray(); closePicker(); if (sess) closeSession(); teamsPinned = true; $("oTHead").classList.remove("more"); }
    teamsSel = id;
    save();
    const c = chatOf(id);
    if (c) { teamsSeen[id] = c.lastTs; vscode.postMessage({ type: "orbit:teamsOpen", chatId: id, ts: c.lastTs }); }
    drawTeamsList();
    drawTeamsThread();
    teamsWant();
    show();
  }
  // Screenshots pasted (or dropped) into the composer go with the text as pictures (≤ 6, the endpoint's limit).
  let teamsImages = [];
  function addTeamsImage(file) {
    if (!/^image\//.test(file?.type ?? "") || teamsImages.length >= 6) return;
    const r = new FileReader();
    r.onload = () => {
      const url = String(r.result);
      teamsImages.push({ type: file.type, name: file.name || `screenshot-${teamsImages.length + 1}.png`, url, data: url.slice(url.indexOf(",") + 1) });
      drawTray();
    };
    r.readAsDataURL(file);
  }
  function drawTray() {
    $("oTTray").innerHTML = teamsImages.map((img, i) => `<span class="tt"><img src="${img.url}" alt="screenshot ${i + 1}" data-tview><button type="button" data-trm="${i}" aria-label="Remove the screenshot">×</button></span>`).join("");
    $("oTTray").hidden = !teamsImages.length;
  }
  function teamsSend() {
    const box = $("oTMsg"), text = box.value.trim(), images = teamsImages;
    if ((!text && !images.length) || !teamsSel) return;
    teamsSending.push({ chatId: teamsSel, ts: new Date().toISOString(), message: text, thumbs: images.map((i) => i.url), images, action: "manual-reply", pending: true });
    vscode.postMessage({ type: "orbit:teamsSend", chatId: teamsSel, text, draft: teamsDraftMeta, images: images.map(({ type, name, data }) => ({ type, name, data })) });
    teamsImages = [];
    drawTray();
    box.value = "";
    composed();
    teamsDraftMeta = null;
    $("oTNote").textContent = "";
    teamsPinned = true; // what he sent, in sight
    drawTeamsThread();
  }
  $("oTList").addEventListener("click", (e) => {
    const chip = e.target.closest("[data-tchip-t]");
    if (chip) { teamsChip = chip.dataset.tchipT; save(); drawTeamsList(); $("oTList").scrollTop = 0; return; }
    if (e.target.closest("[data-newgroup]")) { editGroupName(null); return; }
    const del = e.target.closest("[data-del]");
    if (del) { teamsGroups = teamsGroups.filter((g) => g.id !== del.dataset.del); saveGroups(); drawTeamsList(); return; }
    const ren = e.target.closest("[data-ren]");
    if (ren) { editGroupName(ren.dataset.ren); return; }
    const head = e.target.closest("[data-toggle]");
    if (head) { const g = teamsGroups.find((x) => x.id === head.dataset.toggle); if (g) { g.open = g.open === false; saveGroups(); drawTeamsList(); } return; }
    const b = e.target.closest("[data-chat]");
    if (b && device === "phone") openTeamsChat(b.dataset.chat);
    else if (b) { pickChat(b.dataset.chat); if (!device) $("oTMsg").focus(); }
  });
  // A story: its chat opened (the phone: its own screen). A wheel scrolls the row sideways.
  $("oTStories").addEventListener("click", (e) => {
    const b = e.target.closest("[data-story]");
    if (!b) return;
    if (device === "phone") openTeamsChat(b.dataset.story);
    else { pickChat(b.dataset.story); if (!device) $("oTMsg").focus(); }
  });
  $("oTStories").addEventListener("wheel", (e) => {
    if (!e.deltaY || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    e.preventDefault();
    e.currentTarget.scrollLeft += e.deltaY;
  }, { passive: false });
  $("oTList").addEventListener("dblclick", (e) => { const r = e.target.closest("[data-rename]"); if (r) { e.preventDefault(); editGroupName(r.dataset.rename); } });
  // Dragged: a chat — into a group, onto a chat in one (its place: before it, or after it in its lower half), back under
  // Chats — or a group by its head, before another (or last, on Chats).
  let dragGroup = null;
  const marks = () => $("oTList").querySelectorAll(".drop, .drop-before, .drop-after");
  const clearMarks = () => { for (const x of marks()) x.classList.remove("drop", "drop-before", "drop-after"); };
  $("oTList").addEventListener("dragstart", (e) => {
    const gh = e.target.closest?.("header[data-toggle]"), b = e.target.closest?.("[data-chat]");
    if (gh) dragGroup = gh.dataset.toggle;
    else if (b) dragChat = b.dataset.chat;
    else return;
    listBusy = true;
    e.dataTransfer.setData("text/plain", dragGroup ?? dragChat);
    e.dataTransfer.effectAllowed = "move";
    (gh?.closest(".tl-sec") ?? b).classList.add("dragging");
  });
  // Where a drop lands: [group section, the chat it is dropped on and whether after it].
  function dropAt(e) {
    const sec = e.target.closest?.("[data-drop]");
    if (!sec) return null;
    const onChat = dragChat && sec.dataset.drop ? e.target.closest("[data-chat]") : null;
    const after = onChat ? e.clientY > onChat.getBoundingClientRect().top + onChat.offsetHeight / 2 : false;
    return { sec, onChat: onChat && onChat.dataset.chat !== dragChat ? onChat : null, after };
  }
  $("oTList").addEventListener("dragover", (e) => {
    const at = (dragChat || dragGroup) && dropAt(e);
    if (!at) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    clearMarks();
    if (dragGroup) at.sec.classList.add(at.sec.dataset.drop && at.sec.dataset.drop !== dragGroup ? "drop-before" : "drop-after");
    else if (at.onChat) at.onChat.classList.add(at.after ? "drop-after" : "drop-before");
    else at.sec.classList.add("drop");
  });
  $("oTList").addEventListener("drop", (e) => {
    const at = (dragChat || dragGroup) && dropAt(e);
    if (!at) return;
    e.preventDefault();
    const to = at.sec.dataset.drop;
    if (dragGroup) {
      const moving = teamsGroups.find((g) => g.id === dragGroup);
      if (!moving || to === dragGroup) return;
      teamsGroups = teamsGroups.filter((g) => g !== moving);
      const i = to ? teamsGroups.findIndex((g) => g.id === to) : -1;
      teamsGroups.splice(i < 0 ? teamsGroups.length : i, 0, moving);
    } else {
      for (const g of teamsGroups) g.chats = g.chats.filter((id) => id !== dragChat);
      const g = teamsGroups.find((x) => x.id === to); // none: back under Chats
      if (g) {
        const i = at.onChat ? g.chats.indexOf(at.onChat.dataset.chat) : -1;
        g.chats.splice(i < 0 ? g.chats.length : i + (at.after ? 1 : 0), 0, dragChat);
        g.open = true;
      }
    }
    saveGroups();
  });
  $("oTList").addEventListener("dragend", () => { dragChat = null; dragGroup = null; listBusy = false; clearMarks(); drawTeamsList(); });
  $("oTLog").addEventListener("click", (e) => {
    // a session: a pull request's review (its card opens it on a click elsewhere), or the message the bar is on
    const prs = e.target.closest("[data-prsession]");
    if (prs) { openSession({ pr: prs.dataset.prsession }); return; }
    const ms = e.target.closest("[data-msession]")?.closest("[data-mid]");
    if (ms) { openSession({ messageId: ms.dataset.mid }); return; }
    const a = e.target.closest("[data-href]");
    if (a) { e.preventDefault(); vscode.postMessage({ type: "openLink", url: a.dataset.href }); return; }
    const rb = e.target.closest("[data-react], [data-react-more], [data-unreact]"), mid = rb?.closest("[data-mid]")?.dataset.mid;
    if (rb && mid) {
      if (rb.dataset.unreact) react(mid, rb.dataset.unreact, true);
      else if (rb.hasAttribute("data-react-more")) openPicker({ mid });
      else react(mid, rb.dataset.react, (teamsMsgs.get(teamsSel) ?? []).find((x) => midOf(x) === mid)?.reactions?.some((x) => x.mine && x.type === rb.dataset.react));
      return;
    }
    const img = e.target.closest("img.pv");
    if (img?.src) window.keplerChat?.showPicture(img.src);
  });
  $("oTMsg").addEventListener("paste", (e) => {
    const files = [...(e.clipboardData?.items ?? [])].filter((i) => i.kind === "file" && /^image\//.test(i.type)).map((i) => i.getAsFile()).filter(Boolean);
    if (!files.length) return;
    e.preventDefault();
    files.forEach(addTeamsImage);
  });
  const tcomp = $("oTMsg").closest(".tl-comp");
  tcomp.addEventListener("dragover", (e) => { if ([...(e.dataTransfer?.types ?? [])].includes("Files")) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; } });
  tcomp.addEventListener("drop", (e) => {
    const files = [...(e.dataTransfer?.files ?? [])].filter((f) => /^image\//.test(f.type));
    if (!files.length) return;
    e.preventDefault();
    files.forEach(addTeamsImage);
  });
  $("oTTray").addEventListener("click", (e) => {
    const rm = e.target.closest("[data-trm]");
    if (rm) { teamsImages.splice(Number(rm.dataset.trm), 1); drawTray(); return; }
    const v = e.target.closest("[data-tview]");
    if (v) window.keplerChat?.showPicture(v.src);
  });
  $("oTEmoji").addEventListener("click", (e) => { e.stopPropagation(); if ($("oTPick").hidden || pickFor !== "compose") openPicker("compose"); else closePicker(); });
  $("oTPick").addEventListener("click", (e) => {
    e.stopPropagation();
    const b = e.target.closest("[data-emo]");
    if (!b) return;
    if (pickFor === "compose") insertAtCaret(b.dataset.emo);
    else if (pickFor?.mid) react(pickFor.mid, b.dataset.emo, false);
    closePicker();
  });
  document.addEventListener("click", (e) => { if (!$("oTPick").hidden && !e.target.closest("#oTPick, [data-react-more]")) closePicker(); });
  $("oTMsg").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); teamsSend(); } });
  // What the composer holds: while he writes himself (or took a reply in), the reply cards step aside on the phone — the
  // keyboard leaves room for the chat or the cards, not both —, and there the field grows with its lines, up to five.
  function composed() {
    const box = $("oTMsg");
    box.closest(".tl-comp").classList.toggle("typing", !!box.value.trim());
    if (device === "phone") { box.style.height = "0px"; box.style.height = `${Math.max(40, Math.min(120, box.scrollHeight + 2))}px`; } // from nothing: "auto" would measure its two rows
  }
  $("oTMsg").addEventListener("input", composed);
  $("oTSend").addEventListener("click", teamsSend);
  $("oTHead").addEventListener("click", (e) => {
    // The phone's ⋯: the head's buttons under it; any of them, or back, folds them away again.
    if (e.target.closest("[data-tmore]")) { $("oTHead").classList.toggle("more"); return; }
    $("oTHead").classList.remove("more");
    if (e.target.closest("[data-tback]")) { closeTeamsChat(); return; }
    if (e.target.closest("[data-tsession]")) { openSession(); return; }
    // Context: what the assistant knows beside the chat — on or off (the PC keeps the choice), on the phone over it.
    if (e.target.closest("[data-ctx]")) {
      if (device === "phone") teamsCtxPhone = !teamsCtxPhone;
      else { teamsCtxPref = !ctxShown(); save(); }
      layoutTeams();
      drawTeamsHead();
      drawTeamsCtx();
      teamsWant();
      return;
    }
    const c = chatOf(teamsSel);
    if (e.target.closest("[data-remove]") && c) vscode.postMessage({ type: "orbit:teamsRemove", chatId: c.chatId, name: chatName(c), group: !!c.isGroup });
    if (e.target.closest("[data-mute]") && c) teamsMute(c);
  });
  // Muted or heard again: at once here (the chats' next read from Teams takes seconds), Kepler keeps it.
  function teamsMute(c) {
    c.muted = !c.muted;
    vscode.postMessage({ type: "orbit:teamsMute", chatId: c.chatId, muted: c.muted });
    onTeams({ type: "orbit:teams", chats: teamsChats });
    drawTeamsThread();
  }
  $("oTDraft").addEventListener("click", () => {
    if (!teamsSel) return;
    $("oTDraft").disabled = true;
    $("oTNote").textContent = `${Who()} writes a draft…`;
    vscode.postMessage({ type: "orbit:teamsDraft", chatId: teamsSel });
  });
  $("oStation").addEventListener("click", () => zoomTeams(null, $("oStation")));
  function onTeams(m) {
    switch (m.type) {
      case "orbit:teams":
        teamsChats = m.chats ?? [];
        drawStation();
        reportChrome(); // the app's Teams tab: only with chats
        show();
        if (stationOpen("teams")) drawTeamsList();
        settingsStation.render(); // its muted chats
        if (!restored && focused === "teams" && teamsChats.length) { restored = true; zoomTeams(teamsSel); }
        deskRestore();
        break;
      case "orbit:teamsThread":
        teamsMsgs.set(m.chatId, m.messages ?? []);
        // a pending message stays until the thread has it
        teamsSending = teamsSending.filter((p) => !(p.chatId === m.chatId && (m.messages ?? []).some((x) => mineMsg(x) && (x.message || "").trim() === p.message))
          && Date.now() - Date.parse(p.ts) < 120_000);
        if (m.chatId === teamsSel) { drawTeamsThread(); teamsWant(); }
        break;
      case "orbit:teamsSendFailed": {
        const lost = teamsSending.find((p) => p.chatId === m.chatId && p.message === m.text);
        teamsSending = teamsSending.filter((p) => p !== lost);
        if (m.chatId === teamsSel && !$("oTMsg").value.trim()) { $("oTMsg").value = m.text; composed(); }
        if (m.chatId === teamsSel && lost?.images?.length && !teamsImages.length) { teamsImages = lost.images; drawTray(); }
        drawTeamsThread();
        break;
      }
      // The read of a chat (its reply chips) and its context: kept for the last message they were asked at.
      case "orbit:teamsInsight":
      case "orbit:teamsContext": {
        const map = m.type === "orbit:teamsInsight" ? teamsInsights : teamsContexts, prev = map.get(m.chatId), asked = prev?.key ?? null;
        // Replies asked again that failed: the ones shown stay, the note says why.
        if (m.error && prev?.insight) {
          map.set(m.chatId, { key: asked, insight: prev.insight });
          if (m.chatId === teamsSel) $("oTNote").textContent = `No other replies: ${m.error}`;
        }
        // A read ahead was asked with no key: the insight names the last message it read.
        else map.set(m.chatId, m.error ? { key: asked, error: m.error, at: Date.now() } : { key: m.insight?.key ?? asked, [m.type === "orbit:teamsInsight" ? "insight" : "context"]: m.insight ?? m.context });
        if (m.chatId !== teamsSel) break;
        drawTeamsChips();
        drawTeamsCtx();
        teamsWant(); // a message came while it was read: that one next
        break;
      }
      case "orbit:teamsRefs": {
        if (m.failed) break; // asked again in a while (refsAsked)
        let named = false;
        for (const [k, r] of Object.entries(m.jira ?? {})) { teamsRefs.jira.set(k, r); named ||= !!r; }
        for (const [u, r] of Object.entries(m.prs ?? {})) { teamsRefs.prs.set(u, r); named ||= !!r; }
        if (named && stationOpen("teams")) drawTeamsThread();
        break;
      }
      // Hidden or left (the owner's word, the extension's modal): off the list at once; a left chat out of the owner's groups too.
      case "orbit:teamsGone": {
        teamsChats = teamsChats.filter((c) => c.chatId !== m.chatId);
        if (m.left) { for (const g of teamsGroups) g.chats = g.chats.filter((id) => id !== m.chatId); saveGroups(); }
        if (teamsSel === m.chatId) {
          teamsSel = null;
          const next = teamsChats.find(teamsWaits) ?? teamsChats[0];
          if (next) pickChat(next.chatId); else { drawTeamsList(); drawTeamsThread(); }
        } else drawTeamsList();
        show();
        break;
      }
      case "orbit:teamsGroups":
        teamsGroups = (m.groups ?? []).map((g) => ({ ...g, chats: Array.isArray(g.chats) ? g.chats : [] }));
        drawTeamsList();
        break;
      case "orbit:teamsDraft":
        $("oTDraft").disabled = false;
        if (m.chatId !== teamsSel) break;
        if (m.error) { $("oTNote").textContent = `No draft: ${m.error}`; break; }
        $("oTMsg").value = m.draft;
        composed();
        $("oTMsg").focus();
        teamsDraftMeta = { draftReplyId: m.draftReplyId, draftOriginal: m.draft, draftIncoming: m.incoming?.message ?? "", draftIncomingSender: m.incoming?.sender ?? null };
        $("oTNote").textContent = `The draft to ${m.incoming?.sender ?? "the last message"} — edit it, then send`;
        break;
      case "orbit:teamsImage":
        teamsPics.set(m.src, m.data);
        for (const img of document.querySelectorAll("img[data-tpic]")) if (img.dataset.tpic === m.src) { if (m.data) img.src = m.data; else img.remove(); }
        break;
    }
  }

  // ── the Backlog: a station like Teams — Kepler's own backlog as the Kepler view's tab draws it
  // (media/backlog.js), in a pane; the extension loads the board (every 15 s while it shows, every minute else for the
  // station's mark) and runs the edits. Only where Kepler has its backlog enabled. Its filters are kept over reloads. ──
  let blOn = false, blMark = "";
  const blKept = () => vscode.getState()?.backlog ?? {};
  const backlog = mountBacklog({
    root: $("oBlBoard"), sheet: $("oBlSheet"), overlay: $("oBlEpic"),
    post: (m) => vscode.postMessage({ ...m, type: `orbit:${m.type}` }),
    state: blKept(),
    keep: (patch) => vscode.setState({ ...(vscode.getState() ?? {}), backlog: { ...blKept(), ...patch } }),
    active: () => stationOpen("backlog"),
    onCount: (mark) => { blMark = mark; drawStation(); },
  });
  function zoomBacklog(from) {
    zoomIn({ key: "backlog", station: "backlog" }, from);
    vscode.postMessage({ type: "orbit:backlogOpen" });
    backlog.render();
  }
  $("oBlStation").addEventListener("click", () => zoomBacklog($("oBlStation")));

  function onBacklog(m) {
    if (m.type === "orbit:board" && blOn !== m.data.enabled) {
      blOn = m.data.enabled;
      reportChrome(); // the app's Backlog tab: only with a board
      if (!blOn && stationOpen("backlog")) { if (docked()) deskStationClose("backlog"); else zoomOut(); }
      drawStation();
      if (railShown()) drawRail();
    }
    backlog.receive({ ...m, type: m.type.slice("orbit:".length) });
    if (!restored && focused === "backlog" && blOn) { restored = true; zoomBacklog(); }
    deskRestore();
  }

  // ── Kepler himself, to talk to ("we have nothing in the orbit to chat with Kepler" — the orbit took
  // the dashboard's place on the PC): a bar at the stage's bottom, always there (Ctrl+Space focuses it: VS Code's Ctrl+J
  // is its panel, the browsers' their downloads), and the owner's thread — the dashboard's, dashboard:owner — folding open above
  // it while the bar has the focus or he answers, away again on a click elsewhere or Esc. Its last 40 items load on the
  // first opening (orbit:keplerHistory; the host's ask still under way comes with them). Enter sends (orbit:keplerAsk,
  // /api/ask-deep in the host), Shift+Enter is a new line, pasted or dropped screenshots go along (≤ 6); the owner's tools show as
  // chips while he works, the owner's words stream in the chat's markdown (session.js md); each of the owner's messages can be read
  // aloud (orbit:keplerSpeak → /api/speak; played as session.js plays a turn's readout, the phone's player unlocked by a
  // silent WAV in the click). What he says on the owner's own comes in while the orbit shows (orbit:keplerProactive), set apart.
  // The mic: Kepler records on the PC (orbit:keplerDictate, as a chat's composer); on the phone its own recognizer.
  // Nothing of it moves at rest. ──
  const akRoot = $("oAsk"), akPanel = $("oAkPanel"), akLog = $("oAkLog"), akMsg = $("oAkMsg"), akMic = $("oAkMic"), akSendB = $("oAkSend");
  const AK_MAX_IMAGES = 6;
  let akItems = [], akLoaded = false, akLoading = false, akBusy = null, akUnread = 0, akImages = [], akN = 0;
  const akNodes = new Map(); // item key → its element in the log
  // His tools as he calls them, by the system they reach (the dashboard's chips): Jira…, Memory…, else the tool's name.
  const TOOL_WORDS = [[/jira/i, "Jira"], [/confluence/i, "Confluence"], [/jenkins/i, "Jenkins"], [/azure|kql|containerapp/i, "Azure"], [/github|workflow/i, "GitHub"],
    [/teams/i, "Teams"], [/calendar|event/i, "Calendar"], [/mail/i, "Mail"], [/atlas/i, "Atlas"], [/repo|^(read|grep|glob)$/i, "Code"],
    [/memory|insight|entity|recallpast|knowledge/i, "Memory"], [/spotify|music|radio/i, "Music"], [/session/i, "Sessions"], [/^web/i, "Web"], [/bash|powershell/i, "Shell"]];
  const toolWord = (name) => { const bare = String(name ?? "").replace(/^mcp__.+?__/, ""); return TOOL_WORDS.find(([re]) => re.test(bare))?.[1] ?? bare; };
  function toolChips(it) {
    const runs = [];
    for (const t of it.tools ?? []) {
      const w = toolWord(t.name), last = runs.at(-1);
      if (last?.w === w) { last.n++; last.detail = t.detail; } else runs.push({ w, n: 1, detail: t.detail });
    }
    return runs.map((r, i) => `<span class="ak-tool${it.state === "streaming" && i === runs.length - 1 ? " on" : ""}" title="${esc(r.detail ?? "")}">${esc(r.w)}${r.n > 1 ? ` ×${r.n}` : ""}${it.state === "streaming" && i === runs.length - 1 ? "…" : ""}</span>`).join("");
  }
  const whenOf = (ts) => (ts ? new Date(ts).toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" }) : "");
  // The assistant's pictures (a sketch it drew): its server's paths, each asked of the host once (orbit:keplerPicture)
  // and kept as a data URL; null while it comes, false when it did not.
  const akPics = new Map();
  function akPicsHTML(it) {
    const pics = (it.pictures ?? []).map((p) => {
      if (!akPics.has(p.url)) { akPics.set(p.url, null); vscode.postMessage({ type: "orbit:keplerPicture", src: p.url }); }
      const data = akPics.get(p.url), alt = esc(p.caption || "picture");
      return data ? `<img src="${data}" alt="${alt}" title="${alt}" data-akview>`
        : `<span class="ak-pic-wait">${data === false ? "The picture did not load" : "Loading the picture…"}</span>`;
    }).join("");
    return pics ? `<div class="ak-pics">${pics}</div>` : "";
  }
  function akHTML(it) {
    if (it.from === "owner") {
      const pics = (it.images ?? []).map((src, i) => `<img src="${src}" alt="screenshot ${i + 1}" data-akview>`).join("");
      return `${pics ? `<div class="ak-pics">${pics}</div>` : ""}${it.text ? `<div class="ak-b">${esc(it.text)}</div>` : ""}`;
    }
    const head = it.from === "proactive" ? `<div class="ak-lb">On his own${it.severity && it.severity !== "info" ? ` · ${esc(it.severity)}` : ""} · ${esc(whenOf(it.ts))}</div>` : "";
    const chips = it.tools?.length ? `<div class="ak-tools">${toolChips(it)}</div>` : "";
    const body = it.text ? `<div class="md">${window.keplerChat.md(it.text)}</div>`
      : it.state === "streaming" ? `<div class="ak-wait">${it.tools?.length ? "Working…" : `${esc(Who())} is on it…`}</div>` : "";
    const err = it.state === "error" ? `<div class="ak-err">${esc(it.error)}</div>` : "";
    const foot = it.state === "streaming" || !it.text ? "" : `<div class="ak-foot">${akSayHTML(it.key)}${it.deep ? '<span class="ak-deep" title="Deep work: a turn with his repos and tools">deep</span>' : ""}</div>`;
    return head + chips + body + akPicsHTML(it) + err + foot;
  }
  // One item drawn (made, or its content again); stuck to the end while he reads there.
  function akDraw(it) {
    const atEnd = akLog.scrollHeight - akLog.scrollTop - akLog.clientHeight < 48;
    let el = akNodes.get(it.key);
    if (!el) {
      el = document.createElement("div");
      el.dataset.key = it.key;
      akNodes.set(it.key, el);
      akLog.append(el);
    }
    el.className = `ak-e ${it.from}${it.state === "error" ? " bad" : ""}`;
    el.title = whenOf(it.ts);
    setHTML(el, akHTML(it));
    if (it.state !== "streaming") window.keplerChat?.drawDiagrams(el);
    if (atEnd) akLog.scrollTop = akLog.scrollHeight;
  }
  function akDrawAll() {
    akNodes.clear();
    akLog.textContent = "";
    if (!akItems.length) akLog.innerHTML = `<div class="ak-empty">${akLoading ? "Loading the thread…" : "Nothing said yet. Ask him anything — Enter sends."}</div>`;
    akItems.forEach(akDraw);
    akLog.scrollTop = akLog.scrollHeight;
  }
  // A streaming reply redraws at most every 100 ms.
  const akDirty = new Set();
  let akTimer = 0;
  function akSoon(it) {
    akDirty.add(it);
    akTimer ||= setTimeout(() => { akTimer = 0; for (const x of akDirty) akDraw(x); akDirty.clear(); }, 100);
  }
  function akDrawBar() {
    akRoot.classList.toggle("busy", !!akBusy);
    akSendB.disabled = !!akBusy;
    akSendB.title = akBusy ? `${Who()} is answering` : "Send (Enter)";
    const n = $("oAkNew");
    n.hidden = !akUnread || !akPanel.hidden;
    n.textContent = `${akUnread} new`;
  }
  function akFold(open) {
    if (open === !akPanel.hidden) return;
    akPanel.hidden = !open;
    akRoot.classList.toggle("open", open);
    if (open) {
      akUnread = 0;
      if (!akLoaded && !akLoading) { akLoading = true; vscode.postMessage({ type: "orbit:keplerHistory" }); }
      akDrawAll();
    }
    akDrawBar();
  }
  function akLeave() {
    akFold(false);
    if (akRoot.contains(document.activeElement)) document.activeElement.blur();
  }
  akRoot.addEventListener("focusin", () => akFold(true));
  // A click elsewhere folds it away — not while he answers, nor the lightbox's own (a screenshot shown large).
  document.addEventListener("pointerdown", (e) => {
    if (akPanel.hidden || akBusy || akRoot.contains(e.target) || e.target.closest?.(".lightbox")) return;
    akFold(false);
  });
  // Esc in the bar or the panel — or with nothing focused while the panel is open — is the bar's: a dictation thrown
  // away, else the panel folds and the field is left. Taken in the capture, so it never reaches the orbit's keys or a
  // chat's (there it would zoom out, or stop a session's turn); the lightbox's own first (a screenshot shown large).
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || window.keplerChat?.pictureOpen?.()) return;
    if (!akRoot.contains(e.target) && (akPanel.hidden || (e.target !== document.body && e.target !== document.documentElement))) return;
    e.preventDefault();
    e.stopPropagation();
    if (akDictation === "recording") akDictate("cancel");
    else akLeave();
  }, true);
  akMsg.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); e.stopPropagation(); akSend(); } });
  // Ctrl+Space, anywhere in the orbit: to the bar, or — there already — back out. Stopped here, so VS Code's webview hands
  // it on to nothing.
  document.addEventListener("keydown", (e) => {
    if (e.code !== "Space" || !e.ctrlKey || e.altKey || e.shiftKey || e.metaKey) return;
    e.preventDefault();
    e.stopPropagation();
    if (document.activeElement === akMsg) akLeave();
    else akMsg.focus();
  });
  // The field grows with what he writes, to six lines.
  const akFit = () => { akMsg.style.height = "auto"; akMsg.style.height = `${Math.min(akMsg.scrollHeight, 132)}px`; };
  akMsg.addEventListener("input", akFit);

  // ── screenshots: pasted or dropped, a tray of thumbnails (× takes one out) ──
  function akAddImage(file) {
    if (!/^image\/(png|jpe?g|gif|webp)$/i.test(file?.type ?? "") || akImages.length >= AK_MAX_IMAGES) return;
    const r = new FileReader();
    r.onload = () => {
      const url = String(r.result);
      akImages.push({ type: file.type, name: file.name || `screenshot-${akImages.length + 1}.png`, url, data: url.slice(url.indexOf(",") + 1) });
      akDrawTray();
    };
    r.readAsDataURL(file);
  }
  function akDrawTray() {
    const tray = $("oAkTray");
    tray.innerHTML = akImages.map((img, i) => `<span class="tt"><img src="${img.url}" alt="screenshot ${i + 1}" data-akview><button type="button" data-akrm="${i}" aria-label="Remove the screenshot">×</button></span>`).join("");
    tray.hidden = !akImages.length;
  }
  akMsg.addEventListener("paste", (e) => {
    const files = [...(e.clipboardData?.items ?? [])].filter((i) => i.kind === "file" && /^image\//.test(i.type)).map((i) => i.getAsFile()).filter(Boolean);
    if (!files.length) return;
    e.preventDefault();
    files.forEach(akAddImage);
  });
  $("oAkBar").addEventListener("dragover", (e) => { if ([...(e.dataTransfer?.types ?? [])].includes("Files")) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; } });
  $("oAkBar").addEventListener("drop", (e) => {
    const files = [...(e.dataTransfer?.files ?? [])].filter((f) => /^image\//.test(f.type));
    if (!files.length) return;
    e.preventDefault();
    files.forEach(akAddImage);
  });
  akRoot.addEventListener("click", (e) => {
    const rm = e.target.closest("[data-akrm]");
    if (rm) { akImages.splice(Number(rm.dataset.akrm), 1); akDrawTray(); akMsg.focus(); return; }
    const pic = e.target.closest("[data-akview]");
    if (pic) { window.keplerChat?.showPicture(pic.src); return; }
    const sayB = e.target.closest("[data-aksay]");
    if (sayB) { akSay(sayB.dataset.aksay); return; }
    const link = e.target.closest("[data-href]");
    if (link) { e.preventDefault(); vscode.postMessage({ type: "orbit:openLink", url: link.dataset.href }); return; }
    if (e.target.closest("#oAkClose")) akLeave();
  });

  // ── sending, and the owner's answer as it comes ──
  function akSend() {
    const text = akMsg.value.trim();
    if ((!text && !akImages.length) || akBusy || akDictation !== "idle") return;
    const id = `a${Date.now().toString(36)}${++akN}`, ts = new Date().toISOString();
    akItems.push({ key: `${id}:q`, from: "owner", text, ts, images: akImages.map((i) => i.url) });
    const reply = { key: id, from: "kepler", text: "", tools: [], state: "streaming", ts };
    akItems.push(reply);
    akBusy = id;
    vscode.postMessage({ type: "orbit:keplerAsk", id, text, images: akImages.map(({ type, name, data }) => ({ type, name, data })) });
    akMsg.value = "";
    akFit();
    akImages = [];
    akDrawTray();
    if (akPanel.hidden) akFold(true);
    else if (akLog.querySelector(".ak-empty")) akDrawAll();
    else { akDraw(akItems.at(-2)); akDraw(reply); }
    akLog.scrollTop = akLog.scrollHeight;
    akDrawBar();
  }
  akSendB.addEventListener("click", akSend);
  const akByKey = (k) => akItems.find((x) => x.key === k) ?? null;
  // What went wrong, on the orbit's own line for a while (as orbit:error shows it).
  function akNote(text) {
    $("oOff").textContent = text;
    $("oOff").hidden = false;
    setTimeout(() => { $("oOff").hidden = true; $("oOff").textContent = offText(); }, 8000);
  }
  function onKepler(m) {
    switch (m.type) {
      case "orbit:keplerHistory": {
        akLoading = false;
        if (m.error) { akDrawAll(); akLog.insertAdjacentHTML("afterbegin", `<div class="ak-err">The thread did not load: ${esc(m.error)}</div>`); return; }
        akLoaded = true;
        const items = m.items.map((x, i) => ({ ...x, key: `h${i}` }));
        // An ask under way when this page loaded (the host's, a reload's): its question and what came of it so far.
        const p = m.pending;
        if (p && !akByKey(p.id)) {
          items.push({ key: `${p.id}:q`, from: "owner", text: p.question + (p.images ? ` [+${p.images} image${p.images > 1 ? "s" : ""}]` : ""), ts: null });
          items.push({ key: p.id, from: "kepler", text: p.text, tools: p.tools, state: "streaming", ts: null });
          akBusy = p.id;
        }
        akItems = [...items, ...akItems]; // what he sent before it came stays last
        akDrawAll();
        akDrawBar();
        return;
      }
      case "orbit:keplerStream": {
        const it = akByKey(m.id), l = m.line;
        if (!it) return;
        if (l.type === "tool") it.tools.push({ name: l.name, detail: l.detail });
        else if (l.type === "picture") (it.pictures ??= []).push({ url: l.url, caption: l.caption });
        else if (l.type === "delta") it.text += l.text;
        else if (l.type === "answer") { it.text = l.answer || it.text; it.deep = !!l.deep; it.state = "done"; }
        else if (l.type === "error") { it.state = "error"; it.error = l.message; }
        if (it.state !== "streaming") {
          clearTimeout(akTimer);
          akTimer = 0;
          akDirty.clear();
          akDraw(it);
          if (akBusy === m.id) akBusy = null;
          if (akPanel.hidden) akUnread++;
          akDrawBar();
        } else if (!akPanel.hidden) akSoon(it);
        return;
      }
      case "orbit:keplerProactive": {
        const seen = new Set(akItems.map((x) => `${x.ts}|${x.text}`));
        const fresh = m.items.filter((x) => !seen.has(`${x.ts}|${x.text}`));
        if (!fresh.length) return;
        if (akLoaded) for (const x of fresh) { const it = { ...x, key: `p${++akN}` }; akItems.push(it); if (!akPanel.hidden) akDraw(it); }
        if (akPanel.hidden) akUnread += fresh.length;
        akDrawBar();
        return;
      }
      case "orbit:keplerPicture": {
        akPics.set(m.src, m.data || false);
        for (const it of akItems) if (it.pictures?.some((p) => p.url === m.src) && akNodes.has(it.key)) akDraw(it);
        return;
      }
      case "orbit:keplerSpeech": akSpeech(m); return;
      case "orbit:keplerDictation": akDictated(m); return;
    }
  }

  // ── read aloud: as session.js says a turn — a click asks, the speech plays here, a second click stops it, later ones
  // play it again ──
  const akSaid = new Map(); // item key → { busy: true } while the voice is made, then { url }
  const akVoice = new Audio();
  let akSaying = null, akUnlocked = false;
  const SAY_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 6h2.5l3.5-3v10l-3.5-3h-2.5z M11 5.5a3.5 3.5 0 0 1 0 5 M12.8 3.8a6 6 0 0 1 0 8.4"/></svg>';
  const STOP_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 4.5h7v7h-7z"/></svg>';
  // A WAV of no samples, played within the click: the phone's WebView plays media only on a gesture (session.js).
  const SILENCE = "data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=";
  function akSayHTML(key) {
    const s = akSaid.get(key), on = akSaying === key;
    const [inner, title] = s?.busy ? ['<span class="ag-spin"></span>Preparing…', "The voice is on its way"]
      : on ? [`${STOP_ICON}Stop`, "Stop reading"] : [`${SAY_ICON}${s ? "Again" : "Read aloud"}`, s ? "Hear it again" : `${Who()} reads this to you`];
    return `<button type="button" class="say${on ? " on" : ""}" data-aksay="${esc(key)}"${s?.busy ? " disabled" : ""} title="${title}">${inner}</button>`;
  }
  const akRedrawKey = (key) => { const it = akByKey(key); if (it) akDraw(it); };
  function akHush() {
    const was = akSaying;
    if (!was) return;
    akSaying = null;
    akVoice.pause();
    akRedrawKey(was);
  }
  function akPlay(key) {
    akHush();
    akSaying = key;
    akVoice.src = akSaid.get(key).url;
    akVoice.play().catch((e) => {
      if (e.name === "AbortError") return; // stopped, or another one started, before it began
      if (akSaying === key) { akSaying = null; akRedrawKey(key); }
      akNote(`Could not play it: ${e.message}`);
    });
    akRedrawKey(key);
  }
  akVoice.addEventListener("ended", () => { const was = akSaying; akSaying = null; if (was) akRedrawKey(was); });
  function akSay(key) {
    if (akSaying === key) { akHush(); return; }
    const s = akSaid.get(key), it = akByKey(key);
    if (s?.busy || !it?.text) return;
    if (s) { akPlay(key); return; }
    if (!akUnlocked && !akSaying) { akUnlocked = true; akVoice.src = SILENCE; akVoice.play().catch(() => {}); }
    akSaid.set(key, { busy: true });
    akDraw(it);
    vscode.postMessage({ type: "orbit:keplerSpeak", id: key, text: it.text });
  }
  function akSpeech({ id, audio, error }) {
    if (!akSaid.get(id)?.busy) return;
    if (error) { akSaid.delete(id); akRedrawKey(id); akNote(`Read aloud: ${error}`); return; }
    const bytes = Uint8Array.from(atob(audio), (c) => c.charCodeAt(0));
    akSaid.set(id, { url: URL.createObjectURL(new Blob([bytes], { type: audio.startsWith("UklGR") ? "audio/wav" : "audio/mpeg" })) });
    akPlay(id);
  }

  // ── dictation: on the PC Kepler records and the words come into the bar as he speaks (session.js's composer); the
  // phone's own recognizer writes into the field (media/host-client.js keplerApp.dictate) ──
  let akDictation = "idle", akSpot = null, akRecSince = 0, akRecTimer = 0; // idle | starting | recording | writing
  if (device) { akMsg.dataset.ownMic = ""; akMsg.placeholder = `Ask ${Who()}…`; akMsg.dataset.namePlaceholder = "Ask {name}…"; } // its own mic, no floating one; no keys on touch
  function akDrawMic() {
    akMic.className = `icon mic ak-mic${akDictation === "recording" ? " recording" : akDictation === "idle" ? "" : " busy"}`;
    const secs = Math.floor((Date.now() - akRecSince) / 1000);
    $("oAkMicText").textContent = akDictation === "recording" ? `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}` : akDictation === "idle" ? "" : "…";
    akMic.title = akDictation === "recording" ? "Click to stop and keep the text (Esc throws it away)" : "Dictate: the words appear as you speak";
  }
  function akWrite(text) {
    const t = String(text ?? "").trim();
    const lead = t && akSpot.before && !/\s$/.test(akSpot.before) ? " " : "";
    akMsg.value = akSpot.before + lead + t + akSpot.after;
    akFit();
  }
  function akDictate(action) {
    if (action === "start") { akSpot = { before: akMsg.value.slice(0, akMsg.selectionStart ?? akMsg.value.length), after: akMsg.value.slice(akMsg.selectionEnd ?? akMsg.value.length) }; akDictation = "starting"; }
    else if (action === "stop") akDictation = "writing";
    else { akDictation = "idle"; if (akSpot) akWrite(""); akSpot = null; akMsg.readOnly = false; akMsg.classList.remove("live"); }
    clearInterval(akRecTimer);
    akDrawMic();
    vscode.postMessage({ type: "orbit:keplerDictate", action });
  }
  function akDictated(m) {
    if (m.state === "recording") {
      akDictation = "recording";
      akRecSince = Date.now();
      akRecTimer = setInterval(akDrawMic, 1000);
      akMsg.readOnly = true;
      akMsg.classList.add("live");
      akDrawMic();
      return;
    }
    if (m.state === "live") { if (akSpot) akWrite(m.text); return; }
    akDictation = "idle";
    clearInterval(akRecTimer);
    akDrawMic();
    if (akSpot) akWrite(m.error ? "" : m.text);
    akSpot = null;
    akMsg.readOnly = false;
    akMsg.classList.remove("live");
    if (m.error) akNote(`Dictation: ${m.error}`);
    else if (m.text != null && !m.text.trim()) akNote("Nothing was understood.");
    akMsg.focus();
  }
  akMic.addEventListener("pointerdown", (e) => { if (device) e.preventDefault(); }); // the phone's keyboard stays
  akMic.addEventListener("click", () => {
    if (device) { window.keplerApp?.dictate(akMsg); return; }
    if (akDictation === "idle") akDictate("start");
    else if (akDictation === "recording") akDictate("stop");
  });
  akDrawBar();

  // ── Kepler himself at the bottom right (the knowledge net's mascot, without the net, and only if it
  // keeps the fan quiet): media/avatar.js (a frame is one image and a few gradients), drawn on every k-th vsync as the owner's
  // state needs it — some 30 frames a second speaking or thinking, 15 idle (it floats and blinks) or linking — and at rest
  // (dnd, offline) one frame once he has settled, the loop stopped until the owner's state changes (orbit.html lets that
  // frame breathe); never while the orbit is hidden, at most 1.5 device pixels per pixel. A click opens on-call and the
  // owner's questions (the sheet; zoomed, the column). ──
  const FPS = { speaking: 30, listening: 30, thinking: 30, idle: 15, linking: 15 };
  const SETTLE_MS = 1500; // a state at rest is eased into first (the glow fades), at 15 frames a second
  const jcan = $("oKepler"), jctx = jcan.getContext("2d");
  const NO_NET = { nodeScreenPos: () => null, findMention: () => null, hubKeys: () => [] };
  let jmode = "offline", jframe = 0, jtick = 0, jlast = 0, jsettle = performance.now() + SETTLE_MS, vsync = 1000 / 60;
  function keplerFrame(now) {
    jframe = 0;
    // Not drawable (hidden, the list): stopped; keplerNow starts it again (orbit:visible, a resize, a new state).
    if (!visible || document.hidden || !window.KeplerAvatar || !jcan.clientWidth) { jlast = 0; return; }
    // The display's refresh, from the frames themselves (a dropped one only lets it creep up): every k-th vsync is
    // evenly spaced, where a timer's wait for the next frame was not.
    if (jlast) vsync = Math.max(4, Math.min(now - jlast, vsync + 0.02));
    jlast = now;
    const fps = FPS[jmode] ?? (now < jsettle ? 15 : 0);
    if (fps && jtick++ % Math.max(1, Math.round(1000 / fps / vsync))) { jframe = requestAnimationFrame(keplerFrame); return; }
    const dpr = Math.min(1.5, window.devicePixelRatio || 1), W = jcan.clientWidth, H = jcan.clientHeight;
    if (jcan.width !== Math.round(W * dpr) || jcan.height !== Math.round(H * dpr)) { jcan.width = Math.round(W * dpr); jcan.height = Math.round(H * dpr); }
    jctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    jctx.clearRect(0, 0, W, H);
    window.KeplerAvatar.frame(jctx, W, H, now, NO_NET, { lite: true });
    jcan.classList.toggle("rest", !fps);
    if (fps) jframe = requestAnimationFrame(keplerFrame);
    else jlast = 0;
  }
  // Now, not at the next tick: a new state (he starts to speak), the orbit shown again, the stage wide again after the list.
  function keplerNow() { if (!jframe) { jtick = 0; jframe = requestAnimationFrame(keplerFrame); } }
  document.addEventListener("visibilitychange", () => { if (!document.hidden) keplerNow(); });
  const keplerClick = () => { if (!focusEl.hidden && !docked()) focusEl.classList.toggle("aside-open"); else openKeplerSheet(); };
  jcan.addEventListener("click", keplerClick);
  jcan.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); keplerClick(); } });

  let skyTimer = null;
  const repaintSky = () => { clearTimeout(skyTimer); skyTimer = setTimeout(paintSky, 200); };
  document.addEventListener("visibilitychange", () => stage.classList.toggle("away", !visible || document.hidden));

  // ── still (the owner: no fan for a pretty background): 15 s without the owner's pointer or keys and without a change of state
  // (drawCards, the mascot's mode), every animation on the stage rests (orbit.html .stage.still); the next one wakes it ──
  let stillTimer = 0, stateWas = "";
  function stir() {
    if (stage.classList.contains("still")) stage.classList.remove("still");
    clearTimeout(stillTimer);
    stillTimer = setTimeout(() => stage.classList.add("still"), 15_000);
  }
  for (const type of ["pointermove", "pointerdown", "keydown", "wheel"]) document.addEventListener(type, stir, { passive: true });

  // ── the touch views (the phone and the tablet get screens of their own — the design canvas "Kepler
  // Touch"; media/touch.css draws them). The app's bar or rail leads (Sessions · Teams · Backlog; Kepler's
  // voice is a tab of its own): it says where to go (keplerTouch.go), Back (.back: true when the page took it) and which
  // Kepler is shown (.instances); the page says where it is, whether a detail shows (the phone's bar goes then) and the
  // bar's counts, and whether there are Teams and a backlog (their tabs; media/host-client.js keplerApp.chrome). The list's head: you
  // (the sun, small), Kepler's chips — red pipelines, what he asks, the knowledge questions; New session floats over the list. ──
  const TITLES = { sessions: "Sessions", teams: "Teams", backlog: "Backlog" };
  const GEAR = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>';
  const ARCHIVE = '<svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="4.5" rx="1.2"/><path d="M5 9v9.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V9M10 13h4"/></svg>';
  let touchHead = null, touchChips = null, touchFind = null, chromeWas = "";
  const destOf = () => (focusEl.hidden || !isStation(focused) || pluginStations.has(focused) || focused === "settings" ? "sessions" : focused); // a plugin's and the settings have no tab: over the sessions, as a chat
  // What the plugins' stations show of themselves on the phone (KeplerOrbit.registerStation touch), while they do.
  const stationLines = () => [...pluginStations].flatMap(([id, st]) => { const t = st.touch?.(); return t ? [{ id, title: t.title ?? st.title, note: t.note ?? null, button: t.button ?? "Open", busy: t.busy ?? null }] : []; });
  function detailOf() {
    if (!sheet.hidden) return true;
    if (focusEl.hidden) return false;
    if (focused === "teams") return device === "phone" && $("oTeams").classList.contains("chat-open");
    if (focused === "backlog") return backlog.detail();
    return true; // a session's chat
  }
  function reportChrome() {
    if (!device) return;
    const detail = detailOf(), dest = destOf();
    document.documentElement.classList.toggle("t-detail", detail);
    document.documentElement.classList.toggle("t-place", dest !== "sessions"); // touch.css .t-guest
    if (detail) wanted = false; // it is here
    const state = { dest, detail, front: detail || wanted || dialogs > 0, locked: !setUp, teams: teamsChats.length > 0, backlog: blOn, badges: { sessions: needN, teams: teamsNeed() } };
    const json = JSON.stringify(state);
    if (json === chromeWas) return;
    chromeWas = json;
    drawTouchHead();
    window.keplerApp?.chrome(state);
  }
  function drawTouchHead() {
    if (!touchHead) return;
    const gear = `<button type="button" class="t-ic" data-tsettings aria-label="Settings">${GEAR}</button>`;
    if (destOf() !== "sessions") { setHTML(touchHead, `<h1 class="t-title">${TITLES[destOf()]}</h1>${many.name() ? `<span class="t-say">${esc(many.name())}</span><i class="t-gap"></i>` : ""}${gear}`); return; } // with several Keplers, whose
    // The sessions: what the owner looks for first, in words; the archive a button beside it, its way back in it.
    const n = archivedN(), wait = [...known, ...assistants].filter((s) => stateOf(s) === "waiting"), works = known.filter((s) => stateOf(s) === "working").length;
    const asked = wait.length ? 0 : many.on() ? many.asks() : asks.length + (cockpit?.offer ? 1 : 0);
    const says = wait.length === 1 ? `<b>${esc(titleOf(wait[0]))}</b> needs you` : wait.length ? `${wait.length} need you` : asked ? `${esc(Who())} asks you` : "Nothing needs you";
    setHTML(touchHead, archiveOn
      ? `<button type="button" class="t-back" data-tarc="false" aria-label="Back to the active sessions"></button><h1 class="t-title now">Archive</h1><span class="t-say">${n} session${n === 1 ? "" : "s"}</span><i class="t-gap"></i>${gear}`
      : `<h1 class="t-title now${wait.length || asked ? " need" : ""}">${says}</h1><span class="t-say">${stale ? "updating…" : works ? `${works} working` : ""}</span><i class="t-gap"></i>${many.on() && stage.classList.contains("list") ? "" : assistants.map((s) => assistantButton(s, "t-own")).join("")}<button type="button" class="t-ic t-arc" data-tarc="true" aria-label="Archive, ${n}">${ARCHIVE}${n || ""}</button>${gear}`);
  }
  // Kepler's column as chips, each opening the Kepler sheet (the owner's questions, an on-call alert too, the pipelines, the knowledge).
  function drawTouch() {
    drawTouchHead();
    many.tell();
    if (!touchChips) return;
    const chips = [];
    const red = cockpit?.github?.length ?? 0;
    if (red) chips.push(`<button type="button" class="t-chip red" data-tchip="kepler"><i></i>${red} red pipeline${red === 1 ? "" : "s"}</button>`);
    const ask = asks.length + (cockpit?.offer ? 1 : 0);
    if (ask) chips.push(`<button type="button" class="t-chip amber" data-tchip="kepler"><i></i>Kepler asks ${ask}</button>`);
    if (questions?.forOwner) chips.push(`<button type="button" class="t-chip ice" data-tchip="kepler"><i></i>${questions.forOwner} for you</button>`);
    const vpn = vpnView(vpnState);
    if (vpn && vpn.cls !== "up") chips.push(`<button type="button" class="t-chip ${vpn.cls === "busy" ? "amber" : "red"}" data-tvpn><i></i>${esc(vpn.text)}</button>`);
    for (const l of stationLines()) if (l.busy) chips.push(`<button type="button" class="t-chip ice" data-tst="${esc(l.id)}"><i></i>${esc(l.busy)}</button>`);
    if (signIn) chips.push(`<button type="button" class="t-chip amber" data-tsignin title="Copies the code and opens Microsoft's page"><i></i>Teams · sign in: ${esc(signIn.code)}</button>`);
    // Several Keplers: a line each in the list's head instead, on the tablet's orbit a chip each.
    const listed = stage.classList.contains("list");
    touchTop.classList.toggle("many", many.on() && listed);
    document.documentElement.classList.toggle("t-many", many.on() && listed); // each area has its own New session
    touchFind.hidden = !archiveOn;
    setHTML(touchChips, many.on() ? (listed ? "" : many.rows()) : chips.join(""));
    touchChips.hidden = many.on() ? listed : !chips.length;
    if (sheetKind === "box") many.drawBox(sheet);
  }
  // What the owner tapped on this Kepler in the main one's list (media/keplers.js): done here, on a page that comes to the
  // front for a chat, a sheet or a dialog (reportChrome's front) and goes back behind once that is over.
  let wanted = false, wantedTimer = 0, dialogs = 0;
  function want() {
    wanted = true;
    clearTimeout(wantedTimer);
    wantedTimer = setTimeout(() => { wanted = false; reportChrome(); }, 40_000); // nothing came of it
    reportChrome();
  }
  function act(a) {
    const s = a.key ? [...known, ...assistants].find((x) => x.key === a.key) : null;
    if (a.key && !s) return; // gone meanwhile: the next list says so
    if (a.do === "open") { want(); open(s, null); }
    else if (a.do === "new") { want(); vscode.postMessage({ type: "orbit:new" }); }
    else if (a.do === "remove") remove(s);
    else if (a.do === "archive") setArchived(s, a.on === true);
    else if (a.do === "answer") vscode.postMessage({ type: "orbit:answer", key: s.key, id: a.id, body: { allow: a.allow === true } });
    else if (a.do === "card" && s.card) vscode.postMessage(s.offer ? { type: "orbit:offer", accept: a.text === "Yes" } : { type: "orbit:card", id: s.card.id, text: a.text, oncall: s.askKind === "oncall" });
    else if (a.do === "station" && pluginStations.has(a.id)) { want(); zoomPluginStation(a.id, null, a.at); }
    else if (a.do === "settings") { want(); zoomSettings(); }
    else if (a.do === "sheet") { openKeplerSheet(); reportChrome(); }
    else if (a.do === "vpn") vpnLogin();
    else if (a.do === "unhide") vscode.postMessage({ type: "orbit:unhide" });
  }
  // This Kepler as its line and its sheet show it (media/keplers.js), here or on the phone's main Kepler.
  function overview() {
    const gauges = GAUGES.map((g) => ({ g, q: quotas[g.src] && !quotas[g.src].error ? g.of(quotas[g.src]) : null })).filter(({ q }) => q && Number.isFinite(Number(q.percentUsed)))
      .map(({ g, q }) => { const p = Math.round(Number(q.percentUsed)); return { label: g.label, name: g.name, percent: p, tone: p >= 95 ? "#FF6B6B" : p >= 80 ? "#FFB86B" : g.color, note: resetIn(q.reset) }; });
    const vpn = vpnView(vpnState);
    return {
      sessions: all.map(labelled), gauges, offline, hidden: hiddenN, reserve: reserve ? reserveLabel(reserve) : null, vpn: vpn && { cls: vpn.cls, text: vpn.text },
      red: cockpit?.github?.length ?? 0, asks: asks.length + (cockpit?.offer ? 1 : 0), forOwner: questions?.forOwner ?? 0, signIn: !!signIn, lines: stationLines(), settings: true,
    };
  }
  if (device) {
    // A row swiped left: its actions show behind it, a tap does one; a tap elsewhere or another row's swipe closes it. The
    // tap that ends a swipe opens nothing. Rows pan vertically only (touch.css), so a sideways move comes here.
    const swipeRows = (root, rowSel, actionsOf) => {
      let drag = null, open = null, eat = false;
      const close = () => {
        if (!open) return;
        open.row.style.translate = "";
        open.acts.remove();
        open = null;
      };
      // A touch anywhere but on the open row and its actions closes them (another tab, the bar, another row).
      document.addEventListener("pointerdown", (e) => { if (open && !open.row.contains(e.target) && !open.acts.contains(e.target)) close(); }, true);
      root.addEventListener("pointerdown", (e) => {
        eat = false; // a new touch: the swipe before it brought no click (its first tap on an action was lost)
        if (e.pointerType === "mouse" || e.target.closest(".t-swipe")) return;
        const row = e.target.closest(rowSel);
        if (row) drag = { row, id: e.pointerId, x: e.clientX, y: e.clientY, base: open ? -open.w : 0, on: false, dx: 0 };
      });
      root.addEventListener("pointermove", (e) => {
        if (!drag || e.pointerId !== drag.id) return;
        const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        if (!drag.on) {
          if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { drag = null; return; }
          if (Math.abs(dx) < 12) return;
          if (!open) {
            const acts = actionsOf(drag.row);
            if (!acts?.length) { drag = null; return; }
            const el = document.createElement("div");
            el.className = "t-swipe";
            el.innerHTML = acts.map((a, i) => `<button type="button" class="${a.tone}" data-act="${i}">${esc(a.label)}</button>`).join("");
            el.addEventListener("click", (ev) => { const b = ev.target.closest("[data-act]"); if (b) { acts[b.dataset.act].run(); close(); } });
            const row = drag.row, w = 84 * acts.length;
            Object.assign(el.style, { top: `${row.offsetTop}px`, left: `${row.offsetLeft + row.offsetWidth - w}px`, width: `${w}px`, height: `${row.offsetHeight}px` });
            row.before(el);
            open = { row, acts: el, w };
          }
          drag.on = true;
          drag.row.style.transition = "none";
        }
        drag.dx = Math.min(0, Math.max(-open.w - 24, drag.base + dx));
        drag.row.style.translate = `${drag.dx}px 0`;
      });
      const end = (e) => {
        if (!drag || e.pointerId !== drag.id) return;
        const d = drag;
        drag = null;
        if (!d.on) return;
        eat = true;
        d.row.style.transition = "";
        if (d.dx < -open.w / 2) d.row.style.translate = `${-open.w}px 0`; else close();
      };
      root.addEventListener("pointerup", end);
      root.addEventListener("pointercancel", end);
      root.addEventListener("click", (e) => { if (eat) { eat = false; e.stopPropagation(); e.preventDefault(); } }, true);
    };
    // A session in the list: Kepler's ends, a dormant one is forgotten, the panel's hidden (on every device) — the ×'s.
    swipeRows(orbit, ".ocard", (row) => {
      if (!orbit.classList.contains("list")) return null;
      const s = byKey([...slots].find(([, o]) => o.card === row)?.[0]);
      if (!s) return null;
      const label = s.kind === "kepler" ? "End" : s.kind === "dormant" ? "Forget" : s.kind === "panel" ? "Hide" : null;
      if (!label) return null;
      const rests = (s.kind === "kepler" || s.kind === "dormant") && ringOf(s) === 2 && s.sessionId; // what works or asks stays
      return [...(rests ? [{ label: s.archived ? "Restore" : "Archive", tone: "ice", run: () => setArchived(s, !s.archived) }] : []),
        { label, tone: s.kind === "kepler" ? "red" : "dim", run: () => remove(s) }];
    });
    // A Teams chat: read (seen up to its last message) while it waits; hidden in Teams (asked first).
    swipeRows($("oTList"), ".tl-item", (row) => {
      const c = chatOf(row.dataset.chat);
      if (!c) return null;
      return [
        ...(teamsWaits(c) ? [{ label: "Read", tone: "ice", run: () => vscode.postMessage({ type: "orbit:teamsSeen", chatId: c.chatId, ts: c.lastTs }) }] : []),
        { label: c.muted ? "Unmute" : "Mute", tone: "ice", run: () => teamsMute(c) },
        { label: c.isGroup ? "Hide…" : "Hide…", tone: "red", run: () => vscode.postMessage({ type: "orbit:teamsRemove", chatId: c.chatId, name: chatName(c), group: !!c.isGroup }) },
      ];
    });
    $("oTMsg").placeholder = "Reply…"; // no keys to explain on a touch screen
    // The Teams reply's own mic beside Send (the design's): into the field, a second tap ends it; no floating one over it.
    $("oTMsg").dataset.ownMic = "";
    const tmic = document.createElement("button");
    tmic.type = "button";
    tmic.className = "t-mic";
    tmic.setAttribute("aria-label", "Dictate the reply");
    tmic.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/></svg>';
    tmic.addEventListener("pointerdown", (e) => e.preventDefault());
    tmic.addEventListener("click", () => window.keplerApp?.dictate($("oTMsg")));
    $("oTSend").before(tmic);
    touchHead = document.createElement("div");
    touchHead.className = "t-head";
    document.querySelector(".obar").prepend(touchHead);
    touchHead.addEventListener("click", (e) => {
      if (e.target.closest("[data-tsettings]")) zoomSettings();
      const own = e.target.closest("[data-assistant]");
      if (own) openAssistant(own.dataset.assistant);
      const side = e.target.closest("[data-tarc]");
      if (side) showArchive(side.dataset.tarc === "true");
    });
    // The list's head (where the list shows: the phone, the tablet upright): the sun moves in, the chips below it.
    touchTop = document.createElement("div");
    touchTop.className = "t-top";
    touchChips = document.createElement("div");
    touchChips.className = "t-chips";
    touchFind = Object.assign(document.createElement("input"), { className: "t-find", type: "search", placeholder: "Search the archive", hidden: true });
    touchFind.setAttribute("aria-label", "Search the archive");
    touchFind.addEventListener("input", () => { archiveFind = touchFind.value; show(); });
    orbit.addEventListener("click", (e) => {
      const plus = e.target.closest("[data-tn]"), b = e.target.closest(".t-sech [data-tk]"), at = b?.dataset.tst;
      const his = e.target.closest("[data-assistant]");
      if (his) { openAssistant(his.dataset.assistant); return; }
      if (at) { const own = many.station(b.dataset.tk, at); if (own) act(own); return; }
      if (plus) { const own = many.start(plus.dataset.tn); if (own) act(own); } else if (b) many.openBox(b.dataset.tk);
    });
    touchChips.addEventListener("click", (e) => {
      if (e.target.closest("[data-tk]")) { many.openBox(e.target.closest("[data-tk]").dataset.tk); return; }
      if (e.target.closest("[data-tvpn]")) { vpnLogin(); return; }
      if (e.target.closest("[data-tsignin]")) { teamsSignIn(); return; }
      if (e.target.closest("[data-tst]")) { zoomPluginStation(e.target.closest("[data-tst]").dataset.tst, null, "busy"); return; }
      if (e.target.closest("[data-tchip]")) openKeplerSheet();
      reportChrome();
    });
    touchTop.append(touchFind, touchChips);
    orbit.prepend(touchTop);
    // Until the first sessions' list (the laptop's answer through the relay takes a moment): rows that wait in the list,
    // a line under the sun in the orbit.
    document.documentElement.classList.add("t-loading");
    const wait = document.createElement("div");
    wait.className = "t-skel";
    wait.setAttribute("role", "status");
    wait.innerHTML = "<i></i><i></i><i></i><span>Loading sessions…</span>";
    orbit.append(wait); // in the page from the start (the list's layout keeps it first); hidden off the list
    // New session: over the phone's list it floats; on the tablet it stays in the bar.
    const fab = $("oNew");
    fab.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>New session';
    if (device === "phone") { fab.classList.add("t-fab"); stage.append(fab); }
    // Back out of a chat (its head's first button).
    for (const p of focusEl.querySelectorAll(".o-pane")) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "t-back";
      b.setAttribute("aria-label", "Back");
      b.addEventListener("click", () => window.keplerTouch.back());
      p.querySelector("header").prepend(b);
    }
    // What a tap changed (a story opened, a sheet): the app's bar follows once the tap is through.
    document.addEventListener("click", () => setTimeout(reportChrome), true);
    window.keplerTouch = {
      guests: (d) => many.take(d), act,
      // A dialog of the page's (media/host-client.js) opens, or closes with its answer: none, and nothing comes of it.
      dialog(on, value = null) { dialogs += on ? 1 : -1; if (!on && value === null) wanted = false; reportChrome(); },
      go(dest) {
        // The app names its tab as the page loads (onPageFinished): a chat the load brought back (restoreAtLoad) is in
        // that tab and stays. Only then:
        // with Kepler away for good, a tap on the tab still goes back to the list after the page's first 3 s.
        if (!sessionsIn && performance.now() < 3000 && dest === destOf()) { reportChrome(); return; }
        if (!sheet.hidden) closeSheet();
        if (dest === "sessions") zoomOut();
        else if (dest === "teams") { if (focusEl.hidden || focused !== "teams") zoomTeams(); else if (device === "phone") closeTeamsChat(); }
        else if (dest === "backlog") { if (focusEl.hidden || focused !== "backlog") zoomBacklog(); else backlog.escape(); }
        reportChrome();
      },
      back() {
        if (closedPicture()) return true;
        if (wanted) { wanted = false; reportChrome(); return true; }
        if (!sheet.hidden) { closeSheet(); return true; }
        if (focusEl.hidden) { if (!archiveOn) return false; showArchive(false); return true; }
        if (focused === "teams") {
          if (sess) { closeSession(); return true; } // the session popover first
          if (device !== "phone" || !$("oTeams").classList.contains("chat-open")) return false;
          if (teamsCtxPhone) { teamsCtxPhone = false; layoutTeams(); drawTeamsHead(); return true; } // the context over the chat first
          closeTeamsChat();
          return true;
        }
        if (focused === "backlog") { const took = backlog.escape(); reportChrome(); return took; }
        if (pluginStations.get(focused)?.inst?.escape?.()) return true;
        if (focused === "settings") { if (!settingsStation.up()) closeSettings(); return true; }
        zoomOut(); // a session's chat, a plugin's station
        return true;
      },
    };
  }

  // ── the desk (the cockpit "like a huge desktop", media/desk.js): each chat, Teams, the Backlog,
  // On-call, each of Kepler's widgets, the stations, the mascot and the orbit's band a window — moved, sized and
  // on top as he leaves them. Kepler keeps the layout (data/orbit-host.json, orbit:deskSave) with the chats and stations
  // open: the next page opens them again (a chat only while its session runs — after a restart they sleep, and a click
  // wakes them, not a reload). The first time, every window stands where the cockpit's columns stood. ──
  const sw = () => stage.clientWidth, sh = () => stage.clientHeight;
  const wingL = (W) => Math.min(1150, Math.max(380, 0.22 * W)), wingR = (W) => Math.min(1450, Math.max(560, 0.28 * W));
  let deskHeardIt = false, deskTimer = 0, bandFrame = 0, restoring = false;
  // The orbit's middle, what a maximized window fills: the cockpit's band; on a desktop screen what the rail and the
  // column leave. Above the horizon either way: the day's meetings and the bar to talk to stay in sight (as the zoom's).
  const ASK_ROOM = 118;
  function deskArea() {
    const W = sw(), h = Math.max(0, sh() - ASK_ROOM);
    if (cockpitOn()) { const b = desk.rect("band"); return b ? { x: b.x, y: 0, w: b.w, h } : { x: 0, y: 0, w: W, h }; }
    const st = stage.getBoundingClientRect(), l = rail.getBoundingClientRect(), a = $("oAside").getBoundingClientRect();
    const x = l.width ? l.right - st.left : 0, right = a.width ? a.left - st.left : W;
    return { x, y: 0, w: Math.max(0, right - x), h };
  }
  const desk = window.KeplerDesk({ stage, changed: () => deskSave(), area: deskArea });
  // A window's maximize button (beside its ×): the middle, or back where it stood.
  function maxButton(id) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "o-maxb";
    b.title = "Maximize (double-click its head)";
    b.setAttribute("aria-label", "Maximize or restore");
    b.innerHTML = '<svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true"><rect class="i-max" x="1.5" y="1.5" width="9" height="9" rx="1" fill="none" stroke="currentColor" stroke-width="1.2"/><path class="i-back" d="M3.5 3.5V1.5h7v7h-2M1.5 3.5h7v7h-7z" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/></svg>';
    b.addEventListener("click", () => desk.maximize(typeof id === "function" ? id() : id));
    return b;
  }
  // A chat that docks what it changed beside it (media/changes.js): on the desk its window grows by that page's width, and
  // gives it back when it closes. Zoomed, the chat widens to its column by itself (orbit.html .cg-docked).
  stage.addEventListener("kepler:dock", (e) => {
    if (desk.on) desk.grow(`chat-${paneOf(e.target)}`, e.detail.on ? e.detail.width : -e.detail.width);
  });
  // A chat at first: the cockpit's right wing; on a desktop screen the middle's right part, the orbit's left in sight.
  const chatHome = (p) => {
    if (desktopOn()) { const a = deskArea(), w = Math.round(Math.min(860, Math.max(420, a.w * 0.62))); return { x: Math.max(a.x + 12, a.x + a.w - w - 12 - p * 36), y: 12 + p * 36, w, h: Math.max(320, a.h - 24 - p * 36) }; }
    const W = sw(), r = wingR(W);
    return { x: W - r - p * 36, y: 10 + p * 36, w: r - 12, h: Math.max(300, sh() - 140) };
  };
  // The orbit's band: the stage left and right of it are the cockpit's --wl and --wr (orbit.html); the cards are laid
  // out in it again once a frame.
  desk.add("band", $("oBand"), {
    handle: ".dw-grip", axis: "x", layer: 3, min: [480, 0],
    home: () => { const W = sw(), l = wingL(W); return { x: l, y: 0, w: W - l - wingR(W), h: null }; },
    placed: (r) => {
      if (r) { stage.style.setProperty("--wl", `${Math.round(r.x)}px`); stage.style.setProperty("--wr", `${Math.round(sw() - r.x - r.w)}px`); }
      else { stage.style.removeProperty("--wl"); stage.style.removeProperty("--wr"); }
      cancelAnimationFrame(bandFrame);
      bandFrame = requestAnimationFrame(relayout);
    },
  });
  desk.add("stations", document.querySelector(".o-stations"), { resize: false, home: () => ({ x: wingL(sw()) + 22, y: 16, w: null, h: null }) });
  desk.add("kepler", $("oMascot"), {
    min: [120, 130], placed: () => keplerNow(), // drawn at its new size
    // At first on the planet's rim (112 px over it, as the cockpit had the owner, stood too high).
    home: () => { const W = sw(); return { x: W - wingR(W) - 226, y: Math.max(0, sh() - 280), w: 220, h: 240 }; },
  });
  const STATION_MIN = { teams: [560, 320], backlog: [560, 320], oncall: [420, 260], knowledge: [420, 300], research: [520, 360], news: [560, 360], settings: [560, 360], holodeck: [560, 420], git: [900, 480], media: [760, 460], marketplace: [620, 420] };
  // A station at first beside the first chat, over the orbit's right: both in sight. On a desktop screen the middle has
  // no room for both side by side: the station over its left part, wide as it needs.
  const stationHome = () => {
    if (desktopOn()) { const a = deskArea(), w = Math.round(Math.min(1100, Math.max(560, a.w * 0.7))); return { x: a.x + 12, y: 12, w: Math.min(w, a.w - 24), h: Math.max(320, a.h - 24) }; }
    const c = chatHome(0), w = Math.min(c.w, 1100);
    return { ...c, x: Math.max(0, c.x - w - 10), w };
  };
  for (const w of focusEl.querySelectorAll(".dw-win")) {
    desk.add(w.dataset.dw, w, { handle: ".dw-bar", min: STATION_MIN[w.dataset.dw], home: stationHome });
    w.querySelector(".dw-x")?.before(maxButton(w.dataset.dw));
  }
  focusEl.addEventListener("click", (e) => { const k = e.target.closest("[data-dw-close]")?.dataset.dwClose; if (k) deskStationClose(k); });
  $("oDeskReset").addEventListener("click", () => desk.reset());

  // A chat pane for the desk: the first two are in the page, the next made from the template and mounted as they are.
  function deskPane(p) {
    for (let i = 2; i <= p; i++) {
      if (focusEl.querySelector(`.o-pane[data-pane="${i}"]`)) continue;
      const el = document.createElement("div");
      el.className = "o-pane";
      el.dataset.pane = String(i);
      el.append($("oPaneTpl").content.cloneNode(true));
      focusEl.querySelector(`.o-pane[data-pane="${i - 1}"]`).after(el);
      undockButton(el);
      window.keplerMountChat(el, i);
    }
    const id = `chat-${p}`;
    if (!desk.has(id)) desk.add(id, focusEl.querySelector(`.o-pane[data-pane="${p}"] > .chat`), { handle: "header", min: [380, 280], home: () => chatHome(p) });
    return id;
  }
  const appear = (el) => { if (!reduce) el?.animate([{ opacity: 0, transform: "translateY(8px)" }, { opacity: 1, transform: "none" }], { duration: 240, easing: "ease-out" }); };
  // A card, a station, the host's word (hint: the pane it names): its window, on top. A session shows in one window.
  function deskZoom(meta, hint) {
    closeSheet();
    if (meta.station) {
      const k = meta.station;
      if (!deskOpen.has(k)) { deskOpen.add(k); desk.show(k, true); appear(focusEl.querySelector(`.dw-win[data-dw="${k}"]`)); deskSave(); }
      if (!restoring) desk.front(k);
      drawAside();
      return;
    }
    let p = hint ?? deskChats.indexOf(meta.key);
    if (p < 0) { p = deskChats.findIndex((k) => k == null); if (p < 0) p = deskChats.length; }
    const other = deskChats.indexOf(meta.key);
    if (other >= 0 && other !== p) deskChatClose(other);
    const id = deskPane(p);
    if (deskChats[p] !== meta.key) {
      deskChats[p] = meta.key;
      focusChat(meta, p);
      desk.show(id, true);
      appear(focusEl.querySelector(`.o-pane[data-pane="${p}"] > .chat`));
      deskSave();
    }
    drawCards();
    drawAside();
    if (restoring) return;
    desk.front(id);
    setTimeout(() => window.keplerChats?.[p]?.focus(), 50);
  }
  function deskChatClose(p) {
    if (deskChats[p] == null) return;
    deskChats[p] = null;
    while (deskChats.length && deskChats[deskChats.length - 1] == null) deskChats.pop();
    vscode.postMessage({ type: "orbit:release", pane: p });
    desk.show(`chat-${p}`, false);
    drawCards();
    drawAside();
    deskSave();
  }
  function deskStationClose(k) {
    if (!deskOpen.delete(k)) return;
    leaveStation(k);
    desk.show(k, false);
    drawAside();
    deskSave();
  }
  // Esc in a window: its own first (the Backlog's form, a picture, a turn to stop), else the window closes.
  function deskEscape(e) {
    const el = document.activeElement, k = el?.closest?.(".dw-win")?.dataset.dw, pane = el?.closest?.(".o-pane");
    if (k) {
      if (k === "teams" && window.keplerChat?.pictureOpen?.()) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if ((k === "backlog" && backlog.escape()) || (k === "holodeck" && holoStation.escape()) || (k === "media" && mediaStation.escape()) || (k === "marketplace" && marketStation.escape()) || (k === "git" && gitStation.escape()) || pluginStations.get(k)?.inst?.escape?.()) return;
      deskStationClose(k);
      return;
    }
    const p = pane ? Number(pane.dataset.pane) : null;
    if (p != null && deskChats[p] != null && !window.keplerChats?.[p]?.takesEscape()) { e.preventDefault(); deskChatClose(p); }
  }

  // Kepler's widgets: the column's sections, each a window (its head moves it), shown while it has something to say.
  // At first they stand in the left column's place, in as many columns as fit, each under the shortest.
  const WIDGETS = ["research", "holodeck", "music", "news", "oncall", "knowledge", "asks", "waiting", "system"];
  const allWidgets = () => [...WIDGETS, ...pluginWidgets.keys()];
  const widgets = new Map();
  function widgetHome(id) {
    // A desktop screen: one taken out stands at first by the column's edge, under the others out there.
    if (desktopOn()) {
      const a = deskArea(), w = 300, x = a.x + a.w - w - 12;
      let y = 12;
      for (const o of popped) { const r = o !== id && desk.rect(`w-${o}`); if (r && Math.abs(r.x - x) < 40) y = Math.max(y, r.y + r.h + 12); }
      return { x, y, w, h: null };
    }
    const wl = wingL(sw()), cols = wl >= 2 * 280 + 3 * 14 ? 2 : 1, cw = Math.floor((wl - 14 * (cols + 1)) / cols), bottoms = Array(cols).fill(12);
    for (const o of allWidgets()) {
      const r = o !== id && desk.rect(`w-${o}`);
      if (!r) continue;
      const c = Math.round((r.x - 14) / (cw + 14));
      if (c >= 0 && c < cols) bottoms[c] = Math.max(bottoms[c], r.y + r.h + 14);
    }
    const c = bottoms.indexOf(Math.min(...bottoms));
    return { x: 14 + c * (cw + 14), y: bottoms[c], w: cw, h: null };
  }
  function widgetEl(id) {
    let el = widgets.get(id);
    if (!el) {
      el = Object.assign(document.createElement("section"), { className: "o-as" });
      el.dataset.w = id;
      el.append(Object.assign(document.createElement("div"), { className: "dw-in" }));
      widgets.set(id, el);
      desk.add(`w-${id}`, el, { handle: ".k", min: [220, 60], max: false, home: () => widgetHome(id) });
    }
    return el;
  }
  // Its content; on a desktop screen its head also has the button that takes it out onto the orbit, or back in.
  const POP_OUT = '<svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true"><path d="M5 1.5H1.5v9h9V7M7 1.5h3.5V5M10.5 1.5 5.5 6.5" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  const POP_IN = '<svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true"><path d="M5 1.5H1.5v9h9V7M10.5 1.5 6 6M6 2.8V6h3.2" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  function fillWidget(el, id, html) {
    setHTML(el.firstChild, html);
    const k = desktopOn() && html && el.firstChild.querySelector(":scope > .k");
    if (!k) return;
    let b = k.querySelector(":scope > .o-pop");
    if (!b) {
      b = Object.assign(document.createElement("button"), { type: "button", className: "o-pop" });
      b.dataset.pop = id;
      k.append(b);
    }
    const out = String(popped.has(id));
    if (b.dataset.out === out) return;
    b.dataset.out = out;
    b.title = out === "true" ? "Back into the column" : "Take it out onto the orbit";
    b.setAttribute("aria-label", b.title);
    b.innerHTML = out === "true" ? POP_IN : POP_OUT;
  }
  function drawWidgets(parts) {
    const got = new Map(parts), box = $("oAside");
    for (const c of [...box.children]) if (!c.dataset.w) c.remove(); // the column as it was off the desk
    for (const id of allWidgets()) {
      const el = widgetEl(id);
      if (el.parentNode !== box) box.append(el);
      const html = got.get(id) ?? "";
      fillWidget(el, id, html);
      desk.show(`w-${id}`, !!html);
    }
  }
  // A desktop screen's column: the widgets in their order, each that has something to say; one taken out stands on the
  // orbit as a window of the desk (in #oFloat, beside the column: the column's box would hold it in).
  function drawColumn(parts) {
    const got = new Map(parts), box = $("oAside"), float = $("oFloat");
    for (const c of [...box.children]) if (!c.dataset.w) c.remove(); // the column as it was off the desk
    const inCol = [];
    for (const id of allWidgets()) {
      const el = widgetEl(id), html = got.get(id) ?? "", out = popped.has(id);
      fillWidget(el, id, html);
      if (out) {
        if (el.parentNode !== float) float.append(el);
        desk.show(`w-${id}`, !!html);
      } else {
        desk.show(`w-${id}`, false);
        if (html) inCol.push(el);
        else el.remove();
      }
    }
    // moved only when the order changed: a widget moved loses what has the focus in it
    if (inCol.some((el, i) => box.children[i] !== el) || box.children.length !== inCol.length) box.replaceChildren(...inCol);
  }
  // Out of the column onto the orbit (beside the column, at first), or back into it.
  function popWidget(id) {
    if (!desktopOn()) return;
    if (popped.has(id)) popped.delete(id);
    else popped.add(id);
    asideWas = null;
    drawAside();
    if (popped.has(id)) desk.front(`w-${id}`);
    deskSave();
  }

  // Onto a desk (the stage grew past 1200 px or onto the ultrawide, or the page loaded so): what the zoom showed is a
  // window now. The orbit's band, the stations' bar and the mascot are windows on the cockpit only: a desktop
  // screen keeps them where the orbit has them, between the rail and the column.
  function deskEnter() {
    restored = true; // the desk opens what it kept itself
    const was = focusEl.hidden ? null : focused;
    focusEl.hidden = true;
    stage.classList.remove("zoomed");
    focusEl.classList.remove("teams", "backlog", "oncall", "aside-open");
    focused = null;
    save();
    $("oDeskReset").hidden = false;
    desk.load(deskLayouts[deskMode()]);
    for (const id of ["band", "stations", "kepler"]) desk.show(id, cockpitOn());
    desk.enable(true);
    if (was && isStation(was)) { deskOpen.add(was); desk.show(was, true); }
    else if (was) { deskPane(0); deskChats[0] = was; desk.show("chat-0", true); } // its pane is bound to it already
    deskRestore();
  }
  // From one desk to the other (the window moved to the other screen): the windows open stay open, each where that desk
  // has it; the widgets are windows on the cockpit, the column's on a desktop screen.
  function deskSwitch(was) {
    deskLayouts[was] = desk.rects();
    desk.enable(false);
    desk.load(deskLayouts[deskMode()]);
    for (const id of ["band", "stations", "kepler"]) desk.show(id, cockpitOn());
    desk.enable(true);
    asideWas = null;
  }
  // Off it: the first chat stays open as the zoom; the other chats and the stations close (the layout kept stays).
  function deskLeave(was) {
    deskLayouts[was] = desk.rects();
    const first = deskChats[0] ?? null;
    deskChats.forEach((k, p) => { if (k != null && p > 0) vscode.postMessage({ type: "orbit:release", pane: p }); desk.show(`chat-${p}`, false); });
    for (const k of deskOpen) { leaveStation(k); desk.show(k, false); }
    deskChats = [];
    deskOpen.clear();
    desk.enable(false);
    $("oDeskReset").hidden = true;
    const s = first && byKey(first);
    if (s) zoomIn(metaOf(s));
  }
  // What the kept layout had open: a station once its data is there, a chat once the sessions are known — in its own
  // pane, and only while its session runs. Each where it was, none brought to the front over the others.
  function deskRestore() {
    const w = deskWant;
    if (!docked() || !w) return;
    restoring = true;
    try {
      for (const k of [...w.open]) {
        if (deskOpen.has(k)) { w.open.delete(k); continue; }
        if (!(k === "knowledge" || k === "research" || k === "settings" || (k === "holodeck" && !device && on("holodeck")) || (k === "git" && !device) || (k === "marketplace" && !device) || pluginStations.has(k) || (k === "media" && !device) || (k === "news" && newsOn()) || (k === "teams" && teamsChats.length) || (k === "backlog" && blOn) || (k === "oncall" && oncallO))) continue;
        w.open.delete(k);
        ({ teams: () => zoomTeams(teamsSel), backlog: () => zoomBacklog(), oncall: () => zoomOncall(), knowledge: () => zoomKnowledge(), research: () => zoomResearch(), news: () => zoomNews(), settings: () => zoomSettings(), holodeck: () => zoomHolodeck(), git: () => zoomGit(), media: () => zoomMedia(), marketplace: () => zoomMarket() })[k]?.() ?? zoomPluginStation(k);
      }
      if (w.chats && sessionsIn) {
        const chats = w.chats;
        w.chats = null;
        chats.forEach((key, p) => { const s = key && byKey(key); if (s?.kind === "kepler" && !deskChats.includes(key)) deskZoom(metaOf(s), p); });
      }
    } finally {
      restoring = false;
    }
    if (!w.open.size && !w.chats) deskWant = null;
  }
  // The layout to keep: where each window stands, the chats and stations open — what the kept one has still to open
  // counts as open. To Kepler only once the owner's came: the places a page took before it would overwrite the owner's.
  function deskState() {
    const chats = Array.from(deskChats, (k) => k ?? null);
    deskWant?.chats?.forEach((k, p) => { if (k && chats[p] == null && !chats.includes(k)) chats[p] = k; });
    const mode = deskMode();
    if (mode) deskLayouts[mode] = desk.rects();
    return {
      layouts: { cockpit: deskLayouts.cockpit ?? {}, desktop: deskLayouts.desktop ?? {} }, chats: Array.from(chats, (k) => k ?? null),
      open: [...new Set([...deskOpen, ...(deskWant?.open ?? [])])], popped: [...popped],
    };
  }
  // ── who the page is of (orbit:server) and which plugins run (orbit:plugins) ──
  function serverHeard(m) {
    assistant = String(m.assistant ?? "").trim() || "the assistant";
    owner = m.owner ?? null;
    setUp = m.setUp !== false;
    window.keplerAssistantName = assistant; // media/session.js names it so too
    nameUi();
    settingsStation.identity({ assistant });
    drawSetup();
    drawRail();
    drawAside();
    reportChrome();
    // Once after the setup, on the PC: the assistant introduces itself and gets to know the owner (unless done or skipped).
    if (setUp && !device && !introAsked) { introAsked = true; Promise.resolve(window.KeplerBoot?.over).then(() => intro.start({ auto: true })).catch((e) => console.warn("[intro]", e.message)); }
  }
  // The page's own words that name the assistant: data-name-text, -label, -placeholder with "{name}" in them.
  function nameUi() {
    for (const el of document.querySelectorAll("[data-name-text], [data-name-label], [data-name-placeholder]")) {
      if (el.dataset.nameText) el.textContent = el.dataset.nameText.replace("{name}", Who());
      if (el.dataset.nameLabel) el.setAttribute("aria-label", el.dataset.nameLabel.replace("{name}", Who()));
      if (el.dataset.namePlaceholder) el.placeholder = el.dataset.namePlaceholder.replace("{name}", Who());
    }
  }
  // The setup not finished (the server runs, but without a name, a model or keys): a card that leads to the wizard. On a
  // phone or tablet the whole page waits instead (the wizard runs only on the computer); the app hides its tabs then
  // (reportChrome's locked), and the page that loads after the setup's restart is the orbit.
  function drawSetup() {
    if (device) {
      let lock = $("oLock");
      if (setUp) { if (lock) lock.hidden = true; return; }
      if (!lock) {
        lock = Object.assign(document.createElement("div"), { id: "oLock", className: "o-lock" });
        lock.setAttribute("role", "alert");
        document.body.append(lock);
        // The app's own settings stay in reach (the server, pairing): the page's gear is under this.
        lock.addEventListener("click", (e) => { if (e.target.closest("[data-lock-settings]")) window.keplerApp?.settings(); });
      }
      setHTML(lock, `<div class="o-lock-card"><div class="o-lock-dot" aria-hidden="true"></div><h1>${esc(Who())} is being set up</h1><p>Finish the setup on your computer. This screen opens by itself once it is done.</p>${window.keplerApp ? '<button type="button" class="o-lock-settings" data-lock-settings>App settings</button>' : ""}</div>`);
      lock.hidden = false;
      return;
    }
    let el = $("oSetup");
    if (setUp) { if (el) el.hidden = true; return; }
    if (!el) {
      el = Object.assign(document.createElement("div"), { id: "oSetup", className: "o-signin o-setup" });
      el.setAttribute("role", "alert");
      document.querySelector(".o-pops").prepend(el);
      el.addEventListener("click", (e) => { if (e.target.closest("[data-setup]")) vscode.postMessage({ type: "orbit:openSetup" }); });
    }
    setHTML(el, `<div class="t">Finish the setup: the assistant needs your name, a model and its key before it can work.</div><button type="button" class="go" data-setup>Finish the setup</button>`);
    el.hidden = false;
  }
  function pluginsHeard(list) {
    plugOn.clear();
    for (const p of list) if (p.state === "active") plugOn.add(p.id);
    settingsStation.plugins(list);
    marketStation.plugins(list);
    marketNeeds = marketStation.needs();
    $("oSaver").hidden = !!device || !on("screensaver");
    drawEarthWait();
    themesDeclared = list.filter((p) => p.state === "active").flatMap((p) => (p.themes ?? []).map((t) => ({ key: `${p.id}/${t.id}`, title: t.title })));
    drawTheme();
    if (!on("holodeck") && stationOpen("holodeck")) { if (docked()) deskStationClose("holodeck"); else zoomOut(); }
    drawRail();
    drawAside();
    deskRestore();
  }

  // ── themes: what the orbit shows at its centre and behind it — the built-in Earth or a plugin's (its manifest's themes,
  // its look by KeplerOrbit.registerTheme). One for every client, kept by the host (orbit:theme); picked in Settings ›
  // General (media/settings.js themeSection). A theme this page cannot show (its plugin off, or switched on after the
  // page loaded its scripts) leaves the Earth. Under a theme the globe is not drawn (drawGlobe). ──
  const themeLooks = new Map(); // "<plugin>/<theme>" → apply({ stage, globe }) → undo()
  const themeStarts = new Map(); // "<plugin>/<theme>" → what the start sequence shows for it, or null
  let themesDeclared = [], themeKept = "earth", themeShown = { key: "earth", undo: null };
  // What Settings lists: the Earth and every running plugin's themes, ready once this page has their look.
  const themeChoice = () => ({
    shown: themeShown.key,
    list: [{ key: "earth", title: "Earth", ready: true }, ...themesDeclared.map((t) => ({ ...t, ready: themeLooks.has(t.key) }))],
  });
  function drawTheme() {
    const want = themeKept === "earth" || themeLooks.has(themeKept) && themesDeclared.some((t) => t.key === themeKept) ? themeKept : "earth";
    if (want === themeShown.key) { settingsStation.render(); return; }
    try { themeShown.undo?.(); } catch (e) { console.error(`[theme ${themeShown.key}] taking it off: ${e.stack ?? e.message}`); }
    themeShown = { key: "earth", undo: null };
    delete stage.dataset.theme;
    if (want !== "earth") {
      stage.dataset.theme = want;
      try {
        const undo = themeLooks.get(want)({ stage, globe: $("oGlobe") });
        if (typeof undo !== "function") throw new Error("apply() must return a function that takes the theme off again");
        themeShown = { key: want, undo };
      } catch (e) {
        delete stage.dataset.theme;
        console.error(`[theme ${want}] ${e.stack ?? e.message}`);
      }
    }
    if (!stage.dataset.theme) drawGlobe(); // the Earth back: not drawn while the theme stood
    settingsStation.render();
  }

  // ── KeplerOrbit: the plugins' UI in the orbit (a plugin's ui.scripts, inlined after this script). A widget is a section
  // of the column (on the desk a window of its own); a station a pane with a rail button (on the desk a window). The
  // plugin's server side answers with ctx.orbit.on(msg, handler); ctx.orbit.broadcast(msg, data) reaches on(). ──
  const PLUGIN_ID = /^[a-z][a-z0-9-]{1,39}$/, PART_ID = /^[\w-]{1,64}$/;
  const keyOf = (plugin, id, what) => {
    if (!PLUGIN_ID.test(String(plugin ?? ""))) throw new Error(`KeplerOrbit.${what}: "plugin" must be the plugin's id`);
    if (!PART_ID.test(String(id ?? ""))) throw new Error(`KeplerOrbit.${what}: "id" must be letters, digits, - or _`);
    return `plugin:${plugin}:${id}`;
  };
  let pluginRid = 0;
  const pluginWaits = new Map();     // request id → { resolve, reject, timer }
  const pluginListeners = new Map(); // "<plugin>:<msg>" → Set(fn)
  function pluginReply(m) {
    const w = pluginWaits.get(m.rid);
    if (!w) return;
    pluginWaits.delete(m.rid);
    clearTimeout(w.timer);
    if (m.ok) w.resolve(m.data ?? null); else w.reject(new Error(m.error ?? "the plugin did not answer"));
  }
  function pluginEvent(m) {
    for (const fn of pluginListeners.get(`${m.plugin}:${m.msg}`) ?? []) {
      try { fn(m.data ?? null); } catch (e) { console.error(`[plugin:${m.plugin}] ${m.msg}: ${e.stack ?? e.message}`); }
    }
  }
  function pluginSend(plugin, msg, data) {
    return new Promise((resolve, reject) => {
      const rid = ++pluginRid;
      const timer = setTimeout(() => { pluginWaits.delete(rid); reject(new Error(`${plugin}: no answer to "${msg}" within 2 min`)); }, 120_000);
      pluginWaits.set(rid, { resolve, reject, timer });
      vscode.postMessage({ type: "plugin", plugin, msg, data: data ?? null, rid });
    });
  }
  function pluginOn(plugin, msg, fn) {
    if (typeof fn !== "function") throw new Error("KeplerOrbit.on needs a function");
    const k = `${plugin}:${msg}`;
    if (!pluginListeners.has(k)) pluginListeners.set(k, new Set());
    pluginListeners.get(k).add(fn);
    return () => pluginListeners.get(k)?.delete(fn);
  }
  // A plugin's station shown: mounted on its first opening, drawn again on each. at: "busy" where it is at work.
  function zoomPluginStation(k, from, at = null) {
    const st = pluginStations.get(k);
    if (!st) return;
    if (!st.inst) {
      const api = {
        plugin: st.plugin,
        send: (msg, data) => pluginSend(st.plugin, msg, data),
        on: (msg, fn) => pluginOn(st.plugin, msg, fn),
        active: () => stationOpen(k),
        who: () => many.name() ?? Who(),
        close: () => { if (docked()) deskStationClose(k); else if (focused === k) zoomOut(); },
      };
      try { st.inst = st.mount(st.root, api) ?? {}; } catch (e) {
        console.error(`[plugin:${st.plugin}] station ${st.id}: ${e.stack ?? e.message}`);
        st.inst = {};
        st.root.innerHTML = `<p class="j-hint">This station failed to start: ${esc(e.message)}</p>`;
      }
    }
    restored = true; // opened before the sessions' first list: what the page kept from before no longer counts
    zoomIn({ key: k, station: k }, from);
    st.inst.render?.(at);
  }
  // A plugin's line in the top bar (KeplerOrbit.registerBar): each its own HTML, shown while it has some.
  const pluginBars = new Map(); // "plugin:<plugin>:<id>" → { plugin, id, render, events, state }
  function drawBars() {
    const box = $("oPBar");
    if (!box) return;
    const parts = [];
    for (const [k, b] of pluginBars) {
      let html = "";
      try { html = b.render(b.state) ?? ""; } catch (e) { console.error(`[plugin:${b.plugin}] bar ${b.id}: ${e.stack ?? e.message}`); }
      if (html) parts.push(`<span class="o-pb" data-pb="${esc(k)}">${html}</span>`);
    }
    box.innerHTML = parts.join("");
    box.hidden = !parts.length;
  }
  // The owner's question from a plugin, in the assistant's bar: unfolded, written in, sent.
  function pluginAsk(text) {
    const t = String(text ?? "").trim();
    if (!t) return;
    akFold(true);
    akMsg.value = t;
    akSend();
  }
  // What a plugin widget's or bar line's user does (its events: click, input, change, keydown — each (target, event)).
  for (const type of ["click", "input", "change", "keydown"]) {
    document.addEventListener(type, (e) => {
      const wb = e.target.closest?.("[data-pw]"), pb = !wb && e.target.closest?.("[data-pb]");
      const it = wb ? pluginWidgets.get(wb.dataset.pw) : pb ? pluginBars.get(pb.dataset.pb) : null, fn = it?.events?.[type];
      if (!fn) return;
      try { fn(e.target, e); } catch (err) { console.error(`[plugin:${it.plugin}] ${wb ? "widget" : "bar"} ${it.id} ${type}: ${err.stack ?? err.message}`); }
    });
  }
  window.KeplerOrbit = Object.freeze({
    send: (plugin, msg, data) => pluginSend(plugin, msg, data),
    on: (plugin, msg, fn) => pluginOn(plugin, msg, fn),
    // { plugin, id, title, render(state) → html, events?, state? } → { state, set(patch), refresh() }
    registerWidget({ plugin, id, title, render, events = {}, state = {} }) {
      const k = keyOf(plugin, id, "registerWidget");
      if (typeof render !== "function") throw new Error("KeplerOrbit.registerWidget needs render(state) → html");
      const w = { plugin, id, title: String(title ?? id), render, events, state };
      pluginWidgets.set(k, w);
      drawAside();
      return {
        get state() { return w.state; },
        set(patch) { Object.assign(w.state, patch); drawAside(); },
        refresh() { drawAside(); },
      };
    },
    // { plugin, id, render(state) → html, events?, state? } → { state, set(patch), refresh() }: a line of the plugin's own in
    // the orbit's top bar, shown while render gives some HTML.
    registerBar({ plugin, id, render, events = {}, state = {} }) {
      const k = keyOf(plugin, id, "registerBar");
      if (typeof render !== "function") throw new Error("KeplerOrbit.registerBar needs render(state) → html");
      const b = { plugin, id, render, events, state };
      pluginBars.set(k, b);
      drawBars();
      return {
        get state() { return b.state; },
        set(patch) { Object.assign(b.state, patch); drawBars(); },
        refresh() { drawBars(); },
      };
    },
    // The owner's question, written into the assistant's bar and sent (its thread unfolds).
    ask: (text) => pluginAsk(text),
    // A new session — { prompt, cwd, title? } — with the owner's last picks (model, effort, mode), opened as a chat.
    startSession: ({ prompt, cwd, title = null, files = [] } = {}) => vscode.postMessage({ type: "orbit:pluginSession", prompt: String(prompt ?? ""), cwd: cwd ?? null, title, files }),
    // A web address in the owner's browser (http and https only).
    open: (url) => { if (/^https?:\/\//.test(String(url ?? ""))) vscode.postMessage({ type: "orbit:openLink", url: String(url) }); },
    // { plugin, id, title, icon (an <svg>), wide?, mount(root, api) → { render?(at), escape?, close? }, touch?() } →
    // { open(), refresh() }. touch: on the phone, its line in this Kepler's sheet — { title?, note?, button?, busy? }, busy a
    // word under the Kepler's name while it is at work (a tap on it renders at "busy") —, or null for none; refresh() asks again.
    registerStation({ plugin, id, title, icon, wide = false, mount, touch = null }) {
      const k = keyOf(plugin, id, "registerStation");
      if (typeof mount !== "function") throw new Error("KeplerOrbit.registerStation needs mount(root, api)");
      const name = String(title ?? id);
      const win = Object.assign(document.createElement("div"), { className: "dw-win" });
      win.dataset.dw = k;
      win.innerHTML = `<div class="dw-bar"><b>${esc(name)}</b><button type="button" class="dw-x" data-dw-close="${esc(k)}" title="Close (Esc)" aria-label="Close ${esc(name)}">×</button></div>`;
      const root = Object.assign(document.createElement("section"), { className: "o-pstation kit" });
      root.dataset.plugin = plugin;
      if (wide) root.dataset.wide = "";
      root.setAttribute("aria-label", name);
      win.append(root);
      focusEl.insertBefore(win, $("oAside"));
      desk.add(k, win, { handle: ".dw-bar", min: [420, 260], home: stationHome });
      win.querySelector(".dw-x").before(maxButton(k));
      pluginStations.set(k, { plugin, id, title: name, icon: String(icon ?? "").trim().startsWith("<svg") ? icon : PLUG_ICON, mount, touch, inst: null, win, root });
      drawRail();
      deskRestore();
      return { open: () => zoomPluginStation(k), refresh: () => { if (device) { drawTouch(); drawAside(); } } };
    },
    // { plugin, id, apply({ stage, globe }) → undo(), start? }: the look of a theme the plugin's manifest lists (themes);
    // the stage carries data-theme="<plugin>/<id>" while it stands, for the plugin's styles. start: what the start
    // sequence shows instead of the Earth (media/boot.js) — { colors: [cold, warm] as #rrggbb, points() → [[x, y, z], …] }.
    registerTheme({ plugin, id, apply, start = null }) {
      keyOf(plugin, id, "registerTheme");
      if (typeof apply !== "function") throw new Error("KeplerOrbit.registerTheme needs apply({ stage, globe }) → undo()");
      themeLooks.set(`${plugin}/${id}`, apply);
      themeStarts.set(`${plugin}/${id}`, start);
      drawTheme();
    },
  });
  function deskSave() {
    vscode.setState({ ...(vscode.getState() ?? {}), desk: deskState() });
    if (!deskHeardIt) return;
    clearTimeout(deskTimer);
    deskTimer = setTimeout(() => vscode.postMessage({ type: "orbit:deskSave", desk: deskState() }), 400);
  }
  function deskHeard(d) {
    deskHeardIt = true;
    if (d) {
      deskLayouts = { cockpit: d.layouts?.cockpit ?? null, desktop: d.layouts?.desktop ?? null };
      popped = new Set(d.popped ?? []);
      if (deskMode()) desk.load(deskLayouts[deskMode()]);
      deskWant = { chats: d.chats ?? [], open: new Set(d.open ?? []) };
      asideWas = null;
      drawAside();
      deskRestore();
    }
    deskSave();
  }

  paintSky();
  stir();
  keplerNow();
  setInterval(times, 1000);
  new ResizeObserver(() => { relayout(); desk.fit(); repaintSky(); drawDay(); keplerNow(); }).observe(stage);
  setInterval(() => { if (visible) drawDay(); }, 30_000); // "now" moves along the horizon, the countdown counts down
  // The list as the cache kept it, at once (keepSessions): Kepler's own replaces it as it comes.
  const listKept = cache?.get("sessions");
  if (listKept) {
    takeSessions(listKept);
    stale = true;
    drawStale();
    listSyncStart();
    document.documentElement.classList.remove("t-loading");
    drawSessions(true);
  }
  if (!window.KeplerBoot) try { sessionStorage.setItem("orbit-seen", "1"); } catch { /* storage off */ } // open already when Kepler starts anew: no film over it
  // The first orbit after a start: Kepler comes up over it (media/boot.js) while it loads underneath.
  window.KeplerBoot?.start({
    globe: () => $("oGlobe"),
    theme: (key) => (themeLooks.has(key) ? themeStarts.get(key) ?? {} : null),
    sessions: () => (sessionsIn ? { all: sessions.length, need: sessions.filter((s) => s.kind !== "ask" && ringOf(s) === 0).length } : null),
    today: () => (cockpit ? (cockpit.today ?? []).filter((m) => !m.isAllDay).length : null),
  });
  vscode.postMessage({ type: "orbit:ready" });
  if (!device) vscode.postMessage({ type: "orbit:earthMapWanted" }); // the turning globe, on the PC only (drawGlobe)
  if (!device) vscode.postMessage({ type: "orbit:systemWanted" }); // the System widget, on the PC only (systemWidget)
  vscode.postMessage({ type: "orbit:researchList" }); // the Research widget's last questions
  if (!device) vscode.postMessage({ type: "orbit:holoList" }); // the Holodeck widget's last holograms
  vscode.postMessage({ type: "orbit:newsRead" }); // the News widget's edition
  vscode.postMessage({ type: "orbit:spotifyRead" }); // the Music widget's player
})();
