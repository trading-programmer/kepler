// The setup wizard's page. Its steps on a rail; each saves to Kepler as it goes (api/setup.js), so the wizard can be
// left and resumed, and opened again later prefilled. What the owner typed but has not saved yet lives in `drafts`, so
// a redraw (a check's result, the language switched) keeps it. Keys typed here go to the server once and are never
// shown again: the state only says whether one is set.

import { STRINGS, CATEGORY_ORDER } from "./i18n.js";
import { markdown } from "./markdown.js";

const STEPS = ["identity", "models", "memory", "voice", "listening", "one", "code", "plugins", "phone", "vscode", "done"];
const OPTIONAL = new Set(["voice", "listening", "one", "plugins", "phone", "vscode"]);
// Kepler One is led by voice alone: its step is there once speaking and listening are picked (their downloads may still run).
const picked = (step, provider) => S.waiting.includes(step) || (!!provider && provider !== "none");
const steps = () => STEPS.filter((id) => id !== "one" || (picked("voice", S.voice.lent ? S.voice.tts.provider ?? "lent" : S.voice.tts.provider) && picked("listening", S.voice.stt.provider)));
const LINKS = {
  anthropicKeys: "https://console.anthropic.com/settings/keys",
  voyage: "https://dash.voyageai.com/",
  openai: "https://platform.openai.com/api-keys",
  ollama: "https://ollama.com/download",
  elevenlabs: "https://elevenlabs.io/app/settings/api-keys",
  sox: "https://sourceforge.net/projects/sox/",
  ffmpeg: "https://ffmpeg.org/download.html",
  git: "https://git-scm.com/downloads",
  tailscale: "https://tailscale.com/download",
};

let S = null; // the server's state (GET /api/setup/state)
let current = null;
let lang = "en";
let busy = false;
let status = null; // { kind: "ok" | "error" | "info" | "warn", text }
let tools = null; // { claudeCli, git, sox, ffmpeg } or "loading"
let studio = null; // the Voice studio (plugins/voice-studio) as it says it is, false: not there, null: not asked yet
let ttsVoices = null, ttsVoicesTimer = 0; // the offline voices (GET /api/setup/tts-voices), read again while one downloads
let sttModel = null, sttModelTimer = 0; // the offline speech model's state (GET /api/setup/stt-model), read again while it downloads
const drafts = {};

// ── Small helpers ────────────────────────────────────────────────────────────

function t(key, vars = {}) {
  const text = STRINGS[lang]?.[key] ?? STRINGS.en[key];
  if (text === undefined) throw new Error(`No text for "${key}"`);
  return text.replace(/\{(\w+)\}/g, (m, k) => (k === "assistant" ? assistantName() : vars[k] !== undefined ? String(vars[k]) : m));
}

const assistantName = () => drafts.identity?.assistantName?.trim() || S?.identity.assistantName || S?.defaults.assistantName || "";

const PROPS = new Set(["value", "checked", "disabled", "selected", "indeterminate"]);
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "html") el.innerHTML = v; // markdown() output only: escaped
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else if (PROPS.has(k)) el[k] = v;
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of kids.flat(Infinity)) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body !== undefined ? { "Content-Type": "application/json" } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch { /* no JSON */ }
  if (!res.ok) throw new Error(data?.error ?? `HTTP ${res.status}`);
  return data;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const usd = (n) => `$${n < 1 ? n.toFixed(2) : String(n)}`;
const fieldId = (key) => `f-${current}-${key}`;
const link = (href, label) => h("a", { href, target: "_blank", rel: "noopener noreferrer" }, label);

function setStatus(kind, text) {
  status = kind ? { kind, text } : null;
  const live = document.getElementById("live");
  if (live) live.textContent = text ?? "";
  renderMain();
}

// ── Navigation ───────────────────────────────────────────────────────────────

const isDone = (id) => Boolean(S.steps[id]);
const next = () => steps()[Math.min(steps().indexOf(current) + 1, steps().length - 1)];
const prev = () => steps()[Math.max(steps().indexOf(current) - 1, 0)];

function go(id) {
  current = id;
  status = null;
  if (location.hash !== `#${id}`) history.replaceState(null, "", `#${id}`);
  render();
  window.scrollTo(0, 0);
  const first = document.querySelector("#main input:not([type=radio]):not([type=checkbox]), #main textarea, #main select");
  (first ?? document.getElementById("stepTitle"))?.focus();
  ON_ENTER[id]?.();
}

async function markStep(id, skipped) {
  S = await api("POST", `/api/setup/step/${id}`, { skipped });
}

// Runs a save; on success the step's draft is dropped and the next step opens.
async function save(fn, { advance = true } = {}) {
  if (busy) return;
  busy = true;
  setStatus("info", t("saving"));
  try {
    const s = await fn();
    if (s?.steps) S = s;
    delete drafts[current];
    busy = false;
    if (advance) go(next());
    else setStatus("ok", t("saved"));
  } catch (e) {
    busy = false;
    setStatus("error", e.message);
  }
}

// ── Rendering ────────────────────────────────────────────────────────────────

function render() {
  document.documentElement.lang = lang;
  document.title = t("pageTitle");
  renderRail();
  renderMain();
}

// Under an optional step's name: that it is optional, or how far its download is.
function railNote(id) {
  const m = downloads(id);
  return m ? t("downloading", { percent: percent(m) }) : S.waiting.includes(id) ? t("downloadFailed") : t("optional");
}

function renderRail() {
  const rail = document.querySelector(".rail");
  rail.replaceChildren(...[
    h("div", { class: "brand" }, h("span", { class: "orb", "aria-hidden": "true" }), h("span", {}, t("brand"))),
    h("ol", {}, steps().map((id, i) => {
      const st = S.steps[id];
      const cls = [st ? (st.skipped ? "skipped" : "done") : "", id === current ? "current" : ""].filter(Boolean).join(" ");
      return h("li", { class: cls || null },
        h("button", { type: "button", "aria-current": id === current ? "step" : null, onclick: () => go(id) },
          h("span", { class: "num", "aria-hidden": "true" }, st && !st.skipped ? "✓" : String(i + 1)),
          h("span", { class: "label" }, t(`step.${id}`), OPTIONAL.has(id) ? h("span", { class: "opt", id: `rail-${id}` }, railNote(id)) : null),
          st ? h("span", { class: "sr" }, ` (${st.skipped ? t("skippedSr") : t("doneSr")})`) : null));
    })),
    h("p", { class: "rail-foot" }, t("railFoot")),
    S.completedAt ? h("p", { class: "rail-foot" }, h("a", { href: "/orbit" }, t("backToOrbit"))) : null,
  ].filter(Boolean));
}

function renderMain() {
  if (!S || !current) return;
  const main = document.getElementById("main");
  const active = document.activeElement;
  const focusId = active && main.contains(active) ? active.id : null;
  const sel = focusId && "selectionStart" in active ? [active.selectionStart, active.selectionEnd] : null;
  const i = steps().indexOf(current);
  main.replaceChildren(h("section", { class: "panel", "aria-labelledby": "stepTitle" },
    h("p", { class: "kicker" }, t("stepOf", { n: i + 1, total: steps().length }), OPTIONAL.has(current) ? ` · ${t("optional")}` : ""),
    h("h1", { id: "stepTitle", tabindex: "-1" }, t(`title.${current}`)),
    RENDER[current]()));
  if (focusId) {
    const el = document.getElementById(focusId);
    if (el) {
      el.focus();
      if (sel) try { el.setSelectionRange(...sel); } catch { /* not a text field */ }
    }
  }
}

function statusLine() {
  if (!status) return null;
  return h("p", { class: `status ${status.kind}`, role: status.kind === "error" ? "alert" : null }, status.text);
}

function footer({ skip = false, primary = t("saveContinue"), back = true } = {}) {
  return h("div", { class: "footer" },
    statusLine(),
    h("div", { class: "buttons" },
      back && current !== STEPS[0] ? h("button", { type: "button", class: "ghost", onclick: () => go(prev()) }, t("back")) : h("span"),
      h("span", { class: "grow" }),
      skip ? h("button", { type: "button", class: "ghost", disabled: busy, onclick: () => save(async () => { await markStep(current, true); return S; }) }, t("skip")) : null,
      h("button", { type: "submit", class: "primary", disabled: busy }, primary)));
}

function form(onsubmit, ...kids) {
  return h("form", { novalidate: true, onsubmit: (e) => { e.preventDefault(); if (!busy) onsubmit(); } }, ...kids);
}

function field({ key, label, help, control, optional = false }) {
  return h("div", { class: "field" },
    h("label", { for: fieldId(key) }, label, optional ? h("span", { class: "opt" }, t("optional")) : null),
    control,
    help ? h("p", { class: "help", id: `${fieldId(key)}-help` }, help) : null);
}

function input(d, key, attrs = {}) {
  const { onEnter, ...rest } = attrs;
  return h("input", {
    id: fieldId(key), value: d[key] ?? "", "aria-describedby": `${fieldId(key)}-help`,
    oninput: (e) => { d[key] = e.target.value; },
    onkeydown: onEnter ? (e) => { if (e.key === "Enter") { e.preventDefault(); onEnter(); } } : null,
    ...rest,
  });
}

function textarea(d, key, attrs = {}) {
  return h("textarea", { id: fieldId(key), "aria-describedby": `${fieldId(key)}-help`, oninput: (e) => { d[key] = e.target.value; }, ...attrs }, d[key] ?? "");
}

function select(d, key, options, { onchange } = {}) {
  return h("select", { id: fieldId(key), onchange: (e) => { d[key] = e.target.value; onchange?.(e.target.value); } },
    options.map((o) => h("option", { value: o.value, selected: o.value === d[key] }, o.label)));
}

// Radio cards: each option a card with its title, a badge, and what it means.
function choice(d, key, legend, options, { onchange } = {}) {
  return h("fieldset", { class: "choices" },
    h("legend", {}, legend),
    options.map((o) => h("label", { class: `choice${d[key] === o.value ? " on" : ""}` },
      h("input", { type: "radio", name: fieldId(key), value: o.value, checked: d[key] === o.value, onchange: () => { d[key] = o.value; onchange?.(o.value); renderMain(); } }),
      h("span", { class: "choice-body" },
        h("span", { class: "choice-title" }, o.title, o.badge ? h("span", { class: "badge ice" }, o.badge) : null),
        o.body ? h("span", { class: "choice-text" }, o.body) : null))));
}

function check(result) {
  if (!result) return null;
  if (result === "pending") return h("p", { class: "check wait", role: "status" }, t("checking"));
  return h("p", { class: `check ${result.ok ? "ok" : result.ok === null ? "warn" : "fail"}`, role: "status" }, result.detail);
}

function secretBadge(env) {
  return S.secrets[env] ? h("span", { class: "badge ok" }, t("keySet")) : null;
}

// A key field: the stored key is never shown; typing a new one replaces it on save.
function keyField(d, key, { env, label, help, onCheck, checkLabel = t("checkKey") }) {
  return h("div", { class: "field" },
    h("label", { for: fieldId(key) }, label, " ", secretBadge(env)),
    h("div", { class: "row" },
      input(d, key, { type: "password", autocomplete: "off", spellcheck: "false", placeholder: S.secrets[env] ? t("keyKeep") : t("keyPaste") }),
      onCheck ? h("button", { type: "button", class: "ghost", disabled: d.checking === key, onclick: onCheck }, checkLabel) : null),
    help ? h("p", { class: "help", id: `${fieldId(key)}-help` }, help) : null);
}

// ── The tools on this machine ───────────────────────────────────────────────

async function loadTools(fresh = false) {
  if (tools === "loading") return;
  tools = "loading";
  renderMain();
  try { tools = await api("GET", `/api/setup/tools${fresh ? "?fresh=1" : ""}`); } catch (e) { tools = { error: e.message }; }
  renderMain();
}

function toolRows(keys) {
  if (!tools || tools === "loading") return h("p", { class: "check wait" }, t("checkingTools"));
  if (tools.error) return h("p", { class: "check fail" }, tools.error);
  return h("ul", { class: "tools" }, keys.map((k) => {
    const r = tools[k];
    const state = r.ok ? "ok" : r.ok === null ? "warn" : "fail";
    return h("li", {},
      h("span", { class: `badge ${state}` }, r.ok ? t("toolOk") : r.ok === null ? t("toolUnknown") : t("toolMissing")),
      h("span", { class: "tool-name" }, t(`tool.${k}`)),
      h("span", { class: "tool-detail" }, r.detail),
      !r.ok && k === "git" ? h("span", { class: "tool-detail" }, link(LINKS.git, t("installGit"))) : null,
      !r.ok && k === "sox" ? h("span", { class: "tool-detail" }, link(LINKS.sox, t("installSox"))) : null,
      !r.ok && k === "ffmpeg" ? h("span", { class: "tool-detail" }, link(LINKS.ffmpeg, t("installFfmpeg"))) : null);
  }));
}

// Checks a key against its service; a stored key is checked when none is typed.
async function runCheck(d, slot, kind, body) {
  d.checking = slot;
  d[`${slot}Check`] = "pending";
  renderMain();
  try {
    d[`${slot}Check`] = await api("POST", `/api/setup/validate/${kind}`, body);
  } catch (e) {
    d[`${slot}Check`] = { ok: false, detail: e.message };
  }
  d[`${slot}Checked`] = JSON.stringify(body);
  d.checking = null;
  renderMain();
  return d[`${slot}Check`];
}

// Before a save with a newly typed key: the key checked once. A failed check stops the first save; saving again keeps
// the key anyway (a service may be unreachable from here for a while).
async function keyGate(d, slot, kind, body) {
  if (d[`${slot}Checked`] === JSON.stringify(body)) return true;
  const r = await runCheck(d, slot, kind, body);
  if (r.ok) return true;
  setStatus("error", t("checkFailedSaveAgain"));
  return false;
}

// ── Step 1: you ─────────────────────────────────────────────────────────────

function identityDraft() {
  return drafts.identity ??= {
    ownerName: S.identity.ownerName,
    assistantName: S.identity.assistantName || "",
    language: S.identity.language ?? lang,
    timezone: S.identity.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone,
    location: S.identity.location,
    about: S.identity.about,
    place: S.identity.location?.name ?? "",
    results: null,
    looking: false,
    suggestTz: null,
  };
}

async function lookUpPlace(d) {
  if (d.place.trim().length < 2) return setStatus("error", t("placeTooShort"));
  d.looking = true;
  d.results = null;
  setStatus(null);
  try {
    const r = await api("POST", "/api/setup/geocode", { name: d.place.trim(), language: lang });
    d.results = r.results;
    if (!r.results.length) status = { kind: "info", text: t("placeNone") };
  } catch (e) {
    status = { kind: "error", text: e.message };
  }
  d.looking = false;
  renderMain();
}

function renderIdentity() {
  const d = identityDraft();
  const zones = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  return form(async () => {
    if (!d.ownerName.trim()) return setStatus("error", t("nameMissing"));
    if (d.place.trim() && !d.location) return setStatus("error", t("placeNotPicked"));
    await save(() => api("PUT", "/api/setup/identity", {
      ownerName: d.ownerName, assistantName: d.assistantName, language: d.language, timezone: d.timezone,
      location: d.location ? { name: d.location.name, lat: d.location.lat, lon: d.location.lon } : null, about: d.about,
    }));
  },
  h("p", { class: "lead" }, t("identityLead")),
  field({ key: "ownerName", label: t("ownerName"), help: t("ownerNameHelp"), control: input(d, "ownerName", { autocomplete: "name", required: true, maxlength: 80 }) }),
  field({ key: "assistantName", label: t("assistantNameLabel"), help: t("assistantNameHelp"), control: input(d, "assistantName", { placeholder: S.defaults.assistantName, maxlength: 40, oninput: (e) => { d.assistantName = e.target.value; renderRail(); } }) }),
  choice(d, "language", t("languageLabel"), [
    { value: "en", title: "English", body: t("langEnBody") },
    { value: "de", title: "Deutsch", body: t("langDeBody") },
  ], { onchange: (v) => { lang = v; render(); } }),
  field({ key: "timezone", label: t("timezone"), help: t("timezoneHelp"), control: [
    input(d, "timezone", { list: "tzlist", autocomplete: "off", spellcheck: "false" }),
    h("datalist", { id: "tzlist" }, zones.map((z) => h("option", { value: z }))),
  ] }),
  h("div", { class: "field" },
    h("label", { for: fieldId("place") }, t("homeTown"), h("span", { class: "opt" }, t("optional"))),
    d.location
      ? h("div", { class: "row picked" },
        h("span", {}, d.location.name, h("span", { class: "dim" }, ` (${d.location.lat.toFixed(2)}, ${d.location.lon.toFixed(2)})`)),
        h("button", { type: "button", class: "ghost", onclick: () => { d.location = null; d.place = ""; d.suggestTz = null; renderMain(); } }, t("remove")))
      : h("div", { class: "row" },
        input(d, "place", { autocomplete: "address-level2", placeholder: t("placePlaceholder"), onEnter: () => lookUpPlace(d) }),
        h("button", { type: "button", class: "ghost", disabled: d.looking, onclick: () => lookUpPlace(d) }, d.looking ? t("lookingUp") : t("lookUp"))),
    d.results?.length ? h("ul", { class: "results", "aria-label": t("placeResults") }, d.results.map((r) => h("li", {},
      h("button", { type: "button", class: "result", onclick: () => {
        const name = [r.name, r.region && r.region !== r.name ? r.region : null, r.country].filter(Boolean).join(", ");
        d.location = { name, lat: r.lat, lon: r.lon };
        d.place = name;
        d.results = null;
        d.suggestTz = r.timezone && r.timezone !== d.timezone ? r.timezone : null;
        renderMain();
      } }, [r.name, r.region, r.country].filter(Boolean).join(", "))))) : null,
    d.suggestTz ? h("p", { class: "help" }, t("placeTz", { tz: d.suggestTz }), " ",
      h("button", { type: "button", class: "link", onclick: () => { d.timezone = d.suggestTz; d.suggestTz = null; renderMain(); } }, t("useIt"))) : null,
    h("p", { class: "help", id: `${fieldId("place")}-help` }, t("homeTownHelp"))),
  field({ key: "about", label: t("about"), help: t("aboutHelp"), optional: true, control: textarea(d, "about", { rows: 5, maxlength: 2000, placeholder: t("aboutPlaceholder") }) }),
  footer({ back: false }));
}

// ── Step 2: the models ──────────────────────────────────────────────────────
// Claude and GitHub Copilot side by side: how each is reached, then who answers the chat and who does the background
// work, on which model. Neither is required; each choice's provider must answer (the server checks again on save).

let copilotModels = null; // Copilot's models as read live: "loading", { models }, or { error }

function modelsDraft() {
  const m = S.models, c = m.claude;
  return drafts.models ??= {
    apiKey: "",
    cloud: c.cloud || (c.cloudEnv.length > 0 && !S.secrets.ANTHROPIC_API_KEY),
    chatProvider: m.chatProvider,
    backgroundProvider: m.backgroundProvider,
    // Each provider's model per choice, so switching the provider back keeps what was picked.
    chat: { claude: c.model ?? S.defaults.model, copilot: m.copilot.model ?? "" },
    background: { claude: c.fastModel ?? S.defaults.fastModel, copilot: m.copilot.fastModel ?? "" },
    dailyUsd: String(m.dailyUsd ?? S.defaults.dailyUsd),
    dailyRequests: String(m.dailyRequests ?? S.defaults.dailyRequests),
    copilot: undefined, // the Copilot CLI and its login, as checked
  };
}

const claudeReady = (d) => d.cloud || Boolean(S.secrets.ANTHROPIC_API_KEY || d.apiKey.trim());
const copilotReady = (d) => Boolean(d.copilot?.cli?.ok && d.copilot.user);

function loadCopilot(d) {
  d.copilot = null;
  api("GET", "/api/setup/copilot").then((r) => { d.copilot = r; renderMain(); }).catch((e) => { d.copilot = { error: e.message }; renderMain(); });
}

function loadCopilotModels() {
  copilotModels = "loading";
  api("GET", "/api/setup/copilot/models").then((r) => { copilotModels = r; renderMain(); }).catch((e) => { copilotModels = { error: e.message }; renderMain(); });
}

async function openCopilotTerminal() {
  try {
    await api("POST", "/api/setup/copilot/terminal");
    status = { kind: "info", text: t("copilotTerminalOpened") };
  } catch (e) {
    status = { kind: "error", text: e.message };
  }
  renderMain();
}

const modelOptions = (list, currentId) => {
  const opts = list.map((m) => ({ value: m.id, label: `${m.id} — ${t("pricePerM", { in: usd(m.inUsdPerM), out: usd(m.outUsdPerM) })}${m.recommended ? ` · ${t("recommended")}` : ""}` }));
  if (currentId && !list.some((m) => m.id === currentId)) opts.push({ value: currentId, label: currentId });
  return opts;
};

// Copilot's models with their premium-request multiplier; empty: the model Copilot picks itself.
function copilotOptions(currentId) {
  const list = copilotModels?.models ?? [];
  const opts = [{ value: "", label: t("copilotDefault") }, ...list.map((m) => ({ value: m.id, label: m.usage ? `${m.id} — ${t("perPrompt", { n: String(m.usage).replace(/x$/i, "") })}` : m.id }))];
  if (currentId && !list.some((m) => m.id === currentId)) opts.push({ value: currentId, label: currentId });
  return opts;
}

// One choice (chat or background): its provider, then that provider's model.
function slotField(d, slot, label, help) {
  const provider = d[`${slot}Provider`];
  const loading = provider === "copilot" && copilotModels === "loading";
  const options = provider === "claude" ? modelOptions(slot === "chat" ? S.catalog.chatModels : S.catalog.fastModels, d[slot].claude) : copilotOptions(d[slot].copilot);
  return field({ key: `${slot}Provider`, label, help, control: [
    select(d, `${slot}Provider`, [{ value: "claude", label: "Claude" }, { value: "copilot", label: "GitHub Copilot" }], { onchange: () => renderMain() }),
    h("select", { id: fieldId(`${slot}Model`), "aria-label": t("modelLabel"), disabled: loading, onchange: (e) => { d[slot][provider] = e.target.value; } },
      loading ? h("option", {}, t("copilotModelsLoading")) : options.map((o) => h("option", { value: o.value, selected: o.value === d[slot][provider] }, o.label))),
    provider === "copilot" && copilotModels?.error ? check({ ok: false, detail: copilotModels.error }) : null,
  ] });
}

function renderModels() {
  const d = modelsDraft();
  if (d.copilot === undefined) loadCopilot(d);
  const c = d.copilot;
  const usesClaude = d.chatProvider === "claude" || d.backgroundProvider === "claude";
  const usesCopilot = d.chatProvider === "copilot" || d.backgroundProvider === "copilot";
  if (usesCopilot && copilotReady(d) && copilotModels === null) loadCopilotModels();
  const keyBody = () => (d.apiKey.trim() ? { key: d.apiKey.trim() } : {});
  const recheck = h("button", { type: "button", class: "ghost", onclick: () => { loadCopilot(d); if (copilotModels?.error) copilotModels = null; renderMain(); } }, t("checkAgain"));
  return form(async () => {
    if (usesClaude && !claudeReady(d)) return setStatus("error", t("claudeKeyNeeded"));
    if (usesCopilot && !copilotReady(d)) return setStatus("error", t("copilotNotReady"));
    const body = {
      cloud: d.cloud,
      chatProvider: d.chatProvider, chatModel: d.chat[d.chatProvider], backgroundProvider: d.backgroundProvider, backgroundModel: d.background[d.backgroundProvider],
    };
    if (d.backgroundProvider === "claude") {
      const daily = Number(d.dailyUsd);
      if (!Number.isFinite(daily) || daily < 0 || daily > 1000) return setStatus("error", t("budgetInvalid"));
      body.dailyUsd = daily;
    } else {
      const requests = Number(d.dailyRequests);
      if (!Number.isInteger(requests) || requests < 0 || requests > 10000) return setStatus("error", t("requestsInvalid"));
      body.dailyRequests = requests;
    }
    if (!d.cloud && d.apiKey.trim()) {
      if (!(await keyGate(d, "key", "anthropic", keyBody()))) return;
      body.apiKey = d.apiKey.trim();
    }
    await save(() => api("PUT", "/api/setup/models", body));
  },
  h("p", { class: "lead" }, t("modelsLead")),
  h("div", { class: "box" },
    h("h2", {}, "Claude"),
    h("p", { class: "help" }, t("claudeBoxHelp")),
    h("label", { class: "checkline" },
      h("input", { type: "checkbox", checked: d.cloud, onchange: (e) => { d.cloud = e.target.checked; renderMain(); } }),
      h("span", {}, t("cloudCheck"))),
    d.cloud
      ? h("p", { class: "note" }, t("cloudNote"), S.models.claude.cloudEnv.length ? h("span", { class: "dim" }, ` ${t("cloudDetected", { what: S.models.claude.cloudEnv.join(", ") })}`) : null)
      : [
        keyField(d, "apiKey", { env: "ANTHROPIC_API_KEY", label: t("anthropicKey"), onCheck: () => runCheck(d, "key", "anthropic", keyBody()) }),
        h("p", { class: "help" }, t("anthropicKeyHelp"), " ", link(LINKS.anthropicKeys, t("anthropicKeyLink"))),
        check(d.keyCheck),
      ]),
  h("div", { class: "box" },
    h("h2", {}, "GitHub Copilot"),
    h("p", { class: "help" }, t("copilotBoxHelp")),
    !c ? h("p", { class: "help" }, t("checking"))
      : c.error ? [check({ ok: false, detail: c.error }), recheck]
      : !c.cli.ok ? [h("p", {}, t("copilotCliMissing")), command("npm install -g @github/copilot"), recheck]
      : [
        h("p", { class: "check ok" }, t("copilotCliOk", { version: c.cli.version })),
        c.user ? h("p", { class: "check ok" }, t("copilotSignedIn", { login: c.user.login, host: c.user.host }))
          : [h("p", {}, t("copilotLoginText")), h("div", { class: "row" }, h("button", { type: "button", class: "ghost", onclick: () => openCopilotTerminal() }, t("copilotOpenTerminal")), recheck)],
      ]),
  h("div", { class: "grid2" },
    slotField(d, "chat", t("chatModel"), t("chatModelHelp")),
    slotField(d, "background", t("fastModel"), t("fastModelHelp"))),
  d.backgroundProvider === "claude"
    ? field({ key: "dailyUsd", label: t("dailyBudget"), help: t("dailyBudgetHelp"), control: h("div", { class: "row narrow" },
      h("span", { class: "unit" }, "$"), input(d, "dailyUsd", { type: "number", min: 0, max: 1000, step: 0.5, inputmode: "decimal" }), h("span", { class: "unit" }, t("perDay"))) })
    : field({ key: "dailyRequests", label: t("dailyRequests"), help: t("dailyRequestsHelp"), control: h("div", { class: "row narrow" },
      input(d, "dailyRequests", { type: "number", min: 0, max: 10000, step: 1, inputmode: "numeric" }), h("span", { class: "unit" }, t("requestsPerDay"))) }),
  h("div", { class: "box" },
    h("div", { class: "box-head" }, h("h2", {}, t("thisComputer")), h("button", { type: "button", class: "ghost small", disabled: tools === "loading", onclick: () => loadTools(true) }, t("checkAgain"))),
    toolRows(usesClaude ? ["claudeCli", "git"] : ["git"])),
  footer());
}

// ── Step 3: memory ──────────────────────────────────────────────────────────

function memoryDraft() {
  const m = S.memory;
  return drafts.memory ??= {
    provider: m.provider ?? "voyage",
    voyageKey: "", openaiKey: "",
    ollamaUrl: m.ollamaUrl ?? S.catalog.embeddings.ollama.url,
    ollamaModel: m.provider === "ollama" && m.model ? m.model : S.catalog.embeddings.ollama.model,
  };
}

function renderMemory() {
  const d = memoryDraft();
  const e = S.catalog.embeddings;
  const keyOf = { voyage: ["voyageKey", "VOYAGE_API_KEY"], openai: ["openaiKey", "OPENAI_API_KEY"] };
  const bodyOf = (p) => (d[keyOf[p][0]].trim() ? { key: d[keyOf[p][0]].trim() } : {});
  const ollamaBody = () => ({ url: d.ollamaUrl.trim(), model: d.ollamaModel.trim() });
  return form(async () => {
    const p = d.provider;
    if (keyOf[p]) {
      const [slot, env] = keyOf[p];
      if (!S.secrets[env] && !d[slot].trim()) return setStatus("error", t("memoryKeyNeeded"));
      if (d[slot].trim() && !(await keyGate(d, slot, p, bodyOf(p)))) return;
      await save(() => api("PUT", "/api/setup/memory", { provider: p, apiKey: d[slot].trim() || undefined }));
    } else if (p === "ollama") {
      if (!(await keyGate(d, "ollama", "ollama", ollamaBody()))) return;
      await save(() => api("PUT", "/api/setup/memory", { provider: p, ollamaUrl: d.ollamaUrl.trim(), model: d.ollamaModel.trim() }));
    } else {
      await save(() => api("PUT", "/api/setup/memory", { provider: "local" }));
    }
  },
  h("p", { class: "lead" }, t("memoryLead")),
  choice(d, "provider", t("memoryChoose"), [
    { value: "voyage", title: "Voyage AI", badge: t("recommended"), body: t("voyageBody", { price: usd(e.voyage.usdPerM) }) },
    { value: "openai", title: "OpenAI", body: t("openaiEmbBody", { model: e.openai.model, price: usd(e.openai.usdPerM) }) },
    { value: "ollama", title: "Ollama", body: t("ollamaBody") },
    { value: "local", title: t("localTitle"), body: t("localBody") },
  ]),
  d.provider === "voyage" ? [
    keyField(d, "voyageKey", { env: "VOYAGE_API_KEY", label: t("voyageKey"), onCheck: () => runCheck(d, "voyageKey", "voyage", bodyOf("voyage")) }),
    h("p", { class: "help" }, link(LINKS.voyage, t("voyageKeyLink"))),
    check(d.voyageKeyCheck),
  ] : null,
  d.provider === "openai" ? [
    keyField(d, "openaiKey", { env: "OPENAI_API_KEY", label: t("openaiKey"), onCheck: () => runCheck(d, "openaiKey", "openai", bodyOf("openai")) }),
    h("p", { class: "help" }, t("openaiShared"), " ", link(LINKS.openai, t("openaiKeyLink"))),
    check(d.openaiKeyCheck),
  ] : null,
  d.provider === "ollama" ? [
    h("div", { class: "grid2" },
      field({ key: "ollamaUrl", label: t("ollamaUrl"), control: input(d, "ollamaUrl", { type: "url", spellcheck: "false" }) }),
      field({ key: "ollamaModel", label: t("ollamaModel"), help: t("ollamaModelHelp", { model: e.ollama.model }), control: input(d, "ollamaModel", { spellcheck: "false" }) })),
    h("div", { class: "row" },
      h("button", { type: "button", class: "ghost", disabled: d.checking === "ollama", onclick: () => runCheck(d, "ollama", "ollama", ollamaBody()) }, t("testOllama")),
      link(LINKS.ollama, t("getOllama"))),
    check(d.ollamaCheck),
  ] : null,
  d.provider === "local" ? h("p", { class: "note" }, t("localNote")) : null,
  footer());
}

// ── Step 4: how it speaks ───────────────────────────────────────────────────

// Whether an OpenAI speech model takes a style instruction (and has the extra voices).
const steerable = (model) => S.catalog.tts.openai.models.find((m) => m.id === model)?.steerable === true;

function voiceDraft() {
  const v = S.voice;
  const o = S.catalog.tts.openai;
  return drafts.voice ??= {
    tts: S.waiting.includes("voice") ? "local" : v.tts.provider ?? "none",
    oaVoice: v.tts.provider === "openai" && v.tts.voice ? v.tts.voice : o.voice,
    oaModel: v.tts.provider === "openai" && v.tts.model ? v.tts.model : o.models[0].id,
    oaStyle: v.tts.provider === "openai" && v.tts.instructions ? v.tts.instructions : "",
    elVoice: v.tts.provider === "elevenlabs" && v.tts.voice ? v.tts.voice : "",
    localVoice: v.tts.localVoice ?? "",
    elModel: v.tts.provider === "elevenlabs" && v.tts.model ? v.tts.model : S.catalog.tts.elevenlabs.models[0],
    openaiKey: "", elevenlabsKey: "",
  };
}
const listeningDraft = () => (drafts.listening ??= { stt: S.waiting.includes("listening") ? "local" : S.voice.stt.provider ?? "none", openaiKey: "" });
const openaiBody = (d) => (d.openaiKey.trim() ? { key: d.openaiKey.trim() } : {});
const openaiKeyField = (d) => [
  keyField(d, "openaiKey", { env: "OPENAI_API_KEY", label: t("openaiKey"), onCheck: () => runCheck(d, "openaiKey", "openai", openaiBody(d)) }),
  h("p", { class: "help" }, link(LINKS.openai, t("openaiKeyLink"))),
  check(d.openaiKeyCheck),
];

// "Listen": a short sample of the voice and model as chosen, played here; the result line says why when it fails.
function listenButton(d, body) {
  return h("div", { class: "listen" },
    h("button", { type: "button", class: "btn", disabled: d.listening === true, onclick: async () => {
      d.listening = true;
      d.listenCheck = null;
      renderMain();
      try {
        const r = await api("POST", "/api/setup/voice/preview", { ...body(), language: lang });
        if (r.ok) await new Audio(`data:audio/${r.audio.startsWith("UklGR") ? "wav" : "mpeg"};base64,${r.audio}`).play();
        else d.listenCheck = r;
      } catch (e) {
        d.listenCheck = { ok: false, detail: e.message };
      }
      d.listening = false;
      renderMain();
    } }, d.listening ? t("listening") : t("listen")),
    d.listenCheck ? check(d.listenCheck) : null);
}

// What a step downloads right now, taken together: { done, total, rate, left, quiet }, or null.
function downloads(step) {
  const all = step === "voice" ? [ttsVoices?.phonemizer, ...(ttsVoices?.starters ?? [])] : step === "listening" ? [sttModel] : [], on = all.filter((m) => m?.state === "downloading");
  if (!on.length) return null;
  const sum = (k) => on.reduce((n, m) => n + (m[k] ?? 0), 0), rate = sum("rate");
  return { done: sum("done"), total: sum("total"), rate, left: rate ? Math.ceil((sum("total") - sum("done")) / rate) : null, quiet: Math.min(...on.map((m) => m.quiet ?? 0)) };
}
const percent = (m) => Math.floor((100 * m.done) / m.total);
// A download, said so that nobody takes it for stuck: how much of how much, how fast and how long still, or that nothing comes.
function progress(m, name, named = false) {
  const left = m.left < 60 ? t("seconds", { n: Math.ceil(m.left / 5) * 5 }) : t("minutes", { n: Math.ceil(m.left / 60) });
  return h("div", { class: `load${m.quiet >= 10 ? " quiet" : ""}` },
    h("div", { class: "load-head" }, h("span", {}, named ? name : ""), h("b", {}, `${percent(m)} %`)),
    h("progress", { value: m.done, max: m.total, "aria-label": name }),
    h("p", {}, [t("downloadedOf", { done: megabytes(m.done), total: megabytes(m.total) }),
      m.quiet >= 10 ? t("downloadQuiet", { n: m.quiet }) : m.rate ? t("downloadPace", { rate: (m.rate / 1e6).toLocaleString(lang, { maximumFractionDigits: 1 }), left }) : null].filter(Boolean).join(" · ")));
}
// News of a step's download: its step and the summary draw them, the rail says how far it is. There at last, the server has
// saved the choice that waited for it.
async function downloadNews(step) {
  if (S.waiting.includes(step) && !downloads(step)) {
    try { S = await api("GET", "/api/setup/state"); } catch (e) { status = { kind: "error", text: e.message }; }
    renderRail();
  }
  const note = document.getElementById(`rail-${step}`);
  if (note) note.textContent = railNote(step);
  if (current === step || current === "done") renderMain();
}
// Something else picked while the step's earlier choice still waits for its download: that one is dropped at once.
const changesMind = (step) => async (v) => {
  if (v === "local" || !S.waiting.includes(step)) return;
  try { S = await api("DELETE", `/api/setup/wait/${step}`); } catch (e) { status = { kind: "error", text: e.message }; }
  renderRail();
  renderMain();
};

// The offline speech model: its state, read again every second while it downloads; its download starts on the server and
// goes on if the page is left.
async function loadSttModel() {
  try { sttModel = await api("GET", "/api/setup/stt-model"); } catch (e) { sttModel = { state: "failed", error: e.message, support: { ok: true } }; }
  watchSttModel();
}
function watchSttModel() {
  clearTimeout(sttModelTimer);
  if (sttModel?.state === "downloading") sttModelTimer = setTimeout(loadSttModel, 1000);
  downloadNews("listening");
}
async function downloadSttModel() {
  try { sttModel = await api("POST", "/api/setup/stt-model"); } catch (e) { sttModel = { ...sttModel, state: "failed", error: e.message }; }
  watchSttModel();
}
// The offline voices, the same way; the phonemizer comes with the first voice downloaded.
async function readTtsVoices(voice) {
  const had = ttsVoices?.voices.map((v) => v.id);
  const req = voice === undefined ? ["GET", "/api/setup/tts-voices"] : ["POST", "/api/setup/tts-voices", { voice }];
  try { ttsVoices = await api(...req); } catch (e) { ttsVoices = { ...(ttsVoices ?? { phonemizer: { state: "failed" }, voices: [], starters: [] }), support: ttsVoices?.support ?? { ok: false, detail: e.message }, error: e.message }; }
  const loading = [ttsVoices.phonemizer, ...ttsVoices.starters].some((x) => x.state === "downloading");
  clearTimeout(ttsVoicesTimer);
  if (loading) ttsVoicesTimer = setTimeout(readTtsVoices, 1000);
  const d = voiceDraft(), usable = ttsVoices.voices.filter((v) => !v.problem), made = usable.find((v) => v.id.endsWith("-studio") && !had?.includes(v.id));
  if (had && made) d.localVoice = made.id; // made in the studio meanwhile
  if (!usable.some((v) => v.id === d.localVoice)) d.localVoice = (usable.find((v) => v.language.startsWith(lang)) ?? usable[0])?.id ?? "";
  downloadNews("voice");
}
// A voice of the owner's own, on a computer that can speak with one: made in the studio's page beside this one. Back here
// the list is read again.
async function askStudio() {
  try { studio = await api("GET", "/api/plugins/voice-studio/needs"); } catch { studio = false; } // the plugin is off
  if (studio && studio.support.ok === null) setTimeout(askStudio, 1500); // it looks for the graphics card
  renderMain();
}
window.addEventListener("focus", () => { if (current === "voice" && studio && voiceDraft().tts === "local") readTtsVoices(); });
function ownVoice() {
  if (studio === null) { studio = false; queueMicrotask(askStudio); }
  if (!studio || studio.support.ok !== true) return null;
  const mb = studio.parts.filter((p) => !p.ready).reduce((n, p) => n + p.mb, 0);
  return h("div", { class: "box" },
    h("div", { class: "box-head" }, h("h2", {}, t("ownVoice"))),
    h("p", { class: "help" }, t("ownVoiceText"), mb ? ` ${t("ownVoiceSize", { size: mb >= 1000 ? `${Math.round(mb / 1000)} GB` : `${mb} MB` })}` : ""),
    h("button", { type: "button", class: "btn", onclick: () => window.open("/api/plugins/voice-studio/?from=setup", "_blank", "noopener") }, t("ownVoiceMake")));
}
// Whether the picked voice can speak: a live one (one of the owner's own) needs no phonemizer.
const localSpeaks = (d) => { const v = ttsVoices?.voices.find((x) => x.id === d.localVoice && !x.problem); return !!v && (v.live || ttsVoices.phonemizer.state === "ready"); };
function ttsVoicesBox(d) {
  const o = ttsVoices;
  if (!o) return h("div", { class: "box" }, h("p", { class: "check wait" }, t("checking")));
  if (!o.support.ok) return h("div", { class: "box" }, h("p", { class: "check fail", role: "status" }, t("offlineVoicesUnsupported", { detail: o.support.detail })));
  const usable = o.voices.filter((v) => !v.problem), ready = o.phonemizer.state === "ready";
  // What can be downloaded: what is on its way first, then what went wrong, then the buttons for the rest.
  const missing = o.starters.filter((x) => x.state !== "ready").sort((a, b) => (b.language === lang) - (a.language === lang)).map((x) => ({ m: x, voice: x.id, name: `${x.label} (${x.language})` }));
  if (!ready && (usable.length || ["downloading", "failed"].includes(o.phonemizer.state))) missing.unshift({ m: o.phonemizer, voice: null, name: t("phonemizer") });
  const loading = missing.filter((x) => x.m.state === "downloading"), rest = missing.filter((x) => x.m.state !== "downloading");
  return h("div", { class: "box" },
    h("div", { class: "box-head" }, h("h2", {}, t("offlineVoices"))),
    o.error ? h("p", { class: "check fail", role: "status" }, o.error) : null,
    usable.length ? field({ key: "localVoice", label: t("voice"), control: select(d, "localVoice", usable.map((v) => ({ value: v.id, label: `${v.label} (${v.language})` }))) }) : null,
    localSpeaks(d) ? listenButton(d, () => ({ provider: "local", voice: d.localVoice })) : null,
    o.voices.filter((v) => v.problem).map((v) => h("p", { class: "check fail" }, `${v.label}: ${v.problem}`)),
    loading.map((x) => progress(x.m, x.name, true)),
    loading.length ? h("p", { class: "help" }, t("goOnMeanwhile")) : null,
    rest.filter((x) => x.m.state === "failed").map((x) => h("p", { class: "check fail", role: "status" }, `${x.name}: ${t("offlineFailed", { error: x.m.error })}`)),
    rest.length ? h("div", { class: "offers" }, rest.map((x) => h("button", { type: "button", class: "btn", onclick: () => readTtsVoices(x.voice) }, t("offlineVoiceDownload", { name: x.name, size: megabytes(x.m.total) })))) : null,
    ready ? null : h("p", { class: "help" }, t("phonemizerNote")),
    h("p", { class: "help" }, t("offlineVoicesOwn", { folder: o.folder })));
}
const megabytes = (bytes) => `${Math.round(bytes / 1e6)} MB`;

function sttModelBox() {
  const m = sttModel;
  if (!m) return h("div", { class: "box" }, h("p", { class: "check wait" }, t("checking")));
  if (!m.support?.ok) return h("div", { class: "box" }, h("p", { class: "check fail", role: "status" }, t("offlineUnsupported", { detail: m.support?.detail ?? m.error })));
  return h("div", { class: "box" },
    h("div", { class: "box-head" }, h("h2", {}, t("offlineModel"))),
    m.state === "ready" ? h("p", { class: "check ok", role: "status" }, t("offlineReady", { size: megabytes(m.total) }))
      : m.state === "downloading" ? [
        progress(m, t("offlineModel")),
        h("p", { class: "help" }, t("goOnMeanwhile")),
      ] : [
        m.error ? h("p", { class: "check fail", role: "status" }, t("offlineFailed", { error: m.error })) : null,
        h("button", { type: "button", class: "btn", onclick: downloadSttModel }, t("offlineDownload", { size: megabytes(m.total) })),
      ],
    h("p", { class: "help" }, t("offlineFfmpegNote")),
    toolRows(["ffmpeg"]),
    h("p", { class: "help" }, t("offlineDictationNote")));
}

function renderVoice() {
  const d = voiceDraft();
  const o = S.catalog.tts.openai;
  const el = S.catalog.tts.elevenlabs;
  const elBody = () => (d.elevenlabsKey.trim() ? { key: d.elevenlabsKey.trim() } : {});
  const loadVoices = async () => {
    const r = await runCheck(d, "elevenlabsKey", "elevenlabs", elBody());
    if (r.ok && r.voices?.length) {
      d.elVoices = r.voices;
      if (!d.elVoice) d.elVoice = r.voices[0].id;
      // A saved voice the list does not have (another account's, a library voice) stays pickable.
      if (!r.voices.some((v) => v.id === d.elVoice)) d.elVoices = [{ id: d.elVoice, name: d.elVoice }, ...r.voices];
      renderMain();
    }
  };
  // With a stored key the voices load by themselves (once per visit): the list lives only in this page.
  if (d.tts === "elevenlabs" && S.secrets.ELEVENLABS_API_KEY && !d.elVoices && !d.elVoicesTried) {
    d.elVoicesTried = true;
    queueMicrotask(loadVoices);
  }
  return form(async () => {
    if (d.tts === "openai" && !S.secrets.OPENAI_API_KEY && !d.openaiKey.trim()) return setStatus("error", t("openaiKeyNeeded"));
    if (d.tts === "elevenlabs" && !S.secrets.ELEVENLABS_API_KEY && !d.elevenlabsKey.trim()) return setStatus("error", t("elevenKeyNeeded"));
    if (d.tts === "elevenlabs" && !d.elVoice.trim()) return setStatus("error", t("elevenVoiceNeeded"));
    if (d.tts === "local" && ttsVoices?.support.ok === false) return setStatus("error", t("offlineVoicesUnsupported", { detail: ttsVoices.support.detail }));
    if (d.tts === "local" && !localSpeaks(d)) {
      if (!downloads("voice")) return setStatus("error", t("offlineVoiceWait"));
      return save(() => api("PUT", "/api/setup/voice", { provider: "local", wait: true }));
    }
    if (d.tts === "openai" && d.openaiKey.trim() && !(await keyGate(d, "openaiKey", "openai", openaiBody(d)))) return;
    if (d.tts === "elevenlabs" && d.elevenlabsKey.trim() && !(await keyGate(d, "elevenlabsKey", "elevenlabs", elBody()))) return;
    const tts = d.tts === "openai" ? { provider: "openai", voice: d.oaVoice, model: d.oaModel, instructions: steerable(d.oaModel) ? d.oaStyle.trim() : undefined }
      : d.tts === "elevenlabs" ? { provider: "elevenlabs", voice: d.elVoice.trim(), model: d.elModel }
        : d.tts === "local" ? { provider: "local", voice: d.localVoice } : { provider: "none" };
    await save(() => api("PUT", "/api/setup/voice", {
      ...tts,
      openaiKey: d.tts === "openai" ? d.openaiKey.trim() || undefined : undefined,
      elevenlabsKey: d.tts === "elevenlabs" ? d.elevenlabsKey.trim() || undefined : undefined,
    }));
  },
  h("p", { class: "lead" }, t("voiceLead")),
  choice(d, "tts", t("ttsLabel"), [
    { value: "openai", title: "OpenAI", body: t("ttsOpenAIBody", { price: usd(o.models[0].usdPerMChars) }) },
    { value: "elevenlabs", title: "ElevenLabs", body: t("ttsElevenBody", { price: usd(el.planFromUsdPerMonth) }) },
    { value: "local", title: t("offlineTitle"), body: t("ttsOfflineBody") },
    { value: "none", title: t("none"), body: t("ttsNoneBody") },
  ], { onchange: changesMind("voice") }),
  d.tts === "local" ? [ttsVoicesBox(d), ownVoice()] : null,
  d.tts === "openai" ? h("div", { class: "grid2" },
    field({ key: "oaVoice", label: t("voice"), control: select(d, "oaVoice", o.voices.filter((v) => steerable(d.oaModel) || !o.steerableOnly.includes(v)).map((v) => ({ value: v, label: v }))) }),
    field({ key: "oaModel", label: t("speechModel"), control: select(d, "oaModel", o.models.map((m) => ({ value: m.id, label: `${m.id} — ${t("perMChars", { price: usd(m.usdPerMChars) })}` }))) })) : null,
  d.tts === "openai" && steerable(d.oaModel)
    ? field({ key: "oaStyle", label: t("speakingStyle"), help: t("speakingStyleHelp"), control: textarea(d, "oaStyle", { rows: 2, placeholder: t("speakingStylePlaceholder") }) })
    : null,
  d.tts === "openai" ? listenButton(d, () => ({ provider: "openai", voice: d.oaVoice, model: d.oaModel, instructions: steerable(d.oaModel) ? d.oaStyle.trim() : undefined, ...openaiBody(d) })) : null,
  d.tts === "openai" ? openaiKeyField(d) : null,
  d.tts === "elevenlabs" ? [
    keyField(d, "elevenlabsKey", { env: "ELEVENLABS_API_KEY", label: t("elevenKey"), onCheck: loadVoices, checkLabel: t("checkAndLoadVoices") }),
    h("p", { class: "help" }, link(LINKS.elevenlabs, t("elevenKeyLink"))),
    check(d.elevenlabsKeyCheck),
    h("div", { class: "grid2" },
      field({ key: "elVoice", label: t("voice"), help: d.elVoices ? null : t("elevenVoiceHelp"), control: d.elVoices
        ? select(d, "elVoice", d.elVoices.map((v) => ({ value: v.id, label: v.name })))
        : input(d, "elVoice", { spellcheck: "false", placeholder: t("voiceIdPlaceholder") }) }),
      field({ key: "elModel", label: t("speechModel"), control: select(d, "elModel", el.models.map((m) => ({ value: m, label: m }))) })),
    listenButton(d, () => ({ provider: "elevenlabs", voice: d.elVoice.trim(), model: d.elModel, ...elBody() })),
  ] : null,
  footer({ skip: true }));
}

// ── Step 5: how it hears you ────────────────────────────────────────────────

function renderListening() {
  const d = listeningDraft();
  return form(async () => {
    if (d.stt === "openai" && !S.secrets.OPENAI_API_KEY && !d.openaiKey.trim()) return setStatus("error", t("openaiKeyNeeded"));
    if (d.stt === "local" && sttModel?.support?.ok === false) return setStatus("error", t("offlineUnsupported", { detail: sttModel.support.detail }));
    if (d.stt === "local" && sttModel?.state === "downloading") return save(() => api("PUT", "/api/setup/listening", { provider: "local", wait: true }));
    if (d.stt === "local" && sttModel?.state !== "ready") return setStatus("error", t("offlineWait"));
    if (d.stt === "openai" && d.openaiKey.trim() && !(await keyGate(d, "openaiKey", "openai", openaiBody(d)))) return;
    await save(() => api("PUT", "/api/setup/listening", { provider: d.stt, openaiKey: d.stt === "openai" ? d.openaiKey.trim() || undefined : undefined }));
  },
  h("p", { class: "lead" }, t("listeningLead")),
  // Picked, the offline model starts downloading at once: the owner reads on while it comes.
  choice(d, "stt", t("sttLabel"), [
    { value: "openai", title: t("whisperTitle"), body: t("sttOpenAIBody", { price: usd(S.catalog.stt.openai.usdPerMinute) }) },
    { value: "local", title: t("offlineTitle"), body: t("sttOfflineBody") },
    { value: "none", title: t("none"), body: t("sttNoneBody") },
  ], { onchange: (v) => { changesMind("listening")(v); if (v === "local" && sttModel?.support?.ok && ["absent", "failed"].includes(sttModel.state)) downloadSttModel(); } }),
  d.stt === "local" ? sttModelBox() : null,
  d.stt === "openai" ? openaiKeyField(d) : null,
  d.stt !== "none" ? h("div", { class: "box" },
    h("div", { class: "box-head" }, h("h2", {}, t("pushToTalk")), h("button", { type: "button", class: "ghost small", disabled: tools === "loading", onclick: () => loadTools(true) }, t("checkAgain"))),
    h("p", { class: "help" }, t("soxNote")),
    toolRows(["sox"])) : null,
  footer({ skip: true }));
}

// ── With a voice and listening: Kepler One's screen ─────────────────────────

let screens = null; // the screens there are (GET /api/setup/screens), null: being looked for
async function loadScreens() {
  try { screens = (await api("GET", "/api/setup/screens")).screens; } catch (e) { screens = []; if (current === "one") setStatus("error", e.message); }
  if (current === "one") renderMain();
}
// A monitor in the owner's words; a plugin's screen by its own name.
const screenName = (s) => (s.missing ? t("oneMissing") : !s.id.startsWith("monitor:") ? s.name : `${s.main ? t("oneMain") : screens.length > 2 ? t("oneNth", { n: s.id.slice(8) }) : t("oneSecond")}${s.w ? ` (${s.w} × ${s.h})` : ""}`);

function renderOne() {
  const d = drafts.one ??= { screen: S.one.screen };
  // The one beside the owner's own work, where there is one.
  if (screens?.length && !screens.some((s) => s.id === d.screen)) d.screen = (screens.find((s) => !s.main) ?? screens[0]).id;
  return form(async () => {
    if (!screens?.length) return setStatus("error", t("oneNone"));
    await save(() => api("PUT", "/api/setup/one", { screen: d.screen }));
  },
  h("p", { class: "lead" }, t("oneLead")),
  !screens ? h("p", { class: "check wait", role: "status" }, t("oneLooking"))
    : screens.length ? choice(d, "screen", t("oneLabel"), screens.map((s) => ({ value: s.id, title: screenName(s) }))) : h("p", { class: "check warn" }, t("oneNone")),
  h("p", { class: "help" }, t("oneTv")),
  h("p", { class: "help" }, t("oneHow")),
  footer({ skip: true }));
}

// ── Step 6: your code ───────────────────────────────────────────────────────

function codeDraft() {
  const c = S.code;
  const chosen = c.repoRoots.length ? c.repoRoots : c.suggestedRoots;
  return drafts.code ??= {
    candidates: [...new Set([...c.repoRoots, ...c.suggestedRoots])],
    roots: new Set(chosen),
    extra: "",
    scan: null, // root → { repos, truncated } of the last scan
    scanning: false,
    picked: new Set(c.atlasRepos),
    filter: "",
    workNetworkCheck: c.workNetworkCheck,
    showNet: Boolean(c.workNetworkCheck),
  };
}

async function scanRepos(d) {
  const roots = [...d.roots];
  if (!roots.length) { d.scan = new Map(); renderMain(); return; }
  d.scanning = true;
  renderMain();
  try {
    const r = await api("POST", "/api/setup/scan-repos", { roots });
    d.scan = new Map(r.roots.map((x) => [x.root, x]));
    status = null;
  } catch (e) {
    status = { kind: "error", text: e.message };
  }
  d.scanning = false;
  renderMain();
}

function addRoot(d) {
  // The server answers with forward slashes (C:/Git/…): a folder typed with backslashes is written the same way, or its
  // scan result would not be found under it.
  const p = d.extra.trim().replace(/\\/g, "/").replace(/(.)\/+$/, "$1");
  if (!p) return;
  if (!d.candidates.includes(p)) d.candidates.push(p);
  d.roots.add(p);
  d.extra = "";
  scanRepos(d);
}

const under = (p, root) => p.toLowerCase().startsWith(`${root.toLowerCase().replace(/\/?$/, "/")}`);
const baseName = (p) => p.split("/").filter(Boolean).pop();

function renderCode() {
  const d = codeDraft();
  const scanned = d.scan ? [...d.scan.values()].filter((x) => d.roots.has(x.root)) : [];
  const total = scanned.reduce((n, x) => n + x.repos.length, 0);
  const picked = [...d.picked].filter((p) => [...d.roots].some((r) => under(p, r)));
  const names = new Map();
  for (const p of picked) names.set(baseName(p), (names.get(baseName(p)) ?? 0) + 1);
  const dupes = [...names].filter(([, n]) => n > 1).map(([name]) => name);
  const f = d.filter.trim().toLowerCase();
  return form(async () => {
    if (dupes.length) return setStatus("error", t("dupeNames", { names: dupes.join(", ") }));
    await save(() => api("PUT", "/api/setup/code", { repoRoots: [...d.roots], atlasRepos: picked, workNetworkCheck: d.workNetworkCheck.trim() }));
  },
  h("p", { class: "lead" }, t("codeLead")),
  h("fieldset", { class: "roots" },
    h("legend", {}, t("codeFolders")),
    d.candidates.length ? d.candidates.map((p) => h("label", { class: "checkline" },
      h("input", { type: "checkbox", checked: d.roots.has(p), onchange: (e) => { if (e.target.checked) d.roots.add(p); else d.roots.delete(p); renderMain(); } }),
      h("span", { class: "path" }, p))) : h("p", { class: "help" }, t("noSuggestions")),
    h("div", { class: "row" },
      input(d, "extra", { placeholder: t("addFolderPlaceholder"), spellcheck: "false", "aria-label": t("addFolder"), onEnter: () => addRoot(d) }),
      h("button", { type: "button", class: "ghost", onclick: () => addRoot(d) }, t("add")))),
  h("div", { class: "row" },
    h("button", { type: "button", class: "ghost", disabled: d.scanning || !d.roots.size, onclick: () => scanRepos(d) }, d.scanning ? t("scanning") : t("findRepos")),
    d.scan ? h("span", { class: "dim" }, t("reposFound", { n: total })) : null),
  h("div", { class: "box" },
    h("h2", {}, t("atlasTitle")),
    h("p", { class: "help" }, t("atlasHelp")),
    total > 12 ? input(d, "filter", { type: "search", placeholder: t("filterRepos"), "aria-label": t("filterRepos"), oninput: (e) => { d.filter = e.target.value; renderMain(); } }) : null,
    scanned.map((x) => {
      const shown = x.repos.filter((r) => !f || r.path.toLowerCase().includes(f));
      return h("div", { class: "repo-group" },
        h("div", { class: "box-head" },
          h("h3", { class: "path" }, x.root, h("span", { class: "dim" }, ` · ${x.repos.length}`)),
          x.repos.length ? h("span", { class: "row tight" },
            h("button", { type: "button", class: "ghost small", onclick: () => { for (const r of shown) d.picked.add(r.path); renderMain(); } }, t("all")),
            h("button", { type: "button", class: "ghost small", onclick: () => { for (const r of shown) d.picked.delete(r.path); renderMain(); } }, t("noneButton"))) : null),
        x.truncated ? h("p", { class: "check warn" }, t("scanTruncated")) : null,
        x.repos.length ? h("ul", { class: "repos" }, shown.map((r) => h("li", {}, h("label", { class: "checkline" },
          h("input", { type: "checkbox", checked: d.picked.has(r.path), onchange: (e) => { if (e.target.checked) d.picked.add(r.path); else d.picked.delete(r.path); renderMain(); } }),
          h("span", {}, h("strong", {}, r.name), " ", h("span", { class: "dim path" }, r.path.slice(x.root.length + 1))))))) : h("p", { class: "help" }, t("noRepos")));
    }),
    h("p", { class: "help" }, t("atlasPicked", { n: picked.length })),
    dupes.length ? h("p", { class: "check warn" }, t("dupeNames", { names: dupes.join(", ") })) : null),
  h("details", { class: "box", open: d.showNet, ontoggle: (e) => { d.showNet = e.target.open; } },
    h("summary", {}, t("workNetwork")),
    h("p", { class: "help" }, t("workNetworkHelp")),
    h("div", { class: "row" },
      input(d, "workNetworkCheck", { placeholder: t("workNetworkPlaceholder"), spellcheck: "false", "aria-label": t("workNetwork") }),
      h("button", { type: "button", class: "ghost", disabled: d.checking === "net", onclick: async () => {
        if (!d.workNetworkCheck.trim()) return; // typing does not redraw the page, so the button cannot follow the field
        d.checking = "net"; d.netCheck = "pending"; renderMain();
        try { d.netCheck = await api("POST", "/api/setup/check-network", { url: d.workNetworkCheck.trim() }); } catch (e) { d.netCheck = { ok: false, detail: e.message }; }
        d.checking = null; renderMain();
      } }, t("test"))),
    check(d.netCheck)),
  footer());
}

// ── Step 7: plugins ─────────────────────────────────────────────────────────

function pluginsDraft() {
  return drafts.plugins ??= { values: {}, dirty: {}, secrets: {}, results: {}, saving: null, open: null, cat: "all", query: "" };
}

const platformName = (p) => ({ win32: "Windows", darwin: "macOS", linux: "Linux" }[p] ?? p);

// What the owner changed on a plugin's card and has not saved yet: { settings, secrets, any }.
function unsaved(d, id) {
  const dirty = Object.keys(d.dirty[id] ?? {});
  const settings = Object.fromEntries(dirty.map((k) => [k, d.values[id][k]]));
  const secrets = Object.fromEntries(Object.entries(d.secrets[id] ?? {}).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v));
  return { settings, secrets, any: dirty.length > 0 || Object.keys(secrets).length > 0 };
}

// Saves what is unsaved first (a test or a choice list reads the stored values). False when that save failed.
async function saveUnsaved(d, id) {
  const { settings, secrets, any } = unsaved(d, id);
  if (!any) return true;
  await patchPlugin(d, id, { settings, secrets }, t("pluginSaved"));
  return d.results[id]?.ok === true;
}

async function patchPlugin(d, id, body, okText) {
  d.saving = id;
  d.results[id] = "pending";
  renderMain();
  try {
    const r = await api("PATCH", `/api/plugins/${encodeURIComponent(id)}`, body);
    S.plugins = r.plugins;
    if (body.settings) Object.assign((S.pluginSettings[id] ??= {}), body.settings);
    d.dirty[id] = {};
    d.secrets[id] = {};
    d.results[id] = { ok: true, detail: okText };
  } catch (e) {
    d.results[id] = { ok: false, detail: e.message };
  }
  d.saving = null;
  renderMain();
}

function settingControl(d, p, s) {
  const id = `${p.id}-${s.key}`;
  const vals = (d.values[p.id] ??= {});
  const stored = S.pluginSettings[p.id]?.[s.key];
  const value = Object.hasOwn(vals, s.key) ? vals[s.key] : stored ?? s.default ?? (s.type === "bool" ? false : s.type === "list" ? [] : "");
  const set = (v) => { vals[s.key] = v; (d.dirty[p.id] ??= {})[s.key] = true; };
  const attrs = { id: fieldId(id), "aria-describedby": s.help ? `${fieldId(id)}-help` : null, placeholder: s.placeholder ?? null };
  let control;
  if (s.type === "bool") {
    return h("div", { class: "field" },
      h("label", { class: "checkline" }, h("input", { type: "checkbox", ...attrs, checked: Boolean(value), onchange: (e) => set(e.target.checked) }), h("span", {}, s.label)),
      s.help ? h("p", { class: "help", id: `${fieldId(id)}-help` }, s.help) : null);
  }
  if (s.type === "select") {
    const options = (s.options ?? []).map((o) => (typeof o === "object" ? { value: String(o.value), label: String(o.label ?? o.value) } : { value: String(o), label: String(o) }));
    control = h("select", { ...attrs, onchange: (e) => set(e.target.value) }, options.map((o) => h("option", { value: o.value, selected: String(value) === o.value }, o.label)));
  } else if (s.type === "textarea" || s.type === "list") {
    control = h("textarea", { ...attrs, rows: s.type === "list" ? 3 : 4, oninput: (e) => set(s.type === "list" ? e.target.value.split("\n").map((x) => x.trim()).filter(Boolean) : e.target.value) },
      Array.isArray(value) ? value.join("\n") : String(value ?? ""));
  } else if (s.type === "number") {
    control = h("input", { ...attrs, type: "number", value: String(value ?? ""), min: s.min, max: s.max, step: s.step ?? "any", oninput: (e) => set(e.target.value === "" ? null : Number(e.target.value)) });
  } else {
    control = h("input", { ...attrs, type: "text", value: String(value ?? ""), list: s.type === "model" ? "models" : null, spellcheck: "false", oninput: (e) => set(e.target.value) });
  }
  return h("div", { class: "field" },
    h("label", { for: fieldId(id) }, s.label, s.type === "list" ? h("span", { class: "opt" }, t("onePerLine")) : null),
    control,
    // The example in the empty field, taken over as a start (without its "e.g."), so nobody types it off.
    s.placeholder && (s.type === "text" || s.type === "textarea") ? h("button", { type: "button", class: "linkish", onclick: () => {
      const example = s.placeholder.replace(/^(e\.g\.|z\.\s?B\.)\s*/i, "");
      set(example);
      const field = document.getElementById(fieldId(id));
      if (field) { field.value = example; field.focus(); }
    } }, t("useExample")) : null,
    s.help ? h("p", { class: "help", id: `${fieldId(id)}-help` }, s.help) : null,
    s.type === "list" && s.choices ? choicePicker(d, p, s, Array.isArray(value) ? value : [], set) : null);
}

// Opens a plugin's page on its setup (a hint elsewhere points to it: connect that one first).
function openPluginCard(d, id) {
  const p = S.plugins.find((x) => x.id === id);
  if (!p) return;
  openPlugin(d, p);
  d.tab = "setup";
  renderMain();
}

// A list setting whose plugin offers choices (plugin.json choices: true — on a click — or "auto" — as soon as it shows):
// what is typed so far is saved (on a click), the plugin reads the choices from its service, and each one is a checkbox
// that adds itself to the list or takes itself out. A plugin may say why there are none yet (another plugin not
// connected): a hint, with a way to that plugin.
function choicePicker(d, p, s, value, set) {
  const slot = `${p.id}.${s.key}`;
  const st = (d.choices ??= {})[slot];
  const load = async (save = true) => {
    d.choices[slot] = { state: "loading" };
    renderMain();
    if (save && !(await saveUnsaved(d, p.id))) { d.choices[slot] = { state: "error", error: d.results[p.id]?.detail ?? "" }; renderMain(); return; }
    try {
      const r = await api("POST", `/api/plugins/${encodeURIComponent(p.id)}/choices/${encodeURIComponent(s.key)}`);
      d.choices[slot] = r.unavailable ? { state: "unavailable", note: r.unavailable, plugin: r.plugin } : { state: "ok", list: r.choices };
    } catch (e) {
      d.choices[slot] = { state: "error", error: e.message };
    }
    renderMain();
  };
  // In place: the list field shows the new value, the page is not redrawn (a redraw would scroll the list back up).
  const current = () => d.values[p.id]?.[s.key] ?? value;
  const toggle = (v, on) => {
    const next = current().filter((x) => x !== v);
    if (on) next.push(v);
    set(next);
    const field = document.getElementById(fieldId(`${p.id}-${s.key}`));
    if (field) field.value = next.join("\n");
  };
  const byName = (a, b) => a.localeCompare(b, undefined, { sensitivity: "base", numeric: true });
  const groups = new Map();
  for (const c of st?.list ?? []) {
    const g = c.group ?? "";
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(c);
  }
  for (const list of groups.values()) list.sort((a, b) => Number(b.first === true) - Number(a.first === true) || byName(a.label, b.label));
  // A group a plugin marks as the owner's own ("On this computer") comes first; the rest alphabetically.
  const first = (g) => (g === "On this computer" ? 0 : 1);
  const sortedGroups = [...groups].sort(([a], [b]) => first(a) - first(b) || byName(a, b));
  const filter = (q) => {
    const needle = q.trim().toLowerCase();
    const box = document.getElementById(fieldId(`${slot}-choices`));
    if (!box) return;
    for (const label of box.querySelectorAll("label.checkline")) label.hidden = Boolean(needle) && !label.dataset.search.includes(needle);
    for (const group of box.querySelectorAll(".choice-group")) group.hidden = ![...group.querySelectorAll("label.checkline")].some((l) => !l.hidden);
  };
  if (s.choices === "auto" && !st) queueMicrotask(() => load(false));
  const fixIn = st?.state === "unavailable" && st.plugin ? S.plugins.find((x) => x.id === st.plugin) : null;
  return h("div", { class: "choices-picker" },
    h("button", { type: "button", class: "ghost", disabled: st?.state === "loading", onclick: () => load() },
      st?.state === "loading" ? t("loadingChoices") : st?.state === "ok" || st?.state === "unavailable" ? t("reloadChoices") : t("loadChoices")),
    st?.state === "error" ? check({ ok: false, detail: st.error }) : null,
    st?.state === "unavailable" ? h("p", { class: "check warn" }, st.note,
      fixIn ? [" ", h("button", { type: "button", class: "linkish", onclick: () => openPluginCard(d, fixIn.id) }, t("openPlugin", { name: fixIn.name }))] : null) : null,
    st?.state === "ok" && !st.list.length ? h("p", { class: "help" }, t("noChoices")) : null,
    st?.state === "ok" && st.list.length > 12 ? h("input", { type: "search", class: "choice-filter", placeholder: t("filterChoices", { n: st.list.length }), "aria-label": t("filterChoices", { n: st.list.length }), oninput: (e) => filter(e.target.value) }) : null,
    st?.state === "ok" ? h("div", { id: fieldId(`${slot}-choices`), class: "choice-groups" }, sortedGroups.map(([g, list]) => h("fieldset", { class: "choice-group" },
      g ? h("legend", {}, g) : null,
      list.map((c) => h("label", { class: "checkline", "data-search": `${c.label} ${c.value}`.toLowerCase() },
        h("input", { type: "checkbox", checked: current().includes(c.value), onchange: (e) => toggle(c.value, e.target.checked) }),
        h("span", {}, c.label)))))) : null);
}

// ── The Marketplace: a card per plugin, a click opens its page (an overview from its README and screenshots, and its
// setup), as an editor's extension view does.

function pluginBadge(p) {
  const pending = p.enabled !== (p.state === "active");
  const installing = p.dependencies === "installing" || (p.dependencies === "missing" && p.enabled);
  return installing ? h("span", { class: "badge warn" }, t("pluginInstalling"))
    : p.state === "error" ? h("span", { class: "badge fail" }, t("pluginError"))
    : p.state === "unsupported" ? h("span", { class: "badge" }, t("pluginUnsupported"))
    : p.state === "active" && p.enabled ? h("span", { class: "badge ok" }, t("pluginActive"))
    : pending && p.enabled ? h("span", { class: "badge warn" }, t("pluginOnNextStart"))
    : pending ? h("span", { class: "badge warn" }, t("pluginOffNextStart")) : null;
}

// Switched on, its page opens on the setup (the keys it needs).
function pluginSwitch(d, p, id) {
  return h("input", { type: "checkbox", role: "switch", class: "switch", id, "aria-labelledby": `${id}-name`, checked: p.enabled, disabled: p.state === "unsupported" || d.saving === p.id,
    onchange: (e) => {
      if (e.target.checked) { d.open = p.id; d.tab = "setup"; }
      patchPlugin(d, p.id, { enabled: e.target.checked }, e.target.checked ? t("pluginSwitchedOn") : t("pluginSwitchedOff"));
    } });
}

function pluginIcon(p, size) {
  return p.icon ? h("img", { class: `plugin-icon ${size}`, src: p.icon, alt: "" })
    : h("span", { class: `plugin-icon letter ${size}`, "aria-hidden": "true" }, p.name.charAt(0));
}

const hasOverview = (p) => p.readme || p.screenshots.length > 0;

function openPlugin(d, p) {
  // Opened again: choices that were unavailable are asked again (the plugin they need may be connected now).
  for (const k of Object.keys(d.choices ?? {})) if (k.startsWith(`${p.id}.`) && d.choices[k].state === "unavailable") delete d.choices[k];
  d.open = p.id;
  d.tab = p.enabled && p.secrets.some((s) => s.required && !s.set) ? "setup" : "overview";
  renderMain();
  document.getElementById("main")?.scrollIntoView({ block: "start" });
}

function pluginCard(d, p) {
  const toggleId = fieldId(`${p.id}-on`);
  const needsKeys = p.enabled && p.secrets.some((s) => s.required && !s.set);
  return h("article", { class: `plugin${p.enabled ? " on" : ""}`, "aria-labelledby": `${toggleId}-name`, "data-search": `${p.name} ${p.description} ${p.id}`.toLowerCase() },
    h("div", { class: "plugin-head" },
      h("button", { type: "button", class: "plugin-open", onclick: () => openPlugin(d, p) },
        pluginIcon(p, "small"),
        h("span", { class: "plugin-title" },
          h("span", { class: "plugin-name", id: `${toggleId}-name` }, p.name, p.builtin ? null : h("span", { class: "badge" }, p.local ? t("localPlugin") : t("installed"))),
          h("span", { class: "plugin-desc" }, p.description)),
        needsKeys ? h("span", { class: "badge warn" }, t("pluginNeedsSetup")) : null),
      h("div", { class: "plugin-toggle" }, pluginBadge(p), pluginSwitch(d, p, toggleId))));
}

// A plugin's page: its head (icon, name, who made it, the switch), then Overview (README, screenshots) and Setup.
function pluginDetail(d, p) {
  const toggleId = fieldId(`${p.id}-on`);
  const tab = hasOverview(p) && d.tab !== "setup" ? "overview" : "setup";
  const meta = [p.author ? t("byAuthor", { author: p.author }) : null, `v${p.version}`, p.category ? t(`cat.${p.category}`) : null,
    p.platforms ? p.platforms.map(platformName).join(", ") : null, p.builtin ? t("builtIn") : p.local ? t("localPlugin") : t("installed")].filter(Boolean).join(" · ");
  const tabButton = (key, label) => h("button", { type: "button", role: "tab", class: `pd-tab${tab === key ? " on" : ""}`, "aria-selected": String(tab === key), onclick: () => { d.tab = key; renderMain(); } }, label);
  return h("section", { class: "plugin-detail", "aria-labelledby": `${toggleId}-name` },
    h("button", { type: "button", class: "linkish pd-back", onclick: () => { d.open = null; d.lightbox = null; renderMain(); } }, `← ${t("marketplace")}`),
    h("header", { class: "pd-head" },
      pluginIcon(p, "big"),
      h("div", { class: "pd-title" },
        h("h2", { id: `${toggleId}-name` }, p.name),
        h("p", { class: "pd-meta" }, meta),
        h("p", { class: "pd-desc" }, p.description)),
      h("div", { class: "plugin-toggle" }, pluginBadge(p), pluginSwitch(d, p, toggleId))),
    hasOverview(p) ? h("div", { class: "pd-tabs", role: "tablist" }, tabButton("overview", t("tabOverview")), tabButton("setup", t("tabSetup"))) : null,
    tab === "overview" ? pluginOverview(d, p) : pluginBody(d, p),
    d.lightbox?.id === p.id ? lightbox(d, p) : null);
}

function pluginOverview(d, p) {
  const readmes = (d.readmes ??= {});
  if (p.readme && readmes[p.id] === undefined) {
    readmes[p.id] = null;
    api("GET", `/api/plugins/${encodeURIComponent(p.id)}/readme`)
      .then((r) => { readmes[p.id] = r.markdown ?? ""; renderMain(); })
      .catch((e) => { readmes[p.id] = { error: e.message }; renderMain(); });
  }
  const md = readmes[p.id];
  return h("div", { class: "pd-overview" },
    p.screenshots.length ? h("div", { class: "pd-shots" }, p.screenshots.map((s, i) => h("button", { type: "button", class: "pd-shot", onclick: () => { d.lightbox = { id: p.id, i }; renderMain(); } },
      h("img", { src: s.url, alt: s.caption, loading: "lazy" }),
      s.caption ? h("span", {}, s.caption) : null))) : null,
    !p.readme ? null
      : md === null ? h("p", { class: "help" }, t("checking"))
      : md.error ? check({ ok: false, detail: md.error })
      // Its first heading is its name, which the page's head shows already.
      : h("div", { class: "md pd-readme", html: markdown(md.replace(/^\s*#\s[^\n]*\n+/, "")) }));
}

// A screenshot large, over the page: ← → between them, Esc or a click beside it closes (the keys: below).
function lightbox(d, p) {
  const shots = p.screenshots, i = d.lightbox.i, shot = shots[i];
  const go = (n) => { d.lightbox = { id: p.id, i: (n + shots.length) % shots.length }; renderMain(); };
  return h("div", { class: "lightbox", role: "dialog", "aria-modal": "true", "aria-label": shot.caption || p.name, onclick: (e) => { if (e.target === e.currentTarget) { d.lightbox = null; renderMain(); } } },
    h("figure", {}, h("img", { src: shot.url, alt: shot.caption }), shot.caption ? h("figcaption", {}, shot.caption) : null),
    shots.length > 1 ? [
      h("button", { type: "button", class: "lb-nav prev", "aria-label": t("previous"), onclick: () => go(i - 1) }, "‹"),
      h("button", { type: "button", class: "lb-nav next", "aria-label": t("next"), onclick: () => go(i + 1) }, "›"),
    ] : null,
    h("button", { type: "button", class: "lb-close", "aria-label": t("close"), onclick: () => { d.lightbox = null; renderMain(); } }, "×"));
}
document.addEventListener("keydown", (e) => {
  const d = drafts.plugins, p = d?.lightbox && S?.plugins.find((x) => x.id === d.lightbox.id);
  if (!p) return;
  if (e.key === "Escape") d.lightbox = null;
  else if (e.key === "ArrowLeft" || e.key === "ArrowRight") d.lightbox = { id: p.id, i: (d.lightbox.i + (e.key === "ArrowLeft" ? -1 : 1) + p.screenshots.length) % p.screenshots.length };
  else return;
  e.preventDefault();
  renderMain();
});

// The setup: what the plugin says of itself, its keys and settings, save and test.
function pluginBody(d, p) {
  const unsupported = p.state === "unsupported";
  const installing = p.dependencies === "installing" || (p.dependencies === "missing" && p.enabled);
  const sec = (d.secrets[p.id] ??= {});
  const result = d.results[p.id];
  const needsKeys = p.enabled && p.secrets.some((s) => s.required && !s.set);
  // Keys come before the settings that load their choices with them (watched repositories, folders).
  const basic = p.settings.filter((s) => !s.advanced && !s.choices), picked = p.settings.filter((s) => !s.advanced && s.choices), advanced = p.settings.filter((s) => s.advanced);
  return h("div", { class: "plugin-body" },
    p.platforms ? h("p", { class: "help" }, t("runsOn", { list: p.platforms.map(platformName).join(", ") })) : null,
    installing ? h("p", { class: "check warn" }, t("pluginInstallingNote"))
      : p.dependencies === "failed" ? h("p", { class: "check fail" }, t("pluginInstallFailed", { why: p.dependenciesError ?? "" }))
      : p.reason ? h("p", { class: `check ${p.state === "error" ? "fail" : "warn"}` }, p.reason) : null,
    p.setup ? h("div", { class: "plugin-setup" },
      p.setup.summary ? h("div", { class: "md", html: markdown(p.setup.summary) }) : null,
      p.setup.cost ? h("p", {}, h("strong", {}, `${t("cost")}: `), p.setup.cost) : null,
      p.setup.docsUrl && /^https?:\/\//.test(p.setup.docsUrl) ? h("p", {}, link(p.setup.docsUrl, t("pluginDocs"))) : null,
      p.enabled && p.setup.steps?.length ? h("details", { class: "plugin-howto", open: needsKeys },
        h("summary", {}, t("pluginHowTo")),
        h("ol", { class: "md-steps" }, p.setup.steps.map((s) => h("li", { class: "md", html: markdown(s) })))) : null) : null,
    p.enabled && (p.settings.length || p.secrets.length) ? h("div", { class: "plugin-form" },
      basic.map((s) => settingControl(d, p, s)),
      p.secrets.map((s) => {
        const id = fieldId(`${p.id}-${s.env}`);
        return h("div", { class: "field" },
          h("label", { for: id }, s.label, s.required ? h("span", { class: "req" }, ` ${t("required")}`) : null, " ", s.set ? h("span", { class: "badge ok" }, t("keySet")) : null),
          h("input", { id, type: "password", autocomplete: "off", spellcheck: "false", value: sec[s.env] ?? "", placeholder: s.set ? t("keyKeep") : "", "aria-describedby": s.help ? `${id}-help` : null, oninput: (e) => { sec[s.env] = e.target.value; } }),
          s.help || s.url ? h("p", { class: "help", id: `${id}-help` }, s.help ?? "", s.url && /^https?:\/\//.test(s.url) ? [" ", link(s.url, t("getOne"))] : null) : null);
      }),
      picked.map((s) => settingControl(d, p, s)),
      advanced.length ? h("details", { class: "plugin-advanced" },
        h("summary", {}, t("pluginMoreSettings", { n: advanced.length })),
        advanced.map((s) => settingControl(d, p, s))) : null,
      h("div", { class: "row" },
        h("button", { type: "button", class: "ghost", disabled: d.saving === p.id, onclick: () => {
          const { settings, secrets, any } = unsaved(d, p.id);
          if (!any) { d.results[p.id] = { ok: true, detail: t("nothingChanged") }; renderMain(); return; }
          patchPlugin(d, p.id, { settings, secrets }, t("pluginSaved"));
        } }, t("saveSettings")),
        p.hasTest && p.state === "active"
          ? h("button", { type: "button", class: "ghost", disabled: d.saving === p.id, onclick: async () => {
            // The test reads the stored settings and keys: what was typed and not saved yet is saved first.
            if (!(await saveUnsaved(d, p.id))) return;
            d.results[p.id] = "pending"; renderMain();
            try { d.results[p.id] = await api("POST", `/api/plugins/${encodeURIComponent(p.id)}/test`); } catch (e) { d.results[p.id] = { ok: false, detail: e.message }; }
            renderMain();
          } }, t("testConnection"))
          : null)) : null,
    p.enabled && p.state !== "active" && !unsupported ? h("p", { class: "help" }, t("testAfterStart")) : null,
    check(result));
}

function renderPlugins() {
  const d = pluginsDraft();
  const groups = new Map();
  for (const p of S.plugins) {
    const cat = p.category ?? "other";
    if (!groups.has(cat)) groups.set(cat, []);
    groups.get(cat).push(p);
  }
  const order = [...CATEGORY_ORDER.filter((c) => groups.has(c)), ...[...groups.keys()].filter((c) => !CATEGORY_ORDER.includes(c))];
  const pending = S.plugins.some((p) => p.state !== "unsupported" && p.enabled !== (p.state === "active"));
  const opened = d.open ? S.plugins.find((p) => p.id === d.open) ?? null : null;
  return form(async () => {
    await save(async () => { await markStep("plugins", false); return S; });
  },
  opened ? null : h("p", { class: "lead" }, t("pluginsLead")),
  pending ? h("div", { class: "note warn" },
    h("p", {}, t("pluginsPending")),
    S.supervised ? h("button", { type: "button", class: "ghost", onclick: () => restartNow() }, t("restartNow")) : h("p", { class: "help" }, t("pluginsPendingManual"))) : null,
  h("datalist", { id: "models" }, [...S.catalog.chatModels, ...S.catalog.fastModels].map((m) => h("option", { value: m.id }))),
  opened ? pluginDetail(d, opened) : null,
  !opened && S.plugins.length ? h("div", { class: "plugin-tools" },
    h("input", { type: "search", class: "plugin-search", value: d.query, placeholder: t("pluginSearch"), "aria-label": t("pluginSearch"),
      oninput: (e) => { d.query = e.target.value; filterPluginCards(d.query); } }),
    h("div", { class: "plugin-cats", role: "group", "aria-label": t("pluginCategories") },
      ["all", "on", ...order].map((c) => h("button", { type: "button", class: `chip${d.cat === c ? " on" : ""}`, "aria-pressed": String(d.cat === c), onclick: () => { d.cat = c; renderMain(); } },
        c === "all" ? t("pluginAll", { n: S.plugins.length }) : c === "on" ? t("pluginOn", { n: S.plugins.filter((p) => p.enabled).length }) : t(`cat.${c}`))))) : null,
  opened ? null : S.plugins.length ? order.filter((cat) => d.cat === "all" || d.cat === "on" || d.cat === cat).map((cat) => h("section", { class: "plugin-group" },
    h("h2", {}, t(`cat.${cat}`)),
    groups.get(cat).filter((p) => d.cat !== "on" || p.enabled).sort((a, b) => a.name.localeCompare(b.name)).map((p) => pluginCard(d, p)))) : h("p", { class: "help" }, t("noPlugins")),
  footer({ primary: t("continue") }));
}

// The search hides the cards that do not match, in place; a group with none left hides too.
function filterPluginCards(query) {
  const q = query.trim().toLowerCase();
  for (const card of document.querySelectorAll(".plugin")) card.hidden = Boolean(q) && !card.dataset.search.includes(q);
  for (const group of document.querySelectorAll(".plugin-group")) group.hidden = ![...group.querySelectorAll(".plugin")].some((c) => !c.hidden);
}

// A restart in the middle of the setup (plugins switched on, to test them): the wizard comes back on this step.
async function restartNow() {
  const boot = S.bootedAt;
  busy = true;
  setStatus("info", t("restarting"));
  try { await api("POST", "/api/system/restart"); } catch { /* the answer may not arrive before the exit */ }
  await waitForBoot(boot);
  location.reload();
}

async function waitForBoot(boot) {
  for (;;) {
    await sleep(1500);
    try {
      const res = await fetch("/api/setup/state", { cache: "no-store" });
      if (res.ok && (await res.json()).bootedAt !== boot) return;
    } catch { /* not back yet */ }
  }
}

// ── Step 8: phone ───────────────────────────────────────────────────────────

function phoneDraft() {
  return drafts.phone ??= { publicUrl: S.phone.publicUrl, pair: null, pairing: false, tailscale: undefined };
}

// Tailscale on this computer, asked once per visit of the step: its address for Kepler, offered to take over.
function tailscaleHint(d) {
  if (d.tailscale === undefined) {
    d.tailscale = null;
    api("GET", "/api/setup/tailscale").then((r) => { d.tailscale = r.tailscale; d.firewall = r.firewall; renderMain(); }).catch(() => {});
    return null;
  }
  const ts = d.tailscale;
  if (!ts) return null;
  return h("div", {},
    d.publicUrl.trim() === ts.url ? h("p", { class: "check ok" }, t("tailscaleInUse"))
      : h("p", { class: "help" }, t("tailscaleFound"), " ", h("code", {}, ts.url), " ",
        h("button", { type: "button", class: "linkish", onclick: () => { d.publicUrl = ts.url; renderMain(); } }, t("takeOver"))),
    ts.phone ? null : h("p", { class: "check warn" }, t("tailscaleNoPhone")),
    firewallHint(d));
}

// Windows: whether the firewall lets the phone through to Kepler over Tailscale; the rule made with one click (Windows
// asks for administrator rights).
function firewallHint(d) {
  const fw = d.firewall;
  if (!fw) return null;
  if (fw.error) return h("p", { class: "check warn" }, t("firewallUnknown", { why: fw.error }));
  if (!fw.adapter) return null;
  if (fw.allowed) return h("p", { class: "check ok" }, t("firewallOpen"));
  if (fw.policyBlocks) return h("p", { class: "check warn" }, t("firewallPolicy"));
  return h("div", {},
    h("p", { class: "check warn" }, t("firewallBlocks")),
    h("button", { type: "button", class: "ghost", disabled: d.firewalling, onclick: async () => {
      d.firewalling = true; status = null; renderMain();
      try {
        d.firewall = (await api("POST", "/api/setup/firewall")).firewall;
        if (!d.firewall?.allowed) status = { kind: "warn", text: t("firewallStillBlocks") };
      } catch (e) { status = { kind: "error", text: e.message }; }
      d.firewalling = false; renderMain();
    } }, d.firewalling ? t("firewallAsking") : t("firewallAllow")));
}

async function savePublicUrl(d) {
  if (d.publicUrl.trim() !== S.phone.publicUrl) S = await api("PUT", "/api/setup/phone", { publicUrl: d.publicUrl.trim() });
}

function renderPhone() {
  const d = phoneDraft();
  return form(async () => {
    await save(async () => {
      await savePublicUrl(d);
      if (!S.steps.phone || S.steps.phone.skipped) await markStep("phone", false);
      return S;
    });
  },
  h("p", { class: "lead" }, t("phoneLead")),
  h("div", { class: "box" },
    h("h2", {}, t("phoneAppTitle")),
    h("p", {}, t("phoneAppText"))),
  h("div", { class: "box" },
    h("h2", {}, t("phoneReachTitle")),
    h("ul", { class: "plain" },
      h("li", {}, h("strong", {}, t("phoneLan")), " ", t("phoneLanText")),
      h("li", {}, h("strong", {}, t("phoneTailscale")), " ", t("phoneTailscaleText"), " ", link(LINKS.tailscale, "tailscale.com"))),
    field({ key: "publicUrl", label: t("publicUrl"), help: t("publicUrlHelp"), optional: true, control: input(d, "publicUrl", { type: "url", spellcheck: "false", placeholder: "http://my-pc.tailnet-name.ts.net:8081" }) }),
    tailscaleHint(d)),
  h("div", { class: "box" },
    h("h2", {}, t("pairTitle")),
    h("p", { class: "help" }, t("pairText")),
    d.pair
      ? h("div", { class: "pair" },
        h("img", { class: "qr", alt: t("qrAlt"), src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(d.pair.svg)}` }),
        h("div", {},
          h("p", {}, t("pairUrl"), " ", h("code", {}, d.pair.url)),
          h("p", { class: "check warn" }, t("pairWarning")),
          h("button", { type: "button", class: "ghost", onclick: () => { d.pair = null; renderMain(); } }, t("hideCode"))))
      : h("button", { type: "button", class: "ghost", disabled: d.pairing, onclick: async () => {
        d.pairing = true; renderMain();
        try {
          await savePublicUrl(d);
          d.pair = await api("POST", "/api/orbit/pair");
          status = null;
        } catch (e) { status = { kind: "error", text: e.message }; }
        d.pairing = false; renderMain();
      } }, d.pairing ? t("checking") : t("showPairing"))),
  footer({ skip: true, primary: t("continue") }));
}

// ── Step 9: VS Code ─────────────────────────────────────────────────────────

function command(text) {
  return h("div", { class: "cmd" },
    h("pre", {}, h("code", {}, text)),
    h("button", { type: "button", class: "ghost small", onclick: async (e) => {
      const b = e.currentTarget;
      try { await navigator.clipboard.writeText(text); b.textContent = t("copied"); } catch { b.textContent = t("copyFailed"); }
      setTimeout(() => { b.textContent = t("copy"); }, 1600);
    } }, t("copy")));
}

function renderVscode() {
  const knowledge = S.paths.knowledgeServer;
  const quoted = /\s/.test(knowledge) ? `"${knowledge}"` : knowledge;
  return form(async () => {
    await save(async () => { await markStep("vscode", false); return S; });
  },
  h("p", { class: "lead" }, t("vscodeLead")),
  h("div", { class: "box" },
    h("h2", {}, t("vscodeInstall")),
    h("p", {}, t("vscodeFromRelease")),
    command("code --install-extension kepler-hud.vsix"),
    h("p", {}, t("vscodeFromSource")),
    command(`cd "${S.paths.kepler}/vscode-extension"\nnpx @vscode/vsce package`),
    h("p", { class: "help" }, t("vscodeServerUrl", { url: `${location.protocol}//${location.host}` }))),
  mcpBox(drafts.vscode ??= {}, quoted),
  footer({ skip: true, primary: t("continue") }));
}

// Kepler's knowledge server in Claude Code (its CLI comes with Kepler) and in the Copilot CLI where that is installed:
// registered by itself when the step shows; the commands to run by hand only when that failed.
function mcpBox(d, server) {
  if (d.mcp === undefined) {
    d.mcp = { state: "checking" };
    (async () => {
      try {
        let s = await api("GET", "/api/setup/mcp");
        // s.copilot: the same in the Copilot CLI, null where it is not installed.
        if (!s.current || (s.copilot && !s.copilot.current)) {
          d.mcp = { state: "registering" };
          renderMain();
          s = await api("POST", "/api/setup/mcp");
        }
        d.mcp = s.current && (!s.copilot || s.copilot.current) ? { state: "ok", copilot: !!s.copilot } : { state: "error", error: t("mcpNotTaken") };
      } catch (e) {
        d.mcp = { state: "error", error: e.message };
      }
      renderMain();
    })();
  }
  const m = d.mcp;
  const url = location.port && location.port !== "8081" ? ` --url http://127.0.0.1:${location.port}` : "";
  return h("div", { class: "box" },
    h("h2", {}, t("mcpTitle")),
    h("p", {}, t("mcpText")),
    m.state === "ok" ? [h("p", { class: "check ok" }, t("mcpRegistered")), m.copilot ? h("p", { class: "check ok" }, t("mcpCopilotRegistered")) : null]
      : m.state === "error" ? [
        h("p", { class: "check fail" }, t("mcpFailed", { why: m.error })),
        command(`claude mcp add --scope user kepler-knowledge -- node ${server}${url}
copilot mcp add kepler-knowledge -- node ${server}${url}`),
        h("p", { class: "help" }, t("mcpHelp")),
      ]
      : h("p", { class: "help" }, m.state === "registering" ? t("mcpRegistering") : t("checking")));
}

// ── Step 10: done ───────────────────────────────────────────────────────────

function summaryRows() {
  const id = S.identity;
  const md = S.models, c = md.claude;
  const m = S.memory;
  const v = S.voice;
  const code = S.code;
  const on = S.plugins.filter((p) => p.enabled && p.state !== "unsupported");
  const skippedOr = (step, text) => (S.waiting.includes(step) ? railNote(step) : S.steps[step]?.skipped ? t("skipped") : S.steps[step] ? text : t("notYet"));
  const daily = md.dailyUsd ?? S.defaults.dailyUsd;
  const requests = md.dailyRequests ?? S.defaults.dailyRequests;
  const used = new Set([md.chatProvider, md.backgroundProvider]);
  const slot = (provider, claudeId, copilotId) => (provider === "claude" ? `Claude ${claudeId}` : `Copilot ${copilotId || t("copilotDefault")}`);
  const claudeCost = md.backgroundProvider === "claude" ? t("costClaude", { cap: usd(daily), month: usd(Math.round(daily * 30)) }) : t("costPerUse");
  const copilotCost = md.backgroundProvider === "copilot" ? t("costCopilotCap", { n: requests }) : t("costCopilot");
  const memCost = { voyage: t("costVoyage"), openai: t("costOpenAIEmb"), ollama: t("costFree"), local: t("costFree") }[m.provider] ?? "—";
  const ttsCost = v.tts.provider === "openai" ? t("costTts") : v.tts.provider === "elevenlabs" ? t("costEleven") : v.tts.provider === "local" ? t("costFree") : null;
  const sttCost = v.stt.provider === "openai" ? t("costStt") : v.stt.provider === "local" ? t("costFree") : null;
  return [
    { step: "identity", what: t("step.identity"), value: S.steps.identity ? [id.ownerName, id.language === "de" ? "Deutsch" : "English", id.timezone, id.location?.name].filter(Boolean).join(" · ") : t("notYet"), cost: "", required: true },
    { step: "models", what: t("step.models"), required: true,
      value: S.steps.models ? [
        `${t("chat")}: ${slot(md.chatProvider, c.model, md.copilot.model)}`, `${t("background")}: ${slot(md.backgroundProvider, c.fastModel, md.copilot.fastModel)}`,
        used.has("claude") ? `Claude ${c.cloud ? t("viaCloud") : S.secrets.ANTHROPIC_API_KEY ? t("keyIsSet") : t("noKey")}` : null,
      ].filter(Boolean).join(" · ") : t("notYet"),
      cost: S.steps.models ? [used.has("claude") ? claudeCost : null, used.has("copilot") ? copilotCost : null].filter(Boolean).join(" · ") : "" },
    { step: "memory", what: t("step.memory"), value: S.steps.memory ? t(`provider.${m.provider}`) : t("notYetLocal"), cost: S.steps.memory ? memCost : t("costFree") },
    { step: "voice", what: t("step.voice"), value: skippedOr("voice", `${v.tts.provider && v.tts.provider !== "none" ? v.tts.provider === "local" ? `${t("offlineShort")}, ${v.tts.localVoice}` : `${v.tts.provider} (${v.tts.voice})` : t("off")}`), cost: ttsCost ?? "" },
    { step: "listening", what: t("step.listening"), value: skippedOr("listening", v.stt.provider === "openai" ? "Whisper" : v.stt.provider === "local" ? t("offlineShort") : t("off")), cost: sttCost ?? "" },
    ...(steps().includes("one") ? [{ step: "one", what: t("step.one"), value: skippedOr("one", screens?.some((s) => s.id === S.one.screen) ? screenName(screens.find((s) => s.id === S.one.screen)) : t("onePicked")), cost: t("costFree") }] : []),
    { step: "code", what: t("step.code"), value: S.steps.code ? t("codeSummary", { roots: code.repoRoots.length, repos: code.atlasRepos.length }) : t("notYet"), cost: code.atlasRepos.length ? t("costAtlas") : "" },
    { step: "plugins", what: t("step.plugins"), value: on.length ? on.map((p) => p.name).join(", ") : t("none"), cost: on.map((p) => p.setup?.cost).filter(Boolean).join(" · ") },
    { step: "phone", what: t("step.phone"), value: S.secrets.KEPLER_LAN_TOKEN ? t("phoneReady") : skippedOr("phone", t("phoneNotPaired")), cost: "" },
    { step: "vscode", what: t("step.vscode"), value: skippedOr("vscode", t("seen")), cost: "" },
  ];
}

function renderDone() {
  const rows = summaryRows();
  const missing = rows.filter((r) => r.required && !S.steps[r.step]);
  return form(async () => {
    if (missing.length) return setStatus("error", t("missingSteps", { steps: missing.map((r) => r.what).join(", ") }));
    if (S.waiting.length) return setStatus("error", t("waitDownloads", { steps: S.waiting.map((id) => `${t(`step.${id}`)} (${railNote(id)})`).join(", ") }));
    busy = true;
    setStatus("info", t("starting"));
    let r;
    try {
      r = await api("POST", "/api/setup/finish");
    } catch (e) {
      busy = false;
      return setStatus("error", e.message);
    }
    showStarting(r.restart);
  },
  h("p", { class: "lead" }, S.completedAt ? t("doneLeadAgain") : t("doneLead")),
  h("div", { class: "summary", role: "table", "aria-label": t("summary") },
    h("div", { class: "srow head", role: "row" }, h("span", { role: "columnheader" }, t("part")), h("span", { role: "columnheader" }, t("setting")), h("span", { role: "columnheader" }, t("roughCost")), h("span")),
    rows.map((r) => h("div", { class: `srow${r.required && !S.steps[r.step] ? " missing" : ""}`, role: "row" },
      h("span", { role: "cell", class: "what" }, r.what),
      h("span", { role: "cell" }, r.value),
      h("span", { role: "cell", class: "cost" }, r.cost),
      h("span", { role: "cell" }, h("button", { type: "button", class: "link", onclick: () => go(r.step) }, t("edit")))))),
  h("p", { class: "help" }, t("costDisclaimer")),
  missing.length ? h("p", { class: "check warn" }, t("missingSteps", { steps: missing.map((r) => r.what).join(", ") })) : null,
  serviceBox(drafts.done ??= {}),
  h("p", { class: "help" }, t("updatesText")),
  footer({ primary: S.completedAt ? t("saveRestart") : t("startAssistant") }));
}

// Kepler in the background (Windows): the tray, started at logon, its logs a right-click away; and the launcher that
// opens Kepler as an app window.
function serviceBox(d) {
  if (S.platform !== "win32") {
    return h("div", { class: "box" },
      h("h2", {}, t("serviceTitle")),
      h("p", {}, t("serviceElsewhere")),
      command("./kepler.sh"));
  }
  if (d.service === undefined) {
    d.service = null;
    api("GET", "/api/setup/service").then((r) => { d.service = r.service; renderMain(); }).catch((e) => { d.service = { error: e.message }; renderMain(); });
  }
  const s = d.service;
  const install = h("button", { type: "button", class: "ghost", onclick: () => installServiceNow(d) }, t("serviceInstall"));
  return h("div", { class: "box" },
    h("h2", {}, t("serviceTitle")),
    h("p", {}, t("serviceText")),
    !s ? h("p", { class: "help" }, t("checking"))
      : d.installing ? h("p", { class: "help", role: "status" }, t("serviceInstalling"))
      : s.error ? [h("p", { class: "check fail" }, s.error), install]
      : s.installed && s.up ? h("p", { class: "check ok" }, t("serviceOn"))
      : install,
    h("p", { class: "help" }, t("launcherText"), " ", h("code", {}, "Kepler.bat")));
}

// Installing ends this server; the tray starts Kepler again on the same port. The page asks until it answers from there.
async function installServiceNow(d) {
  d.installing = true;
  renderMain();
  try {
    await api("POST", "/api/setup/service");
  } catch (e) {
    d.installing = false;
    d.service = { error: e.message };
    renderMain();
    return;
  }
  const until = Date.now() + 120_000;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 2000));
    let r = null;
    try { r = await api("GET", "/api/setup/service"); } catch { continue; } // the server is down for the moment
    if (r.service?.installed && r.service.up) {
      d.service = r.service;
      d.installing = false;
      S = await api("GET", "/api/setup/state"); // supervised now: Start restarts Kepler by itself
      renderMain();
      return;
    }
  }
  d.installing = false;
  d.service = { error: t("serviceTimeout") };
  renderMain();
}

function showStarting(mode) {
  const boot = S.bootedAt;
  const main = document.getElementById("main");
  main.replaceChildren(h("section", { class: "panel starting" },
    h("div", { class: "orbit-spinner", "aria-hidden": "true" }),
    h("h1", { id: "stepTitle", tabindex: "-1" }, t("startingTitle")),
    mode === "auto" ? h("p", { class: "lead" }, t("restartAuto")) : [
      h("p", { class: "lead" }, t("restartManual")),
      command("npm start"),
    ],
    h("p", { class: "help", role: "status" }, t("waitingForBoot"))));
  document.getElementById("stepTitle").focus();
  waitForBoot(boot).then(() => { location.href = "/orbit"; });
}

const RENDER = {
  identity: renderIdentity, models: renderModels, memory: renderMemory, voice: renderVoice, listening: renderListening, one: renderOne, code: renderCode,
  plugins: renderPlugins, phone: renderPhone, vscode: renderVscode, done: renderDone,
};

const ON_ENTER = {
  models: () => { if (!tools) loadTools(); },
  voice: () => readTtsVoices(),
  listening: () => { if (!tools) loadTools(); loadSttModel(); },
  one: () => loadScreens(),
  code: () => { const d = codeDraft(); if (!d.scan && d.roots.size) scanRepos(d); },
};

// ── Start ───────────────────────────────────────────────────────────────────

// Nobody has told Kepler anything yet: it wakes, says hello and shows an Earth without a light (media/boot.js), once a tab.
// The globe ends as the small light beside its name, the page uncovered from there.
async function firstHello() {
  let been = null;
  try { been = sessionStorage.getItem("hello"); sessionStorage.setItem("hello", "1"); } catch { /* storage off */ }
  if (been || S.completedAt || Object.keys(S.steps).length || !window.KeplerBoot) return;
  const css = getComputedStyle(document.documentElement);
  document.documentElement.setAttribute("data-boot", "");
  current = "identity";
  render(); // the page underneath, for the light to find its place in
  const orb = document.querySelector(".orb").getBoundingClientRect();
  setTimeout(() => document.documentElement.removeAttribute("data-boot"), 400); // the film covers it by now, or there is none
  try {
    await window.KeplerBoot.hello({
      place: () => ({ x: orb.x + orb.width / 2, y: orb.y + orb.height / 2, r: orb.width / 2 }),
      words: { wake: t("helloWake"), say: [t("hello1"), t("hello2"), t("hello3"), t("hello4")] }, fonts: { display: css.getPropertyValue("--display"), mono: css.getPropertyValue("--mono") },
    });
  } catch (e) { console.error("[setup] the first hello:", e); document.querySelector(".boot")?.remove(); }
}

async function start() {
  try {
    S = await api("GET", "/api/setup/state");
  } catch (e) {
    document.getElementById("main").replaceChildren(h("section", { class: "panel" }, h("h1", {}, "Kepler setup"), h("p", { class: "check fail" }, e.message)));
    return;
  }
  lang = S.identity.language ?? (navigator.language?.toLowerCase().startsWith("de") ? "de" : "en");
  await firstHello();
  const wanted = location.hash.slice(1);
  const resume = steps().find((id) => id !== "done" && !isDone(id) && !S.waiting.includes(id)) ?? "done";
  go(steps().includes(wanted) ? wanted : resume);
  // Opened again while something still downloads for a step: how far it is.
  if (S.waiting.includes("voice") && current !== "voice") readTtsVoices();
  if (S.waiting.includes("listening") && current !== "listening") loadSttModel();
}

window.addEventListener("hashchange", () => {
  const id = location.hash.slice(1);
  if (S && steps().includes(id) && id !== current) go(id);
});

start();
