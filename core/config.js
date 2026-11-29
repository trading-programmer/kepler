import fs from "fs";

// The one live config object. server.js hands its boot reference to every
// router and background task, so reloads refresh this object IN PLACE —
// replacing it would leave all those holders on a stale copy.
let cachedConfig = null;
// Parse error of the last read, or null. While set, cachedConfig is the last
// good config and every save is refused — persisting it would overwrite the
// broken manual edit on disk.
let _diskError = null;

let debounceTimer = null;
// The text of data/config.json as last read or written here. File systems report more than writes (reads, attribute
// changes), so only a different text is a change — our own saves too.
let _diskText = null;
let _watching = false;
// Under node --test the config lives in memory only (test/setup.mjs installs a fictional one): no test reads or writes
// data/config.json.
let _inMemory = null;

// Watches data/config.json from its first read on. unref: the watcher alone must not keep a process alive.
function watchDisk() {
  if (_watching) return;
  _watching = true;
  fs.watch("data/config.json", () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      try {
        if (fs.readFileSync("data/config.json", "utf-8") === _diskText) return;
        reloadConfig();
        console.log("[config] config.json changed on disk — reloaded");
      } catch (e) {
        console.error(`[config] config.json changed on disk but can't be read — keeping the last good config, saves refused until fixed: ${e.message}`);
      }
    }, 100);
  }).unref();
}

// One-shot in-place migrations applied on load, for when a config key is renamed or reshaped. Each entry returns true
// if it mutated `cfg` so the caller can persist back to disk.
const MIGRATIONS = [
  // The workers (delegation, employee mode) are gone: the run settings they shared move to runs.*, the ACP agents to
  // agents; the rest of both blocks goes with them.
  function migrateDelegationToRuns(cfg) {
    if (!cfg.delegation && !cfg.employee) return false;
    const d = cfg.delegation ?? {};
    const runs = Object.fromEntries(["maxParallelRuns", "reviewModel", "readingTools"].filter((k) => d[k] !== undefined).map((k) => [k, d[k]]));
    if (Object.keys(runs).length) cfg.runs = { ...runs, ...(cfg.runs ?? {}) };
    if (d.agents) cfg.agents = { ...d.agents, ...(cfg.agents ?? {}) };
    delete cfg.delegation;
    delete cfg.employee;
    return true;
  },
];

export function applyMigrations(cfg) {
  let mutated = false;
  for (const fn of MIGRATIONS) {
    try {
      if (fn(cfg)) mutated = true;
    } catch (e) {
      console.warn(`[config] migration ${fn.name} failed:`, e.message);
    }
  }
  return mutated;
}

const isPlainObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

// Make `target` deep-equal `source` while keeping the identity of every nested
// object both have, so references into sub-objects stay live.
function replaceInPlace(target, source) {
  for (const key of Object.keys(target)) {
    if (!Object.hasOwn(source, key)) delete target[key];
  }
  for (const [key, val] of Object.entries(source)) {
    if (isPlainObject(val) && isPlainObject(target[key])) replaceInPlace(target[key], val);
    else target[key] = val;
  }
}

// Re-read data/config.json into the live object. Throws when the file can't be
// read or parsed; the last good config (if any) then stays in memory.
export function reloadConfig() {
  if (_inMemory) {
    if (cachedConfig === null) cachedConfig = structuredClone(_inMemory);
    return cachedConfig;
  }
  if (process.env.NODE_TEST_CONTEXT) {
    throw new Error("under node --test the config is kept in memory: run the tests with --import ./test/setup.mjs (npm test)");
  }
  let cfg;
  try {
    _diskText = fs.readFileSync("data/config.json", "utf-8");
    watchDisk();
    cfg = JSON.parse(_diskText);
  } catch (e) {
    _diskError = e.message;
    throw e;
  }
  _diskError = null;
  if (applyMigrations(cfg)) {
    console.log("[config] applied in-place migrations — persisting");
    _diskText = JSON.stringify(cfg, null, 2);
    fs.writeFileSync('data/config.json', _diskText);
  }
  if (cachedConfig === null) cachedConfig = cfg;
  else replaceInPlace(cachedConfig, cfg);
  return cachedConfig;
}

// Throws if the first read fails — there is no sane config to fall back to.
export function getConfig() {
  if (cachedConfig !== null) return cachedConfig;
  return reloadConfig();
}

export function _resetConfigCache() {
  cachedConfig = null;
}

// Tests: the config from here on is `cfg`, kept in memory — never read from or written to data/config.json.
export function useConfigInMemory(cfg) {
  _inMemory = structuredClone(cfg);
  if (cachedConfig === null) cachedConfig = structuredClone(cfg);
  else replaceInPlace(cachedConfig, structuredClone(cfg));
}

export function persistConfig(cfg) {
  const live = getConfig();
  // Under node --test the config changes in memory only, as the database is in memory there.
  if (_inMemory || process.env.NODE_TEST_CONTEXT) {
    if (cfg !== live) replaceInPlace(live, cfg);
    return;
  }
  if (_diskError) {
    throw new Error(`data/config.json on disk is unreadable (${_diskError}) — fix it before saving`);
  }
  _diskText = JSON.stringify(cfg, null, 2);
  fs.writeFileSync('data/config.json', _diskText);
  if (cfg !== live) replaceInPlace(live, cfg);
}

export function deepMerge(target, source) {
  for (const key of Object.keys(source)) {
    const srcVal = source[key];
    if (srcVal === null) {
      delete target[key];
    } else if (
      typeof srcVal === 'object' && !Array.isArray(srcVal) &&
      typeof target[key] === 'object' && target[key] !== null && !Array.isArray(target[key])
    ) {
      deepMerge(target[key], srcVal);
    } else {
      target[key] = srcVal;
    }
  }
  return target;
}

export function patchConfig(partial) {
  const current = getConfig();
  const cloned = structuredClone(current);
  deepMerge(cloned, partial);
  persistConfig(cloned);
  return cloned;
}
