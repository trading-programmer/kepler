// assistant/sessionRounds.js — a session's rounds and what each of its steps changed (the chat's Changes,
// assistant/sessionChanges.js). A round is a turn: from their prompt, sent while the session was idle, to its result; what
// they send meanwhile is part of it — or a turn the session starts on its own (a background task ended and the CLI woke
// the model), from its first message to its result.
//   The working tree of the session's repo is kept as a tree (assistant/roundSnapshot.js) at the round's start and after
// every tool call that may change it: an edit's, a command's. The diff between two such states is what that step changed —
// a script's files and Claude's own commits, too, which no edit call names. What the last state of a round has beyond its
// steps came meanwhile: another session in the same checkout, their editor.
//   Before a tool changes anything (the session's PreToolUse hook, before): an edit waits for its repo's start state —
// taken then for a repo the round had not met yet (an edit in another repo) —, a file outside any repo is kept as it
// was (its first touch in the round), a command waits for the session's own repo — in a session whose folder holds
// repos rather than being one, for the repos the command names — and for the state after the command before it, so no
// change is taken for the next one's. The start costs the prompt nothing (the snapshot runs while Claude reads and thinks).
//   Kept per session id in data/session-rounds.json for two weeks (the snapshot store is pruned after that); a round
// from before Kepler hosted the session has no snapshot and is not listed.

import fs from "node:fs";
import path from "node:path";
import { createSnapshots, samePath, isBinary, TEXT_MAX } from "./roundSnapshot.js";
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
// A tool waits at most this long for the state after the command before it; and a step names at most so many files (a
// folder unpacked, a dependency vendored: more is no reading).
const WAIT_MS = 5000, STEP_FILES = 400;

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
  load: () => [], begin: () => null, before: async () => {}, after: async () => null, end: () => null, steps: () => [], seen: () => null, see() {},
  commonOf: async (root) => root, pairs: async (root, list) => list.map(() => ({ adds: 0, dels: 0 })),
  text: async () => { throw Object.assign(new Error("no rounds are kept here"), { status: 404 }); },
};

// fallback(s): the repo (its folder) a session without one of its own works in most — what a command naming none is
// measured in; null: none known.
export function createRounds({ snap = createSnapshots(), store = fileStore(FILE), fallback = () => null } = {}) {
  const now = Date.now();
  // The snapshot store pruned once a start, out of the start's way.
  if (!process.env.NODE_TEST_CONTEXT) setTimeout(() => snap.prune().catch((e) => console.warn(`[rounds] the snapshot store was not pruned: ${e.message}`)), 600_000).unref();
  const kept = Object.fromEntries(Object.entries(store.load()).map(([id, rs]) => [id, rs.filter((r) => r.steps && now - Date.parse(r.startedAt) < KEEP_MS)]).filter(([, rs]) => rs.length));

  // What a resumed session had: its rounds as they were kept.
  const load = (sessionId) => (kept[sessionId] ?? []).map((r) => ({ ...r }));
  const plain = ({ n, promptId, prompt, startedAt, endedAt, steps, seen }) => ({ n, promptId, prompt, startedAt, endedAt, steps, ...(seen && { seen }) });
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
      x = { root, last: null, error: null }; // last: its state after the last step
      r.repos.push(x);
      r.pending.set(k, snap.state(root).then((st) => { x.last = st; }, (e) => { x.error = String(e.message ?? e).slice(0, 300); }));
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
      cwd: s.cwd, steps: [], repos: [], loose: {}, pending: new Map(), taking: new Map(), touches: new Map(), work: Promise.resolve(), commands: 0,
    };
    r.ready = repoIn(r, s.cwd).catch(() => null);
    s.rounds.push(r);
    s.round = r;
    return r;
  }

  // Before a tool runs (the session's PreToolUse hook), id its call's: an edit's file kept as it is, a command after the
  // start state. A session whose folder is no repo (a folder of repos) has no start state of its own: a command waits for
  // the states of the repos it names (commandRepos) — naming none, of the one the session works in most (fallback) —, the
  // first COMMAND_REPOS of the round; a repo the round has met already costs nothing more. What it may change is noted
  // for after().
  async function before(s, tool, input, cwd, id = null) {
    const r = s.round;
    if (!r || r.endedAt || !(COMMANDS.has(tool) || EDITS.has(tool))) return;
    const at = Date.now();
    // Edits of one message come close together and under the same words: they do not wait for each other.
    if (COMMANDS.has(tool) || r.commands) await Promise.race([r.work, new Promise((done) => { setTimeout(done, WAIT_MS).unref(); })]);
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
      const repos = await Promise.all([...roots.filter((x) => met.has(samePath(x))), ...fresh].map((x) => repoIn(r, x).catch(() => null)));
      r.touches.set(id, { at, repos: [...new Set([own, ...repos])].filter(Boolean) });
      return;
    }
    const f = input?.file_path ?? input?.notebook_path;
    if (typeof f !== "string" || !f) return;
    const abs = path.resolve(cwd || s.cwd, f), x = await repoIn(r, abs);
    r.touches.set(id, x ? { at, repos: [x] } : { at, repos: [], file: abs });
    if (x) return;
    if (!r.taking.has(abs)) r.taking.set(abs, snap.keepLoose(abs).then((sha) => { r.loose[abs] = sha; }));
    await r.taking.get(abs);
  }

  // What a repo has now that its last state had not: { root, files, made }, null for nothing. What git brought (a pull, a
  // switch, a merge: the HEAD moved and no commit is new) is no change of the session's.
  async function moved(x, since) {
    if (!x.last) return null; // its start could not be read: nothing to measure from
    const was = x.last, st = await snap.state(x.root);
    x.last = st;
    if (st.tree === was.tree && st.head === was.head) return null;
    let files = await snap.diff(x.root, was.tree, st.tree);
    const made = (await snap.commits(x.root, was.head, st.head)).filter((c) => !c.merge && c.at >= since - 2000);
    if (st.head !== was.head && st.head && !made.length) {
      const own = new Set((await snap.diff(x.root, `${st.head}^{tree}`, st.tree)).map((f) => f.path));
      files = files.filter((f) => own.has(f.path));
    }
    if (!files.length && !made.length) return null;
    return {
      root: x.root, files: files.slice(0, STEP_FILES), ...(files.length > STEP_FILES && { more: files.length - STEP_FILES }),
      ...(made.length && { made: made.map(({ sha, subject }) => ({ sha, subject })) }),
    };
  }
  async function looseNow(r, abs) {
    const a = r.loose[abs], b = await snap.keepLoose(abs);
    if (a === b) return null;
    r.loose[abs] = b;
    const [n] = await snap.pairs(await snap.store(), [[a, b]]);
    return { path: abs, from: null, status: !a ? "A" : !b ? "D" : "M", a, b, ...n };
  }

  // After a tool ran (the PostToolUse hook; nobody waits for it): what it changed, as a step of the round, one after the
  // other. why(id): what the call was for (assistant/sessionChanges.js whyOf), kept with the step: the chat may lose the call
  // to a compaction. → the step, or null when it changed nothing.
  function after(s, id, tool, why) {
    const r = s.round, t = r?.touches.get(id);
    if (!t) return Promise.resolve(null);
    r.touches.delete(id);
    const command = COMMANDS.has(tool);
    if (command) r.commands++;
    const run = r.work.then(async () => {
      const at = new Date().toISOString(), repos = [];
      for (const x of t.repos) {
        try { const m = await moved(x, t.at); if (m) repos.push(m); }
        catch (e) { console.warn(`[rounds] what ${tool} changed in ${path.basename(x.root)} was not read: ${e.message}`); }
      }
      const loose = t.file ? await looseNow(r, t.file) : null;
      if (!repos.length && !loose) return null;
      const step = { id, at, why: why(id), repos, ...(loose && { loose: [loose] }) };
      r.steps.push(step);
      if (r.endedAt) save(s);
      return step;
    }).finally(() => { if (command) r.commands--; });
    r.work = run.catch(() => {});
    return run;
  }

  // The round ends (its result, the session gone): what is there now beyond its steps — for each file whyOfFile(file) may
  // know the call that made it, the rest is a step of nobody's (why: null) —, then kept, once told(round) added what it
  // knows by then. closing: when that is done.
  function end(s, whyOfFile = () => null, told = async () => {}) {
    const r = s.round;
    if (!r) return null;
    s.round = null;
    r.endedAt = new Date().toISOString();
    r.closing = (async () => {
      await Promise.all([...r.pending.values(), ...r.taking.values()].map((p) => p.catch(() => {})));
      await r.work;
      const repos = [];
      // A folder deleted in the round (a temporary clone) costs its own part, not the others'.
      for (const x of r.repos) { try { const m = await moved(x, Date.parse(r.startedAt)); if (m) repos.push(m); } catch (e) { console.warn(`[rounds] the end of round ${r.n} in ${path.basename(x.root)} was not read: ${e.message}`); } }
      const rest = new Map(); // a why's key → its step
      for (const { files, ...m } of repos) for (const f of files.length ? files : [null]) {
        const why = f && whyOfFile(path.join(m.root, f.path)), k = why?.key ?? "";
        if (!rest.has(k)) rest.set(k, { id: why?.item ?? null, at: r.endedAt, why: why ?? null, repos: [] });
        const x = rest.get(k);
        let into = x.repos.find((y) => y.root === m.root);
        if (!into) x.repos.push(into = { ...m, files: [] });
        if (f) into.files.push(f);
      }
      r.steps.push(...rest.values());
      await told(r);
      save(s);
    })().catch((e) => console.warn(`[rounds] the end of round ${r.n} was not kept: ${e.message}`));
    return r;
  }

  // The steps of a session's rounds after a moment (none: all), oldest first.
  const steps = (s, since = null) => (s.rounds ?? []).flatMap((r) => (since ? r.steps.filter((x) => x.at > since) : r.steps));

  // Up to when the owner has seen the changes, on whatever device; kept with the newest round.
  const seen = (s) => (s.rounds ?? []).reduce((at, r) => (r.seen > at ? r.seen : at), "") || null;
  function see(s, at) {
    const r = s.rounds?.at(-1);
    if (!r || !(at > (seen(s) ?? ""))) return;
    r.seen = at;
    save(s);
  }

  // Both sides of a file by their blobs: { before, after } as text, or binary / large.
  async function text(root, a, b) {
    const dir = root ?? await snap.store(), got = await snap.blobs(dir, [a, b]), x = a ? got[a] : null, y = b ? got[b] : null;
    if ((x && isBinary(x)) || (y && isBinary(y))) return { binary: true };
    if ((x?.length ?? 0) > TEXT_MAX || (y?.length ?? 0) > TEXT_MAX) return { large: true };
    return { before: x?.toString("utf8") ?? null, after: y?.toString("utf8") ?? null };
  }
  const pairs = async (root, list) => snap.pairs(root ?? await snap.store(), list);

  return { load, begin, before, after, end, steps, seen, see, text, pairs, commonOf: snap.commonOf };
}
