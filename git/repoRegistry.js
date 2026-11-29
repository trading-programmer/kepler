import fs from "fs";
import path from "path";
import { repoRoots } from "../core/workspace.js";

const MAX_DEPTH = 4;
const SKIP_DIRS = new Set(["node_modules", "dist", "build", "bin", "obj", ".vs", ".idea", ".vscode"]);
// The list is kept 10 min and walked again behind the asks: many callers ask (the Git station's sync, the chat, the
// memory store), and a synchronous walk of large roots holds the event loop for seconds.
const CACHE_TTL = 10 * 60_000;

// A git worktree (/code/web-app-worker) has a .git FILE naming its main repo's
// gitdir ("gitdir: /code/web-app/.git/worktrees/web-app-worker"): it is that repo's, not a repo
// of its own (its name would tag facts as a phantom repo). A submodule's .git file
// points into .git/modules and stays a repo.
export function worktreeRepoOf(gitFile) {
  const m = /^gitdir:\s*(.+?)[\\/]\.git[\\/]worktrees[\\/]/m.exec(String(gitFile));
  return m ? path.basename(m[1]) : null;
}

// A repo found in dir: its .git a folder, or a file (a worktree: whose repo it names).
function found(dir, isFile, gitFile) {
  const main = isFile ? worktreeRepoOf(gitFile) : null;
  return { path: dir.replace(/\\/g, "/"), name: path.basename(dir), ...(main && { worktreeOf: main }) };
}

function walk(dir, out, depth) {
  if (depth > MAX_DEPTH) return;
  if (!fs.existsSync(dir)) return;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  const git = entries.find(e => e.name === ".git");
  if (git) {
    out.push(found(dir, git.isFile(), git.isFile() ? fs.readFileSync(path.join(dir, ".git"), "utf8") : ""));
    return;
  }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    if (e.name.startsWith(".")) continue;
    if (SKIP_DIRS.has(e.name)) continue;
    walk(path.join(dir, e.name), out, depth + 1);
  }
}

// The same walk with its reads awaited: the loop goes on between them.
async function walkAsync(dir, out, depth) {
  if (depth > MAX_DEPTH) return;
  let entries;
  try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
  const git = entries.find(e => e.name === ".git");
  if (git) {
    let gitFile = "";
    if (git.isFile()) { try { gitFile = await fs.promises.readFile(path.join(dir, ".git"), "utf8"); } catch { /* unreadable: a repo of its own */ } }
    out.push(found(dir, git.isFile(), gitFile));
    return;
  }
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith(".") || SKIP_DIRS.has(e.name)) continue;
    await walkAsync(path.join(dir, e.name), out, depth + 1);
  }
}
const byName = (a, b) => a.name.localeCompare(b.name);

// The repos under roots (default: the workspace's repo folders, read at each walk), kept ttlMs: the first ask walks at once (there is no list yet); later asks get the list kept,
// and one past its time starts an asynchronous walk whose list the asks after it get.
export function createRepoList({ roots = null, ttlMs = CACHE_TTL, now = Date.now } = {}) {
  let cache = null, cacheTime = 0, walking = null;
  const rootsNow = () => roots ?? repoRoots();
  function refresh() {
    walking ??= (async () => {
      const out = [];
      for (const root of rootsNow()) await walkAsync(root, out, 0);
      cache = out.sort(byName);
      cacheTime = now();
    })().catch((e) => console.warn(`[repos] the walk failed: ${e.message}`)).finally(() => { walking = null; });
    return walking;
  }
  return {
    list() {
      if (!cache) {
        const out = [];
        for (const root of rootsNow()) walk(root, out, 0);
        cache = out.sort(byName);
        cacheTime = now();
      } else if (now() - cacheTime >= ttlMs) refresh();
      return cache;
    },
    refresh,
    invalidate() { cache = null; cacheTime = 0; },
  };
}
const shared = createRepoList();
export const listRepos = () => shared.list();

export function resolveRepo(nameOrPath) {
  if (!nameOrPath) return null;
  const needle = String(nameOrPath).replace(/\\/g, "/").toLowerCase();
  const repos = listRepos();
  const exact = repos.find(r => r.path.toLowerCase() === needle);
  if (exact) return exact;
  const byName = repos.find(r => r.name.toLowerCase() === needle);
  if (byName) return byName;
  const suffix = repos.find(r => r.path.toLowerCase().endsWith("/" + needle));
  return suffix ?? null;
}

export function isAllowed(absPath) {
  if (!absPath) return false;
  const norm = String(absPath).replace(/\\/g, "/").toLowerCase();
  return repoRoots().some(r => norm.startsWith(String(r).replace(/\\/g, "/").replace(/\/$/, "").toLowerCase() + "/"));
}

export const invalidateCache = () => shared.invalidate();
