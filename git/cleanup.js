// git/cleanup.js — "Clean up gone branches" in the Git station: every local branch whose remote is gone and that has no
// open changes, deleted in one click. The sync deletes a gone branch only when its commits are in the default branch by
// ancestry; most that stay were squash-merged, or merged into dev, not the default branch. So here a gone branch has no
// open changes when merging it into one of the repo's main lines — origin/HEAD, main, master, dev, develop — would
// change nothing (merge-tree --write-tree, nothing touched). A checked-out one, here or in another worktree, stays. Each deletion goes to the
// sync's log with its SHA: Restore brings it back.
import { git, gitOk, withRepo, eachLimited } from "./runner.js";
import { worktreeBranches, parseRefs } from "./state.js";
import { addSyncEvents, clearBranchMark } from "../core/db/git.js";

const RO = ["--no-optional-locks"];
const LOCAL_FORMAT = ["%(refname)", "%(objectname)", "%(upstream)", "%(upstream:track,nobracket)", "%(HEAD)", "%(committerdate:unix)", "%(subject)", "%(symref)", "%(authorname)"].join("\x1f");
const LINES = ["main", "master", "dev", "develop"];

// The remote's main lines that exist: its HEAD's branch first.
async function mainLines(repo) {
  const head = (await git(repo, [...RO, "symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD"])).out;
  const all = (await gitOk(repo, [...RO, "for-each-ref", "--format=%(refname:short)", "refs/remotes/origin"])).split("\n");
  return [...new Set([head, ...LINES.map((l) => `origin/${l}`).filter((r) => all.includes(r))].filter(Boolean))];
}

// Where a branch's changes already are: the first main line it is in by ancestry, or that merging it into would not
// change; null when it brings something to every one of them.
async function landedIn(repo, sha, lines, trees) {
  for (const line of lines) if ((await git(repo, ["merge-base", "--is-ancestor", sha, line])).code === 0) return line;
  for (const line of lines) {
    const mt = await git(repo, ["merge-tree", "--write-tree", "--no-messages", line, sha]);
    if (mt.code === 0 && mt.out.split("\n")[0] === trees.get(line)) return line;
  }
  return null;
}

// { lines, deletable: [{ branch, sha, into }], kept: [{ branch, why }] } — every local branch whose remote is gone.
export async function goneBranches(repo) {
  const gone = parseRefs(await gitOk(repo, [...RO, "for-each-ref", `--format=${LOCAL_FORMAT}`, "refs/heads"])).local.filter((b) => b.gone);
  if (!gone.length) return { lines: [], deletable: [], kept: [] };
  const [held, lines] = await Promise.all([worktreeBranches(repo), mainLines(repo)]);
  const trees = new Map(await Promise.all(lines.map(async (l) => [l, await gitOk(repo, [...RO, "rev-parse", `${l}^{tree}`])])));
  const deletable = [], kept = [];
  await eachLimited(gone, 3, async (b) => {
    if (held.has(b.name)) { kept.push({ branch: b.name, why: `checked out in ${held.get(b.name)}` }); return; }
    const into = await landedIn(repo, b.sha, lines, trees);
    if (into) deletable.push({ branch: b.name, sha: b.sha, into });
    else kept.push({ branch: b.name, why: `has changes that are in none of ${lines.join(", ") || "its remote's main lines"}` });
  });
  const byName = (a, b) => a.branch.localeCompare(b.branch);
  return { lines, deletable: deletable.sort(byName), kept: kept.sort(byName) };
}

// The ones asked for deleted — each checked again (still gone, still nothing open, not checked out, at the SHA the
// page saw): what changed meanwhile stays. Answers { deleted, skipped }.
export function deleteGone(repo, branches) {
  return withRepo(repo, async () => {
    const now = await goneBranches(repo);
    const ok = new Map(now.deletable.map((d) => [d.branch, d]));
    const deleted = [], skipped = [];
    for (const want of branches) {
      const d = ok.get(want.branch);
      if (!d || (want.sha && want.sha !== d.sha)) { skipped.push({ branch: want.branch, why: "changed since it was listed" }); continue; }
      await gitOk(repo, ["branch", "-D", d.branch]);
      clearBranchMark(repo, d.branch);
      deleted.push(d);
    }
    const runAt = new Date().toISOString();
    if (deleted.length) addSyncEvents(deleted.map((d) => ({ runAt, repo, kind: "deleted", branch: d.branch, sha: d.sha, detail: `cleaned up: its remote branch is gone, its changes are in ${d.into}` })));
    return { deleted, skipped };
  });
}
