import fs from "fs";
import path from "path";
import { execFile as execFileCb } from "child_process";
import { promisify } from "util";
const execFile = promisify(execFileCb);
import { insertGitEventsTx, readGitEventsSince } from "../core/db.js";
import { requestProactiveCheck } from "../assistant/proactiveTriggers.js";
import { listRepos } from "./repoRegistry.js";

const STATE_FILE = path.resolve("data/gitActivity.state.json");

// Discover repos under configured roots. A root is either a git repo itself,
// or a directory whose immediate children are git repos.
export function discoverRepos(roots) {
  const repos = [];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    if (fs.existsSync(path.join(root, ".git"))) {
      repos.push({ name: path.basename(root), path: root });
      continue;
    }
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const repoPath = path.join(root, entry.name);
      if (fs.existsSync(path.join(repoPath, ".git"))) {
        repos.push({ name: entry.name, path: repoPath });
      }
    }
  }
  return repos;
}

function loadState() {
  if (!fs.existsSync(STATE_FILE)) return { repos: {} };
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, "utf-8"));
  } catch {
    return { repos: {} };
  }
}

function saveState(state) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), "utf-8");
}

// Parse `git log` output into structured commits.
// Format: <hash>\x1f<isoDate>\x1f<author>\x1f<email>\x1f<subject>\x1f<refnames>
const LOG_FORMAT = "%H%x1f%aI%x1f%an%x1f%ae%x1f%s%x1f%d";

async function fetchQuiet(repo) {
  try {
    await execFile("git", ["-C", repo.path, "fetch", "--all", "--quiet"], { encoding: "utf-8", timeout: 30_000 });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: fetchReason(e) };
  }
}

// What a failed fetch says, without git's command line and its advice: a host that is down fails every repo on it the
// same way, and collectGitActivity logs that once rather than once per repo.
export function fetchReason(e) {
  const lines = String(e.stderr || e.message || "").split("\n").map((l) => l.trim()).filter(Boolean)
    .filter((l) => !l.startsWith("Command failed:") && !/^(fatal: Could not read from remote repository|Please make sure you have the correct access rights|and the repository exists)/.test(l));
  return lines[0] ?? (e.killed ? "timed out" : String(e.message ?? "").split("\n")[0]);
}

async function collectRepoCommits(repo, sinceIso) {
  const fetchResult = await fetchQuiet(repo);
  const args = [
    "-C", repo.path,
    "log",
    "--all",
    `--since=${sinceIso}`,
    `--pretty=format:${LOG_FORMAT}`,
    "--no-merges",
    "--shortstat",
  ];
  let raw;
  try {
    const { stdout } = await execFile("git", args, { encoding: "utf-8", maxBuffer: 10_000_000 });
    raw = stdout;
  } catch (e) {
    console.warn(`[gitActivity] ${repo.name}: ${e.message}`);
    return { events: [], fetchOk: fetchResult.ok, fetchError: fetchResult.error };
  }
  if (!raw.trim()) return { events: [], fetchOk: fetchResult.ok, fetchError: fetchResult.error };

  const events = [];
  const blocks = raw.split(/\n(?=[0-9a-f]{40}\x1f)/);
  for (const block of blocks) {
    const [headLine, ...rest] = block.split("\n");
    const [hash, date, author, authorEmail, subject, refs] = headLine.split("\x1f");
    if (!hash) continue;
    const statLine = rest.find(l => /\d+ (file|insertion|deletion)/.test(l)) ?? "";
    const filesMatch = statLine.match(/(\d+) files? changed/);
    const addMatch = statLine.match(/(\d+) insertions?/);
    const delMatch = statLine.match(/(\d+) deletions?/);
    events.push({
      type: "git-commit",
      // UTC, as every query compares it: the author's own offset (+02:00, +05:30) made the string windows hours off.
      ts: new Date(date).toISOString(),
      repo: repo.name,
      hash: hash.slice(0, 10),
      author,
      authorEmail: (authorEmail || "").trim().toLowerCase() || null,
      subject,
      refs: (refs || "").replace(/^\s*\(|\)\s*$/g, "").trim() || null,
      files: filesMatch ? parseInt(filesMatch[1]) : 0,
      insertions: addMatch ? parseInt(addMatch[1]) : 0,
      deletions: delMatch ? parseInt(delMatch[1]) : 0,
      collectedAt: new Date().toISOString(),
    });
  }
  return { events, fetchOk: fetchResult.ok, fetchError: fetchResult.error };
}

// One line per cause for the repos whose fetch failed in a run.
export function fetchFailureLines(failed) {
  return [...failed].map(([why, names]) =>
    `[gitActivity] fetch failed in ${names.length} repo${names.length > 1 ? "s" : ""} (${names.slice(0, 6).join(", ")}${names.length > 6 ? ", …" : ""}): ${why}`);
}

// Floor on the lookback window. A flaky fetch on day N silently advances the
// watermark; without this floor commits visible to git only on day N+1 would
// never re-enter the scan. INSERT OR IGNORE on UNIQUE(repo, hash) makes the
// wider window idempotent.
const MIN_LOOKBACK_DAYS_DEFAULT = 14;

export async function collectGitActivity(config, opts = {}) {
  if (config.gitActivity && !config.gitActivity.enabled) {
    return { repoCount: 0, newEvents: 0, fetchFailures: [] };
  }

  const roots = config.gitActivity?.roots ?? [];
  const lookbackHours = config.gitActivity?.lookbackHoursOnFirstRun ?? 72;
  const overlapMinutes = config.gitActivity?.overlapMinutes ?? 30;
  const minLookbackDays = config.gitActivity?.minLookbackDays ?? MIN_LOOKBACK_DAYS_DEFAULT;
  const excludeRepos = new Set(config.gitActivity?.excludeRepos ?? []);
  const sinceOverride = opts.sinceOverride ?? null;
  // gitActivity.roots when set, else every repo under the workspace's repo folders (a worktree shares its repo's history).
  const found = roots.length ? discoverRepos(roots) : listRepos().filter(r => !r.worktreeOf);
  const repos = found.filter(r => !excludeRepos.has(r.name));
  const state = loadState();

  let totalNew = 0;
  const fetchFailures = [];
  const failed = new Map(); // what a failed fetch said -> the repos it said it for
  const nowIso = new Date().toISOString();
  const floorIso = new Date(Date.now() - minLookbackDays * 24 * 3600 * 1000).toISOString();

  for (const repo of repos) {
    const last = state.repos[repo.name]?.lastSeen;
    let since;
    if (sinceOverride) {
      since = sinceOverride;
    } else {
      const watermark = last
        ? new Date(new Date(last).getTime() - overlapMinutes * 60 * 1000).toISOString()
        : new Date(Date.now() - lookbackHours * 3600 * 1000).toISOString();
      since = watermark < floorIso ? watermark : floorIso;
    }

    const { events, fetchOk, fetchError } = await collectRepoCommits(repo, since);
    if (!fetchOk) {
      fetchFailures.push(repo.name);
      failed.set(fetchError, [...(failed.get(fetchError) ?? []), repo.name]);
    }
    if (events.length) {
      totalNew += insertGitEventsTx(events);
    }
    state.repos[repo.name] = { lastSeen: nowIso };
  }

  saveState(state);
  for (const line of fetchFailureLines(failed)) console.warn(line);
  if (totalNew > 0) requestProactiveCheck({ source: "git" });
  return { repoCount: repos.length, newEvents: totalNew, fetchFailures };
}

export function readRecentEvents({ hours = 48, limit = 500 } = {}) {
  const cutoff = new Date(Date.now() - hours * 3600 * 1000).toISOString();
  return readGitEventsSince(cutoff, limit);
}
