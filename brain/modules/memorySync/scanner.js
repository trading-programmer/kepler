// Walks the Claude Code memory folders and returns a flat record per .md file, with frontmatter parsed and a content
// hash. The .md files on disk stay the source of truth: this scanner only reads.
//
// Roots:
//   ~/.claude/memory/                    → scope 'global'
//   ~/.claude/memory/<name>/             → scope '<name>'
//   ~/.claude/projects/<slug>/memory/    → scope 'project:<slug>'
//
// MEMORY.md is the index, not a memory record: skipped.

import fs from "fs";
import path from "path";
import os from "os";
import crypto from "crypto";
import { workspaceSetting, repoRoots } from "../../../core/workspace.js";

const HOME = os.homedir();
const CLAUDE_DIR = path.join(HOME, ".claude");
const MEMORY_DIR = path.join(CLAUDE_DIR, "memory");
const PROJECTS_DIR = path.join(CLAUDE_DIR, "projects");

// The folder name Claude Code gives a project's transcripts and memory: its path with every character that is not a
// letter or digit turned into "-" (C:\Code\web-app → C--Code-web-app).
export const projectSlug = (p) => String(p).replace(/[^a-zA-Z0-9]/g, "-");

// The scopes synced and mined: config `workspace.memoryScopes` (a trailing * is a prefix; case-insensitive, since the
// CLI writes "C--" slugs and VS Code "c--"). Unset: the global notes and every project under the owner's repo roots.
// The session miner applies the same list to the transcript folders.
export function memoryScopes() {
  const own = workspaceSetting("memoryScopes", null);
  if (Array.isArray(own)) return own;
  return ["global", ...repoRoots().flatMap((root) => {
    const slug = projectSlug(path.resolve(root));
    return [`project:${slug}`, `project:${slug}-*`];
  })];
}

// The check for one list of scopes. A sync pass takes it once: its scan and its deletes must judge by the same list,
// or a scope added while it runs has its unread notes deleted.
export const scopeFilter = (scopes = memoryScopes()) => (scope) => {
  const s = scope.toLowerCase();
  return scopes.some((p) => p.endsWith("*")
    ? s.startsWith(p.slice(0, -1).toLowerCase())
    : s === p.toLowerCase());
};
export const scopeAllowed = (scope) => scopeFilter()(scope);
// A registered repo (git/repoRegistry.js) is in scope when its project slug is.
export const repoAllowed = (repo) => scopeAllowed(`project:${projectSlug(repo.path)}`);

// A folder that is not there has no notes; one that cannot be read is no empty one: the sync deletes every note it did
// not see, so a read error taken for "no notes" would delete them all. It throws, and the run deletes nothing.
async function safeReaddir(dir) {
  try { return await fs.promises.readdir(dir, { withFileTypes: true }); }
  catch (e) { if (e.code === "ENOENT") return []; throw e; }
}

function isMemoryFile(name) {
  return name.endsWith(".md") && name !== "MEMORY.md";
}

function sha256(s) {
  return crypto.createHash("sha256").update(s, "utf8").digest("hex");
}

// Strip YAML frontmatter and return { frontmatter, body }. The Claude Code
// memory format always uses single-line `key: value` entries (name,
// description, type). Values often contain unescaped colons or quotes, which
// would break a strict YAML parser — so we roll a deliberately lenient
// line-based parser that just splits on the first colon and trims.
function parseFrontmatter(raw) {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return { frontmatter: {}, body: raw.trim() };
  const fm = {};
  for (const line of m[1].split(/\r?\n/)) {
    if (!line.trim()) continue;
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    let value = line.slice(idx + 1).trim();
    // Strip surrounding matching quotes if present.
    if ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    fm[key] = value;
  }
  return { frontmatter: fm, body: m[2].trim() };
}

// Read asynchronously: synchronous reads of every note held the event loop for seconds under memory pressure.
async function readMemoryFile(absPath, scope) {
  let raw;
  try { raw = await fs.promises.readFile(absPath, "utf8"); }
  catch (e) { return { error: e.message, sourcePath: absPath, scope }; }

  const { frontmatter, body } = parseFrontmatter(raw);
  return {
    sourcePath: absPath,
    sourceScope: scope,
    name: typeof frontmatter.name === "string" ? frontmatter.name : null,
    description: typeof frontmatter.description === "string" ? frontmatter.description : null,
    type: typeof frontmatter.type === "string" ? frontmatter.type : null,
    content: body,
    contentHash: sha256(body),
  };
}

// Reads all .md (except MEMORY.md) directly under `dir` (non-recursive). Exported for its test.
export async function readMemoryDir(dir, scope) {
  const out = [];
  for (const entry of await safeReaddir(dir)) {
    if (!entry.isFile() || !isMemoryFile(entry.name)) continue;
    const rec = await readMemoryFile(path.join(dir, entry.name), scope);
    // A note that is there but cannot be read now (EBUSY while Claude Code writes it) is no deleted one: skipped, its
    // row would be deleted and made anew, losing its review and confirmation. The run stops; the next reads it.
    if (rec.error) throw new Error(`read error ${rec.sourcePath}: ${rec.error}`);
    out.push(rec);
  }
  return out;
}

/** Resolves to an array of memory records ready for upsert. */
export async function scanAllMemories(inScope) {
  const records = [];

  if (inScope("global")) records.push(...await readMemoryDir(MEMORY_DIR, "global"));
  for (const entry of await safeReaddir(MEMORY_DIR)) {
    if (!entry.isDirectory() || entry.name === "global" || !inScope(entry.name)) continue;
    records.push(...await readMemoryDir(path.join(MEMORY_DIR, entry.name), entry.name));
  }

  for (const entry of await safeReaddir(PROJECTS_DIR)) {
    if (!entry.isDirectory()) continue;
    const slug = entry.name;
    if (!inScope(`project:${slug}`)) continue;
    const memDir = path.join(PROJECTS_DIR, slug, "memory");
    const stat = await fs.promises.lstat(memDir).catch((e) => { if (e.code === "ENOENT") return null; throw e; });
    // A worktree that shares its repo's memory through a junction: the notes are synced once, from the repo.
    if (!stat || stat.isSymbolicLink()) continue;
    records.push(...await readMemoryDir(memDir, `project:${slug}`));
  }

  return records;
}

/** Best-effort reverse of the project-slug encoding. Tries a few candidate
 *  reconstructions and returns the first that exists on disk, else null.
 *  The slug encoding loses information (`-` collides with `.` and `/`), so
 *  this is heuristic — used by the evaluator to read the source repo's
 *  CLAUDE.md when classifying. */
export function resolveProjectPath(slug) {
  // slug examples: c--Code-web-app, C--Users-owner--claude
  const m = /^([a-z])--(.+)$/i.exec(slug);
  if (!m) return null;
  return walkSlug(`${m[1].toLowerCase()}:/`, m[2].split("-"));
}

// The encoding turns "/", ":" and "." into "-", so a directory name with
// hyphens (billing-service) spans several parts. At each level take the longest
// run of parts — joined by "-" or "." — that exists as a directory, and
// backtrack when the rest does not resolve.
function walkSlug(dir, parts) {
  if (!parts.length) return dir.replace(/\/$/, "");
  for (let k = parts.length; k >= 1; k--) {
    for (const sep of k === 1 ? ["-"] : ["-", "."]) {
      const name = parts.slice(0, k).join(sep);
      if (!name) continue;
      const next = `${dir}${name}`;
      let isDir = false;
      try { isDir = fs.statSync(next).isDirectory(); } catch { /* not there */ }
      if (!isDir) continue;
      const hit = walkSlug(`${next}/`, parts.slice(k));
      if (hit) return hit;
    }
  }
  return null;
}

/** Display-friendly repo name for a project scope. */
export function projectRepoNameFromScope(scope) {
  if (!scope.startsWith("project:")) return null;
  const slug = scope.slice("project:".length);
  const p = resolveProjectPath(slug);
  if (p) return path.basename(p);
  return slug;
}
