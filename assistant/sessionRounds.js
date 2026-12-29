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
//   Whose a change is (ownerOf): an edit's is the file it names, nothing else; a command's what changed since it began; what
// changed before that, while the model thought, is nobody's — or that of another command still at work, a sub-agent's. A
// command in the background gets what is left when it ends by itself: while it runs (a dev server, all day) nothing tells
// its changes from the owner's. Work goes on after a round, too, told with the round begun last.
//   Kept per session id in data/session-rounds.json for two weeks (the snapshot store is pruned after that); a round
// from before Kepler hosted the session has no snapshot and is not listed.

import fs from "node:fs";
import path from "node:path";
import { createSnapshots, samePath, isBinary, TEXT_MAX } from "./roundSnapshot.js";
import { renameOverAsync } from "../core/renameOver.js";
import { SECRET_PATH } from "../scripts/delegate-guard.mjs";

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
const WAIT_MS = 5000, STEP_FILES = 400, TOUCHES = 300; // TOUCHES: the calls kept in mind

function fileStore(file) {
  if (process.env.NODE_TEST_CONTEXT) return { load: () => ({}), save() {} };
  let timer = null, last = null, leaving = null;
  return {
    load() {
      try { return JSON.parse(fs.readFileSync(file, "utf8")); }
      catch (e) { if (e.code !== "ENOENT") console.warn(`[rounds] ${file} unreadable, keeping none: ${e.message}`); return {}; }
    },
    // Written a moment later, the last one whole (steps come close together); what waits when Kepler stops, at once.
    save(all) {
      last = all;
      leaving ??= process.on("exit", () => { if (timer) fs.writeFileSync(file, JSON.stringify(last)); });
      timer ??= setTimeout(() => {
        timer = null;
        const tmp = `${file}.tmp`;
        fs.promises.writeFile(tmp, JSON.stringify(last)).then(() => renameOverAsync(tmp, file))
          .catch((e) => console.warn(`[rounds] ${file} not written: ${e.message}`));
      }, 3000);
    },
  };
}

// No rounds kept (the host under node --test): nothing is listed, nothing waits.
export const NO_ROUNDS = {
  keep: () => {},
  load: () => [], begin: () => null, before: async () => {}, after: async () => [], taskEnded: async () => [], end: () => null, steps: () => [], seen: () => null, see() {},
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

  // What a resumed session had: its rounds as they were kept; one a restart cut off ended with its last step. error: why one
  // did not come to its end.
  const load = (sessionId) => (kept[sessionId] ?? []).map((r) => ({ ...r, endedAt: r.endedAt ?? r.steps.at(-1)?.at ?? r.startedAt, ...(!r.endedAt && { cut: true, error: "cut off by a restart" }) }));
  const plain = ({ n, promptId, prompt, startedAt, endedAt, steps, seen, error, cut }) => ({ n, promptId, prompt, startedAt, endedAt: cut ? null : endedAt, steps, ...(seen && { seen }), ...(error && !cut && { error }) });
  function save(s) {
    if (!s.sessionId) return;
    kept[s.sessionId] = s.rounds.slice(-ROUNDS_KEPT).map(plain);
    store.save(kept);
  }

  // What is followed of a session, over its rounds: the repos met with their state after the last step, the calls under
  // way (touches: id → { at, repos, file, was, command, background, running }), and the work, one step after the other.
  const trackOf = (s) => (s.track ??= { repos: [], pending: new Map(), touches: new Map(), work: Promise.resolve(), commands: 0, byCommand: 0, own: Promise.resolve(null) });

  // The repo of a path: its start state, taken now if the round had not met it. null: no repo there.
  async function repoIn(t, p) {
    const root = await snap.repoOf(p);
    if (!root) return null;
    const k = samePath(root);
    let x = t.repos.find((y) => samePath(y.root) === k);
    if (!x) {
      x = { root, last: null };
      t.repos.push(x);
      t.pending.set(k, snap.state(root).then((st) => { x.last = st; }, (e) => console.warn(`[rounds] the state of ${root} was not read: ${e.message}`)));
    }
    await t.pending.get(k);
    return x;
  }

  // A round starts (send, with the session idle; or a turn the session starts on its own, its prompt none — the host
  // anchors it on the turn's first item): its number, their prompt, the state of the session's repo. What changed since
  // the last round is not the session's: measured anew — or, with a command of its own still at work, set down as nobody's.
  function begin(s, { promptId, prompt }) {
    s.rounds ??= [];
    const r = { n: (s.rounds.at(-1)?.n ?? 0) + 1, promptId, prompt: String(prompt ?? "").slice(0, 400), startedAt: new Date().toISOString(), endedAt: null, steps: [] };
    const t = trackOf(s);
    s.rounds.push(r);
    s.round = r;
    save(s); // so one a restart cuts off is known, whatever it had done by then
    if (![...t.touches.values()].some((x) => x.running)) { t.repos = []; t.pending = new Map(); }
    else {
      const repos = t.repos;
      t.commands++; // the round's first call waits for it, an edit too
      queue(t, () => settle(s, null, repos, Date.now(), () => null)).catch((e) => console.warn(`[rounds] what changed between two rounds was not read: ${e.message}`)).finally(() => { t.commands--; });
    }
    t.byCommand = 0;
    t.own = r.ready = repoIn(t, s.cwd).catch(() => null);
    return r;
  }

  // Before a tool runs (the session's PreToolUse hook), id its call's: an edit after its repo's start state, a command
  // after those of the repos it may change. A session whose folder is no repo (a folder of repos) has no start state of its
  // own: a command waits for the states of the repos it names (commandRepos) — naming none, of the one the session works in
  // most (fallback) —, the first COMMAND_REPOS of the round; a repo the round has met already costs nothing more.
  async function before(s, tool, input, cwd, id = null) {
    if (!s.rounds?.length || !(COMMANDS.has(tool) || EDITS.has(tool))) return;
    const t = trackOf(s);
    for (const [k, x] of t.touches) { if (t.touches.size <= TOUCHES) break; if (!x.running) t.touches.delete(k); }
    // Edits of one message come close together: they do not wait for each other.
    if (COMMANDS.has(tool) || t.commands) await Promise.race([t.work, new Promise((done) => { setTimeout(done, WAIT_MS).unref(); })]);
    if (COMMANDS.has(tool)) {
      // A session in a repo of its own takes the other repos its commands name too: one working in another repo by
      // its commands (cd …/other && …) changed it unseen (2026-12-01: a session in one repo edited, tested and committed
      // another all day, its rounds "changed no file"). Naming none, a command in a folder of repos works in the repo
      // the session works in most; in a repo of its own, in that one.
      const own = await t.own;
      let roots = commandRepos(input?.command, cwd || s.cwd, cwd ? [cwd] : []);
      if (!roots.length && !own) { const f = fallback(s); if (f) roots = [f]; }
      const met = new Set(t.repos.map((x) => samePath(x.root)));
      const fresh = roots.filter((x) => !met.has(samePath(x))).slice(0, Math.max(0, COMMAND_REPOS - t.byCommand));
      t.byCommand += fresh.length;
      const repos = await Promise.all([...roots.filter((x) => met.has(samePath(x))), ...fresh].map((x) => repoIn(t, x).catch(() => null)));
      t.touches.set(id, { at: Date.now(), repos: [...new Set([own, ...repos])].filter(Boolean), command: true, background: !!input?.run_in_background, running: true });
      return;
    }
    const f = input?.file_path ?? input?.notebook_path;
    if (typeof f !== "string" || !f) return;
    const file = path.resolve(cwd || s.cwd, f), x = await repoIn(t, file);
    // Its content now: what tells a change of a file no repo knows (outside of any, or ignored).
    t.touches.set(id, { at: Date.now(), repos: x ? [x] : [], file, was: await snap.keepLoose(file, { keep: !SECRET_PATH.test(file) }), running: true });
  }

  // What a repo has now that its last state had not: { files, made }, null for nothing. With the HEAD moved, only what the
  // session itself brought there: its own commits' files (written in this step, or in one before and put there anew: an
  // amend, a rebase, a pick), what stands uncommitted, and what a dropped commit took back. A pull's, a switch's, a
  // merge's files are git's.
  async function moved(s, x, since) {
    if (!x.last) return null; // its start could not be read: nothing to measure from
    const was = x.last, st = await snap.state(x.root);
    if (st.tree === was.tree && st.head === was.head) return null;
    let files = await snap.diff(x.root, was.tree, st.tree), made = [];
    if (st.head !== was.head && st.head) {
      // git's times are whole seconds. One the session made before and only comes back to (a switch) is no new one.
      const now = Math.floor(since / 1000) * 1000, before = steps(s).flatMap((step) => (step.repos ?? []).flatMap((r) => r.made ?? []));
      const mine = new Set(before.map((c) => c.at)), had = new Set(before.map((c) => c.sha));
      made = (await snap.commits(x.root, was.head, st.head)).filter((c) => !c.merge && !had.has(c.sha) && c.put >= now && (c.at >= now || mine.has(c.at)));
      const own = new Set(made.flatMap((c) => c.files));
      for (const f of await snap.diff(x.root, `${st.head}^{tree}`, st.tree)) { own.add(f.path); if (f.from) own.add(f.from); }
      const known = new Map(); // a file the session changed before → the states it had
      for (const step of steps(s)) for (const r of step.repos ?? []) if (r.root === x.root) for (const f of r.files) known.set(f.path, [...(known.get(f.path) ?? []), f.a, f.b]);
      const back = files.filter((f) => !own.has(f.path) && known.get(f.path)?.includes(f.b));
      if (back.length && was.head && await snap.dropped(x.root, was.head)) for (const f of back) own.add(f.path);
      files = files.filter((f) => own.has(f.path) || (f.from && own.has(f.from)));
    }
    x.last = st; // only now: a read that failed is tried again with the next step
    return files.length || made.length ? { files, made } : null;
  }

  // When a file was last touched, its new name or place included; null: it is gone.
  function touchedAt(file) {
    const st = fs.statSync(file, { throwIfNoEntry: false });
    return st ? Math.max(st.mtimeMs, st.ctimeMs) : null;
  }
  // Whose a change is: the edit's that names the file, this command's if it began before, that of another command still at
  // work (a sub-agent's), else nobody's.
  function ownerOf(t, id, file) {
    const k = samePath(file), now = t.touches.get(id), at = touchedAt(file), since = (x) => at === null || at >= x.at - 20;
    const edits = [...t.touches].filter(([, x]) => x.file && !x.over && samePath(x.file) === k);
    if (now?.file && samePath(now.file) === k) return id;
    if (edits.length) return edits.at(-1)[0];
    if (now?.command && since(now)) return id;
    return [...t.touches].filter(([k2, x]) => k2 !== id && x.command && x.running && !x.background && since(x)).at(-1)?.[0] ?? null;
  }

  // What changed up to now, as steps of whose it is; id: the call that ends here, null: a round's end. why(id): what a call
  // was for (assistant/sessionChanges.js whyOf), kept with the step: the chat may lose the call to a compaction. find(file):
  // the call that names a file nobody is known for (a session without hooks). → the steps, none when nothing changed.
  async function settle(s, id, repos, since, why, find = () => null) {
    const t = trackOf(s), at = new Date().toISOString(), out = new Map(), touch = t.touches.get(id);
    const stepOf = (owner, w) => { const k = owner ?? w?.item ?? ""; if (!out.has(k)) out.set(k, { id: k || null, at, why: w, repos: [] }); return out.get(k); };
    const inRepo = (step, root) => { let r = step.repos.find((y) => y.root === root); if (!r) step.repos.push(r = { root, files: [] }); return r; };
    // Side by side: a git run is a second in a large repo. A folder that is gone (a temporary clone) costs its own part,
    // not the others'.
    const all = await Promise.all(repos.map((x) => moved(s, x, since).then((m) => ({ x, m }), (e) => { console.warn(`[rounds] what changed in ${path.basename(x.root)} was not read: ${e.message}`); return { x, m: null }; })));
    for (const { x, m } of all) {
      if (!m) continue;
      for (const f of m.files) {
        const file = path.join(x.root, f.path), owner = ownerOf(t, id, file), w = owner ? why(owner) : find(file);
        if (owner && t.touches.get(owner).file) t.touches.get(owner).told = true;
        const r = inRepo(stepOf(w ? owner : null, w ?? null), x.root);
        if (r.files.length < STEP_FILES) r.files.push(f); else r.more = (r.more ?? 0) + 1;
      }
      if (m.made.length && touch?.command) inRepo(stepOf(id, why(id)), x.root).made = m.made.map(({ sha, subject, at: written }) => ({ sha, subject, at: written }));
    }
    // An edit no repo saw: a file outside of any, one its repo ignores, one that holds secrets — of which only that it changed.
    const secret = touch?.file && SECRET_PATH.test(touch.file);
    if (touch?.file && !touch.told && (!touch.repos.length || secret || await snap.ignores(touch.repos[0].root, touch.file))) {
      const a = touch.was, b = await snap.keepLoose(touch.file, { keep: !secret });
      if (a !== b) stepOf(id, why(id)).loose = [{ path: touch.file, from: null, status: !a ? "A" : !b ? "D" : "M", a, b, ...(secret ? { adds: null, dels: null } : (await snap.pairs(await snap.store(), [[a, b]]))[0]) }];
    }
    if (touch?.file) touch.over = true;
    const steps_ = [...out.values()];
    if (steps_.length) { s.rounds.at(-1).steps.push(...steps_); save(s); }
    return steps_;
  }
  // One after the other: a step is measured from the state after the one before.
  function queue(t, work) {
    const run = t.work.then(work);
    t.work = run.catch(() => {});
    return run;
  }

  // After a tool ran (the PostToolUse hook; nobody waits for it). A command sent to the background goes on: its launch is
  // measured here, the rest when it ends (taskEnded).
  function after(s, id, why, { background = false } = {}) {
    const t = trackOf(s), touch = t.touches.get(id);
    if (!touch || touch.done) return Promise.resolve([]);
    touch.done = true; // told twice: by the hook, and by its result in the chat, which a call refused or broken off has alone
    touch.running = touch.background ||= background; // sent there while it ran, too
    if (touch.command) t.commands++;
    return queue(t, () => settle(s, id, touch.repos, touch.at, why)).finally(() => { if (touch.command) t.commands--; });
  }
  // A command that ran in the background ended: by itself, or stopped — then what it changed cannot be told any more.
  function taskEnded(s, id, why, { stopped = false } = {}) {
    const t = trackOf(s), touch = t.touches.get(id);
    if (!touch?.command) return Promise.resolve([]);
    if (stopped) { touch.running = false; return Promise.resolve([]); }
    return queue(t, () => settle(s, id, touch.repos, touch.at, why)).finally(() => { touch.running = false; });
  }

  // The round ends (its result, the session gone): what is there now beyond its steps, then kept, once told(round) added
  // what it knows by then. closing: when that is done.
  function end(s, find = () => null, why = () => null, told = async () => {}) {
    const r = s.round;
    if (!r) return null;
    s.round = null;
    r.endedAt = new Date().toISOString();
    save(s); // Kepler may stop before the rest is measured: it was over all the same
    const t = trackOf(s), repos = t.repos, pending = [...t.pending.values()];
    r.closing = queue(t, async () => {
      await Promise.all(pending);
      await settle(s, null, repos, Date.parse(r.startedAt), why, find);
      await told(r);
      save(s);
    }).catch((e) => console.warn(`[rounds] the end of round ${r.n} was not kept: ${e.message}`));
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

  return { load, keep: save, begin, before, after, taskEnded, end, steps, seen, see, text, pairs, commonOf: snap.commonOf };
}
