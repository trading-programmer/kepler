// A plugin's own npm dependencies (its package.json), e.g. the screensaver's Electron: installed into the plugin's
// folder when the plugin is switched on, or at the start that finds them missing, so Kepler as a whole does not carry
// them. Built-in plugins may run their install scripts (Electron downloads its binary in one); plugins from the
// marketplace never do (core/marketplace.js installs them with --ignore-scripts).

import fs from "fs";
import path from "path";
import { spawn } from "child_process";
import { withOwnNode } from "./ownNode.js";

const installs = new Map(); // plugin id → { state: "installing" | "failed", error? }

function dependencies(dir) {
  const file = path.join(dir, "package.json");
  if (!fs.existsSync(file)) return [];
  return Object.keys(JSON.parse(fs.readFileSync(file, "utf-8")).dependencies ?? {});
}

// "none" (no dependencies of its own), "ready", "missing", "installing" or "failed".
export function depsState(p) {
  const run = installs.get(p.manifest.id);
  if (run?.state === "installing") return "installing";
  const deps = dependencies(p.dir);
  if (!deps.length) return "none";
  const missing = deps.some((d) => !fs.existsSync(path.join(p.dir, "node_modules", d, "package.json")));
  if (!missing) return "ready";
  return run?.state === "failed" ? "failed" : "missing";
}

// Until no install runs, at most ms: a restart in the middle of one left the plugin half there, and it needed another.
export async function installsSettled(ms = 180_000) {
  const running = [...installs.values()].filter((e) => e.state === "installing").map((e) => e.done);
  if (!running.length) return;
  let timer;
  await Promise.race([Promise.all(running), new Promise((r) => { timer = setTimeout(r, ms); })]);
  clearTimeout(timer);
}

export const depsError = (id) => installs.get(id)?.error ?? null;

// npm install in the plugin's folder, in the background; resolves when it ends. One at a time per plugin. rebuild: the
// packages are there but their install scripts did not run (a download missing): npm rebuild runs them (built-in only).
export function installDeps(p, { rebuild = false } = {}) {
  const id = p.manifest.id;
  if (installs.get(id)?.state === "installing") return installs.get(id).done;
  if (rebuild && !p.builtin) throw new Error(`${id}: only a built-in plugin's components are repaired by running their install scripts`);
  // A built-in one by its lock file: "install" writes into it, and a changed file in the checkout stops the next git pull.
  const args = rebuild ? ["rebuild"] : [p.builtin && fs.existsSync(path.join(p.dir, "package-lock.json")) ? "ci" : "install", "--omit=dev", "--no-audit", "--no-fund", ...(p.builtin ? [] : ["--ignore-scripts"])];
  const win = process.platform === "win32";
  console.log(`[plugins] ${id}: installing its components (npm ${args.join(" ")})…`);
  const entry = { state: "installing", error: null };
  entry.done = new Promise((resolve) => {
    let out = "";
    const child = spawn(win ? "npm.cmd" : "npm", args, { cwd: p.dir, shell: win, windowsHide: true, env: withOwnNode() });
    child.stdout.on("data", (b) => { out = (out + b).slice(-4000); });
    child.stderr.on("data", (b) => { out = (out + b).slice(-4000); });
    child.on("error", (e) => { entry.state = "failed"; entry.error = e.message; resolve(false); });
    child.on("close", (code) => {
      if (code === 0) {
        installs.delete(id);
        console.log(`[plugins] ${id}: components installed; it runs from the next restart`);
        resolve(true);
      } else {
        entry.state = "failed";
        entry.error = out.trim().split("\n").slice(-3).join(" ") || `npm exited with ${code}`;
        console.warn(`[plugins] ${id}: installing its components failed: ${entry.error}`);
        resolve(false);
      }
    });
  });
  installs.set(id, entry);
  return entry.done;
}
