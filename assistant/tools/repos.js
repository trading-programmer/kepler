// assistant/tools/repos.js — reading and searching the owner's git repos (the workspace's repo roots).

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { z } from "zod";
import { listRepos, resolveRepo } from "../../git/repoRegistry.js";
import { workspaceSetting } from "../../core/workspace.js";

// The folder whose repos a colleague's turn (a chat the assistant answers for the owner) may read: config
// `workspace.workReposRoot`. Unset = none; the owner's own channels read every repo of the workspace.
const workReposSetting = workspaceSetting("workReposRoot", null);
export const WORK_REPOS_ROOT = workReposSetting ? path.resolve(workReposSetting) : null;
const KEPLER_DATA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "data");

// Both paths must be absolute and path.resolve()d. Windows paths compare
// case-insensitively; the separator check keeps sibling dirs (repo vs. repo-mobile) out.
export function isInside(parent, child) {
  const [p, c] = process.platform === "win32" ? [parent.toLowerCase(), child.toLowerCase()] : [parent, child];
  return c === p || c.startsWith(p + path.sep);
}

// Never readable, in any repo or channel: Kepler's data/ (tokens, kepler.db),
// env files (except .env.example), keys/certs and credential data files.
// "secret"/"credential" only blocks data files — KeyVaultSecretClient.cs and
// secrets.tf are code and stay readable.
function isSecretFile(full) {
  if (isInside(KEPLER_DATA_DIR, full)) return true;
  const name = path.basename(full).toLowerCase();
  if (name === ".env.example") return false;
  return /^\.env(\.|$)|\.(pem|pfx|p12|key)$|^id_(rsa|ed25519|ecdsa)|^msal_cache|^\.git-credentials$|^credentials$|(secret|credential).*\.(json|ya?ml|env|ini|txt|config|xml)$|^local\.settings\.json$/.test(name);
}

// workReposOnly (a colleague's channel) limits lookups to repos under WORK_REPOS_ROOT; none when it is unset.
function resolveRepoRoot(repo, { workReposOnly = false } = {}) {
  const entry = resolveRepo(repo);
  if (!entry) throw new Error(`Repo '${repo}' not found`);
  const root = fs.realpathSync.native(path.resolve(entry.path));
  if (workReposOnly && !(WORK_REPOS_ROOT && isInside(WORK_REPOS_ROOT, root))) {
    throw new Error(WORK_REPOS_ROOT ? `Repo '${repo}' is not available here — only repos under ${WORK_REPOS_ROOT}` : `Repo '${repo}' is not available here`);
  }
  return root;
}

function resolveRepoPath(repo, relPath, opts) {
  const root = resolveRepoRoot(repo, opts);
  const full = path.resolve(root, relPath);
  if (!isInside(root, full)) throw new Error("Path traversal blocked");
  // realpath resolves 8.3 short names (ENV~1), NTFS streams (.env::$DATA) and
  // junctions, so the checks below see the file that actually gets read.
  const real = fs.realpathSync.native(full);
  if (!isInside(root, real)) throw new Error("Path traversal blocked");
  if (isSecretFile(real)) throw new Error("Access to secret files is blocked");
  return real;
}

export async function handleReadRepoFile(args, opts) {
  const repo = args?.repo;
  const relPath = args?.relPath;
  if (!repo || !relPath) return "Error: Missing repo or relPath.";
  const full = resolveRepoPath(repo, relPath, opts);
  return fs.readFileSync(full, "utf-8").slice(0, 20_000);
}

// Translate a simple glob (*, **, ?) into a RegExp matched against the repo-
// relative POSIX path. Best-effort — glob is an optional narrowing filter.
// One pass over the glob: the old chain of replaces rewrote the "*" and "?"
// inside the "(?:.*/)?" it had just inserted, so every "**" glob matched
// nothing — grepRepo's glob filter silently found no files.
function globToRegExp(glob) {
  let body = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*" && glob[i + 1] === "*") {
      i++;
      if (glob[i + 1] === "/") { i++; body += "(?:.*/)?"; } else body += ".*";
    } else if (c === "*") body += "[^/]*";
    else if (c === "?") body += "[^/]";
    else body += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp("(^|/)" + body + "$");
}

// Locate files by glob inside a repo — the step before grepRepo/readRepoFile
// when the assistant doesn't know the path yet ("where's the payment module?").
export async function handleFindRepoFiles(params, opts) {
  const repo = params?.repo;
  const glob = params?.glob;
  if (!repo || !glob) return "Error: Missing repo or glob.";

  let root;
  try { root = resolveRepoRoot(repo, opts); }
  catch (e) { return `Error: ${e.message}`; }

  let globRe;
  try { globRe = new RegExp(globToRegExp(glob).source, "i"); }
  catch (e) { return `Error: invalid glob: ${e.message}`; }

  const SKIP_DIRS = new Set([".git", "node_modules", "dist", "build", "out", ".next",
    "coverage", ".venv", "venv", "__pycache__", "bin", "obj", ".gradle", ".idea", ".vscode", ".terraform"]);
  const MAX_RESULTS = 200;
  const out = [];
  const stack = [root];
  while (stack.length && out.length < MAX_RESULTS) {
    const dir = stack.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (!SKIP_DIRS.has(ent.name) && !isInside(KEPLER_DATA_DIR, full)) stack.push(full);
        continue;
      }
      if (!ent.isFile() || isSecretFile(full)) continue;
      const rel = path.relative(root, full).replace(/\\/g, "/");
      if (globRe.test(rel)) out.push(rel);
      if (out.length >= MAX_RESULTS) break;
    }
  }
  if (!out.length) return "No files match.";
  out.sort();
  return out.join("\n") + (out.length >= MAX_RESULTS ? `\n… (first ${MAX_RESULTS} shown — narrow the glob)` : "");
}

// Pure-Node recursive grep: ripgrep is not reliably on PATH, and a missing binary must not read as "No matches.".
// No external dependency; real errors (bad regex, repo not found) surface instead of being masked.
export async function handleGrepRepo(params, opts) {
  const repo = params?.repo;
  const pattern = params?.pattern;
  const glob = params?.glob;
  if (!repo || !pattern) return "Error: Missing repo or pattern.";

  let root;
  try { root = resolveRepoRoot(repo, opts); }
  catch (e) { return `Error: ${e.message}`; }

  let re;
  try {
    // Smart-case like ripgrep: case-insensitive unless the pattern has uppercase.
    re = new RegExp(pattern, /[A-Z]/.test(pattern) ? "" : "i");
  } catch (e) {
    return `Error: invalid regex pattern: ${e.message}`;
  }
  let globRe = null;
  if (glob) { try { globRe = globToRegExp(glob); } catch { /* ignore bad glob */ } }

  const SKIP_DIRS = new Set([".git", "node_modules", "dist", "build", "out", ".next",
    "coverage", ".venv", "venv", "__pycache__", "bin", "obj", ".gradle", ".idea", ".vscode"]);
  const BINARY_EXT = /\.(png|jpe?g|gif|webp|bmp|ico|svgz|pdf|zip|gz|tgz|tar|7z|rar|exe|dll|so|dylib|class|jar|woff2?|ttf|eot|otf|mp[34]|wav|ogg|mov|mp4|onnx|pkl|bin|db|sqlite3?|lock)$/i;
  const MAX_FILE_BYTES = 2_000_000;
  const MAX_MATCHES = 100;
  const SCAN_CAP = 30_000;

  const out = [];
  const stack = [root];
  let scanned = 0;
  let truncated = false;

  while (stack.length && out.length < MAX_MATCHES && scanned < SCAN_CAP) {
    const dir = stack.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const ent of entries) {
      if (out.length >= MAX_MATCHES) break;
      if (ent.isDirectory()) {
        const sub = path.join(dir, ent.name);
        if (!SKIP_DIRS.has(ent.name) && !isInside(KEPLER_DATA_DIR, sub)) stack.push(sub);
        continue;
      }
      if (!ent.isFile() || BINARY_EXT.test(ent.name)) continue;
      const full = path.join(dir, ent.name);
      if (isSecretFile(full)) continue;
      const rel = path.relative(root, full).replace(/\\/g, "/");
      if (globRe && !globRe.test(rel)) continue;
      scanned++;
      let content;
      try {
        if (fs.statSync(full).size > MAX_FILE_BYTES) continue;
        content = fs.readFileSync(full, "utf-8");
      } catch { continue; }
      if (content.includes(String.fromCharCode(0))) continue; // binary guard
      const lines = content.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (re.test(lines[i])) {
          out.push(`${rel}:${i + 1}:${lines[i].trim().slice(0, 300)}`);
          if (out.length >= MAX_MATCHES) { truncated = true; break; }
        }
      }
    }
  }

  if (!out.length) return "No matches.";
  const header = truncated ? `(showing first ${MAX_MATCHES} matches; refine pattern/glob to narrow)\n` : "";
  return (header + out.join("\n")).slice(0, 10_000);
}

async function handleListAvailableRepos() {
  const repos = listRepos();
  return repos.length
    ? repos.map(r => `${r.name}\t${r.path}`).join("\n")
    : "No repos found under the workspace's repo roots.";
}

export default [
  {
    name: 'readRepoFile',
    description: "Read a file from one of the owner's git repos (the workspace's repo roots). Repo is basename or absolute path.",
    schema: { repo: z.string(), relPath: z.string() },
    jsonSchema: { repo: { type: 'string' }, relPath: { type: 'string' } },
    required: ['repo', 'relPath'],
    handler: handleReadRepoFile,
    dashboardOnly: false,
    condition: () => true,
  },
  {
    name: 'grepRepo',
    description: "Search a regex pattern inside one of the owner's git repos. Returns matches with line numbers.",
    schema: { repo: z.string(), pattern: z.string(), glob: z.string().optional() },
    jsonSchema: { repo: { type: 'string' }, pattern: { type: 'string' }, glob: { type: 'string' } },
    required: ['repo', 'pattern'],
    handler: handleGrepRepo,
    dashboardOnly: false,
    condition: () => true,
  },
  {
    name: 'findRepoFiles',
    description: "List files matching a glob inside one of the owner's git repos, e.g. repo 'infra', glob '**/network/**/*.tf' or '**/*deploy*.yml'. Use it to locate code before grepRepo/readRepoFile instead of asking the owner where something lives.",
    schema: { repo: z.string(), glob: z.string() },
    jsonSchema: { repo: { type: 'string' }, glob: { type: 'string' } },
    required: ['repo', 'glob'],
    handler: handleFindRepoFiles,
    dashboardOnly: false,
    condition: () => true,
  },
  {
    name: 'listAvailableRepos',
    description: "List the owner's git repositories (the workspace's repo roots). Returns name + absolute path.",
    schema: {},
    jsonSchema: {},
    required: [],
    handler: handleListAvailableRepos,
    dashboardOnly: true,
    condition: () => true,
  }
];
