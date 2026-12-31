// The orbit's Settings station: every setting Kepler reads, as core/settingsSchema.js describes it (api/settings.js) —
// the groups on the left, the one picked on the right: its help, its sections, a row per setting with the control its
// type wants, a quiet ↺ where it is not at its default. A change is saved as it is made, no save button: the row says
// "Saving…", then a brief ✓ — or, in red, why the server refused it, the input as it was left. What is read only at
// startup says "after restart", and the bar on top counts what waits for one. The search looks through every group,
// the advanced ones too. Beside the settings: the service on this PC (VS Code only, the extension runs it), the
// plugins (each one's switch, keys, settings and connection test) and the marketplace, the connections, pairing a
// phone, and the background tasks. The orbit's host reads all of it while the station shows (assistant/orbitHost.js).
// Its style: media/settings.css.
//
// mountSettings({ root, post, state, keep, active, inVsCode, mutedChats, unmute, mutedPipelines, unmutePipeline }): root the station's element (an
// .st); post(m) to the host; state, keep(patch) what it keeps over reloads (the group picked, "Show advanced", the
// plugins tab and the plugins unfolded); active() whether it shows; inVsCode whether the extension is there to run the
// service; mutedChats() the muted Teams chats as [{ id, name }], unmute(id) hears one again; mutedPipelines() the muted
// GitHub pipelines as [{ repo, workflow }], unmutePipeline(repo, workflow) hears one again; themes() the orbit's themes
// as { shown, list: [{ key, title, ready }] } (orbit.js themeChoice); touch, in the phone's app only: a screen a level — the
// groups, a group, a plugin's page (media/touch.css) — with { name(): this Kepler's as the phone calls it, others(): the
// other Keplers' as [{ id, name, why }] (why: it cannot be opened now), goto(id) one's settings, device() the app's own (null: not from here), leave() }.
// It returns { render, news() the same for what came from outside, home() the first level again, up() a level up (false: it is the first),
// receive(state, saved), error(errors, paths), connections(list), embeddings(d), sttModel(d, error), ttsVoices(d, error), ttsSample(m), bgHealth(map), service(m),
// keplers(m), plugins(list), pluginResult(m), connectionResult(m), showGroup(id), showPlugin(id), pair(m), identity(m) }.
function mountSettings({ root, post, state: kept, keep, active, inVsCode, mutedChats, unmute, mutedPipelines, unmutePipeline, intro, openMarket, themes, touch = null }) {
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const when = (iso) => new Date(iso).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const ago = (iso) => {
  if (!iso) return "never";
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  return s < 60 ? `${s} s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`;
};
const every = (s) => (s < 60 ? `${s} s` : s < 3600 ? `${Math.round(s / 60)} min` : `${+(s / 3600).toFixed(1)} h`);
const isUrl = (s) => /^https?:\/\//.test(String(s ?? ""));
// A value as the reset's title says it: a list's items, a switch's on or off.
const WEEK = [["mon", "Mon"], ["tue", "Tue"], ["wed", "Wed"], ["thu", "Thu"], ["fri", "Fri"], ["sat", "Sat"], ["sun", "Sun"]];
const said = (v) => (Array.isArray(v) ? v.join(", ") || "empty" : typeof v === "boolean" ? (v ? "on" : "off") : v === null || v === "" ? "empty" : String(v));

let data = null;                          // GET /api/settings: { groups, settings, restartPending, models }
let conns = null, bg = null;              // the connections, the background tasks: null until read
let emb = null, reembedAsked = false;     // the embeddings' space and re-embed (GET /api/embeddings), a Re-embed on its way
let stm = null, stmBusy = false, stmNote = null; // the offline speech model (GET /api/settings/stt-model), an action on its way, its refusal
// The choices that need something downloaded. Picked before it is there, the server keeps them until it is (data.waits).
const NEEDS_MODEL = { "voice.stt.provider": "local", "voice.stt.phone": "kepler" }, NEEDS = { "voice.tts.provider": "local", ...NEEDS_MODEL };
let ttv = null, ttvBusy = false, ttvNote = null; // the offline voices (GET /api/settings/tts-voices), an action on its way, its refusal
let ttvShown = false;                    // … shown though another voice speaks
let ttvSample = null;                     // the voice whose sample is on its way or playing
let kep = null, kepBusy = false, kepNote = null; // the other Keplers (GET /api/keplers), an action on its way, its refusal
let kepFound = null, kepAddress = "";     // what the last search found, the address typed
let plugs = null;                         // the plugins (core/plugins.js pluginSummaries): null until read
let group = kept.group ?? null;           // the group picked (kept)
let advanced = kept.advanced === true;    // "Show advanced" (kept)
const openPl = new Set(kept.openPlugins ?? []); // the plugins unfolded (kept)
let q = "";                               // the search, lower case
let who = "the assistant";                // the assistant's name, once the page knows it (identity)
const Who = () => who.charAt(0).toUpperCase() + who.slice(1);
const pending = new Map();                // path → the value on its way (a reset: the default it goes back to)
const failed = new Map();                 // path → { why, value }: refused — the reason in red, the input kept
const saved = new Map();                  // path → when its save came back: the brief ✓
let svc = { status: null, busy: null, note: "", error: "" }, svcTimer = 0; // the service (extension.js onService)
const bgBusy = new Set();                 // a task's button: clicked, not read since
const plBusy = new Map();                 // plugin id → the action on its way (patch, test, install, uninstall)
const plNote = new Map();                 // plugin id → { ok, text }: a test's outcome, a refusal, an install's word
const connBusy = new Map();               // core connection id → its key's action on the way (key, test)
const connNote = new Map();               // core connection id → { ok, text }: a test's outcome, a refusal
const enabling = new Map();               // plugin id → the switch as sent, until the plugins come back saying so
const drafts = new Map();                 // "<id>:<ENV>" → a key typed and not saved yet (never drawn into the HTML)
const changedNow = new Set();             // plugins installed or uninstalled since the server started: a restart applies it
const armed = new Set();                  // a two-step button pressed once (restart, install, uninstall)
let restarting = null;                    // null | "busy" | { error }
let pairing = null, pairBusy = false;     // the pairing code ({ url, payload, svg } | { error }), its ask on the way
let lastHtml = "", drawing = false;

const FIND = '<input class="st-q" type="search" placeholder="Search settings" aria-label="Search settings" autocomplete="off" spellcheck="false">';
root.innerHTML = touch ? `<div class="st-bar"><button type="button" class="t-back" data-up aria-label="Back"></button><div class="st-bt"></div></div>
  <div class="st-find">${FIND}</div><div class="st-body"></div><div class="st-foot"></div>` : `<div class="st-top"><div class="st-h">Settings</div>
    ${FIND}
    <button type="button" class="st-advsw" role="switch" aria-checked="${advanced}"><span class="st-sw" aria-hidden="true"></span>Show advanced</button></div>
  <div class="st-body"></div>`;
const qEl = root.querySelector(".st-q"), advEl = root.querySelector(".st-advsw"), body = root.querySelector(".st-body");
let at = [];                              // on touch the levels open: [] the groups, [group], ["plugins", a plugin's id]
const trail = [];                         // … and the ones Back leads to: { at, top: how far it was scrolled }
let hold = false;                         // … nothing is drawn while a tap is on its way (focusout)
const openHelp = new Set();               // … and the long helps read in full (a setting's path)

const entry = (path) => data.settings.find((e) => e.path === path);
// What a row shows: the input while it is refused or on its way, else what the server runs on.
const current = (e) => (failed.has(e.path) ? failed.get(e.path).value : pending.has(e.path) ? pending.get(e.path) : data.waits?.[e.path] ?? e.value);
const shows = (e) => advanced || !e.advanced;
// A setting bound to a model's provider (shownFor: a budget in dollars or in Copilot's requests) is there only while the
// model, as it stands on the page, runs there: one of Copilot's, or a Claude model while background work runs on Copilot
// (assistant/runs.js — a plugin's rounds are background work). Or bound to another setting's value (is: what only OpenAI's
// voices know, while OpenAI speaks).
const runsOn = (v) => (String(v ?? "").startsWith("copilot:") || current(entry("llm.backgroundProvider")) === "copilot" ? "copilot" : "claude");
const fits = ({ path, shownFor: f }) => !f || (path === "voice.tts.keepReady" && ttv?.live.state !== "ready" ? false : f.is ? f.is.includes(current(entry(f.path))) : runsOn(current(entry(f.path))) === f.provider);
const matches = (e) => [e.label, e.help, e.path, e.section, e.plugin && pluginName(e.plugin)].some((x) => String(x ?? "").toLowerCase().includes(q));
// A select's choices; the value the server has, when it is none of them (a hand-edited config, a model not listed),
// too. A model left empty follows another (the review model, the main model): its first choice says so. Picked, it is
// a reset.
const follows = (e) => e.type === "model" && e.default == null;
function choices(e) {
  let xs = e.type === "model" ? data.models.map((m) => ({ value: m, label: m })) : e.options;
  // A model field (or a select of models) that offers Copilot too: its models after Claude's, saved as "copilot:<id>"
  // (core/providers.js).
  const copilot = e.copilot ? data.copilotModels ?? [] : [];
  if (copilot.length) xs = [...xs.map((o) => ({ ...o, group: "Claude" })), ...copilot.map((m) => ({ value: `copilot:${m.id}`, label: m.label, group: "GitHub Copilot" }))];
  if (follows(e)) {
    const base = e.defaultFrom ? `Same as ${entry(e.defaultFrom).label.toLowerCase()}` : "Default";
    xs = [{ value: "", label: `${base}${e.isDefault && e.value ? ` · ${e.value}` : ""}` }, ...xs];
  }
  const v = current(e);
  if (e.type === "select" && v == null) xs = [{ value: "", label: "None picked" }, ...xs];
  return v == null || v === "" || xs.some((o) => String(o.value) === String(v)) ? xs : [...xs, { value: v, label: String(v) }];
}
// The choice a select shows: the "follows" one while the setting is unset.
const chosen = (e) => (follows(e) && e.isDefault && !pending.has(e.path) && !failed.has(e.path) ? "" : String(current(e) ?? ""));
// A select's options, in their groups where they have one (Claude's and Copilot's models); the rest stand alone.
function optionsOf(e) {
  let out = "", open = null;
  for (const o of choices(e)) {
    const g = o.group ?? null;
    if (g !== open) { out += `${open ? "</optgroup>" : ""}${g ? `<optgroup label="${esc(g)}">` : ""}`; open = g; }
    out += `<option value="${esc(o.value)}"${String(o.value) === chosen(e) ? " selected" : ""}>${esc(o.label)}</option>`;
  }
  return open ? `${out}</optgroup>` : out;
}

// ── a row: its label and help, its control, how its save went ──
function control(e) {
  const v = current(e), p = esc(e.path), label = esc(e.label);
  const n = (k) => (e[k] == null ? "" : ` ${k}="${esc(e[k])}"`);
  switch (e.type) {
    case "bool": return `<button type="button" class="st-sw" role="switch" aria-checked="${!!v}" aria-label="${label}" data-bool="${p}"></button>`;
    case "number": return `<span class="st-num"><input type="number" data-path="${p}" value="${esc(v)}"${n("min")}${n("max")}${n("step")} aria-label="${label}"><span class="st-unit">${esc(e.unit)}</span></span>`;
    case "text": return `<input type="text" class="st-text" data-path="${p}" value="${esc(v)}" aria-label="${label}" autocomplete="off" spellcheck="false">`;
    case "textarea": return `<textarea data-path="${p}" rows="4" aria-label="${label}" spellcheck="false">${esc(v)}</textarea>`;
    case "select": case "model":
      return `<select data-path="${p}" aria-label="${label}">${optionsOf(e)}</select>`;
    case "days": // the weekdays, each on or off (Monday first)
      return `<span class="st-days" role="group" aria-label="${label}">${WEEK.map(([d, l]) => `<button type="button" data-day="${p}" data-d="${d}" aria-pressed="${(v ?? []).includes(d)}">${l}</button>`).join("")}</span>`;
    case "list": case "repos": {
      const chip = (x, i, at = null) => `<span class="st-chip">${esc(x)}<button type="button" data-rm="${p}" data-i="${i}"${at === null ? "" : ` data-at="${at}"`} title="Remove" aria-label="Remove ${esc(x)}">×</button></span>`;
      const add = (hint) => `<input class="st-add" data-add="${p}" placeholder="${hint}" aria-label="Add to ${label}" autocomplete="off" spellcheck="false" enterkeyhint="done">${touch ? `<button type="button" class="btn sm" data-add-now="${p}">Add</button>` : ""}`;
      if (e.type === "list") return `<div class="st-list">${(v ?? []).map((x, i) => chip(x, i)).join("")}
        ${add("Add…")}</div>`;
      // The repositories by their folder, those right under the working folder first.
      const own = v.flatMap((x, at) => (typeof x === "string" ? [chip(x, 0, at)] : [])), rest = v.some((x) => typeof x !== "string");
      const box = (title, chips) => `<div class="st-rg">${title ? `<div class="st-help st-in">${esc(title)}</div>` : ""}<div class="st-list">${chips.join("")}</div></div>`;
      return `${own.length ? box(rest ? "The working folder" : "", own) : ""}${v.map((g, at) => (typeof g === "string" ? "" : box(g.root, g.repos.map((x, i) => chip(x, i, at))))).join("")}<div class="st-list">${add("Add: a name or C:/folder/repo")}</div>`;
    }
  }
  throw new Error(`no control for a setting of type "${e.type}" (${e.path})`);
}
// On touch a long help shows two lines, a tap all of it.
const HELP_LONG = 110;
const helpOf = (e) => (!e.help ? "" : touch && e.help.length > HELP_LONG
  ? `<button type="button" class="st-help st-fold2" data-help="${esc(e.path)}" aria-expanded="${openHelp.has(e.path)}"><span>${esc(e.help)}</span></button>` : `<div class="st-help">${esc(e.help)}</div>`);
function row(e, mark) {
  const p = e.path, f = failed.get(p), wide = ["textarea", "list", "repos"].includes(e.type), due = data.restartPending.includes(p);
  const st = pending.has(p) ? '<span class="st-st">Saving…</span>' : saved.has(p) ? '<span class="st-st ok" role="status" aria-label="Saved">✓</span>' : "";
  const reset = e.isDefault ? '<span class="st-reset" aria-hidden="true"></span>'
    : `<button type="button" class="st-reset" data-reset="${esc(p)}" title="Back to the default: ${esc(said(e.default).slice(0, 120))}" aria-label="Reset ${esc(e.label)}">↺</button>`;
  const tags = (e.restart ? `<span class="st-tag${due ? " due" : ""}" title="${due ? "Changed: it applies once the server restarts" : "Read as the server starts"}">after restart</span>` : "")
    + (e.advanced && (mark || (advanced && !touch)) ? '<span class="st-tag">advanced</span>' : "");
  const waits = !f && !pending.has(p) && data.waits?.[p] !== undefined
    ? `<div class="st-until">${p === "voice.tts.provider" ? "Download a voice below: it speaks from then on" : "Holds once the download below is done"}. Until then: ${esc(choices(e).find((o) => o.value === e.value)?.label ?? e.value)}.</div>` : "";
  const label = `<div class="st-l"><div class="st-lt"><span title="${esc(p)}">${esc(e.label)}</span>${tags}</div>${helpOf(e)}${waits}</div>`;
  return `<div class="st-row t-${e.type}${wide ? " wide" : ""}${f ? " bad" : ""}">${label}
    ${wide ? `<div class="st-c">${st}${reset}</div><div class="st-w">${control(e)}</div>` : `<div class="st-c">${st}${control(e)}${reset}</div>`}
    ${f ? `<div class="st-err">${esc(f.why)}</div>` : ""}</div>`;
}
const sec = (name, inner, side = "") => `<section class="st-sec"><div class="st-sh"><span>${esc(name)}</span>${side ? `<span class="n">${side}</span>` : ""}</div><div class="st-box">${inner}</div></section>`;
// The rows by their section, in the schema's order; name(e) is what a section is called (the search adds the plugin).
function sections(entries, mark = false, name = (e) => e.section) {
  const by = new Map();
  for (const e of entries) by.set(name(e), [...(by.get(name(e)) ?? []), e]);
  return [...by].map(([title, xs]) => sec(title, xs.map((e) => row(e, mark)).join(""))).join("");
}
const hiddenNote = (n) => (n ? `<div class="st-more">${plural(n, "advanced setting")} hidden · <button type="button" class="st-link" data-adv>Show advanced</button></div>` : "");

// A button that asks once more before it acts: the first press arms it for 4 s, the second goes.
function armedTwice(key) {
  if (armed.delete(key)) return true;
  armed.add(key);
  setTimeout(() => { if (armed.delete(key)) render(); }, 4000);
  render();
  return false;
}

// ── General: the service on this PC, as the extension sees it ──
const SVC_BUSY = { install: "Installing…", uninstall: "Uninstalling…", restart: "Restarting…" };
function serviceSection() {
  const s = svc.status, b = svc.busy;
  const [dot, head, sub] = !s ? ["", "Checking…", ""]
    : s.installed && s.tray && s.up ? ["up", "Runs as a service", "In the background from your logon on, with its tray icon: right-click it for the logs, a restart, or to quit."]
    : s.installed && s.tray ? ["wait", `The service is starting ${who}…`, "Its tray runs; the server answers in a moment."]
    : s.installed ? ["", "Installed, its tray not running", "It starts at your next logon — or now."]
    : s.up ? ["up", "Runs in a console", "It ends with its console window. As a service it starts at every logon, in the background, with a tray icon for its logs."]
    : ["", `${Who()} is not running`, "As a service it starts at every logon, in the background, with a tray icon for its logs."];
  const btn = (action, label, primary = false) => `<button type="button" class="btn sm${primary ? " primary" : ""}" data-svc="${action}"${b ? " disabled" : ""}>${label}</button>`;
  const acts = !s ? "" : s.installed ? `${s.tray ? btn("restart", "Restart") : btn("install", "Start it now", true)}${btn("uninstall", "Uninstall")}` : btn("install", "Install as a service", true);
  const msg = b ? SVC_BUSY[b] : svc.error || svc.note;
  return sec(`${Who()} on this PC`, `<div class="st-svc"><div class="st-svch"><i class="${dot}"></i>${esc(head)}</div>${sub ? `<p>${esc(sub)}</p>` : ""}
    ${acts ? `<div class="st-acts">${acts}</div>` : ""}${msg ? `<p class="st-svcm${svc.error && !b ? " err" : ""}">${esc(msg)}</p>` : ""}</div>`);
}
// ── General: the setup wizard again — every step shows what is set; one skipped before (the voice, the phone)
// can be done now. The host opens it (orbit:openSetup). ──
function setupSection() {
  return sec("Setup", `<div class="st-pad"><p class="st-help">The setup wizard again: every step shows what is set and can change it, and a step you skipped (the voice, the phone) can be done now.</p>
    <div class="st-acts"><button type="button" class="btn sm" data-setup-open>Open the setup</button></div></div>`);
}
// ── General: the orbit's theme — its own lights and what the running plugins bring (their manifest's themes); one for every
// screen, the phone's too. A plugin switched on since the page loaded needs it loaded again ──
function themeSection() {
  if (!themes) return "";
  const { shown, list } = themes();
  const opts = list.map((t) => `<option value="${esc(t.key)}"${t.key === shown ? " selected" : ""}${t.ready ? "" : " disabled"}>${esc(t.title)}${t.ready ? "" : " (reload the orbit)"}</option>`).join("");
  return sec("Look", `<div class="st-row t-select"><div class="st-l"><div class="st-lt"><span>Theme</span></div>
    <div class="st-help">The orbit's light and colours, on every screen. More come with plugins${touch ? "." : ': <button type="button" class="st-link" data-market>find more in the Marketplace</button>.'}</div></div>
    <div class="st-c"><select data-orbit-theme aria-label="Theme">${opts}</select></div></div>`);
}
// ── General: getting to know each other (media/intro.js) — the conversation that writes the owner's profile, which
// chat, voice, Teams drafts, the sessions and the morning edition follow; done again, or the profile read and changed ──
function introSection() {
  if (!intro) return "";
  return sec("Getting to know you", `<div class="st-pad"><p class="st-help">A conversation with ${esc(who)} about how you work and how you like to be talked to; from it ${esc(who)} writes your profile, which the chat, the voice, Teams drafts, the sessions and the morning edition follow. Skipped, ${esc(who)} stays neutral. You can talk again at any time, and read, change or delete the profile.</p>
    <div class="st-acts"><button type="button" class="btn sm primary" data-intro-start>Talk</button><button type="button" class="btn sm" data-intro-profile>Your profile</button></div></div>`);
}
// ── Voice: a download, said so that nobody takes it for stuck: how much of how much, how fast and how long still, or that
// nothing comes (assistant/sttModel.js createPace) ──
const size = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`);
const lasts = (s) => (s < 60 ? `${Math.ceil(s / 5) * 5} s` : s < 5400 ? `${Math.ceil(s / 60)} min` : `${(s / 3600).toFixed(1)} h`);
function progress(d) {
  const how = d.quiet >= 10 ? `nothing has come for ${d.quiet} s: is the network there?` : d.rate ? `${(d.rate / 1e6).toFixed(1)} MB/s, about ${lasts(d.left)} left` : "";
  return `<progress class="st-prog" value="${d.done}" max="${d.total}" aria-label="Download"></progress>
    <div class="st-pace${d.quiet >= 10 ? " quiet" : ""}"><b>${Math.floor((100 * d.done) / d.total)} %</b><span>${[`${size(d.done)} of ${size(d.total)}`, how].filter(Boolean).join(" · ")}</span></div>`;
}
// ── Voice: the offline speech model (assistant/sttModel.js) — downloaded here before Listening can be this computer,
// removed once it is not ──
function sttModelSection() {
  const wanted = Object.entries(NEEDS_MODEL).some(([path, v]) => current(entry(path)) === v);
  if (!stm || (!wanted && (stm.state === "absent" || stm.support?.ok !== true))) return "";
  const s = stm, mb = (b) => `${Math.round(b / 1e6)} MB`, ok = s.support?.ok === true;
  const inUse = current(entry("voice.stt.provider")) === "local";
  const [dot, head] = !ok ? ["missing", "Not available on this computer"]
    : s.state === "ready" ? ["ok", `Downloaded: ${mb(s.total)} on this computer`]
    : s.state === "downloading" ? ["", "Downloading"]
    : s.state === "failed" ? ["error", "The download failed"]
    : ["off", `Not downloaded (${mb(s.total)})`];
  const why = !ok ? s.support?.detail : s.state === "failed" ? s.error : null;
  const btn = !ok || s.state === "downloading" ? ""
    : s.state === "ready" ? `<button type="button" class="btn sm${armed.has("sttRemove") ? " primary" : ""}" data-stt-model="remove"${stmBusy || inUse ? " disabled" : ""} title="${inUse ? "Switch Listening to OpenAI or Off first" : "Delete the model's files"}">${armed.has("sttRemove") ? "Click again to remove" : "Remove"}</button>`
    : `<button type="button" class="btn sm primary" data-stt-model="download"${stmBusy ? " disabled" : ""}>${s.state === "failed" ? "Try again" : "Download"}</button>`;
  const bar = s.state === "downloading" ? progress(s) : "";
  return sec("Offline speech recognition", `<div class="st-row"><div class="st-l"><div class="st-lt"><i class="st-dot ${dot}"></i>${esc(s.name)}</div>
      <div class="st-help st-in">${esc(head)}. Free, about 670 MB to download once; in our test with German phone recordings about as accurate as OpenAI, and faster. The phone app's tap-to-talk sends AAC, which it reads with ffmpeg (on PATH).</div>
      ${bar}${why ? `<div class="st-err st-in">${esc(why)}</div>` : ""}${stmNote ? `<div class="st-err st-in">${esc(stmNote)}</div>` : ""}</div>
    <div class="st-c">${btn}</div></div>`);
}
function sttModelAction(action) {
  stmBusy = true;
  stmNote = null;
  post({ type: "orbit:sttModel", action });
  render();
}
// ── Voice: the offline voices (assistant/ttsLocal.js) — the starter voices and the phonemizer downloaded, a voice heard
// and picked; the owner's own ones are folders this only lists ──
function ttsVoicesSection() {
  if (!ttv || !voicesShow()) return "";
  const s = { ...ttv, voices: ttv.voices.filter((v) => !v.live) }, mb = (b) => `${Math.round(b / 1e6)} MB`;
  const intro = `<div class="st-pad"><p class="st-help">Free, offline and quick. A voice of your own works too: train one with <a href="https://github.com/OHF-Voice/piper1-gpl" target="_blank" rel="noreferrer">Piper</a> or get one elsewhere, and put its .onnx and .onnx.json into a folder of their own in <code>${esc(s.folder)}</code>.</p></div>`;
  if (!s.support.ok) return sec("Offline voices", `${intro}<div class="st-row"><div class="st-l"><div class="st-lt"><i class="st-dot missing"></i>Not available on this computer</div><div class="st-err st-in">${esc(s.support.detail)}</div></div></div>`);
  const speaking = current(entry("voice.tts.provider")) === "local" ? current(entry("voice.tts.localVoice")) : null;
  const btn = (action, voice, label, { primary = false, off = ttvBusy, title = "" } = {}) => `<button type="button" class="btn sm${primary ? " primary" : ""}" data-tts="${action}" data-voice="${esc(voice)}"${off ? " disabled" : ""}${title ? ` title="${esc(title)}"` : ""}>${label}</button>`;
  const line = (dot, name, help, why, bar, acts) => `<div class="st-row"><div class="st-l"><div class="st-lt"><i class="st-dot ${dot}"></i>${esc(name)}</div>
    <div class="st-help st-in">${esc(help)}</div>${bar}${why ? `<div class="st-err st-in">${esc(why)}</div>` : ""}</div><div class="st-c">${acts}</div></div>`;
  // One that can be downloaded: how far it is, what went wrong, its button.
  const item = (m, voice, name, what) => {
    const loading = m.state === "downloading";
    return line(loading ? "" : m.state === "failed" ? "error" : "off", name, `${what} ${loading ? "Downloading" : `Not downloaded (${mb(m.total)})`}.`, m.state === "failed" ? m.error : null,
      loading ? progress(m) : "", loading ? "" : `${voice ? btn("example", voice, ttvSample === voice ? "Playing…" : "Listen", { off: ttvSample !== null }) : ""}` + btn("download", voice, m.state === "failed" ? "Try again" : "Download", { primary: true }));
  };
  const usable = s.phonemizer.state === "ready";
  const rows = s.voices.map((v) => (v.problem ? line("error", v.label, "This folder holds no voice that works.", v.problem, "", "")
    : line(v.id === speaking ? "ok" : "off", v.label, `${v.starter ? "Starter voice" : "Your own voice"}, speaks ${languageOf(v.language)}.${v.id === speaking ? " It speaks now." : ""}`, null, "",
      `${btn("sample", v.id, ttvSample === v.id ? "Playing…" : "Listen", { off: !usable || ttvSample !== null })}${v.id === speaking ? "" : btn("use", v.id, "Use", { primary: true, off: !usable })}${v.starter && v.id !== speaking ? btn("remove", v.id, armed.has(`ttsRemove:${v.id}`) ? "Click again to remove" : "Remove") : ""}`)));
  const more = s.starters.filter((x) => x.state !== "ready").map((x) => item(x, x.id, x.label, `Starter voice, speaks ${languageOf(x.language)}, licence ${x.license}.`));
  const ph = usable ? "" : item(s.phonemizer, "", "Phonemizer", "Every offline voice needs it: it turns text into sounds (espeak-ng, licence GPL-3.0). It is not part of the program and comes from npm, with the first starter voice or on its own.");
  return sec("Offline voices", `${intro}${ph}${rows.join("")}${more.join("")}${ttvNote ? `<div class="st-pad"><div class="st-err st-in">${esc(ttvNote)}</div></div>` : ""}`);
}
function ttsAction(action, voice) {
  ttvNote = null;
  if (action === "use") useVoice(voice);
  else if (action === "sample" || action === "example") { ttvSample = voice; post({ type: "orbit:ttsSample", voice, example: action === "example" }); }
  else { ttvBusy = true; post({ type: "orbit:ttsVoices", action, voice: voice || null }); }
  render();
}
const LANGUAGES = new Intl.DisplayNames(["en"], { type: "language" });
const languageOf = (code) => { try { return LANGUAGES.of(code); } catch { return code; } };
// ── Voice: the live voices (assistant/liveVoice.js) — a large model on the owner's Nvidia card, installed here; the ones
// that come along ──
const speaksHere = () => current(entry("voice.tts.provider")) === "local", voicesShow = () => speaksHere() || ttvShown;
// Another voice speaks, but some of this computer's are still there: one line, which opens them (to remove them, say).
function unusedVoicesSection() {
  if (!ttv || voicesShow()) return "";
  const names = [ttv.live.state === "ready" && "the live voices", ...ttv.voices.filter((v) => !v.live).map((v) => v.label)].filter(Boolean);
  return names.length ? sec("On this computer", `<div class="st-row"><div class="st-l"><div class="st-help">Not in use now: ${esc(names.join(", "))}.</div></div><div class="st-c"><button type="button" class="btn sm" data-tts-show>Show</button></div></div>`) : "";
}
function liveVoicesSection() {
  if (!ttv || !voicesShow()) return "";
  const s = ttv.live, at = (html) => sec("Live voices", html), help = "Speech with a tone of its own, on this computer: a large model reads out of the text how a sentence is meant. It needs an Nvidia card with 6 GB and starts speaking within a second. Make one of your own in the Voice studio, in the orbit's rail.";
  const intro = `<div class="st-pad"><p class="st-help">${help}</p></div>`;
  const row = (dot, name, text, why, bar, acts) => `<div class="st-row"><div class="st-l"><div class="st-lt"><i class="st-dot ${dot}"></i>${esc(name)}</div><div class="st-help st-in">${esc(text)}</div>${bar}${why ? `<div class="st-err st-in">${esc(why)}</div>` : ""}</div><div class="st-c">${acts}</div></div>`;
  const btn = (data, label, { primary = false, off = false } = {}) => `<button type="button" class="btn sm${primary ? " primary" : ""}" ${data}${off ? " disabled" : ""}>${label}</button>`;
  const tts = (a, v) => `data-tts="${a}" data-voice="${esc(v)}"`;
  // Before it is installed the voices that come along are heard from their examples.
  const heard = ttv.along.map((v) => row("off", v.label, `Comes along, speaks ${languageOf(v.language)}.`, null, "", btn(tts("example", v.id), ttvSample === v.id ? "Playing…" : "Listen", { off: ttvSample !== null }))).join("");
  if (s.support.ok === false && s.state !== "ready") return at(intro + row("missing", "Not available on this computer", s.support.detail, null, "", ""));
  if (s.state === "installing") {
    const step = { packages: "Step 1 of 3: its packages", model: "Step 2 of 3: the model", start: `Step 3 of 3: started once, which packs the model for your card. That takes a minute or two, ${lasts(s.seconds)} so far` }[s.step];
    return at(intro + row("", "Installing", `${step}. It goes on while you do something else.`, null, `${s.step === "start" ? '<progress class="st-prog" aria-label="Starting"></progress>' : progress(s)}${s.note ? `<div class="st-now">${esc(s.note)}</div>` : ""}`, "") + heard);
  }
  if (s.state !== "ready") return at(intro + row(s.state === "failed" ? "error" : "off", s.support.detail, `Not installed. About ${s.neededGb} GB of disk space, 9 GB of it downloaded: the model VoxCPM2 (Apache-2.0) and its packages. A small offline voice for English or German comes with it, if you have none: it speaks while the large one loads (70 MB, its phonemizer under GPL-3.0).`, s.error, "", btn('data-live="install"', s.state === "failed" ? "Try again" : "Install", { primary: true, off: s.support.ok !== true })) + heard + (ttvNote ? `<div class="st-pad"><div class="st-err st-in">${esc(ttvNote)}</div></div>` : ""));
  const speaking = current(entry("voice.tts.provider")) === "local" ? current(entry("voice.tts.localVoice")) : null;
  const rows = ttv.voices.filter((v) => v.live).map((v) => row(v.id === speaking ? "ok" : v.problem ? "error" : "off", v.label, `Live voice, speaks ${languageOf(v.language)}.${v.id === speaking ? " It speaks now." : ""}`, v.problem, "",
    `${btn(tts("sample", v.id), ttvSample === v.id ? "Playing…" : "Listen", { off: ttvSample !== null })}${v.id === speaking ? "" : btn(tts("use", v.id), "Use", { primary: true })}`));
  return at(`${intro}${rows.join("")}${ttv.voices.some((v) => v.live && v.id === speaking) ? "" : `<div class="st-pad">${btn('data-live="remove"', armed.has("liveRemove") ? "Click again to remove them all" : "Remove the live voices")}</div>`}`);
}
function liveAction(action) {
  if (action === "remove" && !armedTwice("liveRemove")) return;
  ttvNote = null;
  post({ type: "orbit:liveVoices", action });
  render();
}
// An offline voice picked: it and Speech on this computer saved together, since the one is refused without the other.
function useVoice(id) {
  const changes = { "voice.tts.localVoice": id, "voice.tts.provider": "local" };
  for (const [path, value] of Object.entries(changes)) { failed.delete(path); saved.delete(path); pending.set(path, value); }
  post({ type: "orbit:settingsSave", changes });
  render();
}
// While General shows, the service's state every 3 s (none while an action runs: its answer comes by itself).
const svcShows = () => inVsCode && active() && !!data && !q && group === "general";
function svcWatch() {
  if (svcTimer || !svcShows()) return;
  post({ type: "ext:service", action: "status" });
  svcTimer = setInterval(() => {
    if (!svcShows()) { clearInterval(svcTimer); svcTimer = 0; return; }
    if (!svc.busy) post({ type: "ext:service", action: "status" });
  }, 3000);
}

// ── Teams' panel: the chats muted from their header (orbit.js teamsMute) ──
function mutedSection() {
  const xs = mutedChats();
  return sec("Muted chats", xs.length ? xs.map((c) => `<div class="st-row"><div class="st-l"><div class="st-lt">${esc(c.name)}</div></div>
      <div class="st-c"><button type="button" class="btn sm" data-unmute="${esc(c.id)}">Unmute</button></div></div>`).join("")
    : '<div class="st-empty">No muted chats.</div>', xs.length ? "they never wait for you and wake nothing" : "");
}
// ── GitHub's panel: the pipelines muted from their red card (orbit.js pipelinesHTML) ──
function mutedPipelinesSection() {
  const xs = mutedPipelines();
  return sec("Muted pipelines", xs.length ? xs.map((p) => `<div class="st-row"><div class="st-l"><div class="st-lt">${esc(p.repo)}</div><div class="st-help">${esc(p.workflow)}</div></div>
      <div class="st-c"><button type="button" class="btn sm" data-unmute-repo="${esc(p.repo)}" data-unmute-wf="${esc(p.workflow)}">Unmute</button></div></div>`).join("")
    : '<div class="st-empty">No muted pipelines.</div>', xs.length ? "they never pop up red and wake nothing" : "");
}

// ── Plugins: each one's switch, state, keys, settings and test; the marketplace ──
const pluginName = (id) => plugs?.find((p) => p.id === id)?.name ?? id;
const runs = (p) => p.state === "active";
const switchedOn = (p) => (enabling.has(p.id) ? enabling.get(p.id) : p.enabled);
// On or off as configured, not as it runs: a restart applies it. A plugin this system cannot run, or whose manifest or
// start failed, waits on no restart.
const pluginPending = () => (plugs ?? []).filter((p) => p.state !== "unsupported" && p.state !== "error" && p.enabled !== runs(p));
function pluginState(p) {
  if (p.state === "unsupported") return ["off", "Not for this system"];
  if (p.state === "error") return ["error", "Error"];
  const on = switchedOn(p);
  if (on !== runs(p)) return ["wait", on ? "On after a restart" : "Off after a restart"];
  return on ? ["on", "Active"] : ["off", "Off"];
}
const CATEGORIES = [["communication", "Communication"], ["productivity", "Productivity"], ["work", "Work"], ["code", "Code"], ["media", "Media"], ["system", "System"], ["fun", "Fun"]];
function noteOf(id) {
  const n = plNote.get(id);
  return n ? `<div class="st-plnote ${n.ok ? "ok" : "err"}" role="status">${esc(n.text)}</div>` : "";
}
function secretRow(p, s) {
  const k = `${p.id}:${s.env}`, busy = plBusy.has(p.id) ? " disabled" : "";
  const link = isUrl(s.url) ? ` <a href="#" data-open="${esc(s.url)}">Get one</a>` : "";
  return `<div class="st-row wide"><div class="st-l"><div class="st-lt"><i class="st-dot ${s.set ? "ok" : s.required === false ? "off" : "missing"}" title="${s.set ? "Set" : "Not set"}"></i>${esc(s.label)}<span class="st-tag">${esc(s.env)}</span>${s.required === false ? '<span class="st-tag">optional</span>' : ""}</div>
      ${s.help || link ? `<div class="st-help">${esc(s.help)}${link}</div>` : ""}</div>
    <div class="st-c">${s.set ? `<span class="st-st">set</span><button type="button" class="btn sm" data-pl-clear="${esc(p.id)}" data-env="${esc(s.env)}"${busy}>Clear</button>` : ""}</div>
    <div class="st-w st-secw"><input type="password" class="st-text" data-secret="${esc(k)}" placeholder="${s.set ? "Replace it: paste the new one" : "Paste it here"}" aria-label="${esc(s.label)}" autocomplete="off" spellcheck="false">
      <button type="button" class="btn sm" data-pl-save="${esc(p.id)}" data-env="${esc(s.env)}"${busy}>Save</button></div></div>`;
}
function pluginDetails(p) {
  const parts = [];
  if (p.reason) parts.push(`<div class="st-plr${p.state === "error" ? " err" : ""}">${esc(p.reason)}</div>`);
  if (p.secrets?.length) parts.push(sec("Keys", p.secrets.map((s) => secretRow(p, s)).join(""), "stored on this computer, never shown again"));
  const own = data ? data.settings.filter((e) => e.plugin === p.id && fits(e)) : [];
  parts.push(sections(own.filter(shows)), hiddenNote(own.filter((e) => !shows(e)).length));
  if (p.id === "teams") parts.push(mutedSection());
  if (p.id === "github") parts.push(mutedPipelinesSection());
  const busy = plBusy.get(p.id);
  const test = p.hasTest ? `<button type="button" class="btn sm" data-pl-test="${esc(p.id)}"${busy ? " disabled" : ""}>${busy === "test" ? "Testing…" : "Test connection"}</button>` : "";
  const page = touch ? "" : `<button type="button" class="btn sm" data-market-page="${esc(p.id)}">Its page in the Marketplace</button>`;
  const by = [p.author && `by ${esc(p.author)}`, isUrl(p.homepage) && `<a href="#" data-open="${esc(p.homepage)}">Homepage</a>`].filter(Boolean).join(" · ");
  parts.push(`<div class="st-placts">${test}${page}${by ? `<span class="st-plby">${by}</span>` : ""}</div>${noteOf(p.id)}`);
  return `<div class="st-pldx">${parts.join("")}</div>`;
}
const iconOf = (p) => (/^data:image\/(svg\+xml|png);base64,/.test(p.icon ?? "") ? `<img class="st-pli" src="${esc(p.icon)}" alt="">` : "");
function pluginCard(p) {
  const open = openPl.has(p.id), [cls, label] = pluginState(p);
  return `<div class="st-pl${open ? " open" : ""}" data-pl="${esc(p.id)}">
    <div class="st-plh"><button type="button" class="st-plt" data-pl-open="${esc(p.id)}" aria-expanded="${open}"><i class="st-chev" aria-hidden="true"></i>${iconOf(p)}<b>${esc(p.name)}</b>
        <span class="st-plv">${esc(p.version)} · ${p.builtin ? "built in" : p.local ? "local" : "installed"}</span></button>
      <span class="st-plst ${cls}"><i></i>${label}</span>
      </div>
    <div class="st-pld">${esc(p.description)}</div>
    ${open ? pluginDetails(p) : noteOf(p.id)}</div>`;
}
function installedView() {
  if (!plugs) return '<div class="st-empty">Reading the plugins…</div>';
  const on = plugs.filter((p) => switchedOn(p) && p.state !== "unsupported");
  if (!on.length) return '<div class="st-more">No plugin is on: switch some on in the Marketplace.</div>';
  const known = new Set(CATEGORIES.map(([c]) => c));
  const cats = [...CATEGORIES, [null, "Other"]];
  return cats.map(([c, title]) => {
    const xs = on.filter((p) => (c === null ? !known.has(p.category) : p.category === c));
    return xs.length ? `<section class="st-sec"><div class="st-sh"><span>${title}</span><span class="n">${plural(xs.length, "plugin")}</span></div><div class="st-pls">${xs.map(pluginCard).join("")}</div></section>` : "";
  }).join("");
}
// On touch: a row a plugin, its page a level deeper; those that are off at the end, switched on from theirs. Adding and
// removing one stays the Marketplace's, on the computer.
function pluginRows() {
  if (!plugs) return '<div class="st-empty">Reading the plugins…</div>';
  const known = new Set(CATEGORIES.map(([c]) => c)), all = plugs.filter((p) => p.state !== "unsupported");
  const one = (p) => { const [cls, label] = pluginState(p); return goRow(`data-plugin="${esc(p.id)}"`, iconOf(p) || ICONS.plugins, p.name, p.description, [...drafts].some(([k, v]) => v && k.startsWith(`${p.id}:`)) ? '<em class="wait">key not saved</em>' : cls === "on" || cls === "off" ? "" : `<em class="${cls}">${label}</em>`); };
  const box = (title, xs) => (xs.length ? sec(title, xs.map(one).join("")) : "");
  return [...CATEGORIES, [null, "Other"]].map(([c, title]) => box(title, all.filter((p) => switchedOn(p) && (c === null ? !known.has(p.category) : p.category === c)))).join("")
    + box("Off", all.filter((p) => !switchedOn(p)));
}
function pluginPage(p) {
  const [cls, label] = pluginState(p), on = switchedOn(p);
  return `<div class="st-plp">${iconOf(p)}<p>${esc(p.description)}</p></div>
    ${sec("", `<div class="st-row t-bool"><div class="st-l"><div class="st-lt"><span>Switched on</span></div><div class="st-help">${cls === "on" || cls === "off" ? "A change applies after a restart." : esc(label)}</div></div><div class="st-c"><button type="button" class="st-sw" role="switch" aria-checked="${on}" aria-label="${esc(p.name)}" data-pl-on="${esc(p.id)}"${plBusy.has(p.id) ? " disabled" : ""}></button></div></div>`)}
    ${pluginDetails(p)}<div class="st-note">${esc(p.version)} · ${p.builtin ? "built in" : p.local ? "local" : "installed"}. Plugins are added and removed in the Marketplace, on the computer.</div>`;
}
function pluginsView() {
  if (touch) return pluginRows();
  return `<div class="st-mkbar"><span>Find, add, switch on and set up plugins in the Marketplace.</span><button type="button" class="btn sm primary" data-market>Open the Marketplace</button></div>
    ${installedView()}`;
}

// ── Connections: what each one needs and whether it has it ──
function connectionsView() {
  if (!conns) return sec("Connections", '<div class="st-empty">Reading…</div>');
  const row = (c) => (c.key ? keyRow(c) : `<div class="st-row"><div class="st-l"><div class="st-lt"><i class="st-dot ${c.ok ? "ok" : c.optional ? "off" : "missing"}" title="${c.ok ? "Ready" : c.optional ? "Off" : "Missing"}"></i>${esc(c.label)}${c.kind === "plugin" && c.state !== "active" ? '<span class="st-tag">off</span>' : ""}</div>
      ${c.detail ? `<div class="st-help st-in">${esc(c.detail)}</div>` : ""}</div>
      <div class="st-c">${c.connect && touch ? '<span class="st-st">Sign in on the computer</span>' : c.connect ? `<button type="button" class="btn sm primary" data-open="${esc(c.connect)}" title="Sign in in your browser">Connect</button>` : ""}${c.plugin ? `<button type="button" class="btn sm" data-market-page="${esc(c.plugin)}">Set up</button>` : c.open ? `<button type="button" class="btn sm" data-goto="${esc(c.open)}">Open</button>` : ""}</div></div>`);
  const core = conns.filter((c) => c.kind === "core"), pl = conns.filter((c) => c.kind === "plugin");
  return sec("Core", core.map(row).join(""), `${core.filter((c) => c.ok).length} of ${core.length} ready`)
    + embeddingsSection()
    + (pl.length ? sec("Plugins", pl.map(row).join(""), `${pl.filter((c) => c.ok).length} of ${pl.length} ready`) : "");
}

// A core connection whose key is entered here (api/settings.js CONNECTION_KEYS): the plugins' key row, with its test.
function keyRow(c) {
  const k = c.key, busy = connBusy.get(c.id), off = busy ? " disabled" : "", n = connNote.get(c.id);
  return `<div class="st-row wide"><div class="st-l"><div class="st-lt"><i class="st-dot ${c.ok ? "ok" : "off"}" title="${c.ok ? "Ready" : "Off"}"></i>${esc(c.label)}<span class="st-tag">${esc(k.env)}</span><span class="st-tag">optional</span></div>
      <div class="st-help st-in">${esc(k.help)}</div></div>
    <div class="st-c">${k.set ? `<span class="st-st">set</span><button type="button" class="btn sm" data-conn-test="${esc(c.id)}"${off}>${busy === "test" ? "Testing…" : "Test"}</button><button type="button" class="btn sm" data-conn-clear="${esc(c.id)}"${off}>Clear</button>` : ""}</div>
    <div class="st-w st-secw"><input type="password" class="st-text" data-secret="${esc(`${c.id}:${k.env}`)}" placeholder="${k.set ? "Replace it: paste the new one" : "Paste it here"}" aria-label="${esc(k.label)}" autocomplete="off" spellcheck="false">
      <button type="button" class="btn sm" data-conn-save="${esc(c.id)}" data-env="${esc(k.env)}"${off}>Save</button></div>
    ${n ? `<div class="st-plnote ${n.ok ? "ok" : "err"}" role="status">${esc(n.text)}</div>` : ""}</div>`;
}
function connectionAction(id, action, extra = {}) {
  connBusy.set(id, action);
  connNote.delete(id);
  post({ type: action === "test" ? "orbit:connectionTest" : "orbit:connectionKey", id, ...extra });
  render();
}

// ── The embeddings' space (GET /api/embeddings): the configured provider and model against the space the stored vectors
// are in. A change of provider or model leaves recall blind until every vector is embedded again (Re-embed). ──
function embeddingsSection() {
  if (!emb) return "";
  const r = emb.reembed ?? {};
  const running = r.state === "running";
  const state = running ? `Re-embedding: ${r.done ?? 0} of ${r.total ?? "?"} vectors`
    : emb.mismatch ? `The stored vectors are in ${emb.stored}, the configured space is ${emb.current}: recall finds nothing until they are embedded again.`
    : `Every vector is in ${emb.current}.`;
  const err = r.state === "failed" || r.error ? `<div class="st-err st-in">The last re-embed failed: ${esc(r.error ?? "unknown error")}</div>` : "";
  const button = running ? "" : `<button type="button" class="btn sm${emb.mismatch ? " primary" : ""}" data-reembed${reembedAsked ? " disabled" : ""}>Re-embed</button>`;
  return sec("Embeddings", `<div class="st-row"><div class="st-l"><div class="st-lt"><i class="st-dot ${emb.mismatch && !running ? "missing" : "ok"}"></i>${esc(emb.provider ?? "")}${emb.model ? ` · ${esc(emb.model)}` : ""}</div>
      <div class="st-help st-in">${esc(state)}</div>${err}</div><div class="st-c">${button}</div></div>`);
}

// ── Phone & remote: the pairing code the app scans ──
function pairSection() {
  const r = conns?.find((c) => c.id === "remote");
  const status = r ? `<div class="st-row"><div class="st-l"><div class="st-lt"><i class="st-dot ${r.ok ? "ok" : "off"}"></i>Remote access</div><div class="st-help st-in">${esc(r.detail)}</div></div></div>` : "";
  const inner = pairing?.error ? `<div class="st-err st-pad">${esc(pairing.error)}</div><div class="st-pad st-acts"><button type="button" class="btn sm" data-pair>Try again</button></div>`
    : pairing ? `<div class="st-pair"><div class="st-qr" aria-label="Pairing code">${pairing.svg}</div><div class="st-pairt">
        <p>Scan this code with the phone app: it carries this server's address and its remote-access token.</p>
        <p class="st-pairu">${esc(pairing.url)}</p>
        <p>Anyone with this code reaches the server as you do: keep it to yourself.</p>
        <div class="st-acts"><button type="button" class="btn sm" data-pair-hide>Hide the code</button></div></div></div>`
    : `<div class="st-pad"><p class="st-help">The app needs this server's address and a token. Showing the code turns remote access on: the token is made the first time.</p>
        <div class="st-acts"><button type="button" class="btn sm primary" data-pair${pairBusy ? " disabled" : ""}>${pairBusy ? "Making the code…" : "Show the pairing code"}</button></div></div>`;
  return sec("Pair a phone", status + inner);
}

// ── Phone & remote: the owner's other Keplers (assistant/keplers/) — paired ones with what each may have done here, the
// search, and a pairing's number, which both sides show and confirm ──
const KEP_MAY = [["voice", "Voice"], ["ask", "Questions"], ["tell", "Messages"], ["act", "Tasks"]];
function keplersSection() {
  if (!kep?.on) return "";
  const off = kepBusy ? " disabled" : "", p = kep.pairing;
  const btn = (act, label, { id = "", primary = false, dis = off } = {}) => `<button type="button" class="btn sm${primary ? " primary" : ""}" data-kep="${act}" data-id="${esc(id)}"${dis}>${label}</button>`;
  const line = (dot, name, help, acts, why = "") => `<div class="st-row"><div class="st-l"><div class="st-lt">${dot ? `<i class="st-dot ${dot}"></i>` : ""}${esc(name)}</div><div class="st-help st-in">${esc(help)}</div>${why ? `<div class="st-err st-in">${esc(why)}</div>` : ""}</div><div class="st-c">${acts}</div></div>`;
  const rows = kep.keplers.map((k) => {
    const knows = [k.about?.about, k.about?.version && `Version ${k.about.version}.`].filter(Boolean).join(" ");
    const state = k.connected ? "Connected." : `Not there${k.why ? `: ${k.why}` : ""}${k.seenAt ? `, last seen ${ago(k.seenAt)}` : ""}. It connects by itself.`;
    return line(k.connected ? "ok" : "off", k.name, `${state} ${knows}`, btn("unpair", armed.has(`kepUnpair:${k.id}`) ? "Click again to unpair" : "Unpair", { id: k.id }))
      + `<div class="st-row"><div class="st-l"><div class="st-help st-in">What ${esc(k.name)} may use this Kepler for. Voice: it speaks through this one. Questions: answered here by reading only. Messages: for you, shown in the chat here. Tasks: done here as if you had asked for them on this computer; its sessions may write to the ones here, send them files, and start this Kepler again.</div></div><div class="st-c"><span class="st-days" role="group" aria-label="What ${esc(k.name)} may use this Kepler for">${KEP_MAY.map(([right, label]) => `<button type="button" data-kep="may" data-id="${esc(k.id)}" data-right="${right}" aria-pressed="${!!k.may[right]}"${off}>${label}</button>`).join("")}</span></div></div>`;
  }).join("");
  let add;
  if (p && !p.over) {
    add = `<div class="st-pad st-kep"><p>${p.incoming ? `<b>${esc(p.name)}</b> wants to be connected with this Kepler.` : `Connecting with <b>${esc(p.name)}</b>.`} Open these settings there too: both must show this number.</p>
      <div class="st-kepn" aria-label="Pairing number">${esc(p.code.slice(0, 3))} ${esc(p.code.slice(3))}</div>
      ${p.mine ? `<p class="st-help">Confirmed here. Now confirm it on ${esc(p.name)}.</p>` : `<p class="st-help">Another number there means somebody is in between: cancel then.</p>`}
      <div class="st-acts">${p.mine ? "" : btn("confirm", "The numbers match", { primary: true })}${btn("cancel", "Cancel")}</div></div>`;
  } else {
    const fresh = (kepFound ?? []).filter((f) => !f.paired);
    const found = fresh.map((f) => line("", f.name, f.address, btn("pair", "Connect", { id: f.address, primary: true }))).join("");
    const none = kepFound && !fresh.length ? `<p class="st-help">No other Kepler answered in this network. It must run there with "Other Keplers" switched on, and a firewall may hide it: then start from the other computer, or type its address.</p>` : "";
    const over = p?.over && p.over !== "paired" && p.over !== "cancelled" ? `<div class="st-err">Not connected with ${esc(p.name)}: ${esc(p.over)}.</div>` : "";
    add = `${found}<div class="st-pad"><p class="st-help">This one is "${esc(kep.me.name)}". Open these settings on the other computer too, then connect from one of them. Best from the one that is harder to reach, a work laptop: it opens the line from then on.</p>${none}${over}
      <div class="st-acts">${btn("search", kepBusy === "search" ? "Searching…" : "Search this network", { primary: !found })}<input type="text" class="st-text" data-kep-address value="${esc(kepAddress)}" placeholder="or its address: 192.168.1.20" aria-label="The other Kepler's address" autocomplete="off" spellcheck="false">${btn("address", "Connect")}</div></div>`;
  }
  // What they left here beside the chat: late answers, work done.
  const notes = kep.notes?.length ? `<details class="st-pad"><summary>What they told this one (${kep.notes.length})</summary>${kep.notes.map((n) => `<div class="st-help"><b>${esc(n.kepler)}</b> · ${esc(ago(n.at))}${n.about ? ` · ${esc(n.about.slice(0, 120))}` : ""}<br>${esc(n.text.slice(0, 600))}</div>`).join("")}</details>` : "";
  return sec("Paired Keplers", `${rows}${notes}${add}${kepNote ? `<div class="st-pad"><div class="st-err">${esc(kepNote)}</div></div>` : ""}`);
}
function keplersAction(d) {
  if (d.kep === "unpair" && !armedTwice(`kepUnpair:${d.id}`)) return;
  const send = d.kep === "may" ? { action: "may", id: d.id, may: { [d.right]: !kep.keplers.find((k) => k.id === d.id).may[d.right] } }
    : d.kep === "pair" ? { action: "pair", address: d.id } : d.kep === "address" ? { action: "pair", address: kepAddress } : { action: d.kep, id: d.id };
  kepBusy = d.kep;
  kepNote = null;
  if (d.kep === "search") kepFound = null;
  post({ type: "orbit:keplers", ...send });
  render();
}

// ── System: whether there is a new version (core/updates.js), and how it gets here ──
function updatesSection(entries) {
  const u = data.updates;
  if (!u) return ""; // a server from before this page (VS Code brings its own)
  const state = u.newer ? `<div class="st-row"><div class="st-l"><div class="st-lt"><i class="st-dot ok"></i>Kepler ${esc(u.newer)} is out</div><div class="st-help st-in">You have ${esc(u.have)}. <a href="#" data-open="${esc(u.url)}">What is new</a></div>
      <div class="st-help st-in">${u.install ? `To get it, run this in ${/\birm /.test(u.install) ? "PowerShell" : "a terminal"}. Kepler ends for it, sessions that are at work too, and opens again. What is yours stays:` : u.git ? `To get it, end Kepler, run this in its folder and start it again:` : "To get it, end Kepler, put its files over the ones you have (your data folder stays), run this in the folder and start it again:"}</div><pre class="st-cmd st-in">${u.install ? esc(u.install) : `${u.git ? "git pull\n" : ""}npm install`}</pre></div></div>`
    : `<div class="st-row"><div class="st-l"><div class="st-help">You have ${esc(u.have)}${!u.on ? "." : u.error ? `. Whether that is the newest is not known: ${esc(u.error.why)}. It tries again ${u.error.again}.` : u.lookedAt ? `, the newest as of ${esc(ago(u.lookedAt))}.` : ". It looks for the first time ten minutes after a start."}</div></div></div>`;
  return sec("Updates", entries.map((e) => row(e)).join("") + state);
}

// ── System: the background tasks (background.js bgHealth), stopped or started until the next restart ──
function bgSection() {
  if (!bg) return sec("Background tasks", '<div class="st-empty">Reading…</div>');
  const names = Object.keys(bg).sort();
  const stateOf = (t) => (!t.enabled ? "off" : t.consecutiveErrors > 0 ? "error" : "ok");
  const rows = names.map((name) => {
    const t = bg[name], st = stateOf(t), off = bgBusy.has(name) ? " disabled" : "";
    const btn = (action, label) => `<button type="button" class="btn sm" data-bg="${esc(name)}" data-act="${action}"${off}>${label}</button>`;
    const ran = t.lastRunAt ? `${when(t.lastRunAt)}${t.lastDurationMs != null ? ` · took ${+(t.lastDurationMs / 1000).toFixed(1)} s` : ""}` : "";
    return `<div class="st-bgr ${st}"><span class="st-bgn" title="${esc(name)}"><i class="st-dot ${st}"></i><span>${esc(name)}</span></span>
      <span class="st-bgs">${st === "error" && t.consecutiveErrors > 1 ? `error ×${t.consecutiveErrors}` : st}</span><span class="st-bgi">${every(t.intervalSeconds)}</span>
      <span class="st-bgt" title="${esc(ran)}">${ago(t.lastRunAt)}</span><span class="st-bga">${t.enabled ? `${btn("restart", "Restart")}${btn("stop", "Stop")}` : btn("restart", "Start")}</span>
      ${t.lastError ? `<span class="st-bge${st === "error" ? " bad" : ""}" title="${esc(t.lastError)}">${esc(t.lastError)}</span>` : ""}</div>`;
  }).join("");
  const failing = names.filter((n) => stateOf(bg[n]) === "error").length, stopped = names.filter((n) => !bg[n].enabled).length;
  const side = [plural(names.length, "task"), failing && `${failing} failing`, stopped && `${stopped} off`].filter(Boolean).join(" · ");
  return `${sec("Background tasks", `<div class="st-bgr head"><span>Task</span><span>State</span><span class="st-bgi">Every</span><span>Last run</span><span></span></div>${rows}`, side)}
    <div class="st-note">Stop and Start hold until the server restarts; then every task runs as its settings say.</div>`;
}

// ── the page: a group, or what the search found ──
function groupView(g) {
  const head = `<div class="st-gh">${touch ? "" : `<h2>${esc(g.label)}</h2>`}${g.help ? `<p>${esc(g.help)}</p>` : ""}</div>`;
  if (g.id === "plugins") return head + pluginsView();
  const all = data.settings.filter((e) => e.group === g.id && fits(e)), hidden = all.filter((e) => !shows(e)).length;
  const rows = sections(all.filter(shows)), of = (name) => sections(all.filter((e) => shows(e) && e.section === name));
  const parts = g.id === "general" ? [inVsCode ? serviceSection() : "", introSection(), touch ? "" : setupSection(), themeSection(), rows]
    : g.id === "voice" ? [of("Speaking"), liveVoicesSection(), ttsVoicesSection(), unusedVoicesSection(), of("Listening"), sttModelSection(), of("Kepler One")]
    : g.id === "connections" ? [connectionsView(), rows]
    : g.id === "remote" ? [of("Address"), pairSection(), of("Other Keplers"), keplersSection()]
    : g.id === "system" ? [updatesSection(all.filter((e) => shows(e) && e.section === "Updates")), sections(all.filter((e) => shows(e) && e.section !== "Updates")), bgSection()]
    : [rows];
  const inner = parts.join("");
  return `${head}${inner || (hidden ? "" : '<div class="st-more">Nothing to set here.</div>')}${hiddenNote(hidden)}`;
}
function searchView() {
  const hits = data.settings.filter((e) => matches(e) && fits(e));
  if (!hits.length) return `<div class="st-gh"><h2>No matches</h2><p>No setting matches “${esc(q)}”.</p></div>`;
  const name = (e) => (e.plugin ? `${pluginName(e.plugin)} › ${e.section}` : e.section);
  return `<div class="st-gh"><h2>${plural(hits.length, "match", "matches")}</h2><p>For “${esc(q)}”, in every group, the advanced ones too.</p></div>`
    + data.groups.filter((g) => hits.some((e) => e.group === g.id)).map((g) => `<div class="st-hit"><button type="button" class="st-hg" data-group="${esc(g.id)}" title="Open ${esc(g.label)}">${esc(g.label)}</button>
      ${sections(hits.filter((e) => e.group === g.id), true, name)}</div>`).join("");
}
// What waits on a restart: the settings read at start, the plugins switched, installed or uninstalled.
function banner() {
  const due = [...data.restartPending.map((p) => entry(p).label), ...pluginPending().map((p) => p.name), ...[...changedNow].map(pluginName)];
  if (!due.length) return "";
  const act = restarting === "busy" ? '<span class="st-bn">Restarting… this page reconnects when the server is back.</span>'
    : `<button type="button" class="btn sm${armed.has("restart") ? " primary" : ""}" data-restart>${armed.has("restart") ? "Click again to restart" : "Restart now"}</button>`;
  return `<div class="st-banner" title="${esc(due.join(" · "))}"><i></i><span>${due.length === 1 ? "1 change applies" : `${due.length} changes apply`} after a restart</span>
    ${restarting?.error ? `<span class="st-berr">${esc(restarting.error)}</span>` : ""}${act}</div>`;
}
function nav() {
  return data.groups.map((g) => {
    return `<button type="button" class="${!q && g.id === group ? "on" : ""}" data-group="${esc(g.id)}"${!q && g.id === group ? ' aria-current="true"' : ""}>${esc(g.label)}${isDue(g) ? '<i class="st-due" title="A change here applies after a restart"></i>' : g.id === "system" && data.updates?.newer ? `<i class="st-due new" title="Kepler ${esc(data.updates.newer)} is out"></i>` : ""}</button>`;
  }).join("");
}

// ── on touch: a screen a level ──
const line = (d) => `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICONS = {
  device: line('<rect x="6.5" y="2.8" width="11" height="18.4" rx="2.4"/><path d="M10.8 18.2h2.4"/>'),
  general: line('<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2.1"/><circle cx="9" cy="17" r="2.1"/>'),
  voice: line('<rect x="9" y="3.2" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v2.8M9 20.8h6"/>'),
  brain: line('<path d="M12 5.2a3 3 0 0 0-5.7 1.2A3.2 3.2 0 0 0 4.6 12a3.2 3.2 0 0 0 1.9 5.3A3 3 0 0 0 12 18.6zM12 5.2a3 3 0 0 1 5.7 1.2 3.2 3.2 0 0 1 1.7 5.6 3.2 3.2 0 0 1-1.9 5.3A3 3 0 0 1 12 18.6z"/>'),
  workspace: line('<path d="M3.5 7.2A1.7 1.7 0 0 1 5.2 5.5h4l2 2.4h7.6a1.7 1.7 0 0 1 1.7 1.7v7.7a1.7 1.7 0 0 1-1.7 1.7H5.2a1.7 1.7 0 0 1-1.7-1.7z"/>'),
  agents: line('<rect x="3.5" y="4.8" width="17" height="14.4" rx="2"/><path d="m7.5 9.5 2.8 2.5-2.8 2.5M12.8 14.8h3.7"/>'),
  knowledge: line('<path d="M12 6.6C10.2 5.3 7.6 4.9 4 5v13c3.6-.1 6.2.3 8 1.6 1.8-1.3 4.4-1.7 8-1.6V5c-3.6-.1-6.2.3-8 1.6zM12 6.6v13"/>'),
  plugins: line('<path d="M9.5 4.5a2 2 0 0 1 4 0V6H17a1.5 1.5 0 0 1 1.5 1.5V11h-1a2.1 2.1 0 0 0 0 4.2h1v2.9a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 18.1V7.5A1.5 1.5 0 0 1 6 6h3.5z"/>'),
  connections: line('<path d="M10 14a4 4 0 0 0 5.7 0l3-3A4 4 0 0 0 13 5.3l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3A4 4 0 0 0 11 18.7l1-1"/>'),
  remote: line('<path d="M5 12.5a10 10 0 0 1 14 0M8 15.6a5.7 5.7 0 0 1 8 0"/><circle cx="12" cy="18.8" r=".9"/><path d="M2.2 9.3a14 14 0 0 1 19.6 0"/>'),
  system: line('<rect x="5" y="5" width="14" height="14" rx="2.2"/><path d="M9.5 9.5h5v5h-5zM9 2.8V5M15 2.8V5M9 19v2.2M15 19v2.2M2.8 9H5M2.8 15H5M19 9h2.2M19 15h2.2"/>'),
};
const goRow = (attr, icon, name, note, end = "") => `<button type="button" class="st-go" ${attr}><i class="st-gi">${icon}</i><span><b>${esc(name)}</b>${note ? `<small>${esc(note)}</small>` : ""}</span>${end}</button>`;
const isDue = (g) => (g.id === "plugins" ? pluginPending().length + changedNow.size > 0 : data.settings.some((e) => e.group === g.id && data.restartPending.includes(e.path)));
function homeView() {
  const others = touch.others(), name = touch.name();
  const which = others.length ? `<div class="st-which" role="group" aria-label="Whose settings"><button type="button" aria-pressed="true">${esc(name)}</button>${others.map((k) => `<button type="button" aria-pressed="false" data-kepler="${esc(k.id)}"${k.why ? ` disabled title="${esc(k.why)}"` : ""}>${esc(k.name)}${k.why ? `<small>${esc(k.why)}</small>` : ""}</button>`).join("")}</div>` : "";
  const own = !touch.device ? "" : `<div class="st-box">${goRow("data-device", ICONS.device, "This phone", "The app itself: connection, wake word, your voice, where you are")}</div>`;
  if (!data) return `${which}${own}<div class="st-empty">Reading the settings…</div>`;
  return `${which}${own}<div class="st-box">${data.groups.map((g) => goRow(`data-group="${esc(g.id)}"`, ICONS[g.id] ?? "", g.label, g.help, isDue(g) ? '<em class="wait">after a restart</em>' : g.id === "system" && data.updates?.newer ? `<em>${esc(data.updates.newer)} is out</em>` : "")).join("")}</div>
    <div class="st-box"><div class="st-row t-bool"><div class="st-l"><div class="st-lt"><span>Show advanced</span></div><div class="st-help">The settings one rarely needs, in every group</div></div><div class="st-c"><button type="button" class="st-sw" role="switch" aria-checked="${advanced}" aria-label="Show advanced" data-adv></button></div></div></div>`;
}
const pluginAt = () => (at.length === 2 ? plugs?.find((p) => p.id === at[1]) : null);
let lastBar = "", lastFoot = "";
function drawTouch() {
  const g = at.length ? data?.groups.find((x) => x.id === at[0]) : null, p = pluginAt(), name = touch.name();
  const bar = `<b>${esc(p ? p.name : g ? g.label : "Settings")}</b>${name && (at.length || !touch.others().length) ? `<small>${esc(name)}</small>` : ""}`, foot = data ? banner() : "";
  if (bar !== lastBar) root.querySelector(".st-bt").innerHTML = lastBar = bar;
  if (foot !== lastFoot) root.querySelector(".st-foot").innerHTML = lastFoot = foot;
  root.querySelector(".st-find").hidden = at.length > 0 || !data;
  draw(p ? pluginPage(p) : g ? groupView(g) : q && data ? searchView() : homeView());
}
function fieldDone() {
  const el = document.activeElement;
  if (!body.contains(el)) return;
  hold = true;
  try { letGo(el); el.blur(); } finally { hold = false; }
}
// Another level: a field's words are saved before it goes, and Back finds this one as it was.
function goTo(next) {
  fieldDone();
  trail.push({ at, top: body.scrollTop });
  show(next, 0, 28);
}
function show(next, top, from) {
  at = next;
  group = at[0] ?? null;
  render();
  body.scrollTop = top;
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches) body.animate([{ opacity: 0, transform: `translateX(${from}px)` }, { opacity: 1, transform: "none" }], { duration: 180, easing: "ease-out" });
}

// Drawn only when it changed. What has the focus keeps it — a field being typed in its caret and what was typed and
// not saved yet (the service's state comes every 3 s, the tasks every 15), a switch toggled by its key. A key typed
// and not saved is put back into its field (never into the HTML).
const FOCUS_KEYS = ["path", "add", "bool", "group", "secret"];
function draw(html) {
  if (html === lastHtml) return;
  const a = document.activeElement, k = a && body.contains(a) ? FOCUS_KEYS.find((x) => a.dataset[x] != null) : null;
  const at = k ? { sel: `[data-${k}="${CSS.escape(a.dataset[k])}"]`, typed: "defaultValue" in a && a.value !== a.defaultValue ? a.value : null,
    start: a.selectionStart, end: a.selectionEnd } : null;
  drawing = true;
  try { lastHtml = html; body.innerHTML = html; } finally { drawing = false; }
  for (const el of body.querySelectorAll("[data-secret]")) if (drafts.has(el.dataset.secret)) el.value = drafts.get(el.dataset.secret);
  const el = at && body.querySelector(at.sel);
  if (!el) return;
  if (at.typed !== null) el.value = at.typed;
  el.focus({ preventScroll: true });
  if (typeof at.start === "number" && typeof el.selectionStart === "number") el.setSelectionRange(at.start, at.end);
}
function render() {
  if (!active() || hold) return;
  if (touch) { drawTouch(); return; }
  advEl.setAttribute("aria-checked", String(advanced));
  if (!data) { draw('<div class="offline">Reading the settings…</div>'); return; }
  if (!data.groups.some((g) => g.id === group)) group = data.groups[0].id;
  draw(`${banner()}<div class="st-grid"><nav class="st-nav" aria-label="Setting groups">${nav()}</nav>
    <div class="st-main">${q ? searchView() : groupView(data.groups.find((g) => g.id === group))}</div></div>`);
  svcWatch();
}

// News from the host. On touch they wait while a choice is open or a word half typed: drawn again under it, the phone would
// close the one and lose the other. What leaves the field draws them (focusout).
function news() {
  const el = document.activeElement;
  if (touch && body.contains(el) && (el.tagName === "SELECT" || ("defaultValue" in el && el.value !== el.defaultValue))) return;
  render();
}

// ── saving: at once, one path a message; the host answers with the whole state or why not ──
function save(path, value) {
  const e = entry(path);
  failed.delete(path);
  saved.delete(path);
  pending.set(path, value === null ? e.default : value);
  post({ type: "orbit:settingsSave", changes: { [path]: value }, wait: NEEDS[path] === value });
  render();
}
// A field let go or Enter: saved when it says something else than the row did.
function commit(el) {
  const e = entry(el.dataset.path);
  if (e.type === "number" && el.value.trim() === "") { lastHtml = ""; render(); return; } // emptied: back to what is saved
  const value = e.type === "number" ? Number(el.value) : el.value;
  if (e.type === "number" ? value !== current(e) : value !== String(current(e) ?? "")) save(e.path, value);
}
function add(el) {
  const e = entry(el.dataset.add), x = el.value.trim(), xs = current(e) ?? [];
  el.value = "";
  if (x && e.type === "repos") {
    try { save(e.path, withRepo(xs, x)); } catch (why) { failed.set(e.path, { why: why.message, value: xs }); render(); }
    return;
  }
  if (x && !xs.includes(x)) save(e.path, [...xs, x]);
}
// The mapped repositories (config atlas.repos): a name under the working folder, or { root, repos } for those of another
// one. One more by its name or its whole path — throws where the atlas has one of that name already: it knows them by it —
// and one less, the nth of the entry at; a folder without any goes.
const folder = (s) => s.replace(/\\/g, "/").replace(/(?!^)\/+$/, "");
function withRepo(xs, typed) {
  const [, root, name] = folder(typed.replace(/^"+|"+$/g, "").trim()).match(/^(?:(.*)\/)?([^/]*)$/), same = (a, b) => a.toLowerCase() === b.toLowerCase();
  if (!name) throw new Error("A repository's folder, please: its name or its whole path.");
  const twin = xs.find((x) => (typeof x === "string" ? [x] : x.repos).some((n) => same(n, name)));
  if (twin) throw new Error(`${name} is there already${typeof twin === "string" ? "" : `, in ${twin.root}`}: the atlas tells its repositories apart by their names.`);
  if (root === undefined) return [...xs, name];
  const g = xs.find((x) => typeof x !== "string" && same(folder(x.root), root || "/"));
  return g ? xs.map((x) => (x === g ? { ...g, repos: [...g.repos, name] } : x)) : [...xs, { root: root || "/", repos: [name] }];
}
const withoutRepo = (xs, at, n) => xs.map((x, i) => (i !== at ? x : typeof x === "string" ? null : { ...x, repos: x.repos.filter((_, k) => k !== n) })).filter((x) => x && (typeof x === "string" || x.repos.length));
// A plugin's change ({ enabled } or { secrets }) through the host; its answer comes as the plugins again.
function patchPlugin(id, change) {
  plBusy.set(id, "patch");
  plNote.delete(id);
  post({ type: "orbit:pluginPatch", id, ...change });
  render();
}
function saveSecret(id, env) {
  const k = `${id}:${env}`, value = (body.querySelector(`[data-secret="${CSS.escape(k)}"]`)?.value ?? "").trim();
  if (!value) return;
  drafts.delete(k);
  // A core connection's key (its row in Connections) goes its own way; the rest are a plugin's.
  if (conns?.some((c) => c.id === id && c.key)) connectionAction(id, "key", { value });
  else patchPlugin(id, { secrets: { [env]: value } });
}

qEl.addEventListener("input", () => { q = qEl.value.trim().toLowerCase(); render(); });
root.addEventListener("input", (ev) => {
  if (ev.target.dataset?.secret) drafts.set(ev.target.dataset.secret, ev.target.value);
  if (ev.target.hasAttribute("data-kep-address")) kepAddress = ev.target.value;
});
root.addEventListener("click", (ev) => {
  // (on touch a switch's whole row is the switch)
  const b = ev.target.closest("button, a[data-open]") ?? (touch ? ev.target.closest(".st-row.t-bool")?.querySelector(".st-sw") : null);
  if (!b || !root.contains(b) || b.disabled) return;
  const d = b.dataset;
  if (touch) {
    if (b.hasAttribute("data-up")) { if (!up()) touch.leave(); return; }
    if (b.hasAttribute("data-device")) { touch.device(); return; }
    if (d.kepler) { touch.goto(d.kepler); return; }
    if (d.group || d.goto) { goTo([d.group ?? d.goto]); return; }
    if (d.plugin || d.marketPage) { goTo(["plugins", d.plugin ?? d.marketPage]); return; }
    if (d.help) { if (!openHelp.delete(d.help)) openHelp.add(d.help); render(); return; }
    if (d.addNow) { add(body.querySelector(`[data-add="${CSS.escape(d.addNow)}"]`)); return; }
    if (d.plOn) { const on = !switchedOn(plugs.find((p) => p.id === d.plOn)); enabling.set(d.plOn, on); patchPlugin(d.plOn, { enabled: on }); return; }
  }
  if (d.group) { group = d.group; q = ""; qEl.value = ""; keep({ group }); render(); root.scrollTo({ top: 0 }); return; }
  if (b === advEl || b.hasAttribute("data-adv")) { advanced = !advanced; keep({ advanced }); render(); return; }
  if (b.hasAttribute("data-setup-open")) { post({ type: "orbit:openSetup" }); return; }
  if (b.hasAttribute("data-intro-start")) { intro.start(); return; }
  if (b.hasAttribute("data-intro-profile")) { intro.profile(); return; }
  if (d.bool) { save(d.bool, !current(entry(d.bool))); return; }
  if (d.reset) { save(d.reset, null); return; }
  if (d.rm && d.at) { const e = entry(d.rm); save(e.path, withoutRepo(current(e), Number(d.at), Number(d.i))); return; }
  if (d.rm) { const e = entry(d.rm); save(e.path, current(e).filter((_, i) => i !== Number(d.i))); return; }
  // A weekday on or off, the week in its order; the last one stays (a setting of no day is no setting: switch it off).
  if (d.day) {
    const e = entry(d.day), xs = current(e) ?? [], day = d.d;
    const next = WEEK.map(([x]) => x).filter((x) => (x === day ? !xs.includes(day) : xs.includes(x)));
    if (next.length) save(e.path, next);
    return;
  }
  if (d.svc) { post({ type: "ext:service", action: d.svc }); return; } // the extension asks first, then says it is busy
  if (d.unmute) { unmute(d.unmute); return; }
  if (d.unmuteRepo) { unmutePipeline(d.unmuteRepo, d.unmuteWf); return; }
  if (d.open) { ev.preventDefault(); post({ type: "orbit:openLink", url: d.open }); return; }
  if (d.bg) { bgBusy.add(d.bg); post({ type: "orbit:bgTask", name: d.bg, action: d.act }); render(); return; }
  if (d.plOpen) {
    if (!openPl.delete(d.plOpen)) openPl.add(d.plOpen);
    keep({ openPlugins: [...openPl] });
    render();
    return;
  }
  if (b.hasAttribute("data-market")) { openMarket(); return; }
  if (d.marketPage) { openMarket(d.marketPage); return; }
  if (d.plSave) { saveSecret(d.plSave, d.env); return; }
  if (d.plClear) { patchPlugin(d.plClear, { secrets: { [d.env]: null } }); return; }
  if (d.connSave) { saveSecret(d.connSave, d.env); return; }
  if (d.connClear) { connectionAction(d.connClear, "key", { value: null }); return; }
  if (d.connTest) { connectionAction(d.connTest, "test"); return; }
  if (d.plTest) { plBusy.set(d.plTest, "test"); plNote.delete(d.plTest); post({ type: "orbit:pluginTest", id: d.plTest }); render(); return; }
  if (b.hasAttribute("data-restart")) {
    if (!armedTwice("restart")) return;
    restarting = "busy";
    post({ type: "orbit:restart" });
    render();
    return;
  }
  if (b.hasAttribute("data-reembed")) { reembedAsked = true; post({ type: "orbit:reembed" }); render(); return; }
  if (d.sttModel === "download") { sttModelAction("download"); return; }
  if (d.sttModel === "remove") { if (armedTwice("sttRemove")) sttModelAction("remove"); return; }
  if (d.live) { liveAction(d.live); return; }
  if (d.ttsShow !== undefined) { ttvShown = true; render(); return; }
  if (d.tts) { if (d.tts !== "remove" || armedTwice(`ttsRemove:${d.voice}`)) ttsAction(d.tts, d.voice); return; }
  if (d.kep) { keplersAction(d); return; }
  if (b.hasAttribute("data-pair")) { pairBusy = true; pairing = null; post({ type: "orbit:pair" }); render(); return; }
  if (b.hasAttribute("data-pair-hide")) { pairing = null; render(); return; }
  if (d.goto) {
    group = d.goto;
    q = "";
    qEl.value = "";
    keep({ group });
    render();
    root.scrollTo({ top: 0 });
  }
});
root.addEventListener("change", (ev) => {
  const el = ev.target;
  if (el.tagName === "SELECT" && el.hasAttribute("data-orbit-theme")) { post({ type: "orbit:themeSet", theme: el.value }); return; }
  if (el.tagName !== "SELECT" || !el.dataset.path) return;
  if (touch) el.blur(); // the choice is made: news may draw again
  const e = entry(el.dataset.path);
  const o = choices(e).find((x) => String(x.value) === el.value);
  // Offline listening picked before its model is there: the download starts too.
  if (NEEDS_MODEL[e.path] === o.value && stm?.support?.ok && ["absent", "failed"].includes(stm.state)) sttModelAction("download");
  save(e.path, follows(e) && o.value === "" ? null : o.value);
});
root.addEventListener("keydown", (ev) => {
  const el = ev.target;
  if (ev.key !== "Enter" || ev.isComposing) return;
  if (el.dataset.add) { ev.preventDefault(); add(el); return; }
  if (el.hasAttribute("data-kep-address")) { ev.preventDefault(); keplersAction({ kep: "address" }); return; }
  if (el.dataset.secret) { ev.preventDefault(); const [id, env] = el.dataset.secret.split(":"); saveSecret(id, env); return; }
  if (el.dataset.path && el.tagName === "INPUT") { ev.preventDefault(); commit(el); }
});
function letGo(el) {
  if (el.dataset?.path && (el.tagName === "INPUT" || el.tagName === "TEXTAREA")) commit(el);
  if (touch && el.dataset?.add && document.hasFocus()) add(el); // a phone's keyboard goes without an Enter; another app in front leaves the word unfinished
}
// Let go: a text or a number saved; not while the station is drawn again (a field replaced is no field let go).
root.addEventListener("focusout", (ev) => {
  if (drawing) return;
  if (!touch) { letGo(ev.target); return; }
  // Saved now, drawn after the tap that took the focus: drawn again under it, that one would be lost.
  hold = true;
  try { letGo(ev.target); } finally { hold = false; }
  setTimeout(render);
});

// On touch: back a level, or the search's results left; false: it is the first.
function up() {
  fieldDone();
  if (trail.length) { const { at: was, top } = trail.pop(); show(was, top, -28); return true; }
  if (!q) return false;
  qEl.value = q = "";
  render();
  return true;
}

return {
  render,
  news,
  up,
  home() { fieldDone(); at = []; trail.length = 0; group = null; qEl.value = q = ""; render(); body.scrollTop = 0; },
  // The whole state: as the station opens, and as a save's answer (saved: its paths — their ✓).
  receive(s, savedPaths = []) {
    data = s;
    for (const p of savedPaths) {
      pending.delete(p);
      failed.delete(p);
      const t = Date.now();
      saved.set(p, t);
      setTimeout(() => { if (saved.get(p) === t) { saved.delete(p); news(); } }, 1600);
    }
    news();
  },
  // A save refused (paths: the ones it sent): each its reason — the lot is refused when one is wrong — and the input kept.
  error(errors, paths) {
    for (const p of paths) {
      // (a second save of it refused too: the input as the first refusal kept it)
      failed.set(p, { why: errors[p] ?? Object.values(errors).join(" · "), value: pending.has(p) ? pending.get(p) : current(entry(p)) });
      pending.delete(p);
    }
    render();
  },
  connections(list) { conns = list; news(); },
  // What a core connection's key action came to: { id, action: key | test, ok, detail?, error? }.
  connectionResult(m) {
    connBusy.delete(m.id);
    if (m.action === "test") connNote.set(m.id, { ok: m.ok, text: m.detail || m.error || (m.ok ? "Connected." : "The test failed.") });
    else if (!m.ok) connNote.set(m.id, { ok: false, text: `Not saved — ${m.error}` });
    render();
  },
  // The embeddings' space and a re-embed's progress.
  embeddings(d) { emb = d; reembedAsked = false; news(); },
  // The offline speech model's state, or why an action on it was refused (the state follows).
  sttModel(d, error) {
    if (d) { stm = d; stmBusy = false; }
    if (error) { stmNote = error; stmBusy = false; }
    news();
  },
  // The offline voices' state, or why an action on them was refused (the state follows).
  ttsVoices(d, error) {
    if (d) ttv = d;
    if (error) ttvNote = error;
    ttvBusy = false;
    news();
  },
  // A voice's sample, to be heard here, or why there is none.
  ttsSample({ voice, audio, error }) {
    const over = (why) => { ttvNote = why; if (ttvSample === voice) ttvSample = null; render(); };
    if (error) { over(error); return; }
    const player = new Audio(`data:audio/${audio.startsWith("UklGR") ? "wav" : "flac"};base64,${audio}`);
    player.onended = () => over(null);
    player.play().catch((e) => over(`The sample does not play: ${e.message}`));
  },
  bgHealth(map) { bg = map; bgBusy.clear(); news(); },
  // The plugins as the server has them: a switch sent shows as sent until they say the same.
  plugins(list) {
    plugs = list;
    for (const p of list) {
      if (enabling.has(p.id) && enabling.get(p.id) === p.enabled) enabling.delete(p.id);
      if (plBusy.get(p.id) === "patch") plBusy.delete(p.id);
    }
    news();
  },
  // A plugin's own settings, from its Marketplace page: the group, the plugin unfolded, scrolled to.
  showGroup(id) {
    if (touch) goTo([id]); else { group = id; q = ""; qEl.value = ""; keep({ group: id }); render(); }
  },
  showPlugin(id) {
    group = "plugins";
    q = "";
    qEl.value = "";
    if (touch) { goTo(["plugins", id]); return; }
    openPl.add(id);
    keep({ group, openPlugins: [...openPl] });
    render();
    body.querySelector(`[data-pl="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "start" });
  },
  // What a plugin action came to: { id, action: patch | test | install | uninstall | restart, ok, detail?, error? }.
  pluginResult(m) {
    if (m.action === "restart") { if (!m.ok) restarting = { error: m.error ?? "The server did not restart" }; render(); return; }
    plBusy.delete(m.id);
    if (m.action === "test") plNote.set(m.id, { ok: m.ok, text: m.detail || m.error || (m.ok ? "Connected." : "The test failed.") });
    else if (m.action === "patch") {
      if (!m.ok) { enabling.delete(m.id); plNote.set(m.id, { ok: false, text: `Not saved — ${m.error}` }); }
    } else if (m.action === "install" || m.action === "uninstall") {
      if (m.ok) {
        changedNow.add(m.id);
        plNote.set(m.id, { ok: true, text: m.action === "install" ? "Installed: it runs after a restart." : "Uninstalled: it is gone after a restart." });
      } else plNote.set(m.id, { ok: false, text: m.error ?? `Not ${m.action === "install" ? "installed" : "uninstalled"}` });
    }
    render();
  },
  // The other Keplers: their state, what a search found, or why an action was refused (the state follows).
  keplers({ data: d, found, error }) {
    if (d) { if (kep && d.keplers.length > kep.keplers.length) { kepFound = null; kepAddress = ""; } kep = d; }
    if (found) kepFound = found;
    if (error) kepNote = error;
    if (found || error || kepBusy !== "search") kepBusy = false;
    news();
  },
  // The pairing code: { url, payload, svg } or { error }.
  pair(m) { pairing = m; pairBusy = false; render(); },
  // The assistant's name, for the station's words.
  identity(m) { if (m?.assistant?.trim()) { who = m.assistant.trim(); lastHtml = ""; render(); } },
  // The extension's answer about the service: its state and, while an action runs, busy; after it its note or error.
  service(m) {
    if (m.status !== undefined) svc.status = m.status;
    svc.busy = m.busy ?? null;
    if (m.busy) { svc.note = ""; svc.error = ""; }
    if (m.note !== undefined) { svc.note = m.note; svc.error = ""; }
    if (m.error) svc.error = m.error;
    render();
  },
};
}
