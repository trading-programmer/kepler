// Memory evaluation of the synced Claude Code notes:
//
//   • claude-code memories → drift check against the source repo's CLAUDE.md
//     + git log. Output: current/outdated/needs-update + classification
//     (general / project:<repo> / scoped:<topic>) + optional proposedContent.
//   Chat and session facts are not evaluated: too few flagged for the cost.
//
// Batching: scope-grouped, the system prompt
// holds per-scope shared context (CLAUDE.md / git log) so sequential
// batches in the same scope hit the SDK's prompt cache.
//
// `disableThinking: true` on every call: adaptive thinking can silently
// truncate long structured-JSON output.

import { execFile } from "child_process";
import { promisify } from "util";
import fs from "fs";
import path from "path";

import { callBrainLlm } from "../../llm.js";
import { isReserved } from "../../../assistant/claudeReserve.js";
import { getConfig } from "../../../core/config.js";
import {
  listMemoriesNeedingEval,
  updateMemoryEvaluation,
  ownerAnsweredSince,
  releaseAnsweredNotes,
  ANSWER_HOLDS_MS,
} from "../../../core/db.js";
import { resolveProjectPath, projectRepoNameFromScope } from "./scanner.js";
import { formatLocalIsoDate } from "../../../core/localTime.js";
import { ownerFirstName, assistantName, languageName } from "../../../core/identity.js";

const execFileAsync = promisify(execFile);

// ─── claude-code path ────────────────────────────────────────────────

const ccSystemPrompt = () => `You are an editor curating ${ownerFirstName()}'s Claude Code memory store. Each memory is a markdown note that Claude has saved to remember a fact, preference, project detail, or piece of feedback. Your job is to keep the store accurate and well-organized.

You receive a BATCH of memories from a single source scope (often the same repo) and return one verdict per memory. Output a SINGLE JSON object with this exact shape:

{
  "verdicts": [
    {
      "slot": 1,
      "classification": "general" | "project:<repo-name>" | "scoped:<topic>",
      "evaluationStatus": "current" | "outdated" | "needs-update",
      "staleReason": string | null,
      "proposedContent": string | null,
      "confidence": number (0..1),
      "validUntil": "YYYY-MM-DD" | null
    }
  ]
}

VALID UNTIL
- ONLY for facts with a built-in expiry: sprint/deadline dates ("sprint ends Friday", "vacation July 14-25"), "currently"/"this week" states, temporary workarounds with a known end. Give the ISO date after which the fact is stale. Durable facts (conventions, architecture, preferences, gotchas) → null. When unsure → null.

The verdicts array MUST be the same length as the input batch and MUST cover every slot 1..N.

CLASSIFICATION
- "general": fact/preference/guidance applicable across multiple repos or projects. Loaded into every ${assistantName()} conversation.
- "project:<repo-name>": specific to ONE repo. Use the repo name as it appears in the scope label. Loaded only when that repo is in conversation context.
- "scoped:<topic>": narrower than a repo. Loaded only when the topic is explicitly searched.

If the source scope is not a project (no "project:" prefix), the memory is almost certainly general unless the content explicitly names ONE repo. Memories under projects/<slug>/memory/ can still be general — many type:user / type:feedback memories there describe global preferences. Judge by content, not just by path.

EVALUATION STATUS
- "current": still accurate and useful.
- "outdated": describes something that no longer exists, was reverted, or is fundamentally obsolete. Will be hidden from injection.
- "needs-update": still relevant in spirit but factually wrong in detail. Provide proposedContent as the corrected full markdown body (NO frontmatter).
- Status snapshots — "PR #N open / not merged", "blocked on X", "not yet deployed", "in progress", "next step: …" — are claims about ONE moment. Each slot shows when the note was stored; a snapshot older than 14 days is "needs-update" unless the git log or CLAUDE.md shows it still holds. Never "current" just because nothing contradicts it.
- If a note's durable core still holds and only details are stale, that is "needs-update", never "outdated".
- A line "**Update <date> (…, fact check):** …" is a checked correction of the note: it overrides what the body above
  it says. Judge the note with it — it is current unless something newer contradicts the update itself.

STALE REASON
- One sentence explaining WHY (only set when status ≠ "current"), written in ${languageName()}. Cite specific evidence from the provided context.

PROPOSED CONTENT
- ONLY for needs-update. Provide the full corrected memory body, preserving structure and the note's language. Do NOT include the YAML frontmatter (---...---). Be conservative — only fix what is verifiably wrong.

CONFIDENCE
- 0.9-1.0: Strong evidence in the provided context.
- 0.7-0.9: Reasonable inference but some ambiguity.
- 0.5-0.7: Educated guess.
- < 0.5: Don't return the verdict — fall back to "current" with low confidence rather than flagging something stale you can't verify.

Output ONLY the JSON object, no prose, no markdown fences.`;

// ─── Repo context helpers (claude-code only) ─────────────────────────

function safeRead(filePath, maxChars = 8000) {
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    return raw.length > maxChars ? raw.slice(0, maxChars) + "\n…(truncated)" : raw;
  } catch { return null; }
}

// Asynchronous: with execFileSync, up to six gits per repo held the event loop.
const git = async (repoPath, args) => (await execFileAsync("git", ["-C", repoPath, ...args], { encoding: "utf8", timeout: 5000, windowsHide: true })).stdout.trim();
const tryGit = async (repoPath, args) => { try { return await git(repoPath, args); } catch { return null; } };

// The repo as it is, not as the owner's checkout happens to stand: a working copy far behind or on an old branch would
// make a note about anything merged since look outdated. The mainline as the atlas reads it (origin/HEAD, else the one
// of origin/main and origin/master); a repo without either is its own history (HEAD). Other tasks' fetches keep the
// remote refs fresh (the atlas, the git activity).
export async function mainlineOf(repoPath) {
  const head = await tryGit(repoPath, ["symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD"]);
  if (head) return head;
  const remote = [];
  for (const ref of ["origin/main", "origin/master"]) if (await tryGit(repoPath, ["rev-parse", "-q", "--verify", ref]) !== null) remote.push(ref);
  return remote.length === 1 ? remote[0] : "HEAD";
}

async function repoHistory(repoPath, count = 30) {
  if (!repoPath || !fs.existsSync(path.join(repoPath, ".git"))) return null;
  const mainline = await mainlineOf(repoPath);
  const log = await tryGit(repoPath, ["log", `-${count}`, "--pretty=format:%h %ad %s", "--date=short", mainline]);
  // What the checkout has that the mainline has not: a note about work on a branch is not outdated for being missing there.
  const branch = await tryGit(repoPath, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const ahead = mainline === "HEAD" ? "" : await tryGit(repoPath, ["log", "-10", "--pretty=format:%h %ad %s", "--date=short", `${mainline}..HEAD`]);
  return { mainline, log, branch, ahead, claudeMd: await tryGit(repoPath, ["show", `${mainline}:CLAUDE.md`]) };
}

const _repoCtxCache = new Map();
async function getRepoContext(scope) {
  if (_repoCtxCache.has(scope)) return _repoCtxCache.get(scope);
  let ctx = { repoName: null, claudeMd: null, gitLog: null, repoPath: null };
  if (scope.startsWith("project:")) {
    const slug = scope.slice("project:".length);
    const repoPath = resolveProjectPath(slug);
    if (repoPath) {
      ctx.repoPath = repoPath;
      ctx.repoName = projectRepoNameFromScope(scope);
      const history = await repoHistory(repoPath);
      ctx.history = history;
      ctx.claudeMd = history?.claudeMd ? (history.claudeMd.length > 6000 ? `${history.claudeMd.slice(0, 6000)}\n…(truncated)` : history.claudeMd) : safeRead(path.join(repoPath, "CLAUDE.md"), 6000);
      ctx.gitLog = history?.log ?? null;
    }
  }
  _repoCtxCache.set(scope, ctx);
  return ctx;
}

function clearRepoCtxCache() { _repoCtxCache.clear(); }

// ─── Prompt assembly ─────────────────────────────────────────────────

async function buildClaudeCodeSystemInstruction(scope) {
  const ctx = await getRepoContext(scope);
  const parts = [ccSystemPrompt(), ""];
  parts.push(`## Source scope under evaluation: ${scope}`);
  if (ctx.repoName) {
    parts.push(`Repo: **${ctx.repoName}**`);
    if (ctx.claudeMd) {
      parts.push("", "### CLAUDE.md (truncated)", "```markdown", ctx.claudeMd, "```");
    }
    if (ctx.gitLog) {
      parts.push("", `### Recent commits on ${ctx.history.mainline} (last 30)`, "```", ctx.gitLog, "```");
    }
    if (ctx.history?.ahead) {
      parts.push("", `### ${ownerFirstName()}'s checkout: branch ${ctx.history.branch}, with commits not on ${ctx.history.mainline} — a note about this work is current`, "```", ctx.history.ahead, "```");
    }
  } else {
    parts.push("(no repo context — treat memories at face value, lean toward 'general' classification)");
  }
  return parts.join("\n");
}

// The note file's last change, else when it was first stored.
function lastEdited(memory) {
  try { return fs.statSync(memory.sourcePath).mtime.toISOString().slice(0, 10); } catch { return memory.createdAt ? String(memory.createdAt).slice(0, 10) : null; }
}

function buildClaudeCodeUserMessage(batch) {
  const sections = [`Today is ${formatLocalIsoDate()}.`, `## ${batch.length} memories to evaluate`, ""];
  batch.forEach((memory, i) => {
    const slot = i + 1;
    sections.push(`### Slot ${slot}`);
    // When it was last written, not first synced: a rewritten note would otherwise show its first date.
    const edited = lastEdited(memory);
    if (edited) sections.push(`**Last edited:** ${edited}`);
    if (memory.name) sections.push(`**Name:** ${memory.name}`);
    if (memory.description) sections.push(`**Description:** ${memory.description}`);
    if (memory.type) sections.push(`**Type:** ${memory.type}`);
    sections.push("**Body:**", "```markdown", memory.content, "```", "");
  });
  sections.push(`Return verdicts for slots 1..${batch.length} as the JSON object specified in the system instruction.`);
  return sections.join("\n");
}

// ─── Verdict application ─────────────────────────────────────────────

export function autoActionFor(memory, verdict, config) {
  const archiveAt = config?.evalConfidenceAutoArchive ?? 0.85;
  const status = verdict.evaluationStatus;
  const conf = typeof verdict.confidence === "number" ? verdict.confidence : 0;

  if (status === "current") {
    return { reviewState: "none", archivedAt: null };
  }
  // The owner answered it in a fact check lately: that answer stands. The verdict is kept, but it neither archives the
  // note nor puts it back to them: the file their answer changed is no new question.
  if (ownerAnsweredSince(memory.id, new Date(Date.now() - ANSWER_HOLDS_MS).toISOString())) {
    return { reviewState: "rejected", archivedAt: null };
  }
  // A synced note is never archived here: its file is the truth, and archived in the database alone it would stay on
  // disk and in its MEMORY.md, read by Claude Code on. It goes to the fact checks, whose "false" deletes the file and its
  // index line (assistant/curation.js approvePending).
  if (status === "outdated" && conf >= archiveAt && memory.source !== "claude-code") {
    return { reviewState: "approved", archivedAt: new Date().toISOString() };
  }
  // outdated below threshold OR needs-update (only claude-code) → pending review.
  return { reviewState: "pending", archivedAt: null };
}

// What is wrong with a verdict, null when nothing: logged, so an invalid one says why.
function verdictProblem(v) {
  if (!v || typeof v !== "object") return "not an object";
  if (!Number.isFinite(v.slot)) return `slot ${JSON.stringify(v.slot)}`;
  if (!["current", "outdated", "needs-update"].includes(v.evaluationStatus)) return `evaluationStatus ${JSON.stringify(v.evaluationStatus)}`;
  if (typeof v.classification !== "string") return `classification ${JSON.stringify(v.classification)}`;
  if (typeof v.confidence !== "number") return `confidence ${JSON.stringify(v.confidence)}`;
  return null;
}

function applyVerdict(memory, verdict, config) {
  // A cache of an on-disk .md: archive (reversible), never delete.
  const action = autoActionFor(memory, verdict, config);
  updateMemoryEvaluation({
    id: memory.id,
    classification: verdict.classification,
    evaluationStatus: verdict.evaluationStatus,
    staleReason: verdict.staleReason ?? null,
    proposedContent: verdict.proposedContent ?? null,
    confidence: verdict.confidence,
    validUntil: verdict.validUntil ?? null,
    reviewState: action.reviewState,
    archivedAt: action.archivedAt,
  });
  return action;
}

// ─── Batch driver ────────────────────────────────────────────────────

function groupByScope(memories) {
  const map = new Map();
  for (const m of memories) {
    const key = m.sourceScope || "_chat_";
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(m);
  }
  return [...map.entries()];
}

async function evaluateOneBatch({ batch, source, scopeSystemInstruction, model, config, stats, call }) {
  const userMessage = buildClaudeCodeUserMessage(batch);

  let llm;
  try {
    llm = await call({
      caller: `memorySync-eval-${source}`,
      model,
      systemInstruction: scopeSystemInstruction,
      question: userMessage,
      maxTurns: 1,
      disableThinking: true,
    });
  } catch (e) {
    // Claude held for the background: the pass ends here, the notes stay due (2026-12-01: every batch of the first pass
    // tried and logged it, 13 in five minutes); the brain scheduler records the wait.
    if (isReserved(e)) throw e;
    console.warn(`[memorySync] batch call failed (${source}, ${batch.length} memories): ${e.message}`);
    stats.errors += batch.length;
    return;
  }

  stats.tokensIn += llm.tokensIn || 0;
  stats.tokensInFresh += llm.tokensInFresh || 0;
  stats.tokensInCacheCreate += llm.tokensInCacheCreate || 0;
  stats.tokensInCacheRead += llm.tokensInCacheRead || 0;
  stats.tokensOut += llm.tokensOut || 0;
  stats.cacheReadTokens += llm.cacheReadTokens || 0;
  stats.costUsd += llm.costUsd || 0;
  stats.batches += 1;

  const verdicts = Array.isArray(llm.json?.verdicts) ? llm.json.verdicts : null;
  if (!verdicts) {
    console.warn(`[memorySync] no verdicts array (${source}): ${llm.text?.slice(0, 200)}`);
    stats.errors += batch.length;
    return;
  }

  for (const v of verdicts) {
    const problem = verdictProblem(v) ?? (batch[v.slot - 1] ? null : `no slot ${v.slot} in a batch of ${batch.length}`);
    if (problem) { console.warn(`[memorySync] invalid verdict (${source}): ${problem}`); stats.errors++; continue; }
    const memory = batch[v.slot - 1];
    const action = applyVerdict(memory, v, config);
    stats.evaluated++;
    if (v.evaluationStatus === "current") stats.current++;
    if (action.archivedAt) stats.autoArchived++;
    else if (action.reviewState === "pending") stats.needsReview++;
  }
}

/**
 * Evaluate up to `evalBatchSize` memories per source per pass, in batches
 * of `evalBatchPerCall`. Returns aggregate stats + token totals. `call`: the
 * LLM (a stub in the tests).
 */
export async function runEvaluation(config, { call = callBrainLlm } = {}) {
  const recheckMs = (config?.evalRecheckDays ?? 14) * 86400 * 1000;
  const recheckCutoff = new Date(Date.now() - recheckMs).toISOString();
  // Earlier when the note's repo has commits since its last check.
  const earlyCutoff = new Date(Date.now() - (config?.evalRecheckOnCommitsDays ?? 3) * 86400 * 1000).toISOString();
  const passLimit = config?.evalBatchSize ?? 200;
  const perCall = Math.max(1, Math.min(config?.evalBatchPerCall ?? 10, 12));
  const model = config?.evalModel || getConfig().model || "claude-sonnet-5-5";

  const stats = {
    evaluated: 0, autoArchived: 0, needsReview: 0, current: 0, errors: 0,
    batches: 0,
    tokensIn: 0, tokensInFresh: 0, tokensInCacheCreate: 0, tokensInCacheRead: 0,
    tokensOut: 0, cacheReadTokens: 0, costUsd: 0,
  };

  clearRepoCtxCache();

  // Notes pending although the owner answered them lately (flagged before the answer could hold): the answer stands.
  const released = releaseAnsweredNotes(new Date(Date.now() - ANSWER_HOLDS_MS).toISOString());
  if (released) console.log(`[memorySync] ${released} note(s) the owner answered lately no longer pending`);

  // Drift + classification, scope by scope.
  const ccDue = listMemoriesNeedingEval({ source: "claude-code", recheckBeforeIso: recheckCutoff, earlyBeforeIso: earlyCutoff, limit: passLimit });
  for (const [scope, scoped] of groupByScope(ccDue)) {
    const sysInstr = await buildClaudeCodeSystemInstruction(scope);
    for (let start = 0; start < scoped.length; start += perCall) {
      await evaluateOneBatch({
        batch: scoped.slice(start, start + perCall),
        source: "claude-code",
        scopeSystemInstruction: sysInstr,
        model, config, stats, call,
      });
    }
  }

  return {
    ...stats,
    ran: ccDue.length > 0,
    reason: ccDue.length === 0 ? "nothing-due" : null,
  };
}
