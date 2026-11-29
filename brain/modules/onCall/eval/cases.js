// brain/modules/onCall/eval/cases.js — the eval's cases: past rounds with what their run found (its tool calls and
// what came back, from the run's own Claude Code transcript) and the owner's answer, as of the round's time. Only the
// evidence: the run's own reasoning and verdict stay out, or a variant would copy its conclusion.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import db from "../../../../core/db/connection.js";
import { readRounds } from "../store.js";

const RESULT_CHARS = 2500;     // one tool result
const EVIDENCE_CHARS = 80_000; // all of a case's evidence

// A run's transcript: Claude Code keeps it under ~/.claude/projects/<the run's folder>/<session id>.jsonl.
export function transcriptOf(sessionId, base = path.join(os.homedir(), ".claude", "projects")) {
  if (!sessionId) return null;
  for (const dir of fs.readdirSync(base)) {
    const file = path.join(base, dir, `${sessionId}.jsonl`);
    if (fs.existsSync(file)) return file;
  }
  return null;
}

const clip = (s, n) => (s.length > n ? `${s.slice(0, n)}… (${s.length} chars)` : s);
const textOf = (content) => (typeof content === "string" ? content
  : (content ?? []).map((b) => (b.type === "text" ? b.text : b.type === "tool_reference" ? `[tool ${b.tool_name}]` : "")).filter(Boolean).join("\n"));

// The evidence a run gathered, in its order: each tool call and what came back. No text of its own, no thinking.
export function evidenceOf(jsonl) {
  const calls = new Map(), out = [];
  for (const line of jsonl.split("\n")) {
    if (!line.trim()) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    const content = e.message?.content;
    if (!Array.isArray(content)) continue;
    for (const b of content) {
      if (e.type === "assistant" && b.type === "tool_use" && b.name !== "ToolSearch") calls.set(b.id, `${b.name} ${clip(JSON.stringify(b.input ?? {}), 400)}`);
      if (e.type === "user" && b.type === "tool_result" && calls.has(b.tool_use_id)) {
        out.push(`### ${calls.get(b.tool_use_id)}\n${clip(textOf(b.content), RESULT_CHARS)}`);
      }
    }
  }
  let total = 0;
  const kept = [];
  for (const part of out) {
    if (total + part.length > EVIDENCE_CHARS) { kept.push(`… ${out.length - kept.length} more tool results left out`); break; }
    kept.push(part);
    total += part.length;
  }
  return kept.join("\n\n");
}

// The ignores the owner had set by `at` (oncall_ignores), as the round's prompt listed them.
const ignoresAt = (at) => db.prepare(`SELECT * FROM oncall_ignores WHERE createdAt <= @at AND (removedAt IS NULL OR removedAt > @at)
  AND (until IS NULL OR until > @at) ORDER BY id`).all({ at });

// Every finished round with a run transcript: { id, kind, at, trigger, earlier, ignores, evidence, answer, reason, verdict }.
// answer: the owner's (right, wrong, ok, ignore, other), null on a round that alerted nothing (no truth to judge by).
export function readCases({ answeredOnly = false } = {}) {
  const rounds = readRounds({ limit: 10_000 }).filter((r) => ["quiet", "alerted"].includes(r.state) && r.kind !== "survey").reverse();
  const cases = [];
  for (const r of rounds) {
    if (answeredOnly && !r.answer) continue;
    const run = db.prepare(`SELECT sessionId FROM session_runs WHERE id = ?`).get(r.runId);
    const file = transcriptOf(run?.sessionId);
    if (!file) continue;
    const day = r.createdAt.slice(0, 10);
    cases.push({
      id: r.id, kind: r.kind, at: r.createdAt, trigger: r.trigger,
      earlier: rounds.filter((x) => x.createdAt.slice(0, 10) === day && x.createdAt < r.createdAt),
      ignores: ignoresAt(r.createdAt), evidence: evidenceOf(fs.readFileSync(file, "utf8")),
      answer: r.answer ?? null, reason: r.reason ?? null, answeredAt: r.answeredAt ?? null, verdict: r.verdict,
    });
  }
  return cases;
}
