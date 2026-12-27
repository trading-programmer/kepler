// assistant/sessionChanges.js — what a session changed, as its owner reads it (the chat's Changes, media/changes.js): the
// steps the rounds kept (assistant/sessionRounds.js) grouped by what they were for — the session's own words before them —,
// each group with its files, its commits and the check that ran after it. No model: words, commands and git say it all.
//   The same change in another checkout of the same repository (a commit picked over, a file copied) is told once, with
// the other checkout named beside it. What no step of the session changed — another session at work in the same checkout,
// the owner's editor — is a list of its own, last and uncounted. Throwaway files (a temp folder, a scratchpad) are none.

import path from "node:path";
import { EDITS, COMMANDS } from "./sessionRounds.js";
import { SECRET_PATH } from "../scripts/delegate-guard.mjs";

// A command that checks: tests, a build, types, a linter.
const CHECK = /\b(npm (test|t|run (test|build|typecheck|lint|check))\b|node\b[^|&;\n]*\s--(test|check)\b|npx (tsc|vitest|jest|playwright|eslint)|dotnet (build|test)|pytest|vitest|jest|tsc\b|cargo (build|test|check|clippy)|go (build|test|vet)|mvn\b|gradlew?\b|terraform (validate|plan)|bicep build)/;
const SCRATCH = /(^|[\\/])(temp|tmp)[\\/]|scratchpad/i;
const TITLE_MAX = 170;

const nameOf = (p) => String(p).split(/[\\/]/).pop();
const plainText = (t) => String(t ?? "").replace(/```[\s\S]*?```/g, " ").replace(/[`*_#]/g, "").replace(/\s+/g, " ").trim();

// Why a change was made, from the session's words before it: the last paragraph's last sentences, as many as make one
// line — what leads into the work comes last ("The handle is named like the button. I give it a name of its own:").
export function titleOf(words) {
  const last = String(words ?? "").replace(/```[\s\S]*?```/g, " ").trim().split(/\n\s*\n/).pop();
  const said = plainText(last.replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, "")).split(/(?<=[^\s\d.!?]{2}[.!?]+)\s+(?=["„“(\[]?\p{Lu})/u);
  let out = said.pop() ?? "";
  while (said.length && out.length + said.at(-1).length < TITLE_MAX - 1) out = `${said.pop()} ${out}`;
  out = out.replace(/[:：]$/, ".");
  return out.length > TITLE_MAX ? `${out.slice(0, TITLE_MAX - 1).trimEnd()}…` : out;
}

// What a check said: how many tests passed or failed where its output counts them, else that it ran, and how it ended. A
// pipe hides a test run's exit code, so its own count goes first.
export function checkOf(it) {
  const command = String(it.input?.command ?? "");
  if (!COMMANDS.has(it.name) || it.state === "running" || !CHECK.test(command)) return null;
  const out = String(it.result ?? ""), sum = (rx) => [...out.matchAll(rx)].reduce((n, m) => n + Number(m[1]), 0);
  const failed = sum(/^\s*(?:#|ℹ) fail (\d+)/gm) || sum(/\b(\d+) (?:failed|failing)\b/g) || sum(/\bFailed:\s+(\d+)/g);
  const passed = sum(/^\s*(?:#|ℹ) pass (\d+)/gm) || sum(/\b(\d+) (?:passed|passing)\b/g) || sum(/\bPassed:\s+(\d+)/g);
  const ok = !failed && it.state !== "error", n = ok ? passed : failed;
  return { id: it.id, ok, tests: n || null, command: CHECK.exec(command)[0].trim().slice(0, 60) };
}

// Why a call of the session changes what it changes: { key, words, label, item } — the words it follows, back to the last
// message to the session (what it wrote, or said aloud); a sub-agent's call: its task. Changes with one key belong
// together. null: no call of this chat.
export function whyOf(items, id) {
  let i = items.length - 1;
  while (i >= 0 && items[i].id !== id && !items[i].agent?.calls?.some((c) => c.id === id)) i--;
  if (i < 0) return null;
  const it = items[i], input = it.input ?? {}, file = input.file_path ?? input.notebook_path;
  const label = plainText(input.description || (EDITS.has(it.name) ? `${it.name} ${nameOf(file)}` : input.command?.trim().split("\n")[0] ?? it.name)).slice(0, 120);
  if (it.agent) return { key: it.id, words: plainText(input.description).slice(0, 600), label, item: it.id };
  let k = i - 1;
  while (k >= 0 && items[k].kind !== "user" && !(items[k].kind === "text" && items[k].text?.trim())) k--;
  const said = items[k]?.kind === "text" ? items[k] : null;
  return { key: said?.id ?? `after:${items[k]?.id ?? ""}`, words: said ? said.text.trim().slice(-600) : "", label, item: it.id };
}

// The same for a file no step is known for (a session without hooks: Copilot): the last edit of the round that named it.
export function whyOfFile(items, promptId, cwd, file) {
  const same = (p) => typeof p === "string" && path.resolve(cwd, p).toLowerCase() === path.resolve(file).toLowerCase();
  for (let i = items.length - 1; i >= 0 && items[i].id !== promptId; i--) {
    const it = items[i];
    if (EDITS.has(it.name) && it.state !== "error" && same(it.input?.file_path ?? it.input?.notebook_path)) return whyOf(items, it.id);
    if (it.agent?.calls?.some((c) => EDITS.has(c.name) && same(c.file))) return whyOf(items, it.id);
  }
  return null;
}

/**
 * steps — rounds.steps(), each with its why; items — the chat's, for the checks; common(root) — the .git a checkout shares
 * with its worktrees. → { groups: [{ id, at, title, words, item, steps: [{ id, label }], files: [{ root, repo, path, from,
 * status, a, b, adds, dels, also }], commits: [{ sha, subject, repo }], check }], others: [file] }, oldest first. A file
 * several steps of its group changed is still to be counted (adds null, apart: true): count() does.
 */
export function changesOf({ steps, items = [], common = (root) => root }) {
  const groups = new Map(), others = new Map();
  function groupOf(step) {
    const { key, words, label, item } = step.why;
    if (!groups.has(key)) groups.set(key, { id: key, at: step.at, title: titleOf(words) || label, words, item, steps: [], files: new Map(), commits: [], check: undefined });
    const g = groups.get(key);
    g.at = step.at;
    g.check = step.check; // kept with the last step of its turn once that ended
    if (!g.steps.some((x) => x.id === item)) g.steps.push({ id: item, label });
    return g;
  }

  const made = new Map(); // a repository → its commits so far: { root, at, commit }
  const told = new Map(); // a repository's file → where it was told last: { root, file }
  const put = (files, root, f, once) => {
    const key = `${root ?? ""}|${f.path}`, was = files.get(key) ?? (f.from && files.get(`${root ?? ""}|${f.from}`));
    if (f.from) files.delete(`${root ?? ""}|${f.from}`);
    const now = { root, repo: root ? path.basename(root) : null, path: f.path, from: f.from ?? null, status: f.status, a: f.a, b: f.b, adds: f.adds, dels: f.dels, also: [], apart: false, ...(SECRET_PATH.test(f.path) && { secret: true }) };
    if (was) Object.assign(now, { a: was.a, adds: null, dels: null, apart: true, also: was.also, status: !was.a ? "A" : !f.b ? "D" : "M" });
    if (now.a === now.b) files.delete(key); else { files.set(key, now); once?.(now); }
  };
  for (const step of steps) {
    // Committed and picked over in one command: the checkout that only commits what was changed before has it first.
    for (const r of [...(step.repos ?? [])].sort((a, b) => a.files.length - b.files.length)) {
      const repo = common(r.root), known = made.get(repo) ?? made.set(repo, []).get(repo), had = known.length;
      // A commit is the same one by when it was written: picked over into another checkout it is the same change again, put
      // anew in its own (an amend, a rebase) it takes its old one's place.
      let again = !!r.made?.length;
      for (const c of r.made ?? []) {
        const like = known.slice(0, had).filter((k) => k.at === c.at), was = like.find((k) => k.commit.subject === c.subject) ?? (like.length === 1 ? like[0] : null);
        if (was && was.root !== r.root) continue;
        again = false;
        if (was) { Object.assign(was.commit, { sha: c.sha, subject: c.subject }); continue; }
        const commit = { sha: c.sha, subject: c.subject, repo: path.basename(r.root) };
        known.push({ root: r.root, at: c.at, commit });
        if (step.why) groupOf(step).commits.push(commit);
      }
      for (const f of r.files) {
        const key = `${repo}|${f.path}`, before = told.get(key);
        if (before && before.root !== r.root && (again || before.b === f.b)) {
          const name = path.basename(r.root);
          if (!before.file.also.includes(name)) before.file.also.push(name);
        } else if (!step.why) put(others, r.root, f);
        else put(groupOf(step).files, r.root, f, (file) => told.set(key, { root: r.root, b: f.b, file }));
      }
    }
    for (const f of step.loose ?? []) if (step.why && !SCRATCH.test(f.path)) put(groupOf(step).files, null, f);
  }

  const at = new Map(items.map((it, i) => [it.id, i])), out = [];
  for (const g of groups.values()) {
    if (!g.files.size && !g.commits.length) continue;
    // The first check that went well after its last step (or in it), before the turn's end; else the last that did not. Once
    // the turn ended, what was kept of it: the chat may lose the calls to a compaction, or the turn's end to a restart.
    const last = at.get(g.steps.at(-1).id);
    if (g.check === undefined && last !== undefined) {
      let ran = null;
      for (let i = last; i < items.length && items[i].kind !== "result" && !ran?.ok; i++) ran = (items[i].kind === "tool" && checkOf(items[i])) || ran;
      g.check = ran;
    }
    out.push({ ...g, check: g.check ?? null, files: [...g.files.values()] });
  }
  return { groups: out, others: [...others.values()] };
}

// What the changes come to, a file changed twice counted once: from what it was before the first to what it is after the
// last. pairs(root, [[a, b]]) → [{ adds, dels }] counts what no step's own numbers say, a file in several of them.
export async function count({ groups, others }, pairs) {
  const ask = new Map(), net = new Map();
  const want = (root, a, b, into) => { const k = root ?? ""; if (!ask.has(k)) ask.set(k, []); ask.get(k).push({ a, b, into }); };
  for (const f of [...groups.flatMap((g) => g.files), ...others]) if (f.apart && !f.secret) want(f.root, f.a, f.b, f);
  for (const g of groups) for (const f of g.files) {
    const key = `${f.root ?? ""}|${f.path}`, was = net.get(key) ?? (f.from && net.get(`${f.root ?? ""}|${f.from}`));
    if (f.from) net.delete(`${f.root ?? ""}|${f.from}`);
    if (!was) net.set(key, { root: f.root, repo: f.repo, path: f.path, a: f.a, b: f.b, adds: f.adds, dels: f.dels, ...(f.secret && { secret: true }), one: f });
    else net.set(key, { ...was, path: f.path, b: f.b, adds: null, dels: null, one: null });
  }
  for (const [k, f] of net) { if (f.a === f.b) net.delete(k); else if (!f.one && !f.secret) want(f.root, f.a, f.b, f); }
  await Promise.all([...ask].map(async ([k, list]) => {
    const got = await pairs(k || null, list.map((x) => [x.a, x.b]));
    list.forEach((x, i) => Object.assign(x.into, got[i]));
  }));
  const files = [...net.values()].map(({ one, a, b, ...f }) => ({ ...f, adds: one ? one.adds : f.adds, dels: one ? one.dels : f.dels }));
  const sum = (k) => files.reduce((n, f) => n + (f[k] ?? 0), 0);
  return { files, adds: sum("adds"), dels: sum("dels") };
}
