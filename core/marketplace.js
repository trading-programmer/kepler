// The plugin marketplace: a registry (a JSON index of plugins, each a git repository pinned to a commit) and the
// install / uninstall of a plugin into data/plugins/<id>. The registry is the bundled registry/index.json, or the URL in
// config `plugins.registryUrl` (the project's published index, or a team's own).
//
// A plugin runs inside Kepler with all of Kepler's rights: installing one means trusting its author. The registry pins
// every plugin to a commit, so what was reviewed is what installs; an install from a URL is the owner's own call.

import fs from "fs";
import path from "path";
import { execFile as execFileCb } from "child_process";
import { promisify } from "util";
import { getConfig, patchConfig } from "./config.js";
import { INSTALLED_DIR, BUILTIN_DIR, validateManifest } from "./plugins.js";
import { KEPLER_VERSION, satisfies } from "./version.js";
import { withOwnNode } from "./ownNode.js";

const execFile = promisify(execFileCb);
const BUNDLED_REGISTRY = path.resolve("registry", "index.json");
const ID = /^[a-z][a-z0-9-]{1,39}$/;
const SHA = /^[0-9a-f]{40}$/;
const GIT_URL = /^https:\/\/[\w.-]+\/[\w.\-/]+?(\.git)?$/;

function validateEntry(e) {
  if (!ID.test(e?.id ?? "")) throw new Error(`registry entry without a valid id: ${JSON.stringify(e).slice(0, 80)}`);
  if (!GIT_URL.test(e.repo ?? "")) throw new Error(`registry entry ${e.id}: "repo" must be an https git URL`);
  if (!SHA.test(e.commit ?? "")) throw new Error(`registry entry ${e.id}: "commit" must be a full 40-character commit hash`);
  if (e.path != null && (typeof e.path !== "string" || e.path.includes(".."))) throw new Error(`registry entry ${e.id}: "path" must be a folder inside the repository`);
  return e;
}

// The registry's plugins: { id, name, description, author, repo, commit, path?, version, kepler?, platforms?, category? }.
export async function readRegistry() {
  const url = getConfig().plugins?.registryUrl;
  let data;
  if (url) {
    const res = await fetch(url, { signal: AbortSignal.timeout(15_000), redirect: "error" });
    if (!res.ok) throw new Error(`the plugin registry at ${url} answered HTTP ${res.status}`);
    data = await res.json();
  } else {
    data = JSON.parse(fs.readFileSync(BUNDLED_REGISTRY, "utf-8"));
  }
  if (!Array.isArray(data?.plugins)) throw new Error("the plugin registry has no plugins list");
  return data.plugins.map(validateEntry).map((e) => ({
    ...e,
    compatible: (!e.platforms || e.platforms.includes(process.platform)) && (!e.kepler || satisfies(KEPLER_VERSION, e.kepler)),
    installed: fs.existsSync(path.join(INSTALLED_DIR, e.id, "plugin.json")) || fs.existsSync(path.join(BUILTIN_DIR, e.id, "plugin.json")),
  }));
}

const git = (args, cwd) => execFile("git", args, { cwd, timeout: 120_000, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });

// Fetches a plugin at its commit into data/plugins/<id>: a fresh clone, the commit checked out, the manifest checked
// (its id must be the entry's), its npm dependencies installed without their install scripts. Enabled at once; it runs
// from the next start.
export async function installPlugin({ id, repo, commit, path: sub = null }) {
  validateEntry({ id, repo, commit, path: sub });
  if (fs.existsSync(path.join(BUILTIN_DIR, id))) throw Object.assign(new Error(`${id} is a built-in plugin`), { status: 409 });
  const target = path.join(INSTALLED_DIR, id);
  if (fs.existsSync(target)) throw Object.assign(new Error(`${id} is installed already: uninstall it first`), { status: 409 });
  fs.mkdirSync(INSTALLED_DIR, { recursive: true });
  const work = path.join(INSTALLED_DIR, `.${id}-${Date.now()}`);
  try {
    await git(["clone", "--quiet", "--no-checkout", repo, work]);
    await git(["checkout", "--quiet", commit], work);
    const src = sub ? path.join(work, sub) : work;
    const manifestFile = path.join(src, "plugin.json");
    if (!fs.existsSync(manifestFile)) throw new Error(`no plugin.json in ${repo}${sub ? `/${sub}` : ""} at ${commit.slice(0, 8)}`);
    const manifest = validateManifest(JSON.parse(fs.readFileSync(manifestFile, "utf-8")), src);
    if (manifest.id !== id) throw new Error(`the plugin at ${repo} is "${manifest.id}", not "${id}"`);
    if (fs.existsSync(path.join(src, "package.json"))) {
      const npm = process.platform === "win32" ? "npm.cmd" : "npm";
      await execFile(npm, ["install", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: src, timeout: 300_000, windowsHide: true, shell: process.platform === "win32", env: withOwnNode() });
    }
    fs.renameSync(src, target);
    fs.writeFileSync(path.join(target, ".kepler-install.json"), JSON.stringify({ repo, commit, path: sub, installedAt: new Date().toISOString() }, null, 2));
    patchConfig({ plugins: { [id]: { enabled: true } } });
    return { id, name: manifest.name, version: manifest.version, restart: true };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

export function uninstallPlugin(id) {
  if (!ID.test(id)) throw Object.assign(new Error("not a plugin id"), { status: 400 });
  const target = path.join(INSTALLED_DIR, id);
  if (!fs.existsSync(target)) throw Object.assign(new Error(`${id} is not an installed plugin`), { status: 404 });
  fs.rmSync(target, { recursive: true, force: true });
  patchConfig({ plugins: { [id]: null } });
  return { id, restart: true };
}
