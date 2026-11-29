// sessions/store.js — read surface over the Claude Code session store
// (~/.claude/projects/<slug>/<sessionId>.jsonl): which of the owner's sessions exist
// and which they are in right now (assistant/presence.js, via colleague.isInFlow).

import fs from "fs";
import path from "path";
import os from "os";
import { listRepos } from "../git/repoRegistry.js";

const PROJECTS_DIR = path.join(os.homedir(), ".claude", "projects");

// slug (every non-alphanumeric char → '-', like Claude Code; compared
// lowercased because the drive letter's case varies) ↔ repo path
let _slugMap = null;
let _slugMapAt = 0;
function slugMap() {
  if (_slugMap && Date.now() - _slugMapAt < 60_000) return _slugMap;
  _slugMap = new Map();
  try {
    for (const r of listRepos()) {
      const slug = r.path.replace(/[^A-Za-z0-9]/g, "-").toLowerCase();
      _slugMap.set(slug, { name: r.name, path: r.path });
    }
  } catch { /* registry unavailable */ }
  _slugMapAt = Date.now();
  return _slugMap;
}

export function repoForSlug(slug) {
  return slugMap().get(String(slug).toLowerCase()) ?? null;
}

// A session whose transcript changed within idleMinutes is considered ACTIVE
// (the owner may be typing in VS Code right now) — Kepler must not resume it,
// concurrent resumes fork the session.
export function isSessionActive(mtimeMs, idleMinutes = 3) {
  return Date.now() - mtimeMs < idleMinutes * 60_000;
}

// Head scan: title from the first real user message + count of user turns.
// Historical Kepler-internal SDK calls (before the sdk-home cwd split) live
// in the repo slugs too — they are single-user-turn transcripts, so the
// caller filters on userTurns >= 2 to show only genuine work sessions.
// VS Code renames write {"type":"custom-title","customTitle":"…"} lines
// into the transcript at rename time — the LAST one wins. They can sit
// anywhere in the file, so both head and tail chunks are checked.
function customTitleIn(chunk) {
  let title = null;
  let idx = -1;
  const re = /"customTitle":"((?:[^"\\]|\\.)*)"/g;
  let m;
  while ((m = re.exec(chunk)) !== null) { title = m[1]; idx = m.index; }
  if (title == null) return null;
  try { return JSON.parse(`"${title}"`); } catch { return title; }
}

function scanHead(file, size) {
  let fd;
  let title = "(untitled session)";
  let customTitle = null;
  let userTurns = 0;
  try {
    fd = fs.openSync(file, "r");
    const HEAD = 65_536;
    const buf = Buffer.alloc(HEAD);
    const len = fs.readSync(fd, buf, 0, buf.length, 0);
    const head = buf.toString("utf8", 0, len);
    customTitle = customTitleIn(head);
    for (const line of head.split("\n")) {
      let o;
      try { o = JSON.parse(line); } catch { continue; }
      if (o.type !== "user" || o.isMeta || o.isSidechain) continue;
      const c = o.message?.content;
      const text = typeof c === "string"
        ? c
        : Array.isArray(c) ? (c.find(b => b?.type === "text")?.text ?? "") : "";
      const clean = String(text).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      if (!clean) continue;
      userTurns++;
      if (userTurns === 1 && clean.length > 8) title = clean.slice(0, 90);
      if (userTurns >= 2 && customTitle) break;
    }
    // Tail scan: a rename later in the session (or after the head window)
    // beats whatever the head said.
    if (size > HEAD) {
      const TAIL = 131_072;
      const from = Math.max(len, size - TAIL);
      const tbuf = Buffer.alloc(Math.min(TAIL, size - from));
      const tlen = fs.readSync(fd, tbuf, 0, tbuf.length, from);
      const tailTitle = customTitleIn(tbuf.toString("utf8", 0, tlen));
      if (tailTitle) customTitle = tailTitle;
    }
  } catch { /* unreadable */ } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch { /* noop */ }
  }
  return { title: customTitle ?? title, named: !!customTitle, userTurns };
}

// scanHead result cache keyed by (mtime, size) — the store holds thousands
// of transcripts and isInFlow asks often; without this every call
// re-read ~170MB of heads synchronously (~5s event-loop stall each).
// Only changed files pay the read; the first call after a restart warms it.
const _scanCache = new Map(); // file -> { mtimeMs, size, result }
function scanHeadCached(file, size, mtimeMs) {
  const c = _scanCache.get(file);
  if (c && c.mtimeMs === mtimeMs && c.size === size) return c.result;
  const result = scanHead(file, size);
  _scanCache.set(file, { mtimeMs, size, result });
  return result;
}

/**
 * List the freshest VS Code sessions across all project dirs.
 * Cheap stat pass over everything; head scans are mtime-cached.
 */
export function listVsSessions({ limit = 60, idleMinutes = 3 } = {}) {
  const rows = [];
  let dirs;
  try { dirs = fs.readdirSync(PROJECTS_DIR, { withFileTypes: true }); } catch { return []; }
  for (const dir of dirs) {
    if (!dir.isDirectory()) continue;
    if (/worktrees/i.test(dir.name)) continue;        // worktree noise
    if (/kepler-data/i.test(dir.name)) continue;      // Kepler-internal SDK calls (sdk-home cwd)
    const dirPath = path.join(PROJECTS_DIR, dir.name);
    let files;
    try { files = fs.readdirSync(dirPath).filter(f => f.endsWith(".jsonl")); } catch { continue; }
    for (const f of files) {
      const full = path.join(dirPath, f);
      let stat;
      try { stat = fs.statSync(full); } catch { continue; }
      if (stat.size < 2_000) continue; // empty husks
      rows.push({ file: full, slug: dir.name, sessionId: f.replace(/\.jsonl$/, ""), size: stat.size, mtimeMs: stat.mtimeMs });
    }
  }
  rows.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const out = [];
  for (const r of rows) {
    if (out.length >= limit) break;
    const { title, named, userTurns } = scanHeadCached(r.file, r.size, r.mtimeMs);
    // Single-user-turn transcripts are (historical) Kepler-internal SDK
    // calls or one-shot husks — not sessions the owner would resume. Large
    // files are always genuine sessions: verbose ones can have their
    // second user turn beyond the head window, while internal one-shots
    // never grow past a couple hundred KB.
    if (userTurns < 2 && r.size < 300_000) continue;
    const repo = repoForSlug(r.slug);
    out.push({
      sessionId: r.sessionId,
      slug: r.slug,
      repoName: repo?.name ?? r.slug.split("-").filter(Boolean).pop(),
      repoPath: repo?.path ?? null,
      sizeKb: Math.round(r.size / 1024),
      updatedAt: new Date(r.mtimeMs).toISOString(),
      active: isSessionActive(r.mtimeMs, idleMinutes),
      title,
      named,
    });
  }
  return out;
}
