// work/github.js — the GitHub Actions client: list runs, pull the failure out of the logs, re-run. github.com or GitHub
// Enterprise Server (the github plugin's API URL), the token from GH_TOKEN or GITHUB_TOKEN.
//
// Logs: the per-job text endpoint instead of the run's ZIP — it returns only the job that failed, needs no unzip, and
// the "##[error]" lines are exactly where the cause is written.

import axios from "axios";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { isOwner } from "../core/identity.js";
import { settings } from "../plugins/github/settings.js";

const execFileP = promisify(execFile);

// The REST API's address. An Enterprise host given without its API path (https://github.example.com) gets /api/v3.
export function apiUrl() {
  const url = String(settings().apiUrl || "https://api.github.com").trim().replace(/\/+$/, "");
  const u = new URL(url);
  return u.host.toLowerCase() !== "api.github.com" && (u.pathname === "/" || u.pathname === "") ? `${u.origin}/api/v3` : url;
}

// The host repositories live on: github.com for its API, else the Enterprise host.
export function webHost() {
  const host = new URL(apiUrl()).host.toLowerCase();
  return host === "api.github.com" ? "github.com" : host;
}

const webUrl = () => (webHost() === "github.com" ? "https://github.com" : apiUrl().replace(/\/api\/v3$/, ""));

// The GitHub CLI's convention: GH_TOKEN, then GITHUB_TOKEN.
function token() {
  return process.env.GH_TOKEN?.trim() || process.env.GITHUB_TOKEN?.trim() || null;
}

export const isConfigured = () => !!token();

async function call(method, path, { data, responseType, timeout = 20_000 } = {}) {
  const t = token();
  if (!t) throw new Error("no GitHub token (GH_TOKEN or GITHUB_TOKEN)");
  const res = await axios({
    method, url: apiUrl() + path, data, responseType, timeout, maxRedirects: 5,
    headers: { Authorization: `Bearer ${t}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
  });
  return res.data;
}

// "owner/name" from a remote's URL when it is on this GitHub host (https, ssh or scp form), else null.
export function repoFromRemote(url, host = webHost()) {
  const m = /^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^/:]+)(?::\d+)?[/:]([^/]+)\/([^/]+?)(?:\.git)?\/?$/i.exec(String(url ?? "").trim());
  return m && m[1].toLowerCase() === host.toLowerCase() ? `${m[2]}/${m[3]}` : null;
}

const remotes = new Map(); // repo path → { url, at }: a remote rarely changes, and a git call per repo per sync is waste
async function originOf(dir) {
  const kept = remotes.get(dir);
  if (kept && Date.now() - kept.at < 3600_000) return kept.url;
  let url = null;
  try { url = (await execFileP("git", ["-C", dir, "config", "--get", "remote.origin.url"], { windowsHide: true, timeout: 10_000 })).stdout.trim(); }
  catch { /* no origin: not one of this host's */ }
  remotes.set(dir, { url, at: Date.now() });
  return url;
}

// The watched repositories as owner/name: the setting, or — empty — the local repositories the owner committed to in
// the last two weeks whose origin is on this GitHub host.
export async function watchedRepos() {
  const set = (settings().repos ?? []).map((r) => String(r).trim()).filter(Boolean);
  for (const r of set) if (!/^[\w.-]+\/[\w.-]+$/.test(r)) throw new Error(`github plugin: "${r}" is no owner/name`);
  if (set.length) return set;
  const { getOwnerRepoScope } = await import("../git/identityResolver.js");
  const { resolveRepo } = await import("../git/repoRegistry.js");
  const out = new Set();
  for (const name of getOwnerRepoScope()) {
    const local = resolveRepo(name);
    const full = local && repoFromRemote(await originOf(local.path));
    if (full) out.add(full);
  }
  return [...out];
}

// "owner/name" as given; a bare name must be one of the watched repositories.
export async function fullName(repo) {
  const r = String(repo ?? "").trim();
  if (r.includes("/")) return r;
  const hits = (await watchedRepos()).filter((w) => w.split("/")[1].toLowerCase() === r.toLowerCase());
  if (hits.length === 1) return hits[0];
  throw new Error(hits.length ? `"${r}" is ${hits.join(" and ")}: name it as owner/name` : `"${r}" is not a watched repository: name it as owner/name`);
}

const repoPath = async (repo) => `/repos/${await fullName(repo)}`;

let me = null;
// The owner's login: the setting, else the token's own user.
export async function getMyLogin() {
  const set = String(settings().login ?? "").trim();
  if (set) return set;
  me ??= (await call("get", "/user")).login;
  return me;
}

// The run as kept in github_runs: repo is the bare name (the morning edition's desks and the watchdog match on it).
function shapeRun(repo, r) {
  return {
    repo: repo.split("/").pop(), id: r.id, name: r.name, status: r.status, conclusion: r.conclusion,
    branch: r.head_branch, event: r.event,
    actor: r.triggering_actor?.login ?? r.actor?.login ?? null,
    createdAt: r.created_at, updatedAt: r.updated_at, url: r.html_url,
    attempt: r.run_attempt ?? 1,
  };
}

export async function listWorkflowRuns(repo, { perPage = 30, status, branch } = {}) {
  const q = new URLSearchParams({ per_page: String(perPage) });
  if (status) q.set("status", status);
  if (branch) q.set("branch", branch);
  const data = await call("get", `${await repoPath(repo)}/actions/runs?${q}`);
  return (data.workflow_runs ?? []).map((r) => shapeRun(repo, r));
}

// "release/*" → a pattern for the whole branch name; * stands for any text.
const branchPattern = (glob) => new RegExp(`^${String(glob).split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);

// A run concerns the owner when they started it (their login, or a name or alias identity knows), or when it ran on a
// shared branch. A colleague's red feature branch is not the owner's problem.
export function isRelevantRun(run, me, branches = settings().branches ?? []) {
  if (run.actor && (run.actor === me || isOwner(run.actor))) return true;
  return branches.some((b) => branchPattern(b).test(run.branch ?? ""));
}

const stripTs = (l) => l.replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z\s?/, "");

// Failed jobs of a run with the failing step, the ##[error] lines and a log tail; all jobs when none is marked failed.
export async function getRunLogs(repo, runId, { tailLines = 200 } = {}) {
  const base = await repoPath(repo);
  const jobs = (await call("get", `${base}/actions/runs/${runId}/jobs?per_page=50`)).jobs ?? [];
  const failed = jobs.filter((j) => j.conclusion === "failure");
  const pick = (failed.length ? failed : jobs).slice(0, 3);
  const out = [];
  for (const j of pick) {
    let text = "";
    try { text = String(await call("get", `${base}/actions/jobs/${j.id}/logs`, { responseType: "text", timeout: 40_000 })); }
    catch (e) { text = `(log unavailable: ${e.response?.status ?? e.message})`; }
    const lines = text.split(/\r?\n/).map(stripTs).filter(Boolean);
    out.push({
      job: j.name,
      conclusion: j.conclusion,
      failedStep: j.steps?.find((s) => s.conclusion === "failure")?.name ?? null,
      errors: lines.filter((l) => l.startsWith("##[error]")).map((l) => l.slice(9).trim()).slice(-5),
      tail: lines.slice(-tailLines).join("\n"),
      url: j.html_url,
    });
  }
  return out;
}

// Whether a failed run never ran because GitHub had no machine for it (often so for a Mac): it gives the jobs up after a
// quarter of an hour without a step and counts the run as failed all the same. Said only when no job of it ran at all and
// GitHub itself gives that reason for each: a run stopped by hand looks the same but for the words, and a deployment that
// got no machine after green tests is missing.
const NOT_ACQUIRED = /not acquired by Runner/i;
export async function neverRan(repo, runId) {
  const base = await repoPath(repo), { jobs = [], total_count: all = jobs.length } = await call("get", `${base}/actions/runs/${runId}/jobs?per_page=100`);
  const waited = jobs.filter((j) => j.conclusion !== "skipped");
  if (!waited.length || all > jobs.length || waited.some((j) => j.conclusion !== "cancelled" || j.steps?.length)) return false;
  for (const j of waited) if (!(await call("get", `${base}/check-runs/${j.id}/annotations`)).some((n) => NOT_ACQUIRED.test(n.message ?? ""))) return false;
  return true;
}

// A compact one-paragraph cause for prompts and the database.
export async function summarizeFailure(repo, runId) {
  const jobs = await getRunLogs(repo, runId, { tailLines: 12 });
  return jobs.map((j) => {
    const cause = j.errors.length ? j.errors.join(" | ") : j.tail.split("\n").slice(-4).join(" | ");
    return `${j.job}${j.failedStep ? ` → step "${j.failedStep}"` : ""}: ${cause}`.slice(0, 500);
  }).join("\n");
}

export async function rerunFailedJobs(repo, runId) {
  const full = await fullName(repo);
  await call("post", `/repos/${full}/actions/runs/${runId}/rerun-failed-jobs`);
  return { ok: true, repo: full, runId, url: `${webUrl()}/${full}/actions/runs/${runId}` };
}

export async function rerunRun(repo, runId) {
  await call("post", `${await repoPath(repo)}/actions/runs/${runId}/rerun`);
  return { ok: true, repo, runId };
}

// ref: a branch or tag; none, the repository's default branch.
export async function dispatchWorkflow(repo, workflow, ref, inputs = {}) {
  const base = await repoPath(repo);
  ref ||= (await call("get", base)).default_branch;
  await call("post", `${base}/actions/workflows/${encodeURIComponent(workflow)}/dispatches`, { data: { ref, inputs } });
  return { ok: true, repo, workflow, ref };
}

// A pull request's link as { repo: "owner/name", number } when it is one on this GitHub host, else null: the token goes
// to this host's API only, whatever a message links to.
// A repository's recent events — pull requests opened, closed, reviewed; releases; pushes — asked with the last answer's
// ETag: unchanged, GitHub answers 304, which counts nothing against the rate limit (the live feed asks every few
// minutes). { notModified: true } or { events, etag }; a refusal throws with .status and, for a limit, .retryAfter (s).
export async function repoEvents(repo, etag = null) {
  const t = token();
  if (!t) throw new Error("no GitHub token (GH_TOKEN or GITHUB_TOKEN)");
  try {
    const res = await axios({
      method: "get", url: `${apiUrl()}/repos/${repo}/events?per_page=50`, timeout: 15_000, maxRedirects: 5,
      validateStatus: (s) => (s >= 200 && s < 300) || s === 304,
      headers: { Authorization: `Bearer ${t}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", ...(etag && { "If-None-Match": etag }) },
    });
    return res.status === 304 ? { notModified: true } : { events: res.data ?? [], etag: res.headers?.etag ?? null };
  } catch (e) {
    const status = e.response?.status, h = e.response?.headers ?? {};
    const limited = status === 429 || (status === 403 && h["x-ratelimit-remaining"] === "0");
    const retryAfter = h["retry-after"] ? Number(h["retry-after"]) : h["x-ratelimit-reset"] ? Math.max(60, Number(h["x-ratelimit-reset"]) - Math.floor(Date.now() / 1000)) : null;
    throw Object.assign(new Error(`GitHub ${repo}: ${status ? `HTTP ${status}` : e.message}`), { status: limited ? 429 : status, retryAfter });
  }
}

export function pullRequestOf(url, host = webHost()) {
  const m = /^https:\/\/([^/\s]+)\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)(?:[/?#]\S*)?$/i.exec(String(url ?? "").trim());
  return m && m[1].toLowerCase() === host.toLowerCase() ? { repo: `${m[2]}/${m[3]}`, number: Number(m[4]) } : null;
}

// A pull request as a card shows it: title, state (open, closed, merged), draft, its size and its checks on the head
// commit — passed, failed, running of how many. null when GitHub has no such pull request for the token.
export async function pullRequestBrief(repo, number) {
  let pr;
  try { pr = await call("get", `/repos/${repo}/pulls/${number}`, { timeout: 10_000 }); }
  catch (e) { if (e.response?.status === 404) return null; throw e; }
  const ci = { passed: 0, failed: 0, running: 0, total: 0 };
  const runs = (await call("get", `/repos/${repo}/commits/${pr.head?.sha}/check-runs?per_page=100`, { timeout: 10_000 })).check_runs ?? [];
  for (const r of runs) {
    ci.total++;
    if (r.status !== "completed") ci.running++;
    else if (["success", "neutral", "skipped"].includes(r.conclusion)) ci.passed++;
    else ci.failed++;
  }
  return {
    repo, number, title: pr.title, url: pr.html_url, draft: !!pr.draft, state: pr.merged_at ? "merged" : pr.state,
    author: pr.user?.login ?? null, additions: pr.additions ?? null, deletions: pr.deletions ?? null, createdAt: pr.created_at, ci,
  };
}

// Settings' "Test connection": who the token belongs to.
// The repositories to pick the watched ones from: those cloned on this computer first (group LOCAL_GROUP), then every
// repository the token reaches (own, collaborator, organisation member; an enterprise's internal ones make thousands),
// grouped by owner: [{ value: "owner/name", label, group }].
export const LOCAL_GROUP = "On this computer";
export async function listAccessibleRepos({ max = 5000 } = {}) {
  const local = new Set();
  try {
    const { listRepos } = await import("../git/repoRegistry.js");
    for (const r of listRepos()) {
      const full = repoFromRemote(await originOf(r.path));
      if (full) local.add(full);
    }
  } catch (e) {
    console.warn(`[github] the local clones were not read: ${e.message}`);
  }
  const out = [...local].map((full) => ({ value: full, label: full, group: LOCAL_GROUP }));
  for (let page = 1; out.length < max && page <= 60; page++) {
    const batch = await call("get", `/user/repos?per_page=100&page=${page}&sort=full_name&affiliation=owner,collaborator,organization_member`);
    if (!Array.isArray(batch) || !batch.length) break;
    for (const r of batch) {
      if (local.has(r.full_name)) continue;
      out.push({ value: r.full_name, label: r.archived ? `${r.name} (archived)` : r.name, group: r.owner?.login ?? r.full_name.split("/")[0] });
    }
    if (batch.length < 100) break;
  }
  return out.slice(0, max);
}

export async function testConnection() {
  if (!isConfigured()) return { ok: false, detail: "Set the access token first." };
  try {
    const user = await call("get", "/user", { timeout: 10_000 });
    const repos = await watchedRepos();
    return { ok: true, detail: `Signed in as ${user.login} on ${webHost()}; ${repos.length ? `${repos.length} watched repositories` : "no watched repositories yet"}` };
  } catch (e) {
    const status = e.response?.status;
    return { ok: false, detail: status === 401 ? "GitHub refused the token (HTTP 401)" : status ? `HTTP ${status}: ${e.response?.data?.message ?? e.message}` : e.message };
  }
}
