// assistant/roundSnapshot.js — a working tree as it stands, kept as a git tree (the diff of a session's
// round — everything it changed, Bash and its commits included, not only what its Edit calls say). A state is the tree
// of HEAD with the files git status names as changed laid over it — written through a temporary index, so the repo's
// own index, refs and stash stay untouched, and status runs without its optional lock (Claude may commit meanwhile).
// Measured: about a second in a mid-size repo, a few in a large one (its status most of it); a clean repo
// is its HEAD's tree.
//   Nothing is written into the owner's repos: the blobs and trees a state needs go into a store of Kepler's own
// (data/round-store.git, a bare repo; GIT_OBJECT_DIRECTORY), the repo's objects read beside it (an alternate). Kept in
// the repo, unreferenced, they would pile up as loose objects in every repo a session works in (gc's "too many
// unreachable loose objects"). The store is pruned of what is older than the rounds kept (two weeks).
//   Files outside any repo (Claude's memory notes) go into the same store, their content written as loose objects by hand
// (no git process: the tool waits for it).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { SECRET_PATH } from "../scripts/delegate-guard.mjs";

export const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
// An untracked file larger than this is left out of a state (a dump, an archive left lying): hashing it costs more than
// its diff could show. So is one that holds secrets by its name (.env, a key): its content is not kept here.
const UNTRACKED_MAX = 5 << 20;
// A state read whole again after this long: git marks what it holds as used again, or prune would take it. A step is told
// for two weeks, and what it was measured from may be as old as that before it: prune waits so much longer.
const WHOLE_MS = 3 * 86_400_000, PRUNE = "18.days.ago";
// A side larger than this is shown by its numbers only.
export const TEXT_MAX = 2 << 20;

function git(cwd, args, { input = null, env = null, max = 256 << 20 } = {}) {
  return new Promise((resolve, reject) => {
    const p = execFile("git", args, { cwd, env: env ? { ...process.env, ...env } : process.env, maxBuffer: max, encoding: "buffer", windowsHide: true }, (e, out, err) => {
      if (e) {
        // git's own words, else why it did not run: a folder that is gone starts no git at all (ENOENT, nothing on stderr).
        const gone = !err?.length && e.code === "ENOENT" && !fs.existsSync(cwd);
        const why = err?.length ? String(err).trim().split("\n").pop() : gone ? `the folder is gone (${cwd})` : e.message;
        e.message = `git ${args[0] === "--no-optional-locks" ? args[1] : args[0]}: ${why}`;
        if (gone) e.status = 410; // what it held cannot be read any more: Gone, not a server fault
        reject(e);
      }
      else resolve(out);
    });
    if (input != null) p.stdin.end(input);
  });
}
const text = (b) => b.toString("utf8").trim();

// One spelling of a path to compare by: its real one (a short 8.3 name — the temp folder's ABCDE~1 — as git writes it in
// full; a file that is gone by its nearest folder there), on Windows without its case.
export function samePath(p) {
  let dir = path.resolve(p), rest = "";
  for (;;) {
    try { dir = fs.realpathSync.native(dir); break; } catch {}
    const up = path.dirname(dir);
    if (up === dir) break;
    rest = path.join(path.basename(dir), rest);
    dir = up;
  }
  const full = rest ? path.join(dir, rest) : dir;
  return process.platform === "win32" ? full.toLowerCase() : full;
}

// Git's own test for a binary: a NUL in its first 8000 bytes.
export const isBinary = (buf) => buf.subarray(0, 8000).includes(0);

export function createSnapshots({ storeDir = path.resolve("data/round-store.git") } = {}) {
  const roots = new Map(); // a folder → its repo's root, or null
  const objects = new Map(); // a root → the env that writes into the store and reads the repo's objects beside it
  const queues = new Map(); // a root → the state under way (one at a time per repo)
  // A root → { state, looks, full }: its last one, what each changed file looked like then, when it was last read whole. Kept
  // beside the store over a restart: a repo with a thousand files uncommitted takes half a minute the first time.
  const known = new Map(), knownFile = path.join(storeDir, "kepler-states.json");
  try { for (const [k, x] of JSON.parse(fs.readFileSync(knownFile, "utf8"))) known.set(k, { ...x, looks: new Map(x.looks) }); }
  catch (e) { if (e.code !== "ENOENT") console.warn(`[rounds] ${knownFile} unreadable, every state is read anew: ${e.message}`); }
  let keeping = null;
  function keepKnown() {
    keeping ??= setTimeout(() => {
      keeping = null;
      store().then(() => fs.promises.writeFile(knownFile, JSON.stringify([...known].map(([k, x]) => [k, { ...x, looks: [...x.looks] }])))).catch((e) => console.warn(`[rounds] ${knownFile} not written: ${e.message}`));
    }, 2000).unref();
  }
  const commons = new Map(); // a root → the .git its worktrees share

  // The repo a file or folder is in; null outside any (a folder that is gone is looked up by its nearest parent).
  async function repoOf(p) {
    let dir = path.resolve(p);
    while (!fs.existsSync(dir)) { const up = path.dirname(dir); if (up === dir) return null; dir = up; }
    if (fs.statSync(dir).isFile()) dir = path.dirname(dir);
    const k = samePath(dir);
    if (!roots.has(k)) roots.set(k, git(dir, ["rev-parse", "--show-toplevel"]).then((b) => path.resolve(text(b)), () => null));
    return roots.get(k);
  }

  function commonOf(root) {
    const k = samePath(root);
    if (!commons.has(k)) {
      commons.set(k, git(root, ["rev-parse", "--git-common-dir"]).then((b) => path.resolve(root, text(b))));
      commons.get(k).catch(() => commons.delete(k));
    }
    return commons.get(k);
  }

  // Git in a repo with the store's objects: new ones written there, the repo's read as an alternate (a worktree's are its
  // main repo's, --git-common-dir).
  function inStore(root) {
    const k = samePath(root);
    if (!objects.has(k)) {
      objects.set(k, Promise.all([store(), commonOf(root)]).then(([dir, common]) => ({
        GIT_OBJECT_DIRECTORY: path.join(dir, "objects"), GIT_ALTERNATE_OBJECT_DIRECTORIES: path.join(common, "objects"),
      })));
      objects.get(k).catch(() => objects.delete(k));
    }
    return objects.get(k);
  }

  // The tree of the working tree now: HEAD's, with what status names laid over it. Nested repos (an untracked folder
  // with a .git, "dir/") and submodules stay out.
  async function take(root) {
    // Its HEAD comes along (v2's header): a git process of its own would cost as much again.
    const st = (await git(root, ["--no-optional-locks", "status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all", "--no-renames", "--ignore-submodules=all"])).toString("utf8");
    const looks = new Map(), left = new Set(); // a changed file → its status, time and size; the untracked ones left out
    let head = null;
    for (const e of st.split("\0")) {
      if (e.startsWith("# branch.oid ")) { const oid = e.slice(13); if (/^[0-9a-f]+$/.test(oid)) head = oid; continue; }
      // "1 …" changed, "u …" unmerged, "? " untracked: the path after 8, 10 or 1 fields.
      const p = /^(?:1 (?:\S+ ){7}|u (?:\S+ ){9}|\? )([^]+)$/.exec(e)?.[1];
      if (!p || p.endsWith("/")) continue;
      const on = fs.statSync(path.join(root, p), { throwIfNoEntry: false });
      if (e.startsWith("? ") && (!on || on.size > UNTRACKED_MAX || SECRET_PATH.test(p))) { left.add(p); continue; }
      looks.set(p, `${e}:${on?.mtimeMs}:${on?.size}`);
    }
    // Asked after every command, and most change nothing: the last state again, for one git run instead of four. Else only
    // what looks different since then is read, laid over that state: a repo with a thousand files uncommitted has them read once.
    const k = samePath(root), had = known.get(k), same = !!had && had.state.head === head && Date.now() - had.full < WHOLE_MS;
    const moved = same ? [...new Set([...had.looks.keys(), ...looks.keys()])].filter((p) => had.looks.get(p) !== looks.get(p) && !left.has(p)) : [...looks.keys()];
    if (same && !moved.length) return { ...had.state, at: new Date().toISOString() };
    const whole = () => build(root, head, [...looks.keys()], head);
    // Laid over a state whose objects are gone from the store: whole.
    const state = same ? await build(root, head, moved, had.state.tree).catch(whole) : await whole();
    known.set(k, { state, looks, full: same ? had.full : Date.now() });
    keepKnown();
    return state;
  }
  // over: the tree the changed files are laid over; null: an empty one.
  async function build(root, head, dirty, over) {
    if (!dirty.length) return { head, tree: head ? text(await git(root, ["rev-parse", `${head}^{tree}`])) : EMPTY_TREE, at: new Date().toISOString() };
    const env = { ...(await inStore(root)), GIT_INDEX_FILE: path.join(os.tmpdir(), `kepler-round-${randomUUID()}.idx`) };
    try {
      await git(root, over && over !== EMPTY_TREE ? ["read-tree", over] : ["read-tree", "--empty"], { env });
      // --remove: a file the working tree no longer has leaves the tree.
      await git(root, ["update-index", "--add", "--remove", "-z", "--stdin"], { env, input: dirty.map((p) => `${p}\0`).join("") });
      return { head, tree: text(await git(root, ["write-tree"], { env })), at: new Date().toISOString() };
    } finally { fs.rm(env.GIT_INDEX_FILE, { force: true }, () => {}); }
  }
  // One at a time per repo, in the order asked.
  function state(root) {
    const k = samePath(root), run = (queues.get(k) ?? Promise.resolve()).catch(() => {}).then(() => take(root));
    queues.set(k, run.catch(() => {}));
    return run;
  }

  // ── The store for files outside any repo ──
  let storeReady = null;
  function store() {
    storeReady ??= fs.existsSync(path.join(storeDir, "HEAD")) ? Promise.resolve(storeDir)
      : git(path.dirname(storeDir), ["init", "--bare", "-q", storeDir]).then(() => storeDir);
    return storeReady;
  }
  // A file's content as a blob of the store (written as git writes a loose object); null: there is no such file.
  async function keepLoose(abs, { keep = true } = {}) {
    let buf;
    try { buf = await fs.promises.readFile(abs); } catch (e) { if (e.code === "ENOENT" || e.code === "EISDIR") return null; throw e; }
    if (buf.length > TEXT_MAX) buf = Buffer.from(`(${buf.length} bytes — too large to keep)\n`);
    const raw = Buffer.concat([Buffer.from(`blob ${buf.length}\0`), buf]);
    const sha = createHash("sha1").update(raw).digest("hex");
    if (!keep) return sha; // only whether it changed: a file that holds secrets
    const dir = path.join(await store(), "objects", sha.slice(0, 2)), file = path.join(dir, sha.slice(2));
    if (!fs.existsSync(file)) {
      await fs.promises.mkdir(dir, { recursive: true });
      const tmp = `${file}.${randomUUID()}.tmp`;
      await fs.promises.writeFile(tmp, zlib.deflateSync(raw));
      await fs.promises.rename(tmp, file).catch((e) => { if (!fs.existsSync(file)) throw e; });
    } else await fs.promises.utimes(file, new Date(), new Date()).catch(() => {}); // used again: not pruned with the old ones
    return sha;
  }
  // What changed from tree a to tree b: [{ path, from (a rename's old path), status A M D R T, a, b (blobs; null
  // where the side has none), adds, dels (null for a binary) }].
  async function diff(root, a, b) {
    if (a === b) return [];
    const env = root === storeDir ? null : await inStore(root);
    const tokens = (await git(root, ["diff", "--raw", "--numstat", "-z", "-M", "--no-abbrev", "--no-color", a, b], { env })).toString("utf8").split("\0");
    const files = [], byPath = new Map();
    let i = 0;
    for (; i < tokens.length && tokens[i].startsWith(":"); ) {
      const [, , sa, sb, st] = tokens[i].slice(1).split(" ");
      const status = st[0], two = status === "R" || status === "C";
      const f = { path: tokens[two ? i + 2 : i + 1], from: two ? tokens[i + 1] : null, status, a: /^0+$/.test(sa) ? null : sa, b: /^0+$/.test(sb) ? null : sb, adds: null, dels: null };
      files.push(f);
      byPath.set(f.path, f);
      i += two ? 3 : 2;
    }
    while (i < tokens.length) {
      const t = tokens[i];
      if (!t) { i++; continue; }
      const [ad, de, p] = t.split("\t");
      const name = p || tokens[i + 2]; // a rename: "adds\tdels\t", then the old path and the new
      i += p ? 1 : 3;
      const f = byPath.get(name);
      if (f && ad !== "-") { f.adds = Number(ad); f.dels = Number(de); }
    }
    return files;
  }

  // Blobs by their ids, in one git process ({ sha: Buffer }; one spawn is ~0.15 s on Windows).
  async function blobs(root, shas) {
    const want = [...new Set(shas.filter(Boolean))];
    if (!want.length) return {};
    const out = await git(root, ["cat-file", "--batch"], { input: want.map((s) => `${s}\n`).join(""), env: root === storeDir ? null : await inStore(root) });
    const got = {};
    let p = 0;
    for (const sha of want) {
      const nl = out.indexOf(10, p), head = out.subarray(p, nl).toString("utf8").split(" ");
      if (head[1] === "missing") throw new Error(`${sha.slice(0, 8)} is gone (a round's states are kept two weeks)`);
      const size = Number(head[2]);
      got[sha] = out.subarray(nl + 1, nl + 1 + size);
      p = nl + 1 + size + 1;
    }
    return got;
  }
  // The commits from one HEAD to another, newest first (20 at most): when each was written (at, ms: a rebase, an amend and a
  // pick keep it) and when it was put there (put), whether it merges, the files it names.
  async function commits(root, from, to) {
    if (!from || !to || from === to) return [];
    const out = await git(root, ["-c", "core.quotepath=false", "log", "--format=%x01%h%x00%s%x00%at%x00%ct%x00%p", "--name-only", "-n", "20", `${from}..${to}`]).then((b) => b.toString("utf8"), () => "");
    return out.split("\x01").filter(Boolean).map((c) => {
      const [head, ...names] = c.split("\n"), [sha, subject, at, put, parents] = head.split("\0");
      return { sha, subject, at: Number(at) * 1000, put: Number(put) * 1000, merge: parents.includes(" "), files: names.filter(Boolean) };
    });
  }
  // Whether a commit is on no branch any more (a reset dropped it), and whether the repo ignores a file.
  const dropped = (root, sha) => git(root, ["for-each-ref", "--count=1", "--contains", sha, "refs/heads", "refs/remotes", "refs/tags"]).then((b) => !text(b));
  const ignores = (root, file) => git(root, ["check-ignore", "-q", "--", file]).then(() => true, () => false);
  // The lines added and removed between pairs of blobs ([a, b], null: not there) → [{ adds, dels }], a binary's null: each
  // pair one file of two trees made for it, so any number of them is three git runs.
  async function pairs(root, list) {
    if (!list.length) return [];
    const env = root === storeDir ? null : await inStore(root);
    const tree = async (side) => text(await git(root, ["mktree", "--missing"], { env, input: list.map((p, i) => (p[side] ? `100644 blob ${p[side]}\t${i}\n` : "")).join("") }));
    const out = (await git(root, ["diff", "--numstat", "--no-renames", "--no-color", await tree(0), await tree(1)], { env })).toString("utf8");
    const got = list.map(() => ({ adds: 0, dels: 0 }));
    for (const l of out.split("\n").filter(Boolean)) { const [a, d, i] = l.split("\t"); got[i] = a === "-" ? { adds: null, dels: null } : { adds: Number(a), dels: Number(d) }; }
    return got;
  }

  // What the store holds from before the rounds kept (two weeks): unreferenced, so prune takes what is older.
  const prune = () => (fs.existsSync(path.join(storeDir, "HEAD")) ? git(storeDir, ["prune", `--expire=${PRUNE}`]).then(() => true) : Promise.resolve(false));

  return { repoOf, commonOf, state, keepLoose, diff, blobs, pairs, commits, dropped, ignores, store, prune };
}
