// Git as the atlas reads it: each repo at its mainline as of the last fetch
// (fetchAll, once before a build), its non-merge history with the files every commit
// touched, and file contents streamed through `git cat-file --batch`.

import { spawn } from "node:child_process";

// timeoutMs: the process is ended then, its answer code -1 — a fetch left hanging on its connect would run on.
function git(cwd, args, input, { timeoutMs = null } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn("git", ["-C", cwd, ...args], { windowsHide: true });
    const out = [], err = [];
    let timedOut = false;
    const timer = timeoutMs && setTimeout(() => { timedOut = true; p.kill(); }, timeoutMs);
    p.stdout.on("data", (b) => out.push(b));
    p.stderr.on("data", (b) => err.push(b));
    p.on("error", reject);
    p.on("close", (code) => {
      if (timer) clearTimeout(timer);
      resolve(timedOut ? { code: -1, stdout: Buffer.alloc(0), stderr: `timed out after ${timeoutMs / 1000} s` } : { code, stdout: Buffer.concat(out), stderr: Buffer.concat(err).toString("utf8") });
    });
    if (input !== undefined) p.stdin.end(input);
  });
}

async function text(cwd, args) {
  const r = await git(cwd, args);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")} in ${cwd}: ${r.stderr.trim()}`);
  return r.stdout.toString("utf8");
}

const lines = (s) => s.split("\n").filter(Boolean);

// The repos' folders, by name. An entry is a repo's name, its folder under `root`, or a group { root, repos: [names] }
// under a root of its own (repos spread over several folders). A name is what a unit's key holds (code:<repo>/<path>),
// so one name twice is an error.
export function repoDirs(root, repos) {
  const dirs = new Map();
  for (const entry of repos) {
    const [base, names] = typeof entry === "string" ? [root, [entry]] : [entry?.root, entry?.repos];
    if (typeof base !== "string" || !Array.isArray(names)) throw new Error(`an atlas repo entry is a name or { root, repos: [names] }, not ${JSON.stringify(entry)}`);
    for (const name of names) {
      if (dirs.has(name)) throw new Error(`the atlas repo ${name} is listed twice: ${dirs.get(name)}, ${base}/${name}`);
      dirs.set(name, `${base}/${name}`);
    }
  }
  return dirs;
}

// The repos' names, in the order the entries list them.
export const repoNames = (repos) => repos.flatMap((r) => (typeof r === "string" ? [r] : r.repos));

// Every repo's origin once before a build, so no repo stands at an old head because nothing else fetches it. Off the
// network a fetch fails and the build reads what the clone has; the failures are logged once per cause. 90 s at most
// per repo.
export async function fetchAll(root, repos, { limit = 3 } = {}) {
  const failed = new Map();
  const queue = [...repoDirs(root, repos)];
  const one = async () => {
    while (queue.length) {
      const [repo, dir] = queue.shift();
      const r = await git(dir, ["fetch", "--quiet", "origin"], undefined, { timeoutMs: 90_000 });
      if (r.code === 0) continue;
      const why = r.stderr.split("\n").map((l) => l.trim())
        .find((l) => l && !/^(fatal: Could not read from remote|Please make sure|and the repository exists)/.test(l)) ?? `exit ${r.code}`;
      failed.set(why, [...(failed.get(why) ?? []), repo]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, one));
  for (const [why, names] of failed) console.warn(`[atlas] fetch failed in ${names.length} repo${names.length > 1 ? "s" : ""} (${names.join(", ")}): ${why}`);
  return { failed: [...failed.values()].flat() };
}

// origin/HEAD if the clone knows it, else the one of origin/main and
// origin/master that exists; a repo without a remote is its own mainline
// (the one of main and master it has).
export async function mainline(cwd) {
  const head = (await git(cwd, ["symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD"])).stdout.toString("utf8").trim();
  if (head) return head;
  const exists = async (ref) => (await git(cwd, ["rev-parse", "-q", "--verify", ref])).code === 0;
  const remote = [];
  for (const ref of ["origin/main", "origin/master"]) if (await exists(ref)) remote.push(ref);
  if (remote.length === 1) return remote[0];
  const hasRemote = (await git(cwd, ["remote"])).stdout.toString("utf8").trim() !== "";
  const local = [];
  if (!hasRemote) for (const ref of ["main", "master"]) if (await exists(`refs/heads/${ref}`)) local.push(ref);
  if (local.length === 1) return local[0];
  throw new Error(`${cwd}: can't tell the mainline (origin/HEAD unset, candidates ${[...remote, ...local].join(", ") || "none"})`);
}

export const revParse = async (cwd, ref) => (await text(cwd, ["rev-parse", ref])).trim();

// Each repo's mainline head, `limit` repos at a time — one after another, 46 repos took 27–29 s —, keyed in the
// entries' order: the heads are part of the source a build is compared by (assistant/atlas/index.js sourceOf).
// `head`: a test's own.
export async function headsOf(root, repos, { limit = 6, head = async (dir) => revParse(dir, await mainline(dir)) } = {}) {
  const dirs = [...repoDirs(root, repos)];
  const out = new Array(dirs.length);
  let next = 0;
  const one = async () => { while (next < dirs.length) { const i = next++; out[i] = await head(dirs[i][1]); } };
  await Promise.all(Array.from({ length: Math.min(limit, dirs.length) }, one));
  return Object.fromEntries(dirs.map(([repo], i) => [repo, out[i]]));
}

// The mainline's last commit before a date (local midnight, as git reads it), null if there was none.
export const commitAt = async (cwd, ref, at) => (await text(cwd, ["rev-list", "-1", `--before=${at}T00:00:00`, ref])).trim() || null;

export const repoFiles = async (cwd, ref) => lines(await text(cwd, ["ls-tree", "-r", "--name-only", ref]));

const TICKET = /(?<![\p{L}\p{N}_])([A-Z][A-Z0-9]+-\p{Nd}+)(?![\p{L}\p{N}_])/gu;
// Record separator before each commit, unit separator between fields, group
// separator after the body; the --numstat lines follow it.
const RS = "\x1e", US = "\x1f", GS = "\x1d";

// Every non-merge commit of `range` (the mainline, or `<old head>..<mainline>`),
// newest first, with `since` only those after it: { repo, sha, date, author (email, lower case), authorName,
// subject, tickets, files: [path] }. Paths only: --numstat would diff every
// blob (slow on big squash commits) for counts nobody reads.
export async function readCommits(cwd, repo, range, { since = null } = {}) {
  const out = await text(cwd, ["log", range, ...(since ? [`--since=${since}`] : []), "--no-merges", "--no-renames", "--name-only", `--format=${RS}%H${US}%aI${US}%ae${US}%an${US}%s${US}%b${GS}`]);
  const commits = [];
  for (const chunk of out.split(RS).slice(1)) {
    const g = chunk.indexOf(GS);
    const head = g >= 0 ? chunk.slice(0, g) : chunk, names = g >= 0 ? chunk.slice(g + 1) : "";
    const [sha, date, author, authorName, subject, ...rest] = head.split(US);
    const body = rest.join(US);
    const files = names.trim().split(/\r?\n/).filter(Boolean);
    const tickets = [...new Set([...`${subject}\n${body}`.matchAll(TICKET)].map((m) => m[1]))].sort();
    commits.push({ repo, sha, date, author: author.toLowerCase(), authorName, subject, tickets, files });
  }
  return commits;
}

// path → text for the given paths at ref, files above maxBytes left out. The
// contents stream through, so a big repo never sits in memory at once.
export function readBlobs(cwd, ref, paths, maxBytes, onText) {
  return new Promise((resolve, reject) => {
    const p = spawn("git", ["-C", cwd, "cat-file", "--batch"], { windowsHide: true });
    // Chunks pile up until a header or a whole blob is there: joining on every
    // chunk would copy a big blob once per chunk.
    let buf = Buffer.alloc(0), pending = [], pendingLength = 0, i = 0, need = null, skip = 0, err = "";
    const take = (n) => {
      if (buf.length < n && pending.length) { buf = Buffer.concat([buf, ...pending]); pending = []; pendingLength = 0; }
      return buf.length >= n;
    };
    const next = () => {
      while (i < paths.length) {
        if (skip) {
          take(1);
          const n = Math.min(skip, buf.length);
          buf = buf.subarray(n); skip -= n;
          if (skip) return;
          i++; continue;
        }
        if (need === null) {
          let nl = buf.indexOf(10);
          if (nl < 0 && pending.length) { take(Infinity); nl = buf.indexOf(10); }
          if (nl < 0) return;
          const header = buf.subarray(0, nl).toString("utf8").split(" ");
          buf = buf.subarray(nl + 1);
          if (header[header.length - 1] === "missing") { i++; continue; }
          const size = Number(header[2]);
          if (size > maxBytes) { skip = size + 1; continue; }
          need = size;
        }
        if (buf.length + pendingLength < need + 1 || !take(need + 1)) return;
        onText(paths[i], buf.subarray(0, need).toString("utf8"));
        buf = buf.subarray(need + 1); need = null; i++;
      }
    };
    p.stdout.on("data", (b) => { pending.push(b); pendingLength += b.length; next(); });
    p.stderr.on("data", (b) => { err += b; });
    p.on("error", reject);
    p.on("close", (code) => (code === 0 && i === paths.length ? resolve() : reject(new Error(`git cat-file in ${cwd}: exit ${code}, ${i}/${paths.length} read. ${err.trim()}`))));
    p.stdin.end(paths.map((path) => `${ref}:${path}\n`).join(""));
  });
}
