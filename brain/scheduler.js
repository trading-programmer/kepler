// Brain scheduler. One ticker drives all modules. Each module's config sets its
// `intervalSeconds` (else the module's own export of that name, else every tick);
// the scheduler skips a module on a tick if its last run
// (per symbol) is younger than that interval. Symbols are optional — modules
// without `symbols` get a single call with symbol=null.
//
// A module may belong to a plugin (`export const plugin = "<id>"`): it runs only while that plugin is active, on the
// plugin's settings, and its plugin's own task drives it (runPluginModule) — the brain cycle leaves it out.

import { brainConfig } from "../core/settingsSchema.js";
import { isPluginActive, getPlugin, pluginConfig } from "../core/plugins.js";
import { insertBrainRun, brainTokensSince, lastBrainStartedAt } from "./store.js";
import { isReserved } from "../assistant/claudeReserve.js";
import fs from "fs";
import { fileURLToPath } from "url";

// Populated once on first use by ensureModules(); `discovering` lets the API and the first cycle share one discovery.
let MODULES = null;
let discovering = null;

async function discoverModules() {
  const modulesDir = fileURLToPath(new URL("./modules", import.meta.url));
  const entries = fs.readdirSync(modulesDir, { withFileTypes: true });
  const discovered = {};

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const name = entry.name;
    let impl;
    try {
      impl = await import(`./modules/${name}/index.js`);
    } catch (e) {
      console.warn(`[brain] could not import module '${name}':`, e.message);
      continue;
    }
    if (typeof impl.evaluate !== "function") {
      if (!impl.standalone) {
        console.warn(`[brain] module '${name}' has no evaluate() export — skipping`);
      }
      continue;
    }
    const configKey =
      typeof impl.configKey === "string"
        ? impl.configKey
        : "brain" + name.charAt(0).toUpperCase() + name.slice(1);
    discovered[name] = { impl, configKey };
  }

  return discovered;
}

function ensureModules() {
  discovering ??= discoverModules().then((found) => {
    MODULES = found;
    console.log("[brain] discovered modules:", Object.keys(MODULES).join(", "));
  });
  return discovering;
}

// The API asks right after a start, before the first brain cycle (30 s in) — it waits for the discovery.
export async function getModules() {
  await ensureModules();
  return MODULES;
}

// A module's config as it runs here, or null when it does not run: a plugin's module while its plugin is active, on the
// plugin's settings (the manifest's defaults overlaid with config plugins.<id>); any other on its config block over the
// Settings schema's defaults (brainConfig), unless switched off.
export function moduleConfig({ impl, configKey }) {
  if (impl.plugin) {
    if (!isPluginActive(impl.plugin)) return null;
    const defaults = Object.fromEntries((getPlugin(impl.plugin).manifest.settings ?? []).map((s) => [s.key, s.default ?? null]));
    return { ...defaults, ...pluginConfig(impl.plugin) };
  }
  const c = brainConfig(configKey);
  return c.enabled ? c : null;
}

function isTokenCapReached(moduleName, modCfg) {
  const cap = modCfg.maxTokensPerDay;
  if (!cap || cap <= 0) return false;
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  const used = brainTokensSince(moduleName, midnight.toISOString());
  return used >= cap;
}

// True if this (module, symbol) hasn't run within `intervalSeconds`.
function isDue(moduleName, symbol, intervalSeconds) {
  if (!intervalSeconds || intervalSeconds < 1) return true;
  const last = lastBrainStartedAt(moduleName, symbol);
  if (!last) return true;
  const ageMs = Date.now() - Date.parse(last);
  return ageMs >= intervalSeconds * 1000;
}

async function runOne(moduleName, impl, modCfg, symbol) {
  const startedAt = new Date().toISOString();
  const started = Date.now();

  if (isTokenCapReached(moduleName, modCfg)) {
    insertBrainRun({
      module: moduleName,
      symbol,
      startedAt,
      finishedAt: new Date().toISOString(),
      outcome: "skipped-token-cap",
      durationMs: Date.now() - started,
    });
    return;
  }

  try {
    const run = await impl.evaluate({ symbol, config: modCfg });
    insertBrainRun({
      module: moduleName,
      symbol,
      startedAt,
      finishedAt: new Date().toISOString(),
      outcome: run.outcome,
      stages: run.stages,
      alertId: run.alertId,
      tokensIn: run.tokensIn || 0,
      tokensOut: run.tokensOut || 0,
      cacheReadTokens: run.cacheReadTokens || 0,
      costUsd: run.costUsd || 0,
      durationMs: Date.now() - started,
      errorText: null,
    });
  } catch (e) {
    // Claude in reserve (assistant/claudeReserve.js): the module waits until its next turn, no error.
    const reserved = isReserved(e);
    if (!reserved) console.error(`[brain] ${moduleName}:${symbol ?? "(global)"} error:`, e);
    insertBrainRun({
      module: moduleName,
      symbol,
      startedAt,
      finishedAt: new Date().toISOString(),
      outcome: reserved ? "skipped-reserve" : "error",
      durationMs: Date.now() - started,
      errorText: e.message || String(e),
    });
  }
}

/**
 * Main cycle — called by background.js on a fixed cadence (e.g. every 60s).
 * Iterates enabled modules × symbols and skips any not yet due.
 */
export async function runBrainCycle() {
  await ensureModules();

  for (const [name, entry] of Object.entries(MODULES)) {
    const { impl } = entry;
    if (impl.plugin) continue; // its plugin's task runs it
    const modCfg = moduleConfig(entry);
    if (!modCfg) continue;

    const intervalSec = modCfg.intervalSeconds ?? impl.intervalSeconds ?? 0;
    const symbols = modCfg.symbols && modCfg.symbols.length ? modCfg.symbols : [null];

    for (const symbol of symbols) {
      if (!isDue(name, symbol, intervalSec)) continue;
      await runOne(name, impl, modCfg, symbol);
    }
  }
}

/**
 * A plugin's module, from its plugin's task (core/pluginContext.js task()): one run when its interval is up, recorded
 * like the cycle's. Nothing while the plugin is not active.
 */
export async function runPluginModule(moduleName) {
  await ensureModules();
  const entry = MODULES[moduleName];
  if (!entry?.impl.plugin) throw new Error(`no plugin's brain module: ${moduleName}`);
  const modCfg = moduleConfig(entry);
  if (!modCfg) return;
  if (!isDue(moduleName, null, modCfg.intervalSeconds ?? entry.impl.intervalSeconds ?? 0)) return;
  await runOne(moduleName, entry.impl, modCfg, null);
}

/**
 * Manual single trigger — called from the /api/brain/trigger endpoint.
 * Bypasses the dueness check.
 */
export async function runBrainManual({ module: moduleName, symbol = null }) {
  await ensureModules();
  const entry = MODULES[moduleName];
  if (!entry) throw new Error(`unknown brain module: ${moduleName}`);
  const modCfg = moduleConfig(entry);
  if (!modCfg) throw new Error(entry.impl.plugin ? `${moduleName} runs only while the ${entry.impl.plugin} plugin is active` : `${entry.configKey} is switched off`);

  const startedAt = new Date().toISOString();
  const started = Date.now();
  try {
    const run = await entry.impl.evaluate({ symbol, config: modCfg });
    return insertBrainRun({
      module: moduleName,
      symbol,
      startedAt,
      finishedAt: new Date().toISOString(),
      outcome: run.outcome,
      stages: run.stages,
      alertId: run.alertId,
      tokensIn: run.tokensIn || 0,
      tokensOut: run.tokensOut || 0,
      cacheReadTokens: run.cacheReadTokens || 0,
      costUsd: run.costUsd || 0,
      durationMs: Date.now() - started,
    });
  } catch (e) {
    return insertBrainRun({
      module: moduleName,
      symbol,
      startedAt,
      finishedAt: new Date().toISOString(),
      outcome: "error",
      durationMs: Date.now() - started,
      errorText: e.message || String(e),
    });
  }
}
