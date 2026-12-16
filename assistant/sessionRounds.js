// assistant/sessionRounds.js — a session's rounds and what each changed ("I press a button and the diff
// of all files of the last or the running round shows"). A round is a turn: from their prompt, sent while the session was
// idle, to its result; what they send meanwhile is part of it — or a turn the session starts on its own (a background
// task ended and the CLI woke the model), from its first message to its result. At its start the working tree of the session's repo is
// kept as a tree (assistant/roundSnapshot.js), at its end again: the diff between them is everything that changed — Edit
// and Write, Bash and its scripts, Claude's own commits — and what changed alongside (another session in the same
// checkout, their editor), which the chat's tool calls tell apart (sessionHost roundFiles).
//   Before a tool changes anything (the session's PreToolUse hook, before): an edit waits for its repo's start state —
// taken then for a repo the round had not met yet (an edit in another repo) —, a file outside any repo is kept as it
// was (its first touch in the round), a command waits for the session's own repo — in a session whose folder holds
// repos rather than being one, for the repos the command names. So no change gets ahead of the state
// it is measured from; the start costs the prompt nothing (the snapshot runs while Claude reads and thinks).
//   Kept per session id in data/session-rounds.json for two weeks (the snapshot store is pruned after that); a round
// from before Kepler hosted the session has no snapshot and is not listed.

import fs from "node:fs";
import path from "node:path";
import { createSnapshots, samePath, storePath, isBinary, TEXT_MAX } from "./roundSnapshot.js";
import { renameOverAsync } from "../core/renameOver.js";

const FILE = path.resolve("data/session-rounds.json");
const KEEP_MS = 14 * 86_400_000;
const ROUNDS_KEPT = 300; // a session's last ones
export const EDITS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit"]);
export const COMMANDS = new Set(["Bash", "PowerShell"]);

// The paths a shell command names (the tally of a session's repos counts them too, sessionHost countRepos): absolute
// ones — C:\… or C:/…, Git Bash's /c/… (not the "s://" of a URL), elsewhere /… —, the folders it changes into (cd, pushd,
// Set-Location, Push-Location, sl, git -C) and relative paths with a folder in them, those two from the command's folder.
export const IN_SHELL = /(?<![\w.:/])\/[a-z]\/[^\s'"`;|&<>()]+|(?<!\w)[a-zA-Z]:(?:\\|\/(?!\/))[^\s'"`;|&<>()]+/g;
const POSIX_PATH = /(?<![\w.:/~$-])\/[\w.@+-]+(?:\/[\w.@+-]+)*\/?/g;
const INTO = /(?:^|[\s;&|(])(?:cd|pushd|Set-Location|Push-Location|sl)\s+(?:-(?:Literal)?Path\s+)?("[^"]*"|'[^']*'|[^\s;&|)]+)|\bgit\s+-C\s+("[^"]*"|'[^']*'|[^\s;&|)]+)/gi;
const RELATIVE = /(?<![\w$@~:/\\.%-])(?:\.{1,2}[\\/])?[\w@-][\w.@-]*(?:[\\/][\w.@-]+)+[\\/]?/g;
const A_URL = /[a-z][\w+.-]*:\/\/\S+/gi;
const PATHS_PER_COMMAND = 16;
export function commandPaths(command, cwd) {
  const text = String(command ?? ""), out = new Set();
  const add = (p) => { if (out.size < PATHS_PER_COMMAND) out.add(path.resolve(cwd, p)); };
  for (const m of text.matchAll(IN_SHELL)) add(process.platform === "win32" ? m[0].replace(/^\/([a-z])\//i, "$1:/") : m[0]);
  if (process.platform !== "win32") for (const m of text.matchAll(POSIX_PATH)) add(m[0]);
  for (const m of text.matchAll(INTO)) { const p = (m[1] ?? m[2]).replace(/^["']|["']$/g, ""); if (p && !/^[-$~]/.test(p)) add(p); }
  for (const m of text.replace(A_URL, " ").matchAll(RELATIVE)) add(m[0]);
  return [...out];
}
// The repos those paths lie in — and the folder it runs in (extra), where an earlier cd left the shell —, by their .git
// on disk (no git run; a few stats a path).
export function commandRepos(command, cwd, extra = []) {
  const roots = new Map(), seen = new Map();
  const rootAt = (p) => {
    const trail = [];
    let dir = p, root = null;
    for (;;) {
      if (seen.has(dir)) { root = seen.get(dir); break; }
      trail.push(dir);
      if (fs.existsSync(path.join(dir, ".git"))) { root = dir; break; }
      const up = path.dirname(dir);
      if (up === dir) break;
      dir = up;
    }
    for (const d of trail) seen.set(d, root);
    return root;
  };
  for (const p of [...extra, ...commandPaths(command, cwd)]) { const root = rootAt(path.resolve(p)); if (root) roots.set(samePath(root), root); }
  return [...roots.values()];
}
// A session in a folder of repos (no repo of its own) changes them through its commands: a command's repos are kept
// before it runs, at most this many a round (a state is 1–2 s a repo, and the command waits for it).
const COMMAND_REPOS = 4;

function fileStore(file) {
  if (process.env.NODE_TEST_CONTEXT) return { load: () => ({}), save() {} };
  let timer = null, last = null;
  return {
    load() {
      try { return JSON.parse(fs.readFileSync(file, "utf8")); }
      catch (e) { if (e.code !== "ENOENT") console.warn(`[rounds] ${file} unreadable, keeping none: ${e.message}`); return {}; }
    },
    // Written a moment later, the last one whole (several rounds may end close together).
    save(all) {
      last = all;
      timer ??= setTimeout(() => {
        timer = null;
        const tmp = `${file}.tmp`;
        fs.promises.writeFile(tmp, JSON.stringify(last)).then(() => renameOverAsync(tmp, file))
          .catch((e) => console.warn(`[rounds] ${file} not written: ${e.message}`));
      }, 500);
    },
  };
}

// No rounds kept (the host under node --test): nothing is listed, nothing waits.
export const NO_ROUNDS = {
  load: () => [], begin: () => null, before: async () => {}, end: () => null, list: () => [],
  changes: async () => { throw Object.assign(new Error("no rounds are kept here"), { status: 404 }); },
  file: async () => { throw Object.assign(new Error("no rounds are kept here"), { status: 404 }); },
};

// fallback(s): the repo (its folder) a session without one of its own works in most — what a command naming none is
// measured in; null: none known.
export function createRounds({ snap = createSnapshots(), store = fileStore(FILE), fallback = () => null } = {}) {
  const now = Date.now();
  // The snapshot store pruned once a start, out of the start's way.
  if (!process.env.NODE_TEST_CONTEXT) setTimeout(() => snap.prune().catch((e) => console.warn(`[rounds] the snapshot store was not pruned: ${e.message}`)), 600_000).unref();
  const kept = Object.fromEntries(Object.entries(store.load()).map(([id, rs]) => [id, rs.filter((r) => now - Date.parse(r.startedAt) < KEEP_MS)]).filter(([, rs]) => rs.length));
  const cache = new Map(); // a finished range's changes ("<sessionId>:<from>:<to>"), the last 20
  // The last changes read of each range, live ones too: a file of the list the viewer shows comes from that list (its
  // blobs are what the list showed), not from a working tree read again — a live state costs ~1.6 s in Kepler's repo.
  const recent = new Map();

  // What a resumed session had: its rounds as they were kept.
  const load = (sessionId) => (kept[sessionId] ?? []).map((r) => ({ ...r, repos: r.repos.map((x) => ({ ...x })), pending: new Map(), taking: new Map() }));
  const plain = (r) => ({
    n: r.n, promptId: r.promptId, prompt: r.prompt, startedAt: r.startedAt, endedAt: r.endedAt, cwd: r.cwd, stats: r.stats,
    repos: r.repos.map(({ root, a, b, error }) => ({ root, a, b, error: error ?? null })), loose: r.loose, ...(r.sketch && { sketch: r.sketch }),
    ...(r.review && { review: r.review }),
  });
  function save(s) {
    if (!s.sessionId) return;
    kept[s.sessionId] = s.rounds.filter((r) => r.endedAt).slice(-ROUNDS_KEPT).map(plain);
    store.save(kept);
  }

  // The repo of a path in the round: its start state, taken now if the round had not met it. null: no repo there.
  async function repoIn(r, p) {
    const root = await snap.repoOf(p);
    if (!root) return null;
    const k = samePath(root);
    let x = r.repos.find((y) => samePath(y.root) === k);
    if (!x) {
      x = { root, a: null, b: null, error: null };
      r.repos.push(x);
      r.pending.set(k, snap.state(root).then((st) => { x.a = st; }, (e) => { x.error = String(e.message ?? e).slice(0, 300); }));
    }
    await r.pending.get(k);
    return x;
  }

  // A round starts (send, with the session idle; or a turn the session starts on its own, its prompt none — the host
  // anchors it on the turn's first item): its number, their prompt, the state of the session's repo.
  function begin(s, { promptId, prompt }) {
    s.rounds ??= [];
    const r = {
      n: (s.rounds.at(-1)?.n ?? 0) + 1, promptId, prompt: String(prompt ?? "").slice(0, 400), startedAt: new Date().toISOString(), endedAt: null,
      cwd: s.cwd, stats: null, repos: [], loose: { a: {}, b: null }, pending: new Map(), taking: new Map(),
    };
    r.ready = repoIn(r, s.cwd).catch(() => null);
    s.rounds.push(r);
    s.round = r;
    return r;
  }

  // Before a tool runs (the session's PreToolUse hook): an edit's file kept as it is, a command after the start state.
  // A session whose folder is no repo (a folder of repos) has no start state of its own: a command waits for the states
  // of the repos it names (commandRepos) — naming none, of the one the session works in most (fallback) —, the first
  // COMMAND_REPOS of the round; a repo the round has met already costs nothing more.
  async function before(s, tool, input, cwd) {
    const r = s.round;
    if (!r || r.endedAt) return;
    if (COMMANDS.has(tool)) {
      // A session in a repo of its own takes the other repos its commands name too: one working in another repo by
      // its commands (cd …/other && …) changed it unseen (2026-12-01: a session in one repo edited, tested and committed
      // another all day, its rounds "changed no file"). Naming none, a command in a folder of repos works in the repo
      // the session works in most; in a repo of its own, in that one.
      const own = await r.ready;
      let roots = commandRepos(input?.command, cwd || s.cwd, cwd ? [cwd] : []);
      if (!roots.length && !own) { const f = fallback(s); if (f) roots = [f]; }
      const met = new Set(r.repos.map((x) => samePath(x.root)));
      const fresh = roots.filter((x) => !met.has(samePath(x))).slice(0, Math.max(0, COMMAND_REPOS - (r.byCommand ?? 0)));
      r.byCommand = (r.byCommand ?? 0) + fresh.length;
      await Promise.all([...roots.filter((x) => met.has(samePath(x))), ...fresh].map((x) => repoIn(r, x).catch(() => null)));
      return;
    }
    const f = EDITS.has(tool) ? input?.file_path ?? input?.notebook_path : null;
    if (typeof f !== "string" || !f) return;
    const abs = path.resolve(cwd || s.cwd, f);
    if (await repoIn(r, abs)) return;
    const k = path.resolve(abs);
    if (!r.taking.has(k)) r.taking.set(k, snap.keepLoose(k).then((sha) => { r.loose.a[k] = sha; }));
    await r.taking.get(k);
  }

  // The round ends (its result, the session gone): the states after it, its numbers, kept.
  function end(s) {
    const r = s.round;
    if (!r) return null;
    s.round = null;
    r.endedAt = new Date().toISOString();
    r.closing = (async () => {
      await Promise.all([...r.pending.values(), ...r.taking.values()].map((p) => p.catch(() => {})));
      for (const x of r.repos) {
        if (!x.a) continue;
        try { x.b = await snap.state(x.root); } catch (e) { x.error = String(e.message ?? e).slice(0, 300); }
      }
      if (Object.keys(r.loose.a).length) {
        r.loose.b = {};
        for (const k of Object.keys(r.loose.a)) r.loose.b[k] = await snap.keepLoose(k).catch(() => null);
      }
      const c = await changes(s, r.n, r.n);
      r.stats = { files: c.files.length, adds: c.files.reduce((n, f) => n + (f.adds ?? 0), 0), dels: c.files.reduce((n, f) => n + (f.dels ?? 0), 0), commits: c.commits.length };
      save(s);
    })().catch((e) => console.warn(`[rounds] the end of round ${r.n} was not kept: ${e.message}`));
    return r;
  }

  const list = (s) => (s.rounds ?? []).map((r) => ({
    n: r.n, promptId: r.promptId, prompt: r.prompt, startedAt: r.startedAt, endedAt: r.endedAt, running: !r.endedAt, stats: r.stats,
    error: r.repos.find((x) => x.error)?.error ?? null, sketch: r.sketch ?? null,
  }));

  // A round's review (assistant/roundReview.js): the intents its reader marked understood, by their ids — optional, kept
  // with the round. → the ids marked now.
  function setReviewed(s, n, id, on) {
    const r = (s.rounds ?? []).find((x) => x.n === n);
    if (!r) throw Object.assign(new Error(`no round ${n} kept for this session`), { status: 404 });
    const ok = new Set(r.review?.ok ?? []);
    if (on) ok.add(id); else ok.delete(id);
    r.review = { ok: [...ok] };
    save(s);
    return r.review.ok;
  }

  // A round's picture (assistant/roundSketch.js: { path, caption, at }), kept with it over a restart.
  function setSketch(s, n, sketch) {
    const r = (s.rounds ?? []).find((x) => x.n === n);
    if (!r) throw Object.assign(new Error(`no round ${n} kept for this session`), { status: 404 });
    r.sketch = sketch;
    save(s);
    return r;
  }

  // What rounds from..to changed, as one: each repo from its state before the first of them that met it to its state
  // after the last (live: now, while the last one runs), the files outside a repo from their first touch to now.
  // { files: [{ file (absolute), path (shown), repo, status, from, a, b, adds, dels, root }], commits, live }.
  async function changes(s, from, to) {
    const rs = (s.rounds ?? []).filter((r) => r.n >= from && r.n <= to);
    if (!rs.length) throw Object.assign(new Error(`no round ${from}${to !== from ? `–${to}` : ""} kept for this session`), { status: 404 });
    const live = !rs.at(-1).endedAt;
    const key = `${s.sessionId}:${from}:${to}`;
    if (!live && rs.every((r) => r.stats) && cache.has(key)) return cache.get(key);
    await Promise.all(rs.flatMap((r) => [...r.pending.values(), ...r.taking.values()]).map((p) => p.catch(() => {})));
    const files = [], commits = [], errors = [];
    const roots = new Map(); // root key → { root, a, b }
    for (const r of rs) for (const x of r.repos) {
      const k = samePath(x.root);
      if (x.error) errors.push(`${path.basename(x.root)}: ${x.error}`);
      if (!roots.has(k)) roots.set(k, { root: x.root, a: x.a, b: null });
      const y = roots.get(k);
      y.a ??= x.a;
      if (x.b) y.b = x.b;
    }
    // Each repo on its own: one that cannot be read now (its folder deleted in the round — a temporary clone) is said,
    // the others still shown (2026-12-02: one such folder failed the whole round's diff with "git status: ").
    for (const y of roots.values()) {
      if (!y.a) continue;
      const name = path.basename(y.root);
      try {
        if (!y.b || live) y.b = await snap.state(y.root, { live: true });
        const found = [];
        for (const f of await snap.diff(y.root, y.a.tree, y.b.tree)) found.push({ ...f, root: y.root, repo: name, file: path.join(y.root, f.path) });
        const made = (await snap.commits(y.root, y.a.head, y.b.head)).map((c) => ({ ...c, repo: name }));
        files.push(...found);
        commits.push(...made);
      } catch (e) { errors.push(`${name}: ${String(e.message ?? e).slice(0, 300)}`); }
    }
    // Outside a repo: each file from its first touch in these rounds to its last kept state (now, while one runs).
    const la = {}, lb = {};
    for (const r of rs) {
      for (const [k, sha] of Object.entries(r.loose.a)) if (!(k in la)) la[k] = sha;
      if (r.loose.b) Object.assign(lb, r.loose.b);
    }
    if (Object.keys(la).length) {
      if (live) for (const k of Object.keys(la)) lb[k] = await snap.keepLoose(k).catch(() => null);
      const dir = await snap.store();
      const [ta, tb] = [await snap.looseTree(la), await snap.looseTree(Object.fromEntries(Object.keys(la).map((k) => [k, lb[k] ?? null])))];
      for (const f of ta === tb ? [] : await snap.diff(dir, ta, tb)) files.push({ ...f, root: dir, repo: null, file: path.resolve(storePath(f.path)), path: path.resolve(storePath(f.path)), from: f.from && path.resolve(storePath(f.from)) });
    }
    const out = { files, commits, live, errors };
    if (!live) { cache.set(key, out); if (cache.size > 20) cache.delete(cache.keys().next().value); }
    recent.set(`${s.key}:${from}:${to}`, { at: Date.now(), out });
    if (recent.size > 40) recent.delete(recent.keys().next().value);
    return out;
  }

  // One file of rounds from..to, both sides: { before, after } as text, or binary / large with the sizes.
  async function file(s, from, to, abs) {
    const k = samePath(abs), had = recent.get(`${s.key}:${from}:${to}`);
    const find = (c) => c.files.find((x) => samePath(x.file) === k);
    let c = had && Date.now() - had.at < 15_000 && find(had.out) ? had.out : null;
    c ??= await changes(s, from, to);
    const f = find(c);
    if (!f) throw Object.assign(new Error(`${path.basename(abs)} did not change in this round`), { status: 404 });
    const got = await snap.blobs(f.root, [f.a, f.b]);
    const a = f.a ? got[f.a] : null, b = f.b ? got[f.b] : null;
    const size = { a: a?.length ?? 0, b: b?.length ?? 0 };
    const head = { file: f.file, path: f.path, repo: f.repo, status: f.status, from: f.from, adds: f.adds, dels: f.dels, a: f.a, b: f.b, size, live: c.live };
    if ((a && isBinary(a)) || (b && isBinary(b))) return { ...head, binary: true };
    if (size.a > TEXT_MAX || size.b > TEXT_MAX) return { ...head, large: true };
    return { ...head, before: a?.toString("utf8") ?? null, after: b?.toString("utf8") ?? null };
  }

  return { load, begin, before, end, list, setSketch, setReviewed, changes, file };
}

