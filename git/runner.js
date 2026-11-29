// git/runner.js — the one git the Git station and its sync run. Async (a synchronous git call holds the event loop for
// as long as git runs), never a prompt (stdin closed, GIT_TERMINAL_PROMPT=0, the credential manager told not to ask: a
// fetch at 3 a.m. answers no window), a timeout on everything. Writes to a repo go one after another (withRepo): the sync and a click in the station never move the
// same repo at once. Reads pass --no-optional-locks, so a status beside a merge takes no index.lock. Work on the
// network waits for one of NET_SLOTS (dozens of repos fetched at once are a storm of processes and memory).
import { spawn } from "node:child_process";

const ENV = { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", LC_ALL: "C" };
const NET_SLOTS = 3;

// { ok, code, out, err } — out and err as text (trimmed at the end only: porcelain output keeps its leading spaces;
// raw: not even that — a diff's last line may be a context line of one space, and git apply needs it). input: written
// to stdin, else stdin is closed. env: more of the environment (GIT_EDITOR for a merge or a rebase going on).
export function git(cwd, args, { timeout = 60_000, input = null, raw = false, env = null } = {}) {
  return new Promise((resolve) => {
    const child = spawn("git", ["-c", "core.longpaths=true", ...args], { cwd, env: env ? { ...ENV, ...env } : ENV, windowsHide: true, stdio: [input == null ? "ignore" : "pipe", "pipe", "pipe"] });
    const out = [], err = [];
    let killed = false;
    const timer = setTimeout(() => { killed = true; child.kill(); }, timeout);
    child.stdout.on("data", (d) => out.push(d));
    child.stderr.on("data", (d) => err.push(d));
    if (input != null) child.stdin.end(input);
    child.on("error", (e) => { clearTimeout(timer); resolve({ ok: false, code: -1, out: "", err: e.message }); });
    child.on("close", (code) => {
      clearTimeout(timer);
      const e = Buffer.concat(err).toString("utf8").trimEnd();
      const text = Buffer.concat(out).toString("utf8");
      resolve({ ok: code === 0 && !killed, code: killed ? -1 : code, out: raw ? text : text.trimEnd(), err: killed ? `no answer in ${timeout / 1000} s${e ? `: ${e}` : ""}` : e });
    });
  });
}

// git that must work: its output, else an Error carrying git's first word on it (status 409: a repo's state refused it).
export async function gitOk(cwd, args, opts) {
  const r = await git(cwd, args, opts);
  if (!r.ok) throw Object.assign(new Error(firstLine(r.err) || `git ${args[0]} failed (${r.code})`), { status: 409, git: r });
  return r.out;
}
export const firstLine = (t) => String(t ?? "").split("\n").map((l) => l.trim()).filter((l) => l && !/^hint:/.test(l))[0] ?? "";

// A repo's writes, one after another.
const chains = new Map(); // repo path → its last write's promise
export function withRepo(repo, fn) {
  const key = String(repo).toLowerCase();
  const before = chains.get(key) ?? Promise.resolve();
  const run = before.catch(() => {}).then(fn);
  const tail = run.catch(() => {});
  chains.set(key, tail);
  tail.then(() => { if (chains.get(key) === tail) chains.delete(key); });
  return run;
}

// Work on the network: NET_SLOTS at a time.
let free = NET_SLOTS;
const waiting = [];
export async function onNetwork(fn) {
  if (free > 0) free--; else await new Promise((r) => waiting.push(r));
  try { return await fn(); } finally { const next = waiting.shift(); if (next) next(); else free++; }
}

// Up to n of these at once (the list's status reads).
export async function eachLimited(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } }));
  return out;
}
