// git/worktrees.js — a repo's worktrees in the Git station: worktrees can outlive their branch or their folder. Prune
// drops the ones whose folder is gone — git's bookkeeping only, nothing on disk goes. Remove deletes a worktree's folder
// through git, which refuses modified or untracked files: the station says how many and asks again (force). A locked
// one is unlocked first, on its own click. Each goes to the sync's log.
import { git, gitOk, withRepo } from "./runner.js";
import { parseWorktrees, samePath } from "./state.js";
import { addSyncEvents } from "../core/db/git.js";

const RO = ["--no-optional-locks"];
const list = async (repo) => parseWorktrees(await gitOk(repo, [...RO, "worktree", "list", "--porcelain"])).filter((w) => !samePath(w.path, repo));
const log = (repo, detail) => addSyncEvents([{ runAt: new Date().toISOString(), repo, kind: "prune", detail }]);
const fail = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });

// The worktrees whose folder is gone, dropped (a locked one stays: git keeps it). Answers { pruned: [paths] }.
export function prune(repo) {
  return withRepo(repo, async () => {
    const before = (await list(repo)).filter((w) => w.prunable !== null && w.locked === null).map((w) => w.path);
    await gitOk(repo, ["worktree", "prune"]);
    const after = new Set((await list(repo)).map((w) => w.path.toLowerCase()));
    const pruned = before.filter((p) => !after.has(p.toLowerCase()));
    if (pruned.length) log(repo, `pruned worktrees whose folder was gone: ${pruned.join(", ")}`);
    return { pruned };
  });
}

// One worktree's folder removed. force: its modified and untracked files go with it (the station asked).
export function remove(repo, wtPath, { force = false } = {}) {
  return withRepo(repo, async () => {
    const w = (await list(repo)).find((x) => samePath(x.path, wtPath));
    if (!w) throw fail(404, `not a worktree of this repo: ${wtPath}`);
    if (w.locked !== null) throw fail(409, `${w.path} is locked${w.locked ? `: ${w.locked}` : ""} — unlock it first`);
    const r = await git(repo, ["worktree", "remove", ...(force ? ["--force"] : []), w.path], { timeout: 120_000 });
    if (!r.ok) {
      if (/modified or untracked files/i.test(r.err)) {
        const st = await git(w.path, [...RO, "status", "--porcelain"], { timeout: 60_000 });
        const files = st.ok ? st.out.split("\n").filter(Boolean).length : null;
        throw fail(409, `${w.path} has ${files ?? "some"} uncommitted or untracked file${files === 1 ? "" : "s"}`, { dirty: files ?? true });
      }
      throw fail(409, r.err.split("\n")[0] || "git worktree remove failed");
    }
    log(repo, `removed worktree ${w.path}${w.branch ? ` (${w.branch})` : w.head ? ` (detached ${w.head.slice(0, 7)})` : ""}${force ? ", its uncommitted files with it" : ""}`);
    return { path: w.path };
  });
}

export function unlock(repo, wtPath) {
  return withRepo(repo, async () => {
    const w = (await list(repo)).find((x) => samePath(x.path, wtPath));
    if (!w) throw fail(404, `not a worktree of this repo: ${wtPath}`);
    await gitOk(repo, ["worktree", "unlock", w.path]);
    return { path: w.path };
  });
}
