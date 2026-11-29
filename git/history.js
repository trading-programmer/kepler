// git/history.js — the Git station's History: the commits of a branch or of all of them a page at a time, in date order
// (no parent before its children: the page draws the graph's lanes from the parents), with the refs on each; a search
// through messages, authors and SHAs; one commit up close — its files against its first parent (a merge as its first
// parent saw it come in), and one file's diff as git writes it.
import { git, gitOk } from "./runner.js";
import { refName } from "./ops.js";

const RO = ["--no-optional-locks"];
const SEP = "\x1f";
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const PAGE = 300;
const MAX_DIFF = 400_000;
const LOG_FORMAT = ["%H", "%P", "%an", "%ae", "%at", "%s", "%D"].join("%x1f");
const shaArg = (s) => { const v = String(s ?? "").trim(); if (!/^[0-9a-f]{4,40}$/i.test(v)) throw Object.assign(new Error(`not a commit: ${s}`), { status: 400 }); return v; };

// "HEAD -> master, origin/master, tag: v1.24.0" → [{ kind: head|local|remote|tag, name }].
export function parseRefs(d, remotes = ["origin"]) {
  const out = [];
  for (const part of String(d ?? "").split(", ").filter(Boolean)) {
    if (part.startsWith("HEAD -> ")) out.push({ kind: "head", name: part.slice(8) });
    else if (part === "HEAD") out.push({ kind: "head", name: "HEAD" });
    else if (part.startsWith("tag: ")) out.push({ kind: "tag", name: part.slice(5) });
    else if (part.endsWith("/HEAD")) continue;
    else if (remotes.some((r) => part.startsWith(`${r}/`))) out.push({ kind: "remote", name: part });
    else out.push({ kind: "local", name: part });
  }
  return out;
}
export function parseLog(out, remotes) {
  return String(out).split("\n").filter(Boolean).map((line) => {
    const [sha, parents, author, email, at, subject, refs] = line.split(SEP);
    return { sha, parents: parents ? parents.split(" ") : [], author, email, at: new Date(Number(at) * 1000).toISOString(), subject, refs: parseRefs(refs, remotes) };
  });
}
const remotesOf = async (repo) => (await gitOk(repo, [...RO, "remote"])).split("\n").filter(Boolean);

// A page of commits. ref: "HEAD" (the checked-out branch), "all" (every branch, remote branch and tag) or a ref;
// q: a search — messages and authors (case-insensitive) and a SHA's start — answered as one list, newest first.
export async function log(repo, { ref = "HEAD", skip = 0, limit = PAGE, firstParent = false, q = "" } = {}) {
  const remotes = await remotesOf(repo);
  const revs = ref === "all" ? ["--branches", "--remotes", "--tags", "HEAD"] : [ref === "HEAD" ? "HEAD" : refName(ref, "ref")];
  const base = [...RO, "log", `--format=${LOG_FORMAT}`, "--date-order", "--decorate=short", ...(firstParent ? ["--first-parent"] : [])];
  const n = Math.min(Math.max(1, Number(limit) || PAGE), 1000), from = Math.max(0, Number(skip) || 0);
  const query = String(q ?? "").trim();
  if (!query) {
    const r = await git(repo, [...base, `--skip=${from}`, `-n${n + 1}`, ...revs, "--"]);
    if (!r.ok && /does not have any commits|bad default revision/i.test(r.err)) return { commits: [], more: false };
    if (!r.ok) throw Object.assign(new Error(r.err.split("\n")[0]), { status: 409 });
    const commits = parseLog(r.out, remotes);
    return { commits: commits.slice(0, n), more: commits.length > n };
  }
  // git ANDs --grep with --author: two asks, and a SHA, joined.
  const want = n + from + 1;
  const [byMsg, byAuthor, bySha] = await Promise.all([
    git(repo, [...base, "-i", "--fixed-strings", `--grep=${query}`, `-n${want}`, ...revs, "--"]),
    git(repo, [...base, "-i", "--fixed-strings", `--author=${query}`, `-n${want}`, ...revs, "--"]),
    /^[0-9a-f]{4,40}$/i.test(query) ? git(repo, [...RO, "log", `--format=${LOG_FORMAT}`, "--decorate=short", "-n1", `${query}^{commit}`, "--"]) : Promise.resolve({ ok: false }),
  ]);
  const seen = new Map();
  for (const r of [bySha, byMsg, byAuthor]) if (r.ok) for (const c of parseLog(r.out, remotes)) if (!seen.has(c.sha)) seen.set(c.sha, c);
  const all = [...seen.values()].sort((a, b) => b.at.localeCompare(a.at));
  return { commits: all.slice(from, from + n), more: all.length > from + n, search: true };
}

// numstat and name-status, -z: [{ status, path, oldPath, add, del, binary }].
function parseFiles(numstat, namestatus) {
  const counts = new Map();
  const ns = numstat.split("\0");
  for (let i = 0; i < ns.length; i++) {
    const head = ns[i];
    if (!head) continue;
    const m = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(head);
    if (!m) continue;
    let p = m[3];
    if (!p) { i += 2; p = ns[i]; } // a rename: "add\tdel\t" then old, new
    counts.set(p, { add: m[1] === "-" ? null : Number(m[1]), del: m[2] === "-" ? null : Number(m[2]), binary: m[1] === "-" });
  }
  const files = [];
  const st = namestatus.split("\0");
  for (let i = 0; i < st.length; i++) {
    const code = st[i];
    if (!code) continue;
    const status = code[0];
    if (status === "R" || status === "C") { const oldPath = st[++i], p = st[++i]; files.push({ status, path: p, oldPath, ...(counts.get(p) ?? {}) }); }
    else { const p = st[++i]; files.push({ status, path: p, oldPath: null, ...(counts.get(p) ?? {}) }); }
  }
  return files;
}

// One commit up close.
export async function commit(repo, sha) {
  const s = shaArg(sha);
  const [meta, remotes] = await Promise.all([
    gitOk(repo, [...RO, "show", "-s", "--decorate=short", `--format=${["%H", "%P", "%an", "%ae", "%at", "%cn", "%ce", "%ct", "%D", "%B"].join("%x1f")}`, s, "--"]),
    remotesOf(repo),
  ]);
  const [full, parents, author, email, at, committer, cEmail, cAt, refs, ...body] = meta.split(SEP);
  const message = body.join(SEP).replace(/\s+$/, "");
  const [subject, ...rest] = message.split("\n");
  const base = parents ? parents.split(" ")[0] : EMPTY_TREE;
  const [numstat, namestatus] = await Promise.all([
    gitOk(repo, [...RO, "diff", "--numstat", "-z", "-M", base, full, "--"]),
    gitOk(repo, [...RO, "diff", "--name-status", "-z", "-M", base, full, "--"]),
  ]);
  return {
    sha: full, parents: parents ? parents.split(" ") : [], author, email, at: new Date(Number(at) * 1000).toISOString(),
    committer, committerEmail: cEmail, committedAt: new Date(Number(cAt) * 1000).toISOString(),
    refs: parseRefs(refs, remotes), subject, body: rest.join("\n").replace(/^\n+/, ""), files: parseFiles(numstat, namestatus),
  };
}

// One file's diff in a commit, as git writes it (against the first parent; oldPath: where a rename came from).
export async function fileDiff(repo, sha, file, oldPath = null) {
  const s = shaArg(sha);
  if (!file || /^-/.test(file)) throw Object.assign(new Error(`not a file: ${file}`), { status: 400 });
  const parents = (await gitOk(repo, [...RO, "rev-list", "--parents", "-n1", s])).split(" ").slice(1);
  const base = parents[0] ?? EMPTY_TREE;
  const out = await gitOk(repo, [...RO, "diff", "-U3", "-M", "--no-color", base, s, "--", ...(oldPath ? [oldPath] : []), file], { timeout: 60_000 });
  if (out.length > MAX_DIFF) return { file, large: true, size: out.length };
  return { file, binary: /^Binary files .* differ$/m.test(out), patch: out };
}
