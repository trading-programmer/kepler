// git/advanced.js — the Git station's merge, rebase, cherry-pick, revert, reset, the operation under way (continue,
// abort, skip), stashes and tags. Each in the repo's write chain; git's own refusal comes back as a 409 with its word.
//
// A merge, a rebase, a cherry-pick or a revert that meets a conflict stays under way — git's state, as in a terminal:
// the Changes tab lists the conflicted files (Open in VS Code, ✓ = staged as resolved) and the banner continues,
// aborts or skips it. No editor ever opens (GIT_EDITOR=true: git's own message is taken), so nothing waits for a window.
// A reset keeps the HEAD it left in the sync's log (the reflog has it too).
import { git, gitOk, withRepo, onNetwork, firstLine } from "./runner.js";
import { refName } from "./ops.js";
import { operationOf, forgetLine } from "./state.js";
import { addSyncEvents } from "../core/db/git.js";

const RO = ["--no-optional-locks"];
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const NO_EDITOR = { GIT_EDITOR: "true", GIT_SEQUENCE_EDITOR: "true", GIT_MERGE_AUTOEDIT: "no" };
const fail = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });
const shaArg = (s) => { const v = String(s ?? "").trim(); if (!/^[0-9a-f]{4,40}$/i.test(v)) throw fail(400, `not a commit: ${s}`); return v; };
const log = (repo, kind, detail, extra = {}) => addSyncEvents([{ runAt: new Date().toISOString(), repo, kind, detail, ...extra }]);
const conflicted = async (repo) => (await git(repo, [...RO, "diff", "--name-only", "--diff-filter=U"])).out.split("\n").filter(Boolean);
const isMerge = async (repo, sha) => (await gitOk(repo, [...RO, "rev-list", "--parents", "-n1", sha])).split(" ").length > 2;

// One of merge, rebase, cherry-pick, revert run: { done: true } or, met a conflict, { conflicts: [files], operation }.
async function runOp(repo, args) {
  const r = await git(repo, args, { env: NO_EDITOR, timeout: 300_000 });
  forgetLine(repo);
  if (r.ok) return { done: true };
  const op = operationOf(repo);
  if (op) return { done: false, operation: op, conflicts: await conflicted(repo) };
  throw fail(409, firstLine(r.err) || firstLine(r.out) || `git ${args[0]} failed`);
}

// ref merged into the checked-out branch, as git merge does (noFf: a merge commit even when a fast-forward would do).
export async function merge(repo, ref, { noFf = false } = {}) {
  const r = refName(ref, "ref");
  return withRepo(repo, () => runOp(repo, ["merge", "--no-edit", ...(noFf ? ["--no-ff"] : []), r]));
}
// The checked-out branch rebased onto ref.
export async function rebase(repo, onto) {
  const r = refName(onto, "ref");
  return withRepo(repo, () => runOp(repo, ["rebase", r]));
}
// A commit picked onto the checked-out branch, or undone by a new one; a merge commit against its first parent.
export async function cherryPick(repo, sha) {
  const s = shaArg(sha);
  return withRepo(repo, async () => runOp(repo, ["cherry-pick", ...(await isMerge(repo, s) ? ["-m", "1"] : []), s]));
}
export async function revert(repo, sha) {
  const s = shaArg(sha);
  return withRepo(repo, async () => runOp(repo, ["revert", "--no-edit", ...(await isMerge(repo, s) ? ["-m", "1"] : []), s]));
}

// The operation under way: continue (every conflict resolved and staged), abort, or skip (a rebase's or a
// cherry-pick's commit).
const CMD = { merge: "merge", rebase: "rebase", "cherry-pick": "cherry-pick", revert: "revert" };
export async function operation(repo, action) {
  if (!["continue", "abort", "skip"].includes(action)) throw fail(400, `no such action: ${action}`);
  return withRepo(repo, async () => {
    const op = operationOf(repo);
    if (!op) throw fail(409, "nothing is under way");
    if (action === "skip" && op === "merge") throw fail(400, "a merge has no commit to skip");
    if (action === "continue") {
      const left = await conflicted(repo);
      if (left.length) throw fail(409, `${left.length} file${left.length === 1 ? " is" : "s are"} still in conflict: resolve and stage ${left.length === 1 ? "it" : "them"} first`, { conflicts: left });
    }
    const r = await runOp(repo, [CMD[op], `--${action}`]);
    return { ...r, operation: operationOf(repo) };
  });
}

// The checked-out branch (or HEAD) set to sha: soft keeps index and tree, mixed the tree, hard nothing.
export async function reset(repo, sha, mode = "mixed") {
  const s = shaArg(sha);
  if (!["soft", "mixed", "hard"].includes(mode)) throw fail(400, `no such reset: ${mode}`);
  return withRepo(repo, async () => {
    const before = await gitOk(repo, [...RO, "rev-parse", "HEAD"]);
    await gitOk(repo, ["reset", "-q", `--${mode}`, s]);
    forgetLine(repo);
    const branch = (await git(repo, [...RO, "symbolic-ref", "-q", "--short", "HEAD"])).out || null;
    log(repo, "reset", `reset --${mode} to ${s.slice(0, 7)}, HEAD was ${before.slice(0, 7)}`, { branch, sha: before });
    return { before };
  });
}
// A commit checked out on its own (a detached HEAD).
export async function detach(repo, sha) {
  const s = shaArg(sha);
  return withRepo(repo, async () => { await gitOk(repo, ["switch", "--quiet", "--detach", s]); forgetLine(repo); });
}

// ── stashes ──
const STASH_FORMAT = ["%gd", "%H", "%gs", "%ct"].join("%x1f");
export async function stashes(repo) {
  const r = await git(repo, [...RO, "stash", "list", `--format=${STASH_FORMAT}`]);
  if (!r.ok) return [];
  return r.out.split("\n").filter(Boolean).map((l) => { const [ref, sha, subject, at] = l.split("\x1f"); return { ref, sha, subject, at: new Date(Number(at) * 1000).toISOString() }; });
}
const stashRef = (ref) => { const v = String(ref ?? ""); if (!/^stash@\{\d+\}$/.test(v)) throw fail(400, `not a stash: ${ref}`); return v; };
// A stash's files: [{ status, path, add, del }] (untracked ones too, when it holds them).
export async function stashFiles(repo, ref) {
  const r = stashRef(ref);
  const [ns, st] = await Promise.all([
    gitOk(repo, [...RO, "stash", "show", "--numstat", "--include-untracked", r]),
    gitOk(repo, [...RO, "stash", "show", "--name-status", "--include-untracked", r]),
  ]);
  const counts = new Map(ns.split("\n").filter(Boolean).map((l) => { const [a, d, p] = l.split("\t"); return [p, { add: a === "-" ? null : Number(a), del: d === "-" ? null : Number(d), binary: a === "-" }]; }));
  return st.split("\n").filter(Boolean).map((l) => { const [status, p] = l.split("\t"); return { status: status[0], path: p, ...counts.get(p) }; });
}
export async function stashDiff(repo, ref, file) {
  const r = stashRef(ref), f = String(file ?? "");
  if (!f || f.startsWith("-")) throw fail(400, `not a file: ${file}`);
  // git stash show takes no path: a tracked file against the stash's first parent, an untracked one from its third
  // (where git keeps them) against nothing.
  let out = (await git(repo, [...RO, "diff", "--no-color", "-U3", `${r}^1`, r, "--", f], { raw: true })).out;
  if (!out.trim() && (await git(repo, [...RO, "rev-parse", "-q", "--verify", `${r}^3`])).ok) {
    out = (await git(repo, [...RO, "diff", "--no-color", "-U3", EMPTY_TREE, `${r}^3`, "--", f], { raw: true })).out;
  }
  return { file: f, binary: /^Binary files .* differ$/m.test(out), patch: out };
}
// The changes stashed (untracked files too when asked; a message of its own), applied, popped or dropped.
export async function stashPush(repo, { message = "", untracked = false } = {}) {
  return withRepo(repo, async () => {
    const r = await git(repo, ["stash", "push", ...(untracked ? ["--include-untracked"] : []), ...(String(message).trim() ? ["-m", String(message).trim()] : [])]);
    if (!r.ok) throw fail(409, firstLine(r.err) || "git stash failed");
    if (/No local changes to save/i.test(r.out + r.err)) throw fail(409, "nothing to stash");
    forgetLine(repo);
  });
}
export async function stashApply(repo, ref, { pop = false } = {}) {
  const r = stashRef(ref);
  return withRepo(repo, async () => {
    const res = await git(repo, ["stash", pop ? "pop" : "apply", r], { timeout: 120_000 });
    forgetLine(repo);
    const left = await conflicted(repo);
    if (!res.ok && !left.length) throw fail(409, firstLine(res.err) || "git stash apply failed");
    // A pop that conflicts keeps the stash (git's rule): it says so.
    return { conflicts: left, kept: pop && !!left.length };
  });
}
export async function stashDrop(repo, ref) {
  const r = stashRef(ref);
  return withRepo(repo, async () => {
    const sha = await gitOk(repo, [...RO, "rev-parse", r]);
    await gitOk(repo, ["stash", "drop", "--quiet", r]);
    log(repo, "deleted", `dropped ${r}`, { sha });
    return { sha };
  });
}

// ── tags ──
// A tag at sha (HEAD when left out); a message makes it annotated.
export async function tagCreate(repo, name, { sha = null, message = "" } = {}) {
  const n = refName(name, "tag"), target = sha ? shaArg(sha) : "HEAD";
  return withRepo(repo, () => gitOk(repo, ["tag", ...(String(message).trim() ? ["-a", "-m", String(message).trim()] : []), n, target]));
}
export async function tagDelete(repo, name) {
  const n = refName(name, "tag");
  return withRepo(repo, async () => { const sha = await gitOk(repo, [...RO, "rev-parse", `refs/tags/${n}`]); await gitOk(repo, ["tag", "-d", n]); log(repo, "deleted", `deleted tag ${n}`, { sha }); return { sha }; });
}
export async function tagPush(repo, name, { remote = "origin", del = false } = {}) {
  const n = refName(name, "tag"), rm = refName(remote, "remote");
  return withRepo(repo, () => onNetwork(() => gitOk(repo, ["push", "--quiet", rm, del ? `:refs/tags/${n}` : `refs/tags/${n}`], { timeout: 180_000 })));
}
