// git/ops.js — what the Git station's buttons do to a repo (phase 1: fetch, pull, push, checkout, branches). Each in the
// repo's write chain (git/runner.js), each answering with git's own word when it refuses (a 409 carrying its first
// line: "Your local changes would be overwritten…"). Names come from the page: one that git could read as an option,
// or that is no valid ref name, is refused before git sees it.
import { git, gitOk, withRepo, onNetwork, firstLine } from "./runner.js";
import { clearBranchMark, addSyncEvents } from "../core/db/git.js";

export function refName(name, what = "branch") {
  const n = String(name ?? "").trim();
  if (!n || n.startsWith("-") || /[\s~^:?*[\\]|\.\.|@\{|\.lock$|\/$|^\/|\/\//.test(n)) throw Object.assign(new Error(`not a valid ${what} name: ${name}`), { status: 400 });
  return n;
}
const net = (repo, args, timeout = 180_000) => onNetwork(() => gitOk(repo, args, { timeout }));
const current = async (repo) => (await git(repo, ["--no-optional-locks", "symbolic-ref", "--quiet", "--short", "HEAD"])).out || null;

export const fetch = (repo) => withRepo(repo, () => net(repo, ["fetch", "--all", "--prune", "--quiet"]));

// Pull the checked-out branch: rebase where the repo or the branch says so (pull.rebase / branch.<b>.rebase), else a merge
// as git pull makes it.
export function pull(repo) {
  return withRepo(repo, async () => {
    const branch = await current(repo);
    if (!branch) throw Object.assign(new Error("no branch is checked out (detached HEAD)"), { status: 409 });
    const rebase = (await git(repo, ["config", "--get", `branch.${branch}.rebase`])).out || (await git(repo, ["config", "--get", "pull.rebase"])).out;
    await net(repo, ["pull", "--quiet", ...(rebase && rebase !== "false" ? ["--rebase"] : ["--no-rebase", "--no-edit"])]);
    clearBranchMark(repo, branch);
  });
}

// Push the checked-out branch; one without an upstream gets origin's branch of its name.
export function push(repo) {
  return withRepo(repo, async () => {
    const branch = await current(repo);
    if (!branch) throw Object.assign(new Error("no branch is checked out (detached HEAD)"), { status: 409 });
    const upstream = (await git(repo, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", `${branch}@{upstream}`])).out;
    await net(repo, upstream ? ["push", "--quiet"] : ["push", "--quiet", "-u", "origin", branch]);
  });
}

// A local branch checked out; a remote one (origin/x) as a local branch tracking it — the one of its name if there is.
export function checkout(repo, ref) {
  const r = refName(ref);
  return withRepo(repo, async () => {
    const isLocal = (await git(repo, ["show-ref", "--verify", "--quiet", `refs/heads/${r}`])).ok;
    if (isLocal) return gitOk(repo, ["switch", "--quiet", r]);
    const remoteRef = (await git(repo, ["show-ref", "--verify", "--quiet", `refs/remotes/${r}`])).ok;
    if (!remoteRef) throw Object.assign(new Error(`no branch ${r}`), { status: 404 });
    const local = r.replace(/^[^/]+\//, "");
    const exists = (await git(repo, ["show-ref", "--verify", "--quiet", `refs/heads/${local}`])).ok;
    return gitOk(repo, exists ? ["switch", "--quiet", local] : ["switch", "--quiet", "--track", "-c", local, r]);
  });
}

// A new branch at from (a branch, remote branch, tag or SHA; HEAD when left out), checked out when asked.
export function createBranch(repo, name, from = null, { checkout: andSwitch = false } = {}) {
  const n = refName(name);
  const start = from ? refName(from, "start point") : "HEAD";
  return withRepo(repo, () => gitOk(repo, andSwitch ? ["switch", "--quiet", "-c", n, start] : ["branch", n, start]));
}

// A local branch deleted: git branch -d (refuses unmerged work), force: -D — the station asks first. Answers its SHA,
// and keeps it in the sync's log as the sync's own deletions are (an unmerged branch deleted by hand has no way back
// but git fsck otherwise): Restore brings it back.
export function deleteBranch(repo, name, { force = false } = {}) {
  const n = refName(name);
  return withRepo(repo, async () => {
    const sha = await gitOk(repo, ["rev-parse", `refs/heads/${n}`]);
    const r = await git(repo, ["branch", force ? "-D" : "-d", n]);
    if (!r.ok) throw Object.assign(new Error(/not fully merged/i.test(r.err) ? `${n} has commits that are in no other branch` : firstLine(r.err)), { status: 409, unmerged: /not fully merged/i.test(r.err) });
    clearBranchMark(repo, n);
    addSyncEvents([{ runAt: new Date().toISOString(), repo, kind: "deleted", branch: n, sha, detail: force ? "deleted by hand, unmerged" : "deleted by hand" }]);
    return { branch: n, sha };
  });
}

// A branch deleted on its remote (git push <remote> --delete).
export function deleteRemoteBranch(repo, remote, name) {
  const rm = refName(remote, "remote"), n = refName(name);
  return withRepo(repo, () => net(repo, ["push", "--quiet", rm, "--delete", n]));
}
