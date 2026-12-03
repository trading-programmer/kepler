// Jenkins — the one client: the hub's kepler-jenkins MCP server, the failure analysis and the morning edition. Any
// Jenkins over http or https: its URL and user are the jenkins plugin's settings, the API token its secret
// JENKINS_TOKEN (Basic auth; an API token needs no CSRF crumb).
import { request } from "./http.js";
import { settings } from "../plugins/jenkins/settings.js";

const MAX_CONSOLE_CHARS = 60_000;

const token = () => process.env.JENKINS_TOKEN?.trim() || null;

export const isConfigured = () => {
  const s = settings();
  return !!(s.url?.trim() && s.user?.trim() && token());
};

function base() {
  const { url, user } = settings();
  if (!url?.trim() || !user?.trim() || !token()) {
    throw new Error("Jenkins is not configured: its URL and user (Settings › Plugins › Jenkins) and the JENKINS_TOKEN secret");
  }
  return { url: url.trim().replace(/\/+$/, ""), auth: `Basic ${Buffer.from(`${user.trim()}:${token()}`).toString("base64")}` };
}

function call(path, opts = {}) {
  const { url, auth } = base();
  return request(`${url}${path}`, { ...opts, headers: { Authorization: auth } });
}

// "Backend/web-app" → "/job/Backend/job/web-app"; a path that is one already ("/job/…") stays.
export function jobPath(job) {
  if (job.startsWith("/job/")) return job.replace(/\/$/, "");
  return "/" + job.split("/").filter(Boolean).map((s) => `job/${encodeURIComponent(s)}`).join("/");
}

// A job's URL as the API gives it → its job path. A Jenkins served under a prefix (https://ci.example.com/jenkins/)
// puts the prefix in every URL: it is taken off, since call() adds the configured URL again.
export function jobPathOfUrl(jobUrl) {
  if (!jobUrl) throw new Error("no job URL");
  const prefix = new URL(base().url).pathname.replace(/\/+$/, "");
  const p = new URL(jobUrl).pathname.replace(/\/+$/, "");
  return prefix && p.startsWith(`${prefix}/`) ? p.slice(prefix.length) : p;
}

function trimBuild(b) {
  return {
    number: b.number,
    result: b.result ?? (b.building ? "BUILDING" : null),
    durationSeconds: b.duration ? Math.round(b.duration / 1000) : null,
    startedAt: b.timestamp ? new Date(b.timestamp).toISOString() : null,
    url: b.url,
    causes: b.actions?.find((a) => Array.isArray(a?.causes))?.causes?.map((c) => c.shortDescription),
    parameters: b.actions?.find((a) => a?._class === "hudson.model.ParametersAction")?.parameters?.map((p) => ({ name: p.name, value: p.value })),
  };
}

export async function listJobs(folder) {
  const data = await call(`${folder ? jobPath(folder) : ""}/api/json?tree=jobs[name,color,url]`);
  return data.jobs.map((j) => ({ name: j.name, color: j.color ?? "folder", url: j.url }));
}

export async function listBuilds(job, limit = 10) {
  const data = await call(`${jobPath(job)}/api/json?tree=builds[number,result,building,timestamp,duration,url]{0,${limit}}`);
  return data.builds.map(trimBuild);
}

export async function getBuild(job, build = "lastBuild") {
  return trimBuild(await call(`${jobPath(job)}/${build}/api/json`));
}

// A multibranch pipeline's builds sit under its branches: addressed by the pipeline, its most recently built branch is
// meant (the branch names come URL-encoded from the API). The look ahead failing leaves the path as given — the read
// after it says what is wrong with it.
async function builtPath(job) {
  const path = jobPath(job);
  try {
    const meta = await call(`${path}/api/json?tree=_class,jobs[name,lastBuild[number,timestamp]]`, { timeoutMs: 10_000 });
    if (/MultiBranch|OrganizationFolder/i.test(meta._class ?? "") && Array.isArray(meta.jobs)) {
      const best = meta.jobs.filter((b) => b.lastBuild).sort((a, b) => b.lastBuild.timestamp - a.lastBuild.timestamp)[0];
      if (best) return `${path}/job/${best.name}`;
    }
  } catch { /* see above */ }
  return path;
}

export async function consoleText(job, build = "lastBuild") {
  return call(`${await builtPath(job)}/${build}/consoleText`, { as: "text", timeoutMs: 30_000 });
}

// A build's console without dumping it: the matching lines with their context, or the tail; never over ~60 KB.
export async function consoleExcerpt(job, { build = "lastBuild", grep, contextLines = 3, tailLines = 150 } = {}) {
  const lines = (await consoleText(job, build)).split(/\r?\n/);
  let output;
  if (grep) {
    const regex = new RegExp(grep, "i");
    const keep = new Set();
    lines.forEach((line, i) => {
      if (regex.test(line)) for (let j = Math.max(0, i - contextLines); j <= Math.min(lines.length - 1, i + contextLines); j++) keep.add(j);
    });
    const chunks = [];
    let prev = -2;
    for (const i of [...keep].sort((a, b) => a - b)) {
      if (i !== prev + 1) chunks.push("---");
      chunks.push(`${i + 1}: ${lines[i]}`);
      prev = i;
    }
    output = chunks.length ? chunks.join("\n") : `(no lines matching /${grep}/i in ${lines.length} lines)`;
  } else {
    output = lines.slice(-tailLines).join("\n");
  }
  if (output.length > MAX_CONSOLE_CHARS) output = `(cut to the last ${MAX_CONSOLE_CHARS} chars)\n${output.slice(-MAX_CONSOLE_CHARS)}`;
  return `Console of ${job} #${build} (${lines.length} lines in all):\n${output}`;
}

// The failure analysis's read: the last tailLines lines.
export async function fetchConsoleLog(job, buildNumber, tailLines = 200) {
  const lines = (await consoleText(job, buildNumber ?? "lastBuild")).split("\n");
  if (lines.length <= tailLines) return lines.join("\n");
  return `... (${lines.length - tailLines} lines cut) ...\n${lines.slice(-tailLines).join("\n")}`;
}

export async function trigger(job, parameters) {
  const withParams = parameters && Object.keys(parameters).length > 0;
  const res = await call(`${jobPath(job)}/${withParams ? "buildWithParameters" : "build"}`, { method: "POST", ...(withParams && { form: parameters }), as: "response" });
  return { triggered: job, queue: res.headers.get("location") };
}

export async function queue() {
  const data = await call("/queue/api/json");
  return data.items.map((i) => ({
    id: i.id,
    task: i.task?.name,
    why: i.why,
    stuck: i.stuck,
    inQueueSince: i.inQueueSince ? new Date(i.inQueueSince).toISOString() : null,
  }));
}

// Jenkins' script console: the Groovy script runs with the controller's full rights (it can read every credential and
// change anything) and needs an administrator's token. Only through the jenkins-groovy plugin: its tool for Claude
// sessions waits for the owner's yes, and another plugin calls it only while that plugin is on.
export function runGroovy(script) {
  return call("/scriptText", { method: "POST", form: { script }, as: "text" });
}

// Settings' "Test connection": who the token signs in as.
export async function testConnection() {
  if (!isConfigured()) return { ok: false, detail: "Set the Jenkins URL, the user and the API token first." };
  try {
    const me = await call("/me/api/json?tree=id,fullName", { timeoutMs: 10_000 });
    return { ok: true, detail: `Signed in as ${me.fullName || me.id} on ${base().url}` };
  } catch (e) {
    return { ok: false, detail: e.status === 401 || e.status === 403 ? `Jenkins refused the user or token (HTTP ${e.status})` : e.message };
  }
}

const BUILD = "lastBuild[number,result,timestamp,duration]";
const TREE_QUERY = `jobs[name,url,color,_class,${BUILD},jobs[name,url,color,_class,${BUILD}]]`;
const BRANCHED = /MultiBranch|OrganizationFolder/;

function colorToStatus(color) {
  if (!color) return "unknown";
  if (color.includes("anime")) return "running";
  if (color.includes("blue")) return "success";
  if (color.includes("red")) return "failed";
  if (color.includes("yellow")) return "unstable";
  if (color.includes("grey") || color.includes("disabled") || color.includes("aborted")) return "disabled";
  return "unknown";
}

function formatJob(folder, name, branch, job) {
  const lb = job.lastBuild;
  return {
    folder,
    name,
    branch: branch ?? null,
    color: job.color ?? "notbuilt",
    status: colorToStatus(job.color),
    result: lb?.result ?? null,
    buildNumber: lb?.number ?? null,
    timestamp: lb?.timestamp ?? null,
    duration: lb?.duration ?? null,
    url: job.url ?? null,
  };
}

// A folder's (or the top level's) pipelines into `all`: a multibranch pipeline as its most recently built branch; at the
// top level a plain folder is opened one level, so an unconfigured Jenkins still lists its pipelines.
function collect(all, folder, jobs, { openFolders }) {
  for (const job of jobs ?? []) {
    if (BRANCHED.test(job._class ?? "") && Array.isArray(job.jobs)) {
      const best = job.jobs.filter((b) => b.lastBuild).sort((a, b) => (b.lastBuild?.timestamp ?? 0) - (a.lastBuild?.timestamp ?? 0))[0];
      if (best) all.push(formatJob(folder, job.name, best.name, best));
    } else if (Array.isArray(job.jobs)) {
      if (openFolders) collect(all, job.name, job.jobs.filter((j) => j.color || j.lastBuild), { openFolders: false });
    } else {
      all.push(formatJob(folder, job.name, null, job));
    }
  }
}

// Every pipeline of the watched folders (the setting; empty: the top level) with its last build. A folder that fails
// is named in a warning and left out; it throws only when every folder failed.
// Folders and multibranch pipelines, two levels deep, to pick the watched folders from: [{ value, label, group }].
const FOLDERISH = /(\.Folder|OrganizationFolder|MultiBranchProject)$/;
const MULTIBRANCH = /MultiBranchProject$/;
export async function listFolders() {
  const data = await call("/api/json?tree=jobs[name,_class,jobs[name,_class]]");
  const out = [];
  for (const j of data.jobs ?? []) {
    if (!FOLDERISH.test(j._class ?? "")) continue;
    out.push({ value: j.name, label: j.name, group: j.name });
    for (const c of j.jobs ?? []) {
      if (FOLDERISH.test(c._class ?? "")) out.push({ value: `${j.name}/${c.name}`, label: `${j.name} / ${c.name}`, group: j.name });
    }
  }
  return out;
}

// The pipeline names and branch names of the watched folders, to pick the analysed pipelines from. A watched entry that
// is itself a multibranch pipeline contributes its name and its branches.
// The last finished build of every job under the folders — a multibranch pipeline's branches each — in one request a
// folder (the live feed asks every few minutes): [{ job, branch, number, result, at, url }], at in ISO — when the build
// ended: its timestamp is when it started, and a build longer than the feed's interval would fall before the last read.
const LAST = "lastCompletedBuild[number,result,timestamp,duration,url]";
export async function lastBuilds({ folders = settings().folders ?? [] } = {}) {
  const out = [];
  const decode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
  const take = (job, branch, b) => { if (b?.timestamp) out.push({ job, branch, number: b.number, result: b.result ?? null, at: new Date(b.timestamp + (b.duration ?? 0)).toISOString(), url: b.url ?? null }); };
  for (const folder of folders.length ? folders : [""]) {
    const data = await call(`${folder ? jobPath(folder) : ""}/api/json?tree=_class,${LAST},jobs[name,_class,${LAST},jobs[name,${LAST}]]`);
    const here = folder.split("/").filter(Boolean).pop() ?? "";
    if (MULTIBRANCH.test(data._class ?? "")) { for (const b of data.jobs ?? []) take(here, decode(b.name), b.lastCompletedBuild); continue; }
    for (const j of data.jobs ?? []) {
      if (MULTIBRANCH.test(j._class ?? "")) for (const b of j.jobs ?? []) take(j.name, decode(b.name), b.lastCompletedBuild);
      else if (!FOLDERISH.test(j._class ?? "")) take(j.name, null, j.lastCompletedBuild);
    }
  }
  return out;
}

export async function listPipelinesAndBranches({ folders = settings().folders ?? [] } = {}) {
  const names = new Set(), branches = new Set(), errors = [];
  const decode = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
  for (const folder of folders.length ? folders : [""]) {
    try {
      const data = await call(`${folder ? jobPath(folder) : ""}/api/json?tree=_class,jobs[name,_class,jobs[name]]`);
      if (MULTIBRANCH.test(data._class ?? "")) {
        names.add(folder.split("/").filter(Boolean).pop());
        for (const b of data.jobs ?? []) branches.add(decode(b.name));
        continue;
      }
      for (const j of data.jobs ?? []) {
        if (MULTIBRANCH.test(j._class ?? "")) {
          names.add(j.name);
          for (const b of j.jobs ?? []) branches.add(decode(b.name));
        } else if (!FOLDERISH.test(j._class ?? "")) names.add(j.name);
      }
    } catch (e) {
      errors.push(`${folder || "top level"}: ${e.status === 404 ? "no such folder or job" : e.message}`);
    }
  }
  if (!names.size && errors.length) throw new Error(errors.join("; "));
  return { names: [...names].sort(), branches: [...branches].sort() };
}

export async function fetchAllPipelines({ folders = settings().folders ?? [] } = {}) {
  try {
    await call("/api/json?tree=mode", { timeoutMs: 8_000 });
  } catch (e) {
    throw new Error(`Jenkins not reachable: ${e.message}`);
  }
  const all = [];
  const errors = [];
  for (const folder of folders.length ? folders : [""]) {
    try {
      const data = await call(`${folder ? jobPath(folder) : ""}/api/json?tree=${TREE_QUERY}`);
      collect(all, folder, data.jobs, { openFolders: !folder });
    } catch (e) {
      const why = e.status === 404 ? "no such folder or job" : e.message;
      errors.push(`${folder}: ${why}`);
      console.warn(`[jenkins] ${folder}: ${why}`);
    }
  }
  if (!all.length && errors.length) throw new Error(`Jenkins reachable but every watched folder failed:\n${errors.join("\n")}`);
  return all;
}
