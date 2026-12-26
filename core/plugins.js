// Plugins: every integration and every optional station or widget of the orbit is one. A plugin is a folder with a
// plugin.json manifest, an optional server entry (activate(ctx), see core/pluginContext.js) and optional UI files the
// orbit page loads. Built-in plugins ship in plugins/; plugins installed from the marketplace live in data/plugins/;
// the owner's own plugins live in folders of their choosing outside Kepler (config pluginDirs: each subfolder with a
// plugin.json is one), kept out of Kepler's repository.
// Which ones run is the owner's choice: config `plugins.<id>.enabled` (the manifest's defaultEnabled when unset).
// Activation happens once, at start, before the rest of the server is imported, so a plugin's tools, routes and tasks
// are part of the registries from the beginning. Enabling, disabling or installing one takes a restart.
//
// See docs/plugins.md for the manifest and the context API.

import fs from "fs";
import path from "path";
import { pathToFileURL } from "url";
import { getConfig } from "./config.js";
import { createContext } from "./pluginContext.js";
import { KEPLER_VERSION, satisfies } from "./version.js";
import { validateManifest } from "./pluginManifest.js";
import { depsState, depsError, installDeps } from "./pluginDeps.js";

export { validateManifest };

export const BUILTIN_DIR = path.resolve("plugins");
export const INSTALLED_DIR = path.resolve("data", "plugins");

const plugins = new Map();
let activated = false;

function readManifests(root, builtin, local = false) {
  if (!fs.existsSync(root)) return [];
  const out = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(root, entry.name);
    const file = path.join(dir, "plugin.json");
    if (!fs.existsSync(file)) continue;
    try {
      const manifest = validateManifest(JSON.parse(fs.readFileSync(file, "utf-8")), dir);
      if (manifest.id !== entry.name) throw new Error(`${file}: the folder must be named after the id "${manifest.id}"`);
      out.push({ manifest, dir, builtin, local });
    } catch (e) {
      out.push({ manifest: { id: entry.name, name: entry.name, version: "?", description: "" }, dir, builtin, local, error: e.message });
    }
  }
  return out;
}

// The owner's plugin folders (config pluginDirs); one that does not exist is said, and Kepler starts without it.
function localDirs(dirs) {
  return (dirs ?? []).map((d) => path.resolve(d)).filter((d) => {
    if (fs.existsSync(d)) return true;
    console.warn(`[plugins] plugin folder ${d} does not exist (Settings › System › Plugins)`);
    return false;
  });
}

// A setting's value: at its own config path when the manifest names one (settings older than the plugin), else under
// plugins.<id>. Missing → undefined.
export function settingValue(id, s, cfg = getConfig()) {
  if (!s.path) return cfg.plugins?.[id]?.[s.key];
  return s.path.split(".").reduce((node, k) => (node && typeof node === "object" ? node[k] : undefined), cfg);
}

// The config patch that saves one setting where it lives.
export function settingPatch(id, s, value) {
  if (!s.path) return { plugins: { [id]: { [s.key]: value } } };
  return s.path.split(".").reduceRight((inner, k) => ({ [k]: inner }), value);
}

export function pluginConfig(id) {
  return getConfig().plugins?.[id] ?? {};
}

export function isEnabled(p) {
  const own = pluginConfig(p.manifest.id).enabled;
  return own ?? p.manifest.defaultEnabled === true;
}

// Every plugin on disk with its state: pending (enabled, not yet activated), disabled, unsupported (platform or Kepler
// version), error. The folders are a test's own; Kepler reads plugins/, data/plugins/ and the owner's pluginDirs. A
// plugin found twice keeps the first place it was found.
export function discoverPlugins({ builtinDir = BUILTIN_DIR, installedDir = INSTALLED_DIR, pluginDirs = getConfig().pluginDirs } = {}) {
  const found = [...readManifests(builtinDir, true), ...readManifests(installedDir, false), ...localDirs(pluginDirs).flatMap((d) => readManifests(d, false, true))];
  for (const p of found) {
    if (plugins.has(p.manifest.id)) {
      const first = plugins.get(p.manifest.id);
      if (first.dir !== p.dir) console.warn(`[plugins] "${p.manifest.id}" in ${p.dir} ignored: ${first.dir} has the same id`);
      continue;
    }
    const m = p.manifest;
    let state = p.error ? "error" : "disabled";
    let reason = p.error ?? null;
    if (!p.error) {
      if (m.platforms && !m.platforms.includes(process.platform)) { state = "unsupported"; reason = `runs on ${m.platforms.join(", ")} only`; }
      else if (m.kepler && !satisfies(KEPLER_VERSION, m.kepler)) { state = "unsupported"; reason = `needs Kepler ${m.kepler}, this is ${KEPLER_VERSION}`; }
      else if (isEnabled(p)) state = "pending";
    }
    plugins.set(m.id, { ...p, state, reason, contributions: null });
  }
  return [...plugins.values()];
}

// Imports and activates every enabled plugin. A plugin whose activate() throws is marked "error" and left out; the
// others go on (one broken plugin must not keep Kepler from starting).
export async function activatePlugins() {
  if (activated) throw new Error("activatePlugins() runs once, at start");
  activated = true;
  if (!plugins.size) discoverPlugins();
  for (const p of plugins.values()) {
    if (p.state !== "pending") continue;
    // Its own npm dependencies not installed yet: installed now in the background, active from the next restart.
    const deps = depsState(p);
    if (deps === "missing" || deps === "installing" || deps === "failed") {
      p.state = "error";
      p.reason = deps === "failed"
        ? `installing its components failed: ${depsError(p.manifest.id)}`
        : "its components are being installed: it runs from the next restart";
      if (deps === "missing") installDeps(p);
      console.log(`[plugins] ${p.manifest.id}: ${p.reason}`);
      continue;
    }
    const ctx = createContext(p);
    try {
      if (p.manifest.server) {
        const mod = await import(pathToFileURL(path.resolve(p.dir, p.manifest.server)).href);
        if (typeof mod.default !== "function") throw new Error(`${p.manifest.server} must export default function activate(ctx)`);
        await mod.default(ctx);
      }
      p.contributions = ctx.contributions;
      p.state = "active";
      console.log(`[plugins] ${p.manifest.id} ${p.manifest.version} active${p.builtin ? "" : p.local ? ` (local: ${p.dir})` : " (installed)"}`);
    } catch (e) {
      p.state = "error";
      if (e.depsMissing || e.depsIncomplete) {
        // The plugin says its components are missing or incomplete: installed or repaired now, active from the next start.
        p.reason = "its components are being installed: it runs from the next restart";
        installDeps(p, { rebuild: e.depsIncomplete === true && p.builtin });
        console.log(`[plugins] ${p.manifest.id}: ${p.reason}`);
        continue;
      }
      p.reason = e.message;
      console.error(`[plugins] ${p.manifest.id} failed to activate: ${e.stack ?? e.message}`);
    }
  }
}

// The choices for a list setting that offers them (plugin.json settings[].choices: true): the plugin's server module
// exports choices(key) and reads its saved settings and secrets itself. Works before the plugin is active, so the setup
// can offer them before the restart that activates it. → [{ value, label, group? }]
export async function pluginChoices(id, key) {
  const p = plugins.get(id);
  if (!p || p.state === "error") throw Object.assign(new Error(`no plugin ${id}`), { status: 404 });
  if (!(p.manifest.settings ?? []).some((s) => s.key === key && (s.choices === true || s.choices === "auto"))) {
    throw Object.assign(new Error(`${id} offers no choices for ${key}`), { status: 400 });
  }
  // Its npm packages not there yet: its module could not load — and would stay failed until a restart.
  if (["missing", "installing"].includes(depsState(p))) return { choices: [], unavailable: "Its components are still being installed: the choices are there once that is done.", plugin: null };
  const mod = await import(pathToFileURL(path.resolve(p.dir, p.manifest.server ?? "server.js")).href);
  if (typeof mod.choices !== "function") throw new Error(`${p.manifest.server} exports no choices(key)`);
  const list = await mod.choices(key);
  // Not now, and why: what the choices need is not there yet (another plugin not connected); plugin = where to fix it.
  if (list && !Array.isArray(list) && typeof list.unavailable === "string") {
    return { choices: [], unavailable: list.unavailable, plugin: typeof list.plugin === "string" ? list.plugin : null };
  }
  if (!Array.isArray(list)) throw new Error(`${id}: choices(${key}) did not return a list`);
  // first: shown ahead of its group's other choices (a whole folder before its repos).
  return { choices: list.slice(0, 5000).map((c) => ({ value: String(c.value), label: String(c.label ?? c.value), group: c.group == null ? null : String(c.group), ...(c.first === true && { first: true }) })) };
}

export function isPluginActive(id) {
  return plugins.get(id)?.state === "active";
}

export function activePlugins() {
  return [...plugins.values()].filter((p) => p.state === "active");
}

export function getPlugin(id) {
  return plugins.get(id) ?? null;
}

export function allPlugins() {
  return [...plugins.values()];
}

// What the active plugins contribute of one kind (routes, tasks, tools, chatContext, briefing, research, proactive,
// testConnection, account, onStart, onStop, feeds), each tagged with its plugin's id.
export function contributions(kind) {
  return activePlugins().flatMap((p) => (p.contributions[kind] ?? []).map((c) => ({ ...c, plugin: p.manifest.id })));
}

// The orbit message handlers of the active plugins: plugin id → Map(type → handler).
export function orbitHandlers(id) {
  const p = plugins.get(id);
  return p?.state === "active" ? p.contributions.orbit : null;
}

// The UI files of the active plugins, read for the orbit page (inlined with its nonce, so VS Code, a browser and the
// phone load them the same way).
export function pluginUi() {
  const scripts = [], styles = [];
  for (const p of activePlugins()) {
    for (const f of p.manifest.ui?.styles ?? []) styles.push({ plugin: p.manifest.id, css: fs.readFileSync(path.resolve(p.dir, f), "utf-8") });
    for (const f of p.manifest.ui?.scripts ?? []) scripts.push({ plugin: p.manifest.id, js: fs.readFileSync(path.resolve(p.dir, f), "utf-8") });
  }
  return { scripts, styles };
}

// The screensaver's script of an active plugin's theme ("<plugin>/<theme>"): only the file its manifest names, else null.
export function themeScreensaverFile(key) {
  const [id, theme] = String(key ?? "").split("/");
  const p = plugins.get(id);
  const t = p?.state === "active" ? p.manifest.themes?.find((x) => x.id === theme) : null;
  return t?.screensaver ? path.resolve(p.dir, t.screensaver) : null;
}

// A plugin's screenshot as the Marketplace asks for it: only a file its manifest names as one.
const mediaUrl = (id, file) => `/api/plugins/${encodeURIComponent(id)}/media?file=${encodeURIComponent(file)}`;

// Its icon as a data URL, in the list itself: an editor's webview cannot load /api/… pictures, and an icon is small
// (100 kB at most). Read again only when the file changed.
const iconCache = new Map(); // absolute path → { mtimeMs, url }
function iconData(p) {
  if (!p.manifest.icon) return null;
  const file = path.resolve(p.dir, p.manifest.icon);
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat || stat.size > 100_000) return null;
  const kept = iconCache.get(file);
  if (kept?.mtimeMs === stat.mtimeMs) return kept.url;
  const type = /\.svg$/i.test(file) ? "image/svg+xml" : "image/png";
  const url = `data:${type};base64,${fs.readFileSync(file).toString("base64")}`;
  iconCache.set(file, { mtimeMs: stat.mtimeMs, url });
  return url;
}
export function pluginMediaFile(id, file) {
  const m = plugins.get(id)?.manifest;
  if (!m || !file) return null;
  const named = (m.screenshots ?? []).map((s) => s.file);
  return named.includes(file) ? path.resolve(plugins.get(id).dir, file) : null;
}

// A plugin's README (manifest "readme") as markdown; null without one.
export function pluginReadme(id) {
  const p = plugins.get(id);
  if (!p) throw Object.assign(new Error(`no plugin ${id}`), { status: 404 });
  if (!p.manifest.readme) return null;
  return fs.readFileSync(path.resolve(p.dir, p.manifest.readme), "utf-8").slice(0, 100_000);
}

// The plugin's account (ctx.account) as its code reads it now: null where it has none or is not active. A connectUrl
// is kept only as a path on this server or an https address.
function accountOf(p) {
  const fn = p.state === "active" ? p.contributions?.account?.[0]?.fn : null;
  if (!fn) return null;
  try {
    const a = fn() ?? {};
    const url = String(a.connectUrl ?? "");
    return { connected: a.connected === true, detail: a.detail ? String(a.detail) : null, connectUrl: /^(https:\/\/|\/(?!\/))/.test(url) ? url : null };
  } catch (e) {
    return { connected: false, detail: e.message, connectUrl: null };
  }
}

// The setup texts with this server's own address where they name it: {{origin}} is what a redirect URI on it starts
// with — the loopback IP (Spotify and Google refuse localhost) and the port Kepler runs on.
function setupOf(setup) {
  if (!setup) return null;
  const origin = `http://127.0.0.1:${process.env.PORT || 8081}`;
  const fill = (s) => (typeof s === "string" ? s.replaceAll("{{origin}}", origin) : s);
  return { ...setup, summary: fill(setup.summary), steps: setup.steps?.map(fill) };
}

// The plugin list as the Marketplace, Settings › Plugins and the setup wizard show it: no code, no secret values.
export function pluginSummaries() {
  return allPlugins().map((p) => {
    const m = p.manifest;
    return {
      id: m.id, name: m.name, version: m.version, description: m.description, author: m.author ?? null, homepage: m.homepage ?? null,
      icon: iconData(p), readme: Boolean(m.readme),
      screenshots: (m.screenshots ?? []).map((s) => ({ url: mediaUrl(m.id, s.file), caption: s.caption ?? "" })),
      category: m.category ?? null, platforms: m.platforms ?? null, builtin: p.builtin, local: p.local === true, enabled: isEnabled(p), state: p.state, reason: p.reason,
      settings: m.settings ?? [], secrets: (m.secrets ?? []).map((s) => ({ ...s, set: Boolean(process.env[s.env]?.trim()) })),
      setup: setupOf(m.setup), hasTest: Boolean(p.contributions?.testConnection?.length), account: accountOf(p),
      themes: (m.themes ?? []).map((t) => ({ id: t.id, title: t.title })),
      dependencies: depsState(p), dependenciesError: depsError(m.id),
    };
  });
}

export function _resetPluginsForTests() {
  plugins.clear();
  activated = false;
}
