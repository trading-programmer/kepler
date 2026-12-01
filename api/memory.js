// Unified memory API for the Memory tab. Operates on the unified `memories`
// table (source = 'chat' | 'claude-code').

import express from "express";
import fs from "fs";
import {
  listAllMemories,
  setMemoryReview,
  setMemoryProtected,
  countMemoryStats,
  setMeta,
  getMeta,
  deleteMemoryById,
} from "../core/db.js";
import { runSync } from "../brain/modules/memorySync/sync.js";
import { runEvaluation } from "../brain/modules/memorySync/evaluator.js";
import { brainConfig } from "../core/settingsSchema.js";
import { approvePending } from "../assistant/curation.js";

const META_LAST_SYNC = "memory_last_sync_ms";
const META_LAST_EVAL = "memory_last_eval_ms";

export default function createMemoryRouter() {
  const router = express.Router();

  // ─── Stats ───────────────────────────────────────────────────────
  router.get("/memory/stats", (_req, res) => {
    const counts = countMemoryStats();
    res.json({
      ok: true,
      bySource: counts,
      // Convenience aggregates across all sources
      totals: aggregateTotals(counts),
      lastSyncMs: Number(getMeta(META_LAST_SYNC)) || null,
      lastEvalMs: Number(getMeta(META_LAST_EVAL)) || null,
    });
  });

  // ─── List with filters ───────────────────────────────────────────
  // Query: ?source=chat|claude-code  ?status=current|outdated|needs-update|unevaluated
  //        ?classification=general|project:X|scoped:Y  ?archived=0|1  ?protected=0|1
  //        ?q=substring                                ?pendingReview=1
  //        ?page=N&limit=N (default 50)
  router.get("/memory/list", (req, res) => {
    const all = listAllMemories().map(stripEmbedding);
    const filtered = applyFilters(all, req.query);
    const total = filtered.length;
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(500, Math.max(1, parseInt(req.query.limit, 10) || 50));
    const start = (page - 1) * limit;
    const items = filtered.slice(start, start + limit);
    res.json({ ok: true, items, total, page, limit });
  });

  // ─── Review actions ──────────────────────────────────────────────
  router.post("/memory/:id/approve", (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id)) return res.status(400).json({ ok: false, error: "bad id" });
    const memory = listAllMemories().find(m => m.id === id);
    if (!memory) return res.status(404).json({ ok: false, error: "not found" });
    if (memory.reviewState !== "pending") {
      return res.status(400).json({ ok: false, error: `not pending (state=${memory.reviewState})` });
    }

    try {
      const { deleted } = approvePending(memory);
      res.json(deleted ? { ok: true, deleted: true } : { ok: true });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  router.post("/memory/:id/reject", (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id)) return res.status(400).json({ ok: false, error: "bad id" });
    setMemoryReview(id, "rejected");
    res.json({ ok: true });
  });

  router.post("/memory/:id/protect", (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id)) return res.status(400).json({ ok: false, error: "bad id" });
    const protectedFlag = req.body?.protected === true || req.body?.protected === "true";
    setMemoryProtected(id, protectedFlag);
    res.json({ ok: true, protected: protectedFlag });
  });

  router.delete("/memory/:id", (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id)) return res.status(400).json({ ok: false, error: "bad id" });
    const memory = listAllMemories().find(m => m.id === id);
    if (!memory) return res.status(404).json({ ok: false, error: "not found" });
    // Optional: also delete source .md when claude-code + body says deleteSource=true
    if (memory.source === "claude-code" && req.query.deleteSource === "1" && memory.sourcePath) {
      try { fs.unlinkSync(memory.sourcePath); } catch { /* ignore */ }
    }
    const changes = deleteMemoryById(id);
    res.json({ ok: true, deleted: changes });
  });

  // ─── Manual triggers ─────────────────────────────────────────────
  router.post("/memory/sync-now", async (_req, res) => {
    try {
      const result = await runSync();
      setMeta(META_LAST_SYNC, String(Date.now()));
      res.json({ ok: true, result });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  router.post("/memory/eval-now", async (req, res) => {
    try {
      const cfg = brainConfig("brainMemorySync");
      // Force re-check of all 'current' rows by setting recheck to 0 days.
      const result = await runEvaluation({ ...cfg, evalRecheckDays: 0 });
      setMeta(META_LAST_EVAL, String(Date.now()));
      res.json({ ok: true, result });
    } catch (e) {
      res.status(500).json({ ok: false, error: e.message });
    }
  });

  return router;
}

// ─── Helpers ────────────────────────────────────────────────────────

function stripEmbedding(m) {
  if (!m) return m;
  const { embedding, ...rest } = m;
  return rest;
}

function aggregateTotals(bySource) {
  const t = { total: 0, archived: 0, pending: 0, general: 0, current: 0, unevaluated: 0, protected: 0 };
  for (const s of Object.values(bySource)) {
    for (const k of Object.keys(t)) t[k] += s[k] || 0;
  }
  return t;
}

function applyFilters(rows, query) {
  let out = rows;

  if (query.source) {
    out = out.filter(m => m.source === query.source);
  }
  if (query.classification) {
    out = out.filter(m => m.classification === query.classification);
  }
  if (query.status) {
    const s = query.status;
    out = out.filter(m => {
      if (s === "unevaluated") return m.evaluationStatus == null;
      return m.evaluationStatus === s;
    });
  }
  if (query.archived === "1") {
    out = out.filter(m => m.archivedAt != null);
  } else if (query.archived === "0") {
    out = out.filter(m => m.archivedAt == null);
  }
  if (query.protected === "1") {
    out = out.filter(m => m.protected);
  }
  if (query.pendingReview === "1") {
    out = out.filter(m => m.reviewState === "pending");
  }
  if (query.q && query.q.trim()) {
    const q = query.q.trim().toLowerCase();
    out = out.filter(m =>
      (m.content && m.content.toLowerCase().includes(q)) ||
      (m.name && m.name.toLowerCase().includes(q)) ||
      (m.description && m.description.toLowerCase().includes(q))
    );
  }
  return out;
}
