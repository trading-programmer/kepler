// assistant/gitHost.js — whether a repo's git host answers. The repo sync (git/sync.js) asks here first and skips a
// host that is down instead of failing every fetch against it.

import { execFile } from "node:child_process";

const TTL_MS = 2 * 60_000;
const PROBE_TIMEOUT_MS = 20_000;
const remotes = new Map(); // repo path -> its origin URL
const probes = new Map();  // host -> { host, up, at, why }
const asking = new Map();  // host -> the probe under way: pumps that ask at once share it

// The host of a git remote or a web URL: user@host:org/repo, ssh://user@host:port/…, https://host/….
export function hostOf(url) {
  const s = String(url ?? "").trim();
  const web = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]+@)?([^/:]+)/i.exec(s);
  if (web) return web[1].toLowerCase();
  const scp = /^(?:[^@/]+@)?([^:/]{2,}):/.exec(s); // two characters at least: C:/… is a Windows path
  return scp ? scp[1].toLowerCase() : null;
}

const git = (args, timeout) => new Promise((resolve) => execFile("git", args, { timeout, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }, (err, stdout, stderr) =>
  resolve({ ok: !err, out: String(stdout ?? "").trim(), err: String(stderr || err?.message || "").trim(), killed: !!err?.killed })));

// A repo's origin URL; null for a repo without one (local only: no host to wait for). A path that is no repo throws.
async function remoteOf(repoPath) {
  if (!remotes.has(repoPath)) {
    const r = await git(["-C", repoPath, "remote", "get-url", "origin"], 10_000);
    if (!r.ok && !/No such remote/i.test(r.err)) throw new Error(`${repoPath}: ${r.err.split("\n")[0]}`);
    remotes.set(repoPath, r.ok ? r.out : null);
  }
  return remotes.get(repoPath);
}

// Whether the git host of a repo answers, asked at most every two minutes per host: an ls-remote over the repo's
// own remote, so the SSH key and its auth count too (HTTPS may answer while SSH refuses the key).
export async function gitHostUp(repoPath) {
  const url = await remoteOf(repoPath);
  if (!url) return { host: null, up: true, at: Date.now(), why: null };
  const host = hostOf(url) ?? url;
  const seen = probes.get(host);
  if (seen && Date.now() - seen.at < TTL_MS) return seen;
  if (asking.has(host)) return asking.get(host);
  const probe = git(["ls-remote", "--quiet", url, "HEAD"], PROBE_TIMEOUT_MS).then((r) => {
    const why = r.ok ? null : r.killed ? `no answer in ${PROBE_TIMEOUT_MS / 1000} s` : (r.err.split("\n").map((l) => l.trim()).find(Boolean) ?? "no answer");
    const p = { host, up: r.ok, at: Date.now(), why };
    if ((seen?.up ?? true) !== p.up) console.log(`[gitHost] ${host} ${p.up ? "answers again" : `does not answer: ${why}`}`);
    probes.set(host, p);
    return p;
  }).finally(() => asking.delete(host));
  asking.set(host, probe);
  return probe;
}
