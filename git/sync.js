// git/sync.js — the Git station's sync job: fetch regularly, delete local branches whose remote branch is gone and
// whose work is merged, bring the local branches up to date too; one stays where it is only when merging conflicts.
//
// One repo's run, inside its write chain (git/runner.js withRepo):
// - a repo mid-merge, -rebase, -cherry-pick or -revert is left alone; one whose host does not answer (off the network it needs) waits.
// - fetch --all --prune: origin/x goes once x is gone on the remote.
// - each local branch with an upstream:
//   - behind only: fast-forwarded — the checked-out one with merge --ff-only, any other by moving its ref
//     (update-ref with its old value: nothing else moved it meanwhile); its working tree is never touched.
//   - diverged: merged as git pull would, if merge-tree --write-tree finds no conflict — the checked-out one with
//     git merge (which refuses when the owner's uncommitted files are in the way: then it waits), any other by writing the
//     merge commit (commit-tree) and moving its ref. A conflict leaves the branch as it is, marked.
//   - its remote branch gone: deleted when every commit of it is in the default branch (its SHA in the log: Restore),
//     else kept and marked. Never the checked-out one.
//   - a branch checked out in another worktree belongs to that worktree: not touched.
// What it did goes to the log (core/db/git.js) — a thing done, or a mark that is new; a run with nothing new writes
// nothing but the repo's last run.
import { git, gitOk, withRepo, onNetwork, firstLine, eachLimited } from "./runner.js";
import { stationRepos, operationOf, worktreeBranches, parseRefs, samePath, forgetLine } from "./state.js";
import { gitHostUp } from "../assistant/gitHost.js";
import { mainline } from "../assistant/atlas/git.js";
import * as store from "../core/db/git.js";
import { getConfig } from "../core/config.js";

const RO = ["--no-optional-locks"];
const LOCAL_FORMAT = ["%(refname)", "%(objectname)", "%(upstream)", "%(upstream:track,nobracket)", "%(HEAD)", "%(committerdate:unix)", "%(subject)", "%(symref)", "%(authorname)"].join("\x1f");
const IN_THE_WAY = /would be overwritten|commit your changes or stash them|untracked working tree files would be/i;
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

// What a sync does (Settings › Work › Git sync, the station's Sync tab).
export function syncSettings(cfg = getConfig()) {
  const c = cfg.gitSync ?? {};
  return {
    enabled: c.enabled !== false, intervalMinutes: Math.max(1, Number(c.intervalMinutes ?? 30)),
    prune: c.prune !== false, fastForward: c.fastForward !== false, mergeDiverged: c.mergeDiverged !== false, deleteGone: c.deleteGone !== false,
  };
}

const remoteRefs = async (repo) => new Set((await gitOk(repo, [...RO, "for-each-ref", "--format=%(refname:short)", "refs/remotes"])).split("\n").filter((r) => r && !r.endsWith("/HEAD")));

// The branches: what each needs, done.
async function syncBranches(repo, opts, ev, marks, prev) {
  const branches = parseRefs(await gitOk(repo, [...RO, "for-each-ref", `--format=${LOCAL_FORMAT}`, "refs/heads"])).local;
  const held = await worktreeBranches(repo);
  let main = null;
  try { main = await mainline(repo); } catch { /* no default branch to measure "merged" against: gone branches are kept */ }
  // A mark that the last run set already goes to the log no more; it stays on the branch.
  const mark = (branch, kind, detail) => {
    marks.push({ branch, kind, detail });
    if (prev.get(branch)?.kind !== kind) ev(kind === "gone" ? "kept" : kind === "dirty" ? "skip" : "conflict", branch, detail);
  };
  for (const b of branches) {
    if (!b.upstream) continue;
    const where = held.get(b.name);
    if (where && !samePath(where, repo)) continue; // another worktree's
    const here = !!where;
    if (b.gone) {
      if (!opts.deleteGone) { mark(b.name, "gone", "its remote branch is gone"); continue; }
      if (here) { mark(b.name, "gone", "its remote branch is gone; checked out, so kept"); continue; }
      if (!main) { mark(b.name, "gone", "its remote branch is gone; kept: the default branch is unclear"); continue; }
      if ((await git(repo, ["merge-base", "--is-ancestor", b.sha, main])).code === 0) {
        await gitOk(repo, ["branch", "-D", b.name]);
        ev("deleted", b.name, `merged into ${main}, its remote branch is gone`, b.sha);
      } else {
        const n = Number(await gitOk(repo, [...RO, "rev-list", "--count", `${main}..${b.sha}`]));
        mark(b.name, "gone", `its remote branch is gone; ${plural(n, "commit")} not in ${main}: kept`);
      }
      continue;
    }
    if (!b.behind) continue;
    const upSha = await gitOk(repo, [...RO, "rev-parse", `refs/remotes/${b.upstream}`]);
    if (!b.ahead) {
      if (!opts.fastForward) continue;
      if (here) {
        const r = await git(repo, ["merge", "--ff-only", "--quiet", upSha]);
        if (r.ok) ev("ff", b.name, `fast-forwarded ${plural(b.behind, "commit")}`, upSha);
        else if (IN_THE_WAY.test(r.err)) mark(b.name, "dirty", `${plural(b.behind, "commit")} to pull; your uncommitted changes are in the way`);
        else ev("error", b.name, firstLine(r.err));
      } else {
        await gitOk(repo, ["update-ref", "-m", "sync: fast-forward", `refs/heads/${b.name}`, upSha, b.sha]);
        ev("ff", b.name, `fast-forwarded ${plural(b.behind, "commit")}`, upSha);
      }
      continue;
    }
    if (!opts.mergeDiverged) continue;
    // Diverged: whether it merges cleanly, asked without touching anything.
    const mt = await git(repo, ["merge-tree", "--write-tree", "--name-only", "--no-messages", b.sha, upSha]);
    if (mt.code === 1) {
      const files = mt.out.split("\n").slice(1).filter(Boolean);
      mark(b.name, "conflict", `merging ${b.upstream} conflicts in ${plural(files.length, "file")}${files.length ? ` (${files.slice(0, 3).join(", ")}${files.length > 3 ? ", …" : ""})` : ""}`);
      continue;
    }
    if (!mt.ok) { ev("error", b.name, `merge-tree: ${firstLine(mt.err)}`); continue; }
    const message = `Merge remote-tracking branch '${b.upstream}' into ${b.name}`;
    if (here) {
      const r = await git(repo, ["merge", "--no-edit", "--quiet", "-m", message, upSha]);
      if (r.ok) ev("merge", b.name, `merged ${b.upstream} (${plural(b.behind, "commit")})`, await gitOk(repo, [...RO, "rev-parse", "HEAD"]));
      else if (IN_THE_WAY.test(r.err)) mark(b.name, "dirty", `${b.upstream} would merge cleanly; your uncommitted changes are in the way`);
      else ev("error", b.name, firstLine(r.err));
    } else {
      const commit = await gitOk(repo, ["commit-tree", mt.out.split("\n")[0], "-p", b.sha, "-p", upSha, "-m", message]);
      await gitOk(repo, ["update-ref", "-m", "sync: merge", `refs/heads/${b.name}`, commit, b.sha]);
      ev("merge", b.name, `merged ${b.upstream} (${plural(b.behind, "commit")})`, commit);
    }
  }
}

// One repo's run: { repo, state: ok | left | skipped | error, note, events }.
export async function syncRepo(repo, opts = syncSettings(), { hostUp = gitHostUp } = {}) {
  const runAt = new Date().toISOString(), events = [], marks = [];
  const ev = (kind, branch, detail, sha = null) => events.push({ runAt, repo, kind, branch, detail, sha });
  const last = store.repoSync(repo);
  let state = "ok", note = null, branchesRead = false;
  // A skip goes to the log when its reason is new (a host down all evening is one line, not one a run).
  const skip = (why) => { state = "skipped"; note = why; if (last.lastState !== "skipped" || last.lastNote !== why) ev("skip", null, why); };
  try {
    await withRepo(repo, async () => {
      const op = operationOf(repo);
      if (op) return skip(`a ${op} is under way`);
      if (!(await gitOk(repo, [...RO, "remote"]))) { state = "skipped"; note = "no remote"; return; }
      const host = await hostUp(repo).catch((e) => ({ up: false, host: null, why: e.message }));
      if (!host.up) return skip(`${host.host ?? "the remote"} does not answer${host.why ? `: ${host.why}` : ""}`);
      const before = await remoteRefs(repo);
      const f = await onNetwork(() => git(repo, ["fetch", "--all", ...(opts.prune ? ["--prune"] : []), "--quiet"], { timeout: 180_000 }));
      if (!f.ok) { state = "error"; note = `fetch: ${firstLine(f.err)}`; ev("error", null, note); return; }
      const after = await remoteRefs(repo);
      const pruned = [...before].filter((r) => !after.has(r));
      if (pruned.length) ev("prune", null, `pruned ${pruned.join(", ")}`);
      const prev = new Map(store.branchMarks(repo).map((m) => [m.branch, m]));
      await syncBranches(repo, opts, ev, marks, prev);
      branchesRead = true;
    });
  } catch (e) { state = "error"; note = e.message; ev("error", null, e.message); }
  if (branchesRead) {
    store.setBranchMarks(repo, marks, runAt);
    if (state === "ok" && marks.some((m) => m.kind !== "gone")) { state = "left"; note = `${plural(marks.filter((m) => m.kind !== "gone").length, "branch")} left as it is`; }
  }
  if (events.length) store.addSyncEvents(events);
  store.setRepoSync(repo, { lastRunAt: runAt, lastState: state, lastNote: note });
  if (events.length) forgetLine(repo);
  return { repo, state, note, events };
}

// Every repo whose turn it is (its own interval, else the station's), three at a time; force: all of them now (Run
// now), only: one repo. One pass at a time: a second asks for the one under way.
let running = null; // { startedAt, total, done, promise }
export function syncProgress() { return running && { startedAt: running.startedAt, total: running.total, done: running.done }; }
export function syncDue({ force = false, only = null, now = Date.now(), repos = stationRepos(), run = syncRepo } = {}) {
  if (running) return running.promise;
  const opts = syncSettings();
  if (!opts.enabled && !force) return Promise.resolve([]);
  const each = store.allRepoSync();
  const due = repos.filter((r) => {
    if (only) return r.path.toLowerCase() === String(only).replace(/\\/g, "/").toLowerCase();
    const s = each.get(store.repoKey(r.path)) ?? { enabled: true };
    if (!s.enabled) return false;
    if (force) return true;
    const every = (s.intervalMinutes ?? opts.intervalMinutes) * 60_000;
    return !s.lastRunAt || now - Date.parse(s.lastRunAt) >= every - 30_000;
  });
  if (!due.length) return Promise.resolve([]);
  const pass = { startedAt: new Date(now).toISOString(), total: due.length, done: 0 };
  pass.promise = eachLimited(due, 3, async (r) => { try { return await run(r.path, opts); } finally { pass.done++; } })
    .finally(() => { running = null; });
  running = pass;
  return pass.promise;
}

// A branch the sync deleted, back at its SHA (the event's).
export async function restoreBranch(repo, eventId) {
  const e = store.syncEvent(eventId);
  if (!e || e.kind !== "deleted" || e.repo !== store.repoKey(repo)) throw Object.assign(new Error("no such deleted branch"), { status: 404 });
  await withRepo(repo, () => gitOk(repo, ["branch", e.branch, e.sha]));
  store.addSyncEvents([{ runAt: new Date().toISOString(), repo, kind: "restored", branch: e.branch, sha: e.sha, detail: `restored at ${e.sha.slice(0, 7)}` }]);
  return { branch: e.branch, sha: e.sha };
}
