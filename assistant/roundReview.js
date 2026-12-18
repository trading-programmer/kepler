// assistant/roundReview.js — a round's review (the session map's review mode, media/sessionMap.js): what the round changed,
// grouped by what it was for instead of by file, in the order a reader should see it. No model: an intent is the edits
// made after the same words of the session (its own reason, the title its first sentence); a sub-agent's files are its
// task; files no edit of the session touched (a command's, another's) are changes without a reason given. Each intent
// says its kind, why it may need a look, and what checked it. Optional: approving one only marks it for the reader.

const IMPORT_LINE = /^(import\b|export\s+\*\s+from|export\s+\{[^}]*\}\s+from|using\s+[\w.]+;|#include\b|from\s+\S+\s+import\b|(const|let|var)\s+[\w{},\s]+=\s*require\(|require\(|package\s+[\w.]+;?$)/;
const TEST_FILE = /(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.[a-z0-9]+$|_test\.(go|py)$|Tests?\.cs$/i;
const DOC_FILE = /\.(md|mdx|txt|rst|adoc)$/i;
const CONFIG_FILE = /\.(json|ya?ml|toml|ini|xml|config|env\.example|properties|tf|tfvars|bicep)$|(^|\/)(Dockerfile|Jenkinsfile|docker-compose[^/]*|\.editorconfig)$/i;
const INFRA_FILE = /\.(tf|tfvars|bicep)$|(^|\/)(Dockerfile|Jenkinsfile)$|\.github\/workflows\/|(^|\/)(infra|deploy|pipelines?|helm|k8s)\//i;
const SECURITY_FILE = /auth|login|token|secret|password|passwd|crypt|permission|\bacl\b|cors|\bcsp\b|credential/i;
const MANIFEST_FILE = /(^|\/)(package\.json|[^/]+\.csproj|requirements[^/]*\.txt|pyproject\.toml|go\.mod|Cargo\.toml|pom\.xml|build\.gradle(\.kts)?)$/i;
const LOCK_FILE = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|packages\.lock\.json|Cargo\.lock|go\.sum|poetry\.lock)$/i;
export const CHECK_RE = /\b(npm (test|t|run (test|build|typecheck|lint|check))\b|node\b[^|&;\n]*\s--(test|check)\b|npx (tsc|vitest|jest|playwright|eslint)|dotnet (build|test)|pytest|vitest|jest|tsc\b|cargo (build|test|check|clippy)|go (build|test|vet)|gradlew|mvn (test|verify|package|compile)|terraform (validate|plan))/i;
const BIG_DELETE = 40;
// A session's throwaway files outside the project — a temp folder, a scratchpad: one group, last, never an alarm.
const SCRATCH_FILE = /(^|[\\/])(temp|tmp)[\\/]|scratchpad/i;

const norm = (l) => l.replace(/\s+/g, " ").trim();
const hash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); };

/**
 * Whether a file's change is mechanical — only whitespace, or lines only moved (an import sorted), or only import
 * lines added and removed. → "whitespace or order only" | "imports only" | null.
 */
// A line as it means: its indentation kept (Python's and YAML's is meaning), runs of spaces inside it and at its end not.
const lineOf = (l) => l.replace(/\s+$/, "").replace(/(\S)\s+/g, "$1 ");
export function mechanicalOf(before, after) {
  if (typeof before !== "string" || typeof after !== "string" || before === after) return null;
  const a = before.split("\n").map(lineOf).filter((l) => l.trim()), b = after.split("\n").map(lineOf).filter((l) => l.trim());
  // Only imports may move: two statements swapped run otherwise (2026-12-17: both came back "no review needed").
  const code = (xs) => xs.filter((l) => !IMPORT_LINE.test(l.trim())).join("\n");
  if ([...a].sort().join("\n") === [...b].sort().join("\n") && code(a) === code(b)) return "whitespace or order only";
  const count = (xs) => { const m = new Map(); for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1); return m; };
  const ca = count(a), cb = count(b), changed = [];
  for (const [l, n] of ca) if ((cb.get(l) ?? 0) < n) changed.push(l);
  for (const [l, n] of cb) if ((ca.get(l) ?? 0) < n) changed.push(l);
  return changed.length && changed.every((l) => IMPORT_LINE.test(l.trim())) ? "imports only" : null;
}

// The title of an intent from the session's words before its edits: their first sentence, without the colon that
// introduced the edit.
export function titleOf(why) {
  const s = String(why ?? "").replace(/[`*_]/g, "").replace(/\s+/g, " ").trim();
  if (!s) return "";
  const first = (/^(.+?[.!?])(\s|$)/.exec(s)?.[1] ?? s).replace(/[:：]\s*$/, "").trim();
  return first.length > 100 ? `${first.slice(0, 99)}…` : first;
}

const kindOf = (paths) => {
  const tests = paths.filter((p) => TEST_FILE.test(p)).length, docs = paths.filter((p) => DOC_FILE.test(p)).length;
  const configs = paths.filter((p) => CONFIG_FILE.test(p) && !TEST_FILE.test(p)).length, logic = paths.length - tests - docs - configs;
  if (tests === paths.length) return "test";
  if (docs === paths.length) return "docs";
  if (configs && logic) return "config + logic";
  if (configs && !logic) return "config";
  return "logic";
};

/**
 * The review of a round (or a range): files — the round viewer's (sessionHost roundFiles: path, status, adds, dels, by,
 * agent, steps [{ id, why }]); items — the chat's items of the round, in order; diffs — file → { before, after } where
 * it could be read; agents — an Agent call's id → its task; approved — the ids marked understood.
 * → { intents: [{ id, title, why, kind, attention, flags, files, steps, evidence, mechanical, approved }], checks, shots }.
 */
export function reviewOf({ files, items = [], diffs = new Map(), agents = new Map(), approved = [] }) {
  const pos = new Map(items.map((it, i) => [it.id, i]));
  const groups = new Map(); // key → { why, by, agent, files: Map(path → file), steps: [] }
  const group = (key, init) => { if (!groups.has(key)) groups.set(key, { ...init, files: new Map(), steps: [] }); return groups.get(key); };
  for (const f of files) {
    // Outside every repo (its shown path is absolute; a repo's is relative to it) and in a temp folder: a project that
    // itself lives under a temp folder stays a project.
    if (/^([A-Za-z]:[\\/]|\/)/.test(f.path) && SCRATCH_FILE.test(f.path)) group("scratch", { why: "", by: "scratch" }).files.set(f.path, f);
    else if (f.steps?.length) {
      for (const st of f.steps) {
        const why = String(st.why ?? "").trim();
        const g = group(`why:${norm(why).toLowerCase() || `file:${f.path}`}`, { why, by: "edit" });
        g.files.set(f.path, f);
        g.steps.push(st);
      }
    } else if (f.by === "agent") group(`agent:${f.agent}`, { why: agents.get(f.agent) ?? "", by: "agent", agent: f.agent }).files.set(f.path, f);
    else group("other", { why: "", by: "other" }).files.set(f.path, f);
  }

  // The checks the round ran (tests, builds, type checks) and the pages it photographed, in order.
  const checks = items.filter((it) => it.kind === "tool" && (it.name === "Bash" || it.name === "PowerShell") && CHECK_RE.test(String(it.input?.command ?? "")) && it.state !== "running")
    // Its command as the check it ran ("npm test", "node --check x.js"), not a script's first line.
    .map((it) => { const cmd = String(it.input.command); return { id: it.id, at: pos.get(it.id), ok: it.state !== "error", command: (CHECK_RE.exec(cmd)?.[0] ?? cmd.split("\n")[0]).trim().slice(0, 120) }; });
  const shots = items.filter((it) => it.kind === "tool" && it.name === "mcp__kepler-view__pageShot").map((it) => ({ id: it.id, url: it.input?.url ?? "" }));
  const ok = new Set(approved);

  const intents = [...groups.values()].map((g) => {
    const fl = [...g.files.values()], paths = fl.map((f) => f.path);
    const adds = fl.reduce((n, f) => n + (f.adds ?? 0), 0), dels = fl.reduce((n, f) => n + (f.dels ?? 0), 0);
    const mech = fl.map((f) => (LOCK_FILE.test(f.path) ? "lockfile" : diffs.has(f.file) ? mechanicalOf(diffs.get(f.file).before, diffs.get(f.file).after) : null));
    const mechanical = g.by === "scratch" ? "temporary files" : mech.every(Boolean) ? [...new Set(mech)].join(", ") : null;
    const kind = g.by === "scratch" ? "scratch" : mechanical ? "mechanical" : kindOf(paths);
    const flags = [];
    if (g.by === "other") flags.push({ text: "by a command or outside the session", attention: true });
    if (g.by === "agent") flags.push({ text: "changed by a sub-agent", attention: false });
    if (dels >= BIG_DELETE && dels > adds * 2) flags.push({ text: `removes ${dels} lines`, attention: true });
    if (paths.some((p) => INFRA_FILE.test(p))) flags.push({ text: "infrastructure or pipeline", attention: true });
    if (paths.some((p) => SECURITY_FILE.test(p))) flags.push({ text: "security-related", attention: true });
    if (paths.some((p) => MANIFEST_FILE.test(p))) flags.push({ text: "dependencies changed", attention: true });
    // The last check after its last step says whether anything checked it.
    const last = Math.max(-1, ...g.steps.map((st) => pos.get(st.id) ?? -1));
    const after = checks.filter((c) => c.at > last).at(-1);
    const evidence = { check: after ? { ok: after.ok, command: after.command, id: after.id } : null, failedFirst: checks.some((c) => !c.ok && c.at > last && after?.ok) };
    // A title names a file by its name: the files line beside it has the whole path (one outside the repo is absolute).
    const nameOf = (p) => String(p).split(/[\\/]/).pop();
    const title = g.by === "scratch" ? `${paths.length} scratch file${paths.length === 1 ? "" : "s"} outside the project` : g.by === "other" ? (paths.length === 1 ? `${nameOf(paths[0])} changed without a reason given` : `${paths.length} files changed without a reason given`)
      : g.by === "agent" ? (titleOf(g.why) || "A sub-agent's changes") : titleOf(g.why) || `Changes in ${nameOf(paths[0])}`;
    const id = hash(`${g.by}|${norm(g.why)}|${[...paths].sort().join("|")}`);
    return {
      id, title, why: g.why, by: g.by, kind, mechanical, flags, attention: !mechanical && flags.some((f) => f.attention),
      files: fl.map((f) => ({ file: f.file, path: f.path, status: f.status, adds: f.adds ?? 0, dels: f.dels ?? 0 })), adds, dels,
      steps: g.steps.map((st) => st.id), evidence, approved: ok.has(id),
    };
  });
  const rank = (i) => (i.attention ? 0 : i.kind === "scratch" ? 5 : i.kind === "mechanical" ? 4 : i.kind === "test" || i.kind === "docs" ? 2 : 1);
  intents.sort((a, b) => rank(a) - rank(b) || (b.adds + b.dels) - (a.adds + a.dels));
  return { intents, checks: checks.map(({ at, ...c }) => c), shots };
}
