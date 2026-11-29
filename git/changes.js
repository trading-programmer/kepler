// git/changes.js — the Git station's Changes (a staging view): the picked repo's working tree against its index and its
// index against HEAD, untracked files too; a file or one hunk staged, unstaged or discarded; a commit (amend), and a
// push after it. A hunk goes by its place in the diff and its text: the page names the hunk it saw, git's diff is read
// again and the hunk applied only when it is still that one (git apply --cached, -R for the way back) — a file that
// changed meanwhile is refused, not half-staged.
//
// The status here looks for untracked files (the list's line does not). On a large repo that is slow until git's
// untracked cache (core.untrackedCache, kept in the index) knows the tree — so this status may write the index. An
// untracked folder is one line ("dir/"), staged or discarded whole.
import { git, gitOk, withRepo } from "./runner.js";
import { push } from "./ops.js";
import { forgetLine } from "./state.js";

const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const MAX_DIFF = 400_000;
const fail = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });
const fileArg = (f) => { const v = String(f ?? ""); if (!v || v.startsWith("-") || /[\0\n]/.test(v)) throw fail(400, `not a file: ${f}`); return v; };

// status --porcelain=v2 -z, read: { staged, unstaged, conflicts } — each [{ path, oldPath, status }], untracked as "?".
export function parseChanges(out) {
  const staged = [], unstaged = [], conflicts = [];
  const parts = String(out).split("\0");
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (!p) continue;
    if (p.startsWith("1 ") || p.startsWith("2 ")) {
      const f = p.split(" ");
      const xy = f[1], file = f.slice(p.startsWith("1 ") ? 8 : 9).join(" ");
      const oldPath = p.startsWith("2 ") ? parts[++i] : null;
      if (xy[0] !== ".") staged.push({ path: file, oldPath, status: xy[0] });
      if (xy[1] !== ".") unstaged.push({ path: file, oldPath: null, status: xy[1] });
    } else if (p.startsWith("u ")) conflicts.push({ path: p.split(" ").slice(10).join(" "), oldPath: null, status: p.split(" ")[1] });
    else if (p.startsWith("? ")) unstaged.push({ path: p.slice(2), oldPath: null, status: "?" });
  }
  return { staged, unstaged, conflicts };
}
// numstat -z: path → { add, del, binary }.
function counts(out) {
  const map = new Map(), ns = String(out).split("\0");
  for (let i = 0; i < ns.length; i++) {
    const m = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(ns[i] ?? "");
    if (!m) continue;
    let p = m[3];
    if (!p) { i += 2; p = ns[i]; }
    map.set(p, { add: m[1] === "-" ? null : Number(m[1]), del: m[2] === "-" ? null : Number(m[2]), binary: m[1] === "-" });
  }
  return map;
}

const hasHead = async (repo) => (await git(repo, ["rev-parse", "--verify", "-q", "HEAD"])).ok;

// The repo's changes: { branch, staged, unstaged, conflicts, operation?, headMessage? (for Amend) }.
export async function changes(repo) {
  const [st, cached, work, head] = await Promise.all([
    // Untracked folders as one line ("dir/"): a stray checkout under the repo is thousands of files.
    gitOk(repo, ["-c", "core.untrackedCache=true", "status", "--porcelain=v2", "-z", "--branch", "--untracked-files=normal"], { timeout: 120_000 }),
    git(repo, ["--no-optional-locks", "diff", "--cached", "--numstat", "-z", "-M"]),
    git(repo, ["--no-optional-locks", "diff", "--numstat", "-z"]),
    git(repo, ["--no-optional-locks", "log", "-1", "--format=%B"]),
  ]);
  const branch = /# branch\.head ([^\0]+)/.exec(st)?.[1] ?? null;
  const c = parseChanges(st), cs = counts(cached.out), ws = counts(work.out);
  return {
    branch: branch === "(detached)" ? null : branch,
    staged: c.staged.map((f) => ({ ...f, ...cs.get(f.path) })),
    unstaged: c.unstaged.map((f) => ({ ...f, ...ws.get(f.path) })),
    conflicts: c.conflicts,
    headMessage: head.ok ? head.out : null,
  };
}

// One file's diff: staged (index against HEAD), unstaged (tree against index), an untracked file as all new.
export async function changeDiff(repo, file, { staged = false, untracked = false } = {}) {
  const f = fileArg(file);
  if (untracked && f.endsWith("/")) return { file: f, folder: true };
  const r = untracked
    ? await git(repo, ["--no-optional-locks", "diff", "--no-color", "--no-index", "--", "/dev/null", f], { timeout: 60_000, raw: true })
    : await git(repo, ["--no-optional-locks", "diff", "--no-color", "-U3", ...(staged ? ["--cached", ...(await hasHead(repo) ? [] : [EMPTY_TREE])] : []), "--", f], { timeout: 60_000, raw: true });
  if (!r.ok && !(untracked && r.code === 1)) throw fail(409, r.err.split("\n")[0] || "git diff failed");
  if (r.out.length > MAX_DIFF) return { file: f, large: true, size: r.out.length };
  return { file: f, binary: /^Binary files .* differ$/m.test(r.out), patch: r.out };
}

// A diff cut into its head (diff/index/---/+++ lines) and its hunks.
function hunksOf(patch) {
  const lines = String(patch).split("\n");
  const start = lines.findIndex((l) => l.startsWith("@@"));
  if (start < 0) return { head: lines, hunks: [] };
  const head = lines.slice(0, start), hunks = [];
  for (const l of lines.slice(start)) {
    if (l.startsWith("@@")) hunks.push([l]);
    else if (hunks.length && l !== "") hunks[hunks.length - 1].push(l);
    else if (hunks.length && l === "") hunks[hunks.length - 1].push(l);
  }
  // A trailing empty line is the patch's end, not a context line.
  for (const h of hunks) while (h.length > 1 && h[h.length - 1] === "") h.pop();
  return { head, hunks };
}

// One hunk of a file: staged into the index, unstaged out of it, or discarded from the working tree. index: its place in
// the diff the page saw; text: that hunk as the page saw it — it must still be so.
export function applyHunk(repo, file, { action, index, text }) {
  const f = fileArg(file);
  if (!["stage", "unstage", "discard"].includes(action)) throw fail(400, `no such hunk action: ${action}`);
  return withRepo(repo, async () => {
    const d = await git(repo, ["diff", "--no-color", "-U3", ...(action === "unstage" ? ["--cached"] : []), "--", f], { raw: true });
    if (!d.ok) throw fail(409, d.err.split("\n")[0]);
    const { head, hunks } = hunksOf(d.out);
    const h = hunks[Number(index)];
    if (!h || h.join("\n") !== String(text ?? "").replace(/\n+$/, "")) throw fail(409, `${f} changed since its diff was shown: look again`);
    const patch = [...head, ...h, ""].join("\n");
    const args = action === "stage" ? ["apply", "--cached", "-"] : action === "unstage" ? ["apply", "--cached", "-R", "-"] : ["apply", "-R", "-"];
    const r = await git(repo, args, { input: patch });
    if (!r.ok) throw fail(409, r.err.split("\n")[0] || "git apply failed");
    forgetLine(repo);
    return { ok: true };
  });
}

// Whole files: staged (git add -A: a deletion too), unstaged, or discarded — a tracked file back to the index's, an
// untracked one deleted (git clean). files empty with all: every one.
export function stageFiles(repo, files, { all = false } = {}) {
  return withRepo(repo, async () => { await gitOk(repo, ["add", "-A", "--", ...(all ? ["."] : files.map(fileArg))]); forgetLine(repo); });
}
export function unstageFiles(repo, files, { all = false } = {}) {
  return withRepo(repo, async () => {
    const list = all ? [] : files.map(fileArg);
    if (await hasHead(repo)) await gitOk(repo, ["reset", "-q", "--", ...list]);
    else await gitOk(repo, ["rm", "-q", "--cached", "-r", "--", ...(all ? ["."] : list)]);
    forgetLine(repo);
  });
}
export function discardFiles(repo, files) {
  return withRepo(repo, async () => {
    const list = files.map(fileArg);
    const st = parseChanges(await gitOk(repo, ["status", "--porcelain=v2", "-z", "--untracked-files=normal", "--", ...list]));
    const untracked = st.unstaged.filter((x) => x.status === "?").map((x) => x.path);
    const tracked = list.filter((x) => !untracked.includes(x));
    if (tracked.length) await gitOk(repo, ["restore", "--worktree", "--", ...tracked]);
    if (untracked.length) await gitOk(repo, ["clean", "-f", "-d", "-q", "--", ...untracked]);
    forgetLine(repo);
    return { restored: tracked.length, deleted: untracked.length };
  });
}

// A commit of what is staged (message on stdin: any text, no quoting); amend: the last one rewritten; push: then.
export async function commit(repo, message, { amend = false, andPush = false } = {}) {
  const msg = String(message ?? "").trim();
  if (!msg) throw fail(400, "a commit needs a message");
  const sha = await withRepo(repo, async () => {
    const r = await git(repo, ["commit", "-q", "-F", "-", ...(amend ? ["--amend"] : [])], { input: msg + "\n", timeout: 120_000 });
    if (!r.ok) throw fail(409, (r.err || r.out).split("\n").find((l) => l.trim() && !/^hint:/.test(l))?.trim() || "git commit failed");
    forgetLine(repo);
    return gitOk(repo, ["rev-parse", "HEAD"]);
  });
  if (andPush) await push(repo);
  return { sha };
}
