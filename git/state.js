// git/state.js — what the Git station shows of a repo: the list's line (status --porcelain=v2 --branch: one process a
// repo), a repo up close (its refs in one for-each-ref, the worktrees that hold a branch), and two refs compared.
// Every read passes --no-optional-locks (git/runner.js).
import fs from "node:fs";
import path from "node:path";
import { listRepos } from "./repoRegistry.js";
import { repoRoots } from "../core/workspace.js";
import { git, gitOk, eachLimited } from "./runner.js";

const RO = ["--no-optional-locks"];
const SEP = "\x1f";

// The station's repos: every repo under the roots (git/repoRegistry.js) but a worktree (its branch shows on its main
// repo), each with the folders between its root and it as its group ("acme / platform").
export function stationRepos() {
  const roots = repoRoots().map((r) => r.replace(/\\/g, "/").replace(/\/$/, ""));
  return listRepos().filter((r) => !r.worktreeOf).map((r) => {
    const root = roots.find((x) => r.path.toLowerCase().startsWith(x.toLowerCase() + "/"));
    const rel = root ? r.path.slice(root.length + 1).split("/").slice(0, -1) : [];
    return { path: r.path, name: r.name, group: rel.join(" / ") || path.basename(root ?? path.dirname(r.path)) };
  }).sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}
// A repo the station knows, by its path; anything else is refused (the routes take a path from the page).
export function knownRepo(p) {
  const want = String(p ?? "").replace(/\\/g, "/").toLowerCase();
  const r = stationRepos().find((x) => x.path.toLowerCase() === want);
  if (!r) throw Object.assign(new Error(`not a repo of the Git station: ${p}`), { status: 404 });
  return r;
}

// The repo's git dir: .git, or where a .git file points.
export function gitDirOf(repo) {
  const dot = path.join(repo, ".git");
  try {
    if (fs.statSync(dot).isDirectory()) return dot;
    const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dot, "utf8"));
    return m ? path.resolve(repo, m[1].trim()) : dot;
  } catch { return dot; }
}
// A merge, rebase, cherry-pick or revert under way — the sync leaves such a repo alone.
export function operationOf(repo) {
  const d = gitDirOf(repo);
  const has = (f) => fs.existsSync(path.join(d, f));
  if (has("rebase-merge") || has("rebase-apply")) return "rebase";
  if (has("MERGE_HEAD")) return "merge";
  if (has("CHERRY_PICK_HEAD")) return "cherry-pick";
  if (has("REVERT_HEAD")) return "revert";
  return null;
}
const fetchedAt = (repo) => { try { return fs.statSync(path.join(gitDirOf(repo), "FETCH_HEAD")).mtime.toISOString(); } catch { return null; } };
// origin's URL as .git/config has it (no process).
function originOf(repo) {
  try {
    const cfg = fs.readFileSync(path.join(gitDirOf(repo), "config"), "utf8");
    return /\[remote "origin"\][^[]*?url\s*=\s*(\S+)/.exec(cfg)?.[1] ?? null;
  } catch { return null; }
}

// status --porcelain=v2 --branch, read: the branch, its upstream and how far apart, the changed and conflicted files.
export function parseStatus(out) {
  const s = { sha: null, branch: null, upstream: null, ahead: 0, behind: 0, changed: 0, conflicts: 0, untracked: 0 };
  for (const line of String(out).split("\n")) {
    if (line.startsWith("# branch.oid ")) s.sha = line.slice(13) === "(initial)" ? null : line.slice(13);
    else if (line.startsWith("# branch.head ")) s.branch = line.slice(14) === "(detached)" ? null : line.slice(14);
    else if (line.startsWith("# branch.upstream ")) s.upstream = line.slice(18);
    else if (line.startsWith("# branch.ab ")) { const m = /\+(\d+) -(\d+)/.exec(line); if (m) { s.ahead = +m[1]; s.behind = +m[2]; } }
    else if (line.startsWith("1 ") || line.startsWith("2 ")) s.changed++;
    else if (line.startsWith("u ")) s.conflicts++;
    else if (line.startsWith("? ")) s.untracked++;
  }
  return s;
}

// The list's line of one repo; error: what git said when it could not read it.
export async function summary(r) {
  // Tracked changes only: looking for untracked files is most of a large repo's status time (its ignored build output);
  // they show in the repo's Changes.
  const st = await git(r.path, [...RO, "status", "--porcelain=v2", "--branch", "--untracked-files=no"], { timeout: 60_000 });
  const base = { path: r.path, name: r.name, group: r.group, origin: originOf(r.path), fetchedAt: fetchedAt(r.path), operation: operationOf(r.path) };
  if (!st.ok) return { ...base, error: st.err.split("\n")[0] || "git status failed" };
  const s = parseStatus(st.out);
  return { ...base, branch: s.branch, sha: s.sha, upstream: s.upstream, ahead: s.ahead, behind: s.behind, dirty: s.changed + s.untracked, conflicts: s.conflicts };
}
export const summaries = (repos) => eachLimited(repos, 4, summary);

// The list's lines, kept (dozens of repos' status take tens of seconds, a large repo's alone seconds): a read
// answers at once with what is known — a repo not read yet as pending — and reads the ones older than 3 min behind
// it, three at a time. A repo the station or
// the sync just changed is read again on its own (refreshLine), one it forgot is read on the next ask (forgetLine).
const lines = new Map(); // path (lower-cased) → { at, line }
let reading = null;
export function cachedSummaries(repos, { maxAgeMs = 180_000, now = Date.now() } = {}) {
  const key = (r) => r.path.toLowerCase();
  const old = repos.filter((r) => !(lines.get(key(r))?.at > now - maxAgeMs));
  if (old.length && !reading) {
    reading = eachLimited(old, 3, async (r) => { lines.set(key(r), { at: Date.now(), line: await summary(r) }); }).finally(() => { reading = null; });
  }
  return { lines: repos.map((r) => lines.get(key(r))?.line ?? { path: r.path, name: r.name, group: r.group, pending: true }), reading: !!reading };
}
export async function refreshLine(r) { const line = await summary(r); lines.set(r.path.toLowerCase(), { at: Date.now(), line }); return line; }
export const forgetLine = (p) => lines.delete(String(p).replace(/\\/g, "/").toLowerCase());

// for-each-ref, read: every branch, remote branch and tag with what the station shows of it.
const REF_FORMAT = ["%(refname)", "%(objectname)", "%(upstream)", "%(upstream:track,nobracket)", "%(HEAD)", "%(committerdate:unix)", "%(subject)", "%(symref)", "%(authorname)"].join(SEP);
export function parseRefs(out) {
  const local = [], remote = {}, tags = [];
  for (const line of String(out).split("\n")) {
    if (!line) continue;
    const [ref, sha, upstream, track, head, at, subject, symref, author] = line.split(SEP);
    const when = at ? new Date(Number(at) * 1000).toISOString() : null;
    if (ref.startsWith("refs/heads/")) {
      const ahead = Number(/ahead (\d+)/.exec(track)?.[1] ?? 0), behind = Number(/behind (\d+)/.exec(track)?.[1] ?? 0);
      local.push({ name: ref.slice(11), sha, upstream: upstream ? upstream.replace(/^refs\/remotes\//, "") : null, ahead, behind, gone: track === "gone", current: head === "*", when, subject, author });
    } else if (ref.startsWith("refs/remotes/")) {
      if (symref) continue; // origin/HEAD
      const [rm, ...rest] = ref.slice(13).split("/");
      (remote[rm] ??= []).push({ name: rest.join("/"), sha, when, subject, author });
    } else if (ref.startsWith("refs/tags/")) tags.push({ name: ref.slice(10), sha, when, subject });
  }
  return { local, remote, tags };
}
// One folder however it is written: slashes, case, a Windows short 8.3 name (os.tmpdir() may return one) — git
// prints the long one.
export function samePath(a, b) {
  const norm = (p) => { let r = String(p); try { r = fs.realpathSync.native(r); } catch { /* gone: as written */ } return r.replace(/\\/g, "/").replace(/\/$/, "").toLowerCase(); };
  return norm(a) === norm(b);
}
// The branches checked out in the repo's worktrees, by branch name → the worktree's path (the main one too).
export async function worktreeBranches(repo) {
  const map = new Map();
  for (const w of parseWorktrees(await gitOk(repo, [...RO, "worktree", "list", "--porcelain"]))) if (w.branch) map.set(w.branch, w.path);
  return map;
}
// worktree list --porcelain, read: [{ path, head, branch (null: detached), bare, locked, prunable }] — locked and
// prunable are git's reason ("" when it gave none), else null.
export function parseWorktrees(out) {
  const list = [];
  let w = null;
  for (const line of String(out).split("\n")) {
    if (line.startsWith("worktree ")) { w = { path: line.slice(9).replace(/\\/g, "/"), head: null, branch: null, bare: false, locked: null, prunable: null }; list.push(w); }
    else if (!w) continue;
    else if (line.startsWith("HEAD ")) w.head = line.slice(5);
    else if (line.startsWith("branch refs/heads/")) w.branch = line.slice(18);
    else if (line === "bare") w.bare = true;
    else if (line === "locked" || line.startsWith("locked ")) w.locked = line.slice(7);
    else if (line === "prunable" || line.startsWith("prunable ")) w.prunable = line.slice(9);
  }
  return list;
}

// A repo up close: its line, every ref, its remotes, its worktrees (a branch one holds is marked on the branch).
export async function detail(r) {
  const [line, refs, remotes, wtOut] = await Promise.all([
    refreshLine(r),
    gitOk(r.path, [...RO, "for-each-ref", `--format=${REF_FORMAT}`, "refs/heads", "refs/remotes", "refs/tags"]),
    gitOk(r.path, [...RO, "remote", "-v"]),
    gitOk(r.path, [...RO, "worktree", "list", "--porcelain"]),
  ]);
  const parsed = parseRefs(refs);
  const heads = new Set(parsed.local.map((b) => b.name));
  const worktrees = parseWorktrees(wtOut).filter((w) => !samePath(w.path, r.path)).map((w) => ({
    ...w, branchGone: !!w.branch && !heads.has(w.branch),
  }));
  for (const b of parsed.local) {
    const wt = worktrees.find((w) => w.branch === b.name);
    if (wt) b.worktree = wt.path;
  }
  const rm = new Map();
  for (const l of remotes.split("\n")) { const m = /^(\S+)\s+(\S+)\s+\(fetch\)/.exec(l); if (m) rm.set(m[1], m[2]); }
  return { ...line, branches: parsed.local, remotes: [...rm].map(([name, url]) => ({ name, url, branches: parsed.remote[name] ?? [] })), tags: parsed.tags, worktrees };
}

// What one ref has that the other has not, both ways (a branch beside its upstream): up to limit commits each.
const LOG_FORMAT = ["%H", "%h", "%an", "%at", "%s"].join(SEP);
const commits = (out) => String(out).split("\n").filter(Boolean).map((l) => { const [sha, short, author, at, subject] = l.split(SEP); return { sha, short, author, at: new Date(Number(at) * 1000).toISOString(), subject }; });
export async function compare(repo, a, b, limit = 50) {
  const [left, right] = await Promise.all([
    gitOk(repo, [...RO, "log", `--format=${LOG_FORMAT}`, `-n${limit}`, `${b}..${a}`, "--"]),
    gitOk(repo, [...RO, "log", `--format=${LOG_FORMAT}`, `-n${limit}`, `${a}..${b}`, "--"]),
  ]);
  return { a, b, onlyA: commits(left), onlyB: commits(right) };
}

// One read for every ask at once (several orbit pages, each re-asking while the last one still runs, would each start
// their own git processes): asks while it runs share it,
// and its answer serves for keepMs after; forget(key) drops it — a write to the repo makes the next ask read again.
export function sharedReads({ keepMs = 5000, now = Date.now } = {}) {
  const reads = new Map(); // key → { promise, doneAt (null while it runs) }
  return {
    read(key, fn) {
      const r = reads.get(key);
      if (r && (r.doneAt === null || now() - r.doneAt < keepMs)) return r.promise;
      const entry = { doneAt: null };
      entry.promise = Promise.resolve().then(fn).finally(() => { entry.doneAt = now(); });
      entry.promise.catch(() => { if (reads.get(key) === entry) reads.delete(key); });
      reads.set(key, entry);
      return entry.promise;
    },
    forget(key) { reads.delete(key); },
  };
}
