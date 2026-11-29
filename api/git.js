// api/git.js — the Git station's routes (git/). A repo goes by its path, and only one of the
// station's (git/state.js knownRepo). A write answers when git is done; git's refusal comes back as a 409 with its word.
import { Router } from "express";
import { stationRepos, knownRepo, cachedSummaries, detail, compare, forgetLine, sharedReads } from "../git/state.js";
import * as ops from "../git/ops.js";
import { refName } from "../git/ops.js";
import { syncDue, syncProgress, syncSettings, restoreBranch } from "../git/sync.js";
import { goneBranches, deleteGone } from "../git/cleanup.js";
import { log, commit, fileDiff } from "../git/history.js";
import * as worktrees from "../git/worktrees.js";
import * as changes from "../git/changes.js";
import * as adv from "../git/advanced.js";
import { syncEvents, branchMarks, allRepoSync, repoSync, setRepoSync, repoKey } from "../core/db/git.js";
import { patchConfig } from "../core/config.js";

const handle = (fn) => async (req, res) => {
  try { res.json(await fn(req)); }
  catch (e) { res.status(e.status ?? 500).json({ error: e.message, ...(e.unmerged && { unmerged: true }), ...(e.dirty && { dirty: e.dirty }) }); }
};
const repoOf = (req) => knownRepo(req.query.path ?? req.body?.path).path;
const SYNC_KEYS = ["enabled", "intervalMinutes", "prune", "fastForward", "mergeDiverged", "deleteGone"];

export default function createGitRouter() {
  const router = Router();
  // A repo up close is read once for all who ask at once (git/state.js sharedReads); a write to it — any POST naming
  // it — drops that read when it is done, so the next ask sees what it changed.
  const details = sharedReads();
  const detailKey = (p) => String(p ?? "").replace(/\\/g, "/").toLowerCase();
  router.use((req, res, next) => {
    if (req.method === "POST" && req.body?.path) res.on("finish", () => details.forget(detailKey(req.body.path)));
    next();
  });

  // Every repo's line as last read (git/state.js cachedSummaries: at once; reading: the old ones are read behind it),
  // with its sync's last run.
  router.get("/git/repos", handle(async () => {
    const each = allRepoSync();
    const { lines, reading } = cachedSummaries(stationRepos());
    return { repos: lines.map((l) => ({ ...l, sync: each.get(repoKey(l.path)) ?? repoSync(l.path) })), reading, sync: { ...syncSettings(), progress: syncProgress() } };
  }));
  // One repo up close: its refs, the marks the sync left on its branches, its sync.
  router.get("/git/repo", handle(async (req) => {
    const r = knownRepo(req.query.path);
    return details.read(detailKey(r.path), async () => ({ ...(await detail(r)), marks: branchMarks(r.path), sync: repoSync(r.path) }));
  }));
  router.get("/git/compare", handle(async (req) => compare(repoOf(req), refName(req.query.a, "ref"), refName(req.query.b, "ref"))));

  // History (git/history.js): a page of commits (ref HEAD | all | a ref; q: a search), one commit, one file's diff.
  router.get("/git/log", handle(async (req) => log(repoOf(req), { ref: req.query.ref || "HEAD", skip: req.query.skip, limit: req.query.limit, firstParent: req.query.firstParent === "1", q: req.query.q })));
  router.get("/git/commit", handle(async (req) => commit(repoOf(req), req.query.sha)));
  router.get("/git/commit/diff", handle(async (req) => fileDiff(repoOf(req), req.query.sha, String(req.query.file ?? ""), req.query.oldPath ? String(req.query.oldPath) : null)));

  // Changes (git/changes.js): the working tree and the index, a file's diff, files or one hunk staged, unstaged or
  // discarded, a commit (amend; push after it).
  const files = (req) => (Array.isArray(req.body.files) ? req.body.files.map(String) : []);
  router.get("/git/changes", handle(async (req) => changes.changes(repoOf(req))));
  router.get("/git/changes/diff", handle(async (req) => changes.changeDiff(repoOf(req), String(req.query.file ?? ""), { staged: req.query.staged === "1", untracked: req.query.untracked === "1" })));
  router.post("/git/changes/stage", handle(async (req) => { await changes.stageFiles(repoOf(req), files(req), { all: !!req.body.all }); return { ok: true }; }));
  router.post("/git/changes/unstage", handle(async (req) => { await changes.unstageFiles(repoOf(req), files(req), { all: !!req.body.all }); return { ok: true }; }));
  router.post("/git/changes/discard", handle(async (req) => changes.discardFiles(repoOf(req), files(req))));
  router.post("/git/changes/hunk", handle(async (req) => changes.applyHunk(repoOf(req), String(req.body.file ?? ""), { action: req.body.action, index: req.body.index, text: req.body.text })));
  router.post("/git/changes/commit", handle(async (req) => changes.commit(repoOf(req), req.body.message, { amend: !!req.body.amend, andPush: !!req.body.push })));

  // Phase 4 (git/advanced.js): merge, rebase, cherry-pick, revert (a conflict leaves it under way: { conflicts }), the
  // operation under way continued, aborted or skipped, reset, a commit checked out alone, stashes, tags.
  router.post("/git/merge", handle(async (req) => adv.merge(repoOf(req), req.body.ref, { noFf: !!req.body.noFf })));
  router.post("/git/rebase", handle(async (req) => adv.rebase(repoOf(req), req.body.onto)));
  router.post("/git/cherry-pick", handle(async (req) => adv.cherryPick(repoOf(req), req.body.sha)));
  router.post("/git/revert", handle(async (req) => adv.revert(repoOf(req), req.body.sha)));
  router.post("/git/operation", handle(async (req) => adv.operation(repoOf(req), req.body.action)));
  router.post("/git/reset", handle(async (req) => adv.reset(repoOf(req), req.body.sha, req.body.mode)));
  router.post("/git/detach", handle(async (req) => { await adv.detach(repoOf(req), req.body.sha); return { ok: true }; }));
  router.get("/git/stashes", handle(async (req) => ({ stashes: await adv.stashes(repoOf(req)) })));
  router.get("/git/stash/files", handle(async (req) => ({ files: await adv.stashFiles(repoOf(req), req.query.ref) })));
  router.get("/git/stash/diff", handle(async (req) => adv.stashDiff(repoOf(req), req.query.ref, req.query.file)));
  router.post("/git/stash", handle(async (req) => { await adv.stashPush(repoOf(req), { message: req.body.message ?? "", untracked: !!req.body.untracked }); return { ok: true }; }));
  router.post("/git/stash/apply", handle(async (req) => adv.stashApply(repoOf(req), req.body.ref, { pop: !!req.body.pop })));
  router.post("/git/stash/drop", handle(async (req) => adv.stashDrop(repoOf(req), req.body.ref)));
  router.post("/git/tag", handle(async (req) => { await adv.tagCreate(repoOf(req), req.body.name, { sha: req.body.sha || null, message: req.body.message ?? "" }); return { ok: true }; }));
  router.post("/git/tag/delete", handle(async (req) => adv.tagDelete(repoOf(req), req.body.name)));
  router.post("/git/tag/push", handle(async (req) => { await adv.tagPush(repoOf(req), req.body.name, { remote: req.body.remote || "origin", del: !!req.body.delete }); return { ok: true }; }));

  router.post("/git/fetch", handle(async (req) => { await ops.fetch(repoOf(req)); return { ok: true }; }));
  router.post("/git/pull", handle(async (req) => { await ops.pull(repoOf(req)); return { ok: true }; }));
  router.post("/git/push", handle(async (req) => { await ops.push(repoOf(req)); return { ok: true }; }));
  router.post("/git/checkout", handle(async (req) => { await ops.checkout(repoOf(req), req.body.ref); return { ok: true }; }));
  router.post("/git/branch", handle(async (req) => { await ops.createBranch(repoOf(req), req.body.name, req.body.from || null, { checkout: !!req.body.checkout }); return { ok: true }; }));
  router.post("/git/branch/delete", handle(async (req) => ops.deleteBranch(repoOf(req), req.body.name, { force: !!req.body.force })));
  // Clean up gone branches (git/cleanup.js): the ones whose remote is gone and whose changes are all in a main line,
  // listed with the ones kept and why; then the ones picked deleted (each checked again).
  router.get("/git/gone", handle(async (req) => goneBranches(repoOf(req))));
  router.post("/git/gone/delete", handle(async (req) => {
    const path = repoOf(req);
    const branches = (Array.isArray(req.body.branches) ? req.body.branches : []).map((b) => ({ branch: refName(b.branch), sha: b.sha ? String(b.sha) : null }));
    const r = await deleteGone(path, branches);
    forgetLine(path);
    return r;
  }));
  // Worktrees (git/worktrees.js): drop the ones whose folder is gone, remove one (force: its uncommitted files too), unlock.
  router.post("/git/worktree/prune", handle(async (req) => worktrees.prune(repoOf(req))));
  router.post("/git/worktree/remove", handle(async (req) => worktrees.remove(repoOf(req), String(req.body.worktree ?? ""), { force: !!req.body.force })));
  router.post("/git/worktree/unlock", handle(async (req) => worktrees.unlock(repoOf(req), String(req.body.worktree ?? ""))));
  router.post("/git/remote-branch/delete", handle(async (req) => { await ops.deleteRemoteBranch(repoOf(req), req.body.remote, req.body.name); return { ok: true }; }));

  // The sync: its settings (they are Settings' too), its log, a run now (all repos, or one), a repo's switch, Restore.
  router.get("/git/sync", handle(async (req) => {
    const path = req.query.path ? knownRepo(req.query.path).path : null;
    return { settings: syncSettings(), progress: syncProgress(), events: syncEvents({ repo: path, limit: Number(req.query.limit) || 200 }) };
  }));
  router.put("/git/sync/settings", handle(async (req) => {
    const patch = Object.fromEntries(Object.entries(req.body ?? {}).filter(([k]) => SYNC_KEYS.includes(k)));
    if ("intervalMinutes" in patch && !(Number(patch.intervalMinutes) >= 1)) throw Object.assign(new Error("intervalMinutes: 1 or more"), { status: 400 });
    patchConfig({ gitSync: patch });
    return syncSettings();
  }));
  router.post("/git/sync/run", handle(async (req) => {
    const only = req.body?.path ? knownRepo(req.body.path).path : null;
    if (syncProgress()) throw Object.assign(new Error("a sync is under way"), { status: 409 });
    syncDue({ force: true, only }).catch((e) => console.warn(`[git-sync] run failed: ${e.message}`));
    return { progress: syncProgress() };
  }));
  router.put("/git/sync/repo", handle(async (req) => {
    const path = repoOf(req);
    const patch = {};
    if ("enabled" in req.body) patch.enabled = !!req.body.enabled;
    if ("intervalMinutes" in req.body) patch.intervalMinutes = req.body.intervalMinutes == null ? null : Math.max(1, Number(req.body.intervalMinutes));
    return setRepoSync(path, patch);
  }));
  router.post("/git/sync/restore", handle(async (req) => restoreBranch(repoOf(req), Number(req.body.event))));

  return router;
}
