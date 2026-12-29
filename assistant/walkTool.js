// A walk through a change (kepler-view's walkThrough): the session that made it names the places that matter, in the order
// they are understood, and what it says to each; the chat shows a card, and played it goes from place to place while the
// session's voice speaks (media/walk.js). The session knows its code already, so all it writes is the few sentences: nothing is
// read again, and no film is made. What is shown is git's own, never the session's word for it: each place is looked up
// here, and one that did not change is sent back.
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { secretByName } from "./keplers/parcel.js";
import "../vscode-extension/media/diff.js"; // globalThis.KeplerDiff, the chat's own

export const WALK_TOOL = "mcp__kepler-view__walkThrough";
const run = promisify(execFile);
const AROUND = 40;        // lines kept on either side of what is lit
const MOST_LIT = 60;      // more than that is no place
const MOST_SECONDS = 240;
const CHARS_A_SECOND = 15;

// fsmonitor: a repository's own settings could name a program there. No lock taken: the session's git may be at work.
const git = async (repo, ...args) => (await run("git", ["--no-optional-locks", "-C", repo, "-c", "core.fsmonitor=false", ...args], { maxBuffer: 64e6, windowsHide: true })).stdout;
const linesOf = (t) => { const l = t.replace(/\r\n/g, "\n").split("\n"); if (l.at(-1) === "") l.pop(); return l; };
const bad = (message) => Object.assign(new Error(message), { status: 400 });

// Which lines a place means, [side, first, last] counted from 0 ("b": the file as it is now, "a": before): from a line with
// `find` that changed, else from one that was taken out, else from one that stands as before when the change is in what
// follows it up to `until`. Without `until`: to the end of what changed there.
function placeIn({ A, B, gone, came, cut }, { find, until }, where) {
  const words = (t) => t.trim().replace(/\s+/g, " "), has = (l, t) => l.replace(/\s+/g, " ").includes(words(t)), all = (lines) => lines.flatMap((l, i) => (has(l, find) ? [i] : []));
  const inNew = all(B), inOld = all(A).filter((i) => gone.has(i));
  const end = (lines, changed, from) => {
    let to = from;
    if (!until) { while (changed.has(to + 1) && to - from < MOST_LIT - 1) to++; return to; }
    return lines.findIndex((l, i) => i >= from && has(l, until));
  };
  const changedIn = (from, to) => { for (let i = from; i <= to; i++) if (came.has(i) || (i > from && cut.has(i))) return true; return false; };
  const now = inNew.find((i) => came.has(i)), still = until ? inNew.map((i) => [i, end(B, came, i)]).find(([i, to]) => changedIn(i, to)) : null;
  const [side, from, to] = now !== undefined ? ["b", now, end(B, came, now)] : inOld.length ? ["a", inOld[0], end(A, gone, inOld[0])] : still ? ["b", ...still] : [];
  if (!side) throw bad(inNew.length ? `${where}: "${find}" stands there as before, nothing changed. Name a line that did, or give an until so that the change lies between the two` : `${where}: "${find}" is in no line of it`);
  if (to < 0) throw bad(`${where}: "${until}" does not come after "${find}"`);
  if (to - from >= MOST_LIT) throw bad(`${where}: from "${find}" to "${until}" are ${to - from + 1} lines, ${MOST_LIT} at most: name a shorter piece`);
  return [side, from, to];
}

// A file as it is on the disk, unless its path leads elsewhere: a link in the repository may point at anything.
async function onDisk(root, file, where) {
  const at = path.join(await fs.promises.realpath(root), file);
  if (path.relative(at, await fs.promises.realpath(at)) !== "") throw bad(`${where}: ${file} is a link to another place, it is not shown`);
  return fs.promises.readFile(at, "utf8");
}

/** A walk with its code, from what the session named: { title, steps: [{ path, say, side, from, to, before, after, atA, atB, adds, dels }], open, rest }. */
export async function buildWalk({ title, repo, from = "HEAD", to = null, steps, open }, { cwd } = {}) {
  const long = secondsOf({ steps, open });
  if (long > MOST_SECONDS) throw bad(`That is about ${long} s of speech, ${MOST_SECONDS} at most: fewer places, or shorter sentences`);
  const root = (await git(repo ?? cwd, "rev-parse", "--show-toplevel").catch(() => { throw bad(`${repo ?? cwd}: no git repository`); })).trim();
  const commit = async (ref) => { if (ref.startsWith("-")) throw bad(`${ref}: no commit or branch`); return (await git(root, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`).catch(() => { throw bad(`${ref}: no such commit or branch`); })).trim(); };
  const end = to === null ? null : await commit(to), start = await commit(from);
  // From where the two parted: what others brought to main since is not this change.
  const base = (await git(root, "merge-base", start, end ?? "HEAD").catch(() => { throw bad(`${from} and ${to ?? "HEAD"} have no commit in common`); })).trim();
  const flat = (await git(root, "diff", "--name-status", "--no-renames", "-z", base, ...(end ? [end] : []))).split("\0"), names = [];
  for (let i = 0; i + 1 < flat.length; i += 2) names.push({ status: flat[i], file: flat[i + 1] });
  if (!end) for (const file of (await git(root, "ls-files", "--others", "--exclude-standard", "-z")).split("\0").filter(Boolean)) names.push({ status: "A", file });
  if (!names.length) throw bad(`Nothing differs between ${from} and ${to ?? "the files as they are"}`);
  const texts = new Map(), stepsOut = [];
  for (const [n, s] of steps.entries()) {
    const nth = `Place ${n + 1}`, want = s.file.replace(/\\/g, "/"), exact = names.filter((x) => x.file === want), hit = exact.length ? exact : names.filter((x) => x.file.endsWith(`/${want}`) || want.endsWith(`/${x.file}`));
    if (hit.length !== 1) throw bad(`${nth}: ${s.file} ${hit.length ? `is ${hit.length} files, name more of its path` : `did not change. Changed: ${names.slice(0, 30).map((x) => x.file).join(", ")}`}`);
    const { file, status } = hit[0];
    if (secretByName(file)) throw bad(`${nth}: ${file} holds secrets by its name, it is not shown`);
    if (!texts.has(file)) {
      const before = status === "A" ? "" : await git(root, "cat-file", "blob", `${base}:${file}`), after = status === "D" ? "" : end ? await git(root, "cat-file", "blob", `${end}:${file}`) : await onDisk(root, file, nth);
      if (before.includes("\0") || after.includes("\0")) throw bad(`${nth}: ${file} is no text`);
      const A = linesOf(before), B = linesOf(after), ops = globalThis.KeplerDiff.diffLines(A, B), cut = new Set(); // cut: the lines something was taken out before
      ops.forEach(([k], i) => { if (k < 0 && ops[i + 1]?.[0] >= 0) cut.add(ops[i + 1][2]); });
      texts.set(file, { A, B, ops, cut, gone: new Set(ops.flatMap(([k, i]) => (k < 0 ? [i] : []))), came: new Set(ops.flatMap(([k, , j]) => (k > 0 ? [j] : []))) });
    }
    const { A, B, ops, gone, came } = texts.get(file), [side, first, last] = placeIn(texts.get(file), s, `${nth}, ${file}`);
    // What stands around it, both sides cut at the same places.
    const at = ops.map(([k, i, j]) => (side === "b" ? (k >= 0 ? j : -1) : k <= 0 ? i : -1));
    const top = at.findIndex((x) => x >= first), bottom = at.findLastIndex((x) => x >= 0 && x <= last), part = ops.slice(Math.max(0, top - AROUND), bottom + AROUND + 1);
    const a = part.filter(([k]) => k <= 0).map(([, i]) => i), b = part.filter(([k]) => k >= 0).map(([, , j]) => j);
    stepsOut.push({ path: file, status, say: s.say.trim(), side, from: first, to: last, before: a.map((i) => A[i]).join("\n"), after: b.map((j) => B[j]).join("\n"), atA: a[0] ?? 0, atB: b[0] ?? 0, adds: came.size, dels: gone.size });
  }
  const shown = new Set(stepsOut.map((s) => s.path));
  return { title: title.trim(), repo: path.basename(root), steps: stepsOut, open: open.trim(), rest: names.map((x) => x.file).filter((f) => !shown.has(f)) };
}
export const secondsOf = (w) => Math.round([...w.steps.map((s) => s.say), w.open].reduce((n, t) => n + t.length / CHARS_A_SECOND + .6, 0));

// What the owner's button asks for (assistant/sessionHost.js askWalk): one turn's change — round (assistant/sessionRounds.js),
// latest: nothing came after it —, or without one all of the session's. text: their words in the chat; context: which change
// they mean, for the session alone, so it need not guess what "just now" was. The card is the answer, spoken or not.
const CONTEXT_FILES = 40;
const clock = (at, now) => { const d = new Date(at), t = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }); return d.toDateString() === now.toDateString() ? `at ${t}` : `on ${d.toLocaleDateString("en-GB", { day: "numeric", month: "long" })} at ${t}`; };
export function walkAsked(round = null, { latest = false, now = new Date() } = {}) {
  const how = "Make it with walkThrough, also when your answer is heard; beside the card one sentence is enough.";
  if (!round) return { text: "Walk me through what you changed.", context: `(${how})` };
  const files = changedFiles(round), commits = round.steps.flatMap((s) => (s.repos ?? []).flatMap((r) => r.made ?? [])), prompt = round.prompt?.trim().replace(/\s+/g, " ");
  return {
    text: latest ? "Walk me through what you changed just now." : `Walk me through what you changed ${clock(round.endedAt ?? round.startedAt, now)}.`,
    context: `(One turn of yours is meant, from ${round.startedAt} to ${round.endedAt ?? "its end"}, ${prompt ? `begun by: "${prompt.slice(0, 200)}"` : "begun by yourself"}. It changed ${files.length} file${files.length === 1 ? "" : "s"}: `
      + `${files.slice(0, CONTEXT_FILES).join(", ")}${files.length > CONTEXT_FILES ? ` and ${files.length - CONTEXT_FILES} more` : ""}.${commits.length ? ` Committed in it: ${commits.map((c) => `${c.sha.slice(0, 10)} ${c.subject}`).join("; ")}.` : ""} ${how})`,
  };
}
// The files a round changed in repositories, by their paths: only those can be walked through. A step without a call is
// nobody's (assistant/sessionRounds.js settle): another program wrote meanwhile.
export const changedFiles = (round) => [...new Set(round.steps.filter((s) => s.id).flatMap((s) => (s.repos ?? []).flatMap((r) => r.files.map((f) => path.join(r.root, f.path).replace(/\\/g, "/")))))];

// The walk is kept as it is built, once; the answer names it, so the chat finds it again after a restart and in a fork, and
// what it shows stays what the words were written to.
const MARK = /\[walk ([0-9a-f]{12})\]\s*$/;
export const walkNamed = (answer) => MARK.exec(answer)?.[1] ?? null;

// keep(walk): stores it → its id, 12 hex digits.
export async function walkAnswer(args, { cwd, keep }) {
  try {
    const w = await buildWalk(args, { cwd }), id = await keep(w);
    return { content: [{ type: "text", text: `In the chat now, a card with a play button: ${w.steps.length} place${w.steps.length === 1 ? "" : "s"}, about ${secondsOf(w)} s.${w.rest.length ? ` Not among them: ${w.rest.slice(0, 12).join(", ")}${w.rest.length > 12 ? ` and ${w.rest.length - 12} more` : ""}.` : ""} The owner starts it.\n[walk ${id}]` }] };
  } catch (e) { return { isError: true, content: [{ type: "text", text: e.message }] }; }
}

export const walkTool = (cwd, keep) => tool(
  "walkThrough",
  "Walks the owner through a change you made, like a colleague at their screen: a card in the chat, and played it goes from place to place in the "
    + "real diff while your voice says what you wrote to each. Only when they want to go through the code with you or be shown the change; before a "
    + "larger change goes out you may offer it. It is no answer to a question: asked what you changed, say it in words, always so when another session asks. "
    + "You know the code: do not read it again for this. 3 to 7 places, not every file, in the order that makes it clear: what was wrong, the heart of "
    + "the change, what follows from it. About two minutes in all.",
  {
    title: z.string().describe("What the change is, in a few words, in the owner's language"),
    repo: z.string().optional().describe("Absolute path of the repository; left out, the session's folder"),
    from: z.string().optional().describe("What it is compared with: a commit or branch (origin/main, HEAD~1), from where the change parted from it. Left out: HEAD, so what is not committed yet"),
    to: z.string().optional().describe("The change's own commit or branch; left out, the files as they are now"),
    steps: z.array(z.object({
      file: z.string().describe("The file, as git names it"),
      find: z.string().min(3).describe("A piece of the first line to light up, word for word as it stands in the file (in the old one for something taken out). A line that changed; one that did not only with an until behind the change"),
      until: z.string().optional().describe(`A piece of the last line to light up, ${MOST_LIT} lines at most; left out, to the end of what changed there`),
      say: z.string().min(10).max(700).describe("What you say while it is lit: one to four spoken sentences in the owner's language, why more than what. No code read aloud, no file names, no line numbers"),
    })).min(1).max(12),
    open: z.string().min(10).max(700).describe("Said at the end: what is not tested, where you are unsure, what could go wrong. Honest, never empty words; all tested: say what you tried and what that does not show"),
  },
  (args) => walkAnswer(args, { cwd, keep }),
  { annotations: { readOnlyHint: true }, alwaysLoad: true },
);
