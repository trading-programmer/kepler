// The Jenkins and GitHub clients (work/jenkins.js, work/github.js) and the shared request (work/http.js): what each asks
// for and how it reads the answer, against a stubbed fetch / axios — nothing reaches a real server here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { getConfig } from "../../core/config.js";
import * as jenkins from "../../work/jenkins.js";
import * as github from "../../work/github.js";
import { HttpError, request } from "../../work/http.js";
import { inScope, parseAnalysis } from "../../work/jenkinsAnalyzer.js";

// fetch answered by route (a function of the URL and init → [status, body]); every call kept. Jenkins set up as the
// test says (plugin settings and token), put back after.
function stubFetch(t, answer, { url = "https://ci.example.com/", folders = [], token = "jenkins-token" } = {}) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (u, init = {}) => {
    calls.push({ url: String(u), method: init.method ?? "GET", headers: init.headers, body: init.body });
    const [status, body] = answer(String(u), init);
    return new Response(status === 204 ? null : typeof body === "string" ? body : JSON.stringify(body), { status });
  });
  const plugins = getConfig().plugins;
  const before = plugins.jenkins, savedToken = process.env.JENKINS_TOKEN;
  plugins.jenkins = { url, user: "alex", folders };
  if (token) process.env.JENKINS_TOKEN = token; else delete process.env.JENKINS_TOKEN;
  t.after(() => {
    if (before === undefined) delete plugins.jenkins; else plugins.jenkins = before;
    if (savedToken === undefined) delete process.env.JENKINS_TOKEN; else process.env.JENKINS_TOKEN = savedToken;
  });
  return calls;
}

test("an HTTP error says its status and body, its URL without the query (a key may ride in one)", async (t) => {
  stubFetch(t, () => [502, "upstream failed"]);
  await assert.rejects(request("https://api.example.com/run?code=secret-key"), (e) => {
    assert.ok(e instanceof HttpError);
    assert.equal(e.status, 502);
    assert.equal(e.message, "HTTP 502 from https://api.example.com/run: upstream failed");
    return true;
  });
});

test("Jenkins without its URL, user or token says so before asking anyone", async (t) => {
  const calls = stubFetch(t, () => [200, {}], { token: null });
  assert.equal(jenkins.isConfigured(), false);
  await assert.rejects(jenkins.listJobs(), /Jenkins is not configured/);
  assert.deepEqual(await jenkins.testConnection(), { ok: false, detail: "Set the Jenkins URL, the user and the API token first." });
  assert.equal(calls.length, 0);
});

test("Jenkins: a job by its names or as a path; a multibranch pipeline's console is its newest branch's, grepped with context", async (t) => {
  assert.equal(jenkins.jobPath("Backend Services/web-app"), "/job/Backend%20Services/job/web-app");
  assert.equal(jenkins.jobPath("/job/Backend/job/x/"), "/job/Backend/job/x");
  const calls = stubFetch(t, (url) => {
    if (url.includes("/api/json?tree=_class")) return [200, { _class: "org.jenkinsci.plugins.workflow.multibranch.WorkflowMultiBranchProject", jobs: [{ name: "main", lastBuild: { timestamp: 1 } }, { name: "feature%2FPROJ-1", lastBuild: { timestamp: 9 } }] }];
    return [200, "a\nb\nERROR one\nc\nd\ne\nERROR two"];
  });
  const out = await jenkins.consoleExcerpt("web-app", { grep: "error", contextLines: 1 });
  assert.equal(calls[1].url, "https://ci.example.com/job/web-app/job/feature%2FPROJ-1/lastBuild/consoleText");
  assert.equal(calls[0].headers.Authorization, `Basic ${Buffer.from("alex:jenkins-token").toString("base64")}`);
  assert.equal(out, "Console of web-app #lastBuild (7 lines in all):\n---\n2: b\n3: ERROR one\n4: c\n---\n6: e\n7: ERROR two");
});

test("Jenkins: the watched folders' pipelines, a multibranch one as its newest branch; a folder that fails is left out", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  stubFetch(t, (url) => {
    if (url.endsWith("tree=mode")) return [200, { mode: "NORMAL" }];
    if (url.includes("/job/Backend/")) return [200, { jobs: [
      { name: "billing-service", _class: "WorkflowMultiBranchProject", jobs: [{ name: "dev", color: "red", url: "u/dev", lastBuild: { number: 5, result: "FAILURE", timestamp: 10 } }, { name: "main", color: "blue", url: "u/main", lastBuild: { number: 7, result: "SUCCESS", timestamp: 20 } }] },
      { name: "tool", color: "blue_anime", url: "u/tool", lastBuild: { number: 2, timestamp: 5 } },
    ] }];
    return [404, "no folder"];
  }, { folders: ["Backend", "Gone"] });
  const all = await jenkins.fetchAllPipelines();
  assert.deepEqual(all.map((p) => [p.folder, p.name, p.branch, p.status, p.buildNumber]), [
    ["Backend", "billing-service", "main", "success", 7],
    ["Backend", "tool", null, "running", 2],
  ]);
  assert.match(warn.mock.calls[0].arguments[0], /Gone: no such folder or job/);
});

test("Jenkins without watched folders: the top level, a plain folder there opened one level", async (t) => {
  const calls = stubFetch(t, (url) => {
    if (url.endsWith("tree=mode")) return [200, {}];
    return [200, { jobs: [
      { name: "deploy", color: "red", url: "u/deploy", lastBuild: { number: 3, timestamp: 1 } },
      { name: "Frontend", _class: "com.cloudbees.hudson.plugins.folder.Folder", jobs: [{ name: "web-app", color: "blue", url: "u/web", lastBuild: { number: 9, timestamp: 2 } }, { name: "nested", _class: "com.cloudbees.hudson.plugins.folder.Folder" }] },
    ] }];
  });
  const all = await jenkins.fetchAllPipelines();
  assert.equal(new URL(calls[1].url).pathname, "/api/json");
  assert.deepEqual(all.map((p) => [p.folder, p.name, p.status]), [["", "deploy", "failed"], ["Frontend", "web-app", "success"]]);
});

test("Jenkins under a prefix: a job's URL becomes its path without the prefix; Test connection says who signs in", async (t) => {
  stubFetch(t, (url) => (url.endsWith("/me/api/json?tree=id,fullName") ? [200, { id: "alex", fullName: "Alex Morgan" }] : [404, ""]), { url: "https://ci.example.com/jenkins/" });
  assert.equal(jenkins.jobPathOfUrl("https://ci.example.com/jenkins/job/Backend/job/web-app/"), "/job/Backend/job/web-app");
  assert.deepEqual(await jenkins.testConnection(), { ok: true, detail: "Signed in as Alex Morgan on https://ci.example.com/jenkins" });
});

test("Jenkins Groovy: the script goes to the script console as a form, with the token; its printout comes back as text", async (t) => {
  const calls = stubFetch(t, (url) => (url.endsWith("/scriptText") ? [200, "kepler-groovy-ok\n"] : [404, ""]));
  assert.equal(await jenkins.runGroovy("println 'kepler-groovy-ok'"), "kepler-groovy-ok\n");
  assert.equal(calls[0].url, "https://ci.example.com/scriptText");
  assert.equal(calls[0].method, "POST");
  assert.equal(new URLSearchParams(String(calls[0].body)).get("script"), "println 'kepler-groovy-ok'");
  assert.equal(calls[0].headers.Authorization, `Basic ${Buffer.from("alex:jenkins-token").toString("base64")}`);
});

test("the analysis: only pipelines naming an analysed pattern; the model's answer must be the JSON asked for", () => {
  const ps = [{ folder: "Backend", name: "billing-service" }, { folder: "Frontend", name: "web-app" }];
  assert.deepEqual(inScope(ps, ["BILLING"]).map((p) => p.name), ["billing-service"]);
  assert.equal(inScope(ps, []).length, 2);
  const branches = [{ folder: "Backend", name: "billing-service", branch: "master" }, { folder: "Backend", name: "web-app", branch: "feature%2Flogin" }];
  assert.deepEqual(inScope(branches, ["master"]).map((p) => p.name), ["billing-service"], "a multibranch pipeline by its branch");
  assert.deepEqual(inScope(branches, ["feature/"]).map((p) => p.name), ["web-app"], "an encoded branch name");
  assert.deepEqual(parseAnalysis('Here: {"rootCause": "npm ci failed", "summary": "Lockfile out of date.", "severity": "urgent"}'),
    { rootCause: "npm ci failed", summary: "Lockfile out of date.", severity: "medium" });
  assert.throws(() => parseAnalysis("The build failed because of npm."), /no JSON/);
});

test("GitHub: owner/name read from a remote on this host only, in any of git's URL forms", () => {
  assert.equal(github.webHost(), "github.com");
  for (const url of ["https://github.com/acme/web-app.git", "git@github.com:acme/web-app.git", "ssh://git@github.com:22/acme/web-app", "https://token@github.com/acme/web-app/"]) {
    assert.equal(github.repoFromRemote(url), "acme/web-app", url);
  }
  assert.equal(github.repoFromRemote("https://gitlab.example.com/acme/web-app.git"), null);
  assert.equal(github.repoFromRemote("git@github.example.com:acme/infra.git", "github.example.com"), "acme/infra");
});

test("GitHub: a run concerns the owner when they started it (login or alias) or it ran on a shared branch", (t) => {
  const identity = getConfig().identity;
  const aliases = identity.aliases;
  identity.aliases = ["alexm-gh"];
  t.after(() => { identity.aliases = aliases; });
  const branches = ["main", "release/*"];
  assert.equal(github.isRelevantRun({ actor: "alex-morgan", branch: "feature/x" }, "alex-morgan", branches), true);
  assert.equal(github.isRelevantRun({ actor: "alexm-gh", branch: "feature/x" }, "alex-morgan", branches), true);
  assert.equal(github.isRelevantRun({ actor: "sam-rivera", branch: "feature/x" }, "alex-morgan", branches), false);
  assert.equal(github.isRelevantRun({ actor: "sam-rivera", branch: "release/2.1" }, "alex-morgan", branches), true);
  assert.equal(github.isRelevantRun({ actor: "sam-rivera", branch: "mainline" }, "alex-morgan", branches), false);
});

test("GitHub: a bare name is one of the watched repositories; Enterprise's API URL gives its own host", async (t) => {
  const plugins = getConfig().plugins, before = plugins.github;
  t.after(() => { if (before === undefined) delete plugins.github; else plugins.github = before; });
  plugins.github = { repos: ["acme/web-app", "acme/infra", "tools/infra"] };
  assert.equal(await github.fullName("web-app"), "acme/web-app");
  assert.equal(await github.fullName("tools/infra"), "tools/infra");
  await assert.rejects(github.fullName("infra"), /"infra" is acme\/infra and tools\/infra: name it as owner\/name/);
  await assert.rejects(github.fullName("billing"), /not a watched repository/);
  plugins.github = { repos: ["not a repo"] };
  await assert.rejects(github.watchedRepos(), /no owner\/name/);
  plugins.github = { apiUrl: "https://github.example.com/api/v3/" };
  assert.equal(github.apiUrl(), "https://github.example.com/api/v3");
  assert.equal(github.webHost(), "github.example.com");
  plugins.github = { apiUrl: "https://github.example.com" };
  assert.equal(github.apiUrl(), "https://github.example.com/api/v3", "an Enterprise host alone gets its API path");
  plugins.github = { apiUrl: "https://api.github.com" };
  assert.equal(github.apiUrl(), "https://api.github.com");
});

test("Jenkins: a job's last finished build is dated by its end, as the feed reads what finished since its last read", async (t) => {
  const started = Date.parse("2026-12-02T10:01:00Z");
  const calls = stubFetch(t, () => [200, { _class: "com.cloudbees.hudson.plugins.folder.Folder", jobs: [
    { name: "deploy", _class: "org.jenkinsci.plugins.workflow.job.WorkflowJob", lastCompletedBuild: { number: 7, result: "FAILURE", timestamp: started, duration: 7 * 60_000, url: "https://ci.example.com/job/A/job/deploy/7/" } },
  ] }], { folders: ["A"] });
  assert.deepEqual(await jenkins.lastBuilds(), [{ job: "deploy", branch: null, number: 7, result: "FAILURE", at: "2026-12-02T10:08:00.000Z", url: "https://ci.example.com/job/A/job/deploy/7/" }]);
  assert.match(calls[0].url, /lastCompletedBuild\[[^\]]*duration/);
});
