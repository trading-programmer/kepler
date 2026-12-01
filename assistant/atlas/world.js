// The world the atlas learns on: the owner's chosen repos at their mainline, every
// commit of their history, and the structural unit every path lands on.

import { NOISE } from "./anatomy.js";
import { mainline, readCommits, repoDirs, repoFiles, revParse } from "./git.js";
import { Structure } from "./structure.js";

// A commit touching more files than this is a sweep (rename, format, upgrade):
// it co-activates everything and says nothing.
export const SWEEP_FILES = 100;

// Release bookkeeping: a changelog, a version file, commitizen's and bump tools' state. A commit touching nothing else
// (noise aside) is a version bump.
export const BOOKKEEPING = /(^|\/)((CHANGELOG|CHANGES)(\.(md|txt|rst|adoc))?|\.?cz\.(ya?ml|toml|json)|\.bumpversion\.cfg|\.release-please-manifest\.json|VERSION|version\.txt)$/i;

// Why a commit says nothing about how the code changes, or null: a bot's (GitHub's apps carry "[bot]" in name and
// mail; `bots` the mails or names the owner adds, lower case), or a release's bookkeeping alone. On 2026-12-01 a
// monitoring repo's version bumps by github-actions[bot] made its root the atlas's busiest unit (36 commits that week).
export function leftOut(commit, bots = new Set()) {
  const name = String(commit.authorName ?? "").toLowerCase();
  if (commit.author.includes("[bot]") || name.includes("[bot]") || bots.has(commit.author) || bots.has(name)) return "bot";
  const paths = commit.files.filter((p) => !NOISE.test(p));
  return paths.length && paths.every((p) => BOOKKEEPING.test(p)) ? "bookkeeping" : null;
}

export class World {
  constructor(repos, files, commits, structure) {
    this.repos = repos;          // repo → { cwd, ref, head }
    this.files = files;          // repo → Set of paths at the mainline
    this.commits = commits;      // repo by repo, newest first within a repo
    this.structure = structure;
    this.units = new Map();      // key → unit, for every unit a path landed on
    this.cache = new Map();
    this.leftOut = {};           // reason → commits left out (loadWorld's leaveOut)
  }

  unitOf(repo, path) {
    const k = `${repo}\0${path}`;
    let u = this.cache.get(k);
    if (!u) {
      u = this.structure.unitOf(repo, path);
      this.cache.set(k, u);
      if (!this.units.has(u.key)) this.units.set(u.key, u);
    }
    return u;
  }

  // Unit keys a commit hits, or null for a commit that is empty after noise or a sweep.
  hits(commit) {
    const paths = commit.files.filter((p) => !NOISE.test(p));
    if (!paths.length || paths.length > SWEEP_FILES) return null;
    return new Set(paths.map((p) => this.unitOf(commit.repo, p).key));
  }

  // Unit keys a commit changed, a sweep too (null when only noise): a sweep teaches nothing about what belongs
  // together, but it changed its units, for its tickets and its author — else a unit made in one big PR would stand at
  // "0 commits, last never".
  touched(commit) {
    const paths = commit.files.filter((p) => !NOISE.test(p));
    return paths.length ? new Set(paths.map((p) => this.unitOf(commit.repo, p).key)) : null;
  }

  order(key) {
    return this.units.get(key)?.order ?? key;
  }

  name(key) {
    const u = this.units.get(key);
    return u ? this.structure.name(u.repo, u.kind, u.path) : key;
  }
}

// root: the directory holding the repos; repoNames in the order the world lists them, a group { root, repos } of them
// under a root of its own (git.js repoDirs). leaveOut(commit): why a commit stays out of the world (leftOut), or null —
// none without it (the reference's world, test/atlas/golden.test.js). What it left out is counted by reason
// (world.leftOut); their paths still shape the units.
export async function loadWorld(root, repoNames, { leaveOut = null } = {}) {
  const repos = {}, files = {}, every = {}, commits = [], left = {};
  for (const [repo, cwd] of repoDirs(root, repoNames)) {
    const ref = await mainline(cwd);
    repos[repo] = { cwd, ref, head: await revParse(cwd, ref) };
    files[repo] = new Set(await repoFiles(cwd, ref));
    every[repo] = new Set(files[repo]);
  }
  for (const repo of Object.keys(repos)) {
    const cs = await readCommits(repos[repo].cwd, repo, repos[repo].ref);
    for (const c of cs) {
      for (const p of c.files) every[repo].add(p);
      const why = leaveOut?.(c);
      if (why) left[why] = (left[why] ?? 0) + 1;
      else commits.push(c);
    }
  }
  const world = new World(repos, files, commits, new Structure(every));
  Object.assign(world.leftOut, left);
  return world;
}
