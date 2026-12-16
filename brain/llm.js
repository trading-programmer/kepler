// Brain LLM dispatcher. Talks to Claude via the @anthropic-ai/claude-agent-sdk (the API key from the environment), or
// to GitHub Copilot where the owner picked it (core/providers.js, core/acpLlm.js).
// Records usage with distinct callers so background costs can be broken out.

import fs from "node:fs";
import path from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { recordUsage } from "../core/usage.js";
import { SDK_HOME_DIR, claudeEnv, fastModel } from "../core/llm.js";
import { holdForReserve, refusalOf, refusalOfError, noteRefusal, claudeReserve, ClaudeReserved, byOwner } from "../assistant/claudeReserve.js";
import { chatProvider, backgroundProvider, copilotModel, copilotFastModel, modelChoice } from "../core/providers.js";
import { askCopilot } from "../core/acpLlm.js";
import { SECRET_PATH } from "../scripts/delegate-guard.mjs";

// A call that reads files reads them in one folder (readRoot: the session the ✦ question is about): Read, Grep and Glob
// only below its real path (symlinks and .. resolved), never a file that holds secrets — 2026-12-10 it could read
// Kepler's data (msal_cache.json, config) and ~/.ssh, and a session's words could ask it to. → (tool, input) → why not, or null.
const realOf = (p) => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };
export function readGuard(root) {
  const base = realOf(root);
  const outside = (p) => { const rel = path.relative(base, realOf(path.resolve(base, p))); return rel.startsWith("..") || path.isAbsolute(rel); };
  const climbs = (pattern) => /(^|[\\/])\.\.([\\/]|$)/.test(pattern ?? "");
  return (tool, input = {}) => {
    // The web tools read no folder (a call that has them was given them, webResearch): nothing here to keep in.
    if (tool === "WebSearch" || tool === "WebFetch") return null;
    if (!["Read", "Grep", "Glob"].includes(tool)) return `${tool} is no read of the session's folder`;
    const where = tool === "Read" ? input.file_path : input.path ?? ".";
    // a pattern that starts at a drive or a root names its own folder: up to its first wildcard
    const fixed = tool === "Glob" && /^([a-z]:)?[\\/]/i.test(input.pattern ?? "") ? input.pattern.replace(/[*?[{].*$/, "") || "/" : null;
    if (climbs(input.pattern) || climbs(input.glob)) return "nothing above the session's folder";
    for (const p of [where, fixed].filter((x) => x != null)) {
      if (outside(p)) return `only the session's folder (${root})`;
      if (SECRET_PATH.test(p)) return "no file that holds secrets";
    }
    return null;
  };
}

/**
 * Single-shot JSON-returning LLM call.
 *
 * Tools are locked down by default (pure text generation). Pass
 * `allowedTools: ["Read"]` (for example) when a call legitimately needs a
 * read-only file operation.
 *
 * @param {object} params
 * @param {string} params.caller      — usage tag, e.g. 'brain-reflection'
 * @param {string} [params.model]  — default: config fastModel
 * @param {string} params.systemInstruction
 * @param {string} params.question
 * @param {number} [params.maxTurns=1]
 * @param {string[]} [params.allowedTools=[]]  — subset of SDK tools to allow
 * @param {string} [params.readRoot]  — with file tools: the one folder they may read (readGuard); a call with tools needs it
 * @returns {Promise<{json: any, text: string, stopReason: string, tokensIn: number,
 *                   tokensOut: number, cacheReadTokens: number, costUsd: number,
 *                   durationMs: number}>}
 */
export async function callBrainLlm({ caller, model, systemInstruction, question, maxTurns = 1, allowedTools = [], readRoot = null, disableThinking = false, interactive = false }) {
  if (allowedTools.length && !readRoot) throw new Error(`${caller}: a brain call with tools needs the folder they may read (readRoot)`);
  // A module's setting may name one of Copilot's own models ("copilot:<id>"): the call goes there, whatever the providers
  // are. The brain is background work: it waits while background work is held (assistant/claudeReserve.js) — on Copilot
  // the day's Copilot requests; interactive: the owner started it.
  const picked = modelChoice(model);
  const pickedCopilot = picked.provider === "copilot" ? picked : null;
  holdForReserve(caller, { interactive, ...(pickedCopilot && { provider: "copilot" }) });
  const owners = interactive || byOwner();
  if (pickedCopilot || (owners ? chatProvider() : backgroundProvider()) === "copilot") {
    if (allowedTools.length) throw new Error(`${caller}: a brain call with tools (${allowedTools.join(", ")}) does not run on Copilot`);
    // The same rule as core/llm.js dispatchChat: a caller's Claude model means nothing on Copilot.
    const r = await askCopilot({ caller, interactive, systemInstruction, question, model: pickedCopilot?.model ?? (owners ? copilotModel() : copilotFastModel()) });
    const { rec } = r;
    return {
      json: tryParseJson(r.text), text: r.text, stopReason: r.stopReason,
      tokensIn: rec.input + rec.cacheCreate + rec.cacheRead, tokensInFresh: rec.input, tokensInCacheCreate: rec.cacheCreate, tokensInCacheRead: rec.cacheRead,
      tokensOut: rec.output, cacheReadTokens: rec.cacheRead, costUsd: 0, durationMs: rec.durationMs,
    };
  }
  model = model ?? fastModel();
  const startedAt = Date.now();

  // Allowlist, not a deny-list: `tools` IS the built-in tool set (empty =
  // none), so tools a future SDK release adds stay unavailable.
  // strictMcpConfig keeps the owner's user/plugin MCP servers and claude.ai
  // connectors out — bypassPermissions would auto-approve them.
  //
  // Adaptive thinking silently consumes part of the output budget: long
  // structured-JSON outputs can get truncated mid-string with
  // stop_reason: end_turn — pass disableThinking: true on such callers.
  const sdkOptions = {
    cwd: SDK_HOME_DIR,
    model,
    systemPrompt: systemInstruction,
    tools: [...allowedTools],
    strictMcpConfig: true,
    permissionMode: "bypassPermissions",
    maxTurns,
    // Brain loops are never resumed — no transcript in ~/.claude/projects.
    persistSession: false,
    // Nothing but its prompt: from data/sdk-home, inside the Kepler folder, a call would read Kepler's CLAUDE.md and
    // project memory and answer from them. No settings (CLAUDE.md, hooks) and no auto memory.
    settingSources: [],
    env: claudeEnv({ CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" }),
  };
  if (disableThinking) sdkOptions.thinking = { type: "disabled" };
  if (allowedTools.length) {
    // It works in the folder it reads, and a hook — the one limit bypassPermissions still asks — keeps every read there.
    const why = readGuard(readRoot);
    sdkOptions.cwd = readRoot;
    sdkOptions.hooks = { PreToolUse: [{ hooks: [async (input) => {
      const no = why(input.tool_name, input.tool_input);
      return no ? { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: no } } : {};
    }] }] };
  }

  const response = query({
    prompt: question,
    options: sdkOptions,
  });

  let finalText = "";
  let stopReason = null;
  let resultEvent = null;
  let refusal = null;

  try {
  for await (const msg of response) {
    refusal = refusalOf(msg) ?? refusal;
    if (msg.type === "assistant") {
      for (const block of msg.message.content ?? []) {
        if (block.type === "text" && block.text?.trim()) {
          finalText = block.text;
        }
      }
      stopReason = msg.message.stop_reason ?? stopReason;
    }
    if (msg.type === "result") {
      resultEvent = msg;
      if (msg.result && typeof msg.result === "string" && msg.result.trim()) {
        finalText = msg.result;
      }
      stopReason = msg.stop_reason ?? stopReason;
    }
  }
  } catch (e) {
    // Same salvage as core/llm.js handleClaude: hitting maxTurns makes the
    // SDK throw — the assistant text collected so far is legitimate output
    // (often already the final JSON). Everything else stays a real error.
    if (!/maximum number of turns/i.test(e.message ?? "")) {
      refusal = refusal ?? refusalOfError(e);
      if (!refusal) throw e;
    } else {
      console.warn(`[brain-llm] ${caller} hit maxTurns — salvaging partial output (${finalText.length} chars)`);
      stopReason = "max-turns";
    }
  }
  // The limit's refusal is no answer to parse (a session miner moved past its transcripts on it).
  if (refusal) {
    noteRefusal(refusal, caller);
    if (!interactive && !byOwner()) throw new ClaudeReserved(claudeReserve() ?? refusal, caller);
    throw new Error(`Claude refused: the plan's limit (${caller})`);
  }

  const durationMs = Date.now() - startedAt;

  // recordUsage reads resultEvent.usage (SDK shape); returns the recorded entry.
  const rec = recordUsage({ caller, model, resultEvent, durationMs, interactive });

  // The SDK splits input accounting into three buckets — fresh input tokens
  // (uncached), cache-creation tokens (first time a prefix is seen, written
  // to cache), and cache-read tokens (reused from cache on later calls).
  // All three count as "input the model saw" and are paid for (at different
  // rates). tokensIn returns the total so callers have a meaningful number
  // for budgets, traces, and debug output.
  const freshIn = rec?.input ?? 0;
  const cacheCreate = rec?.cacheCreate ?? 0;
  const cacheRead = rec?.cacheRead ?? 0;
  const tokensInTotal = freshIn + cacheCreate + cacheRead;

  return {
    json: tryParseJson(finalText),
    text: finalText.trim(),
    stopReason,
    tokensIn: tokensInTotal,
    tokensInFresh: freshIn,
    tokensInCacheCreate: cacheCreate,
    tokensInCacheRead: cacheRead,
    tokensOut: rec?.output ?? 0,
    cacheReadTokens: cacheRead,
    costUsd: rec?.costUsd ?? 0,
    durationMs,
  };
}

function tryParseJson(text) {
  if (!text) return null;
  const stripped = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  try {
    return JSON.parse(stripped);
  } catch { /* fall through */ }
  // Attempt to find a JSON object in the text.
  const match = stripped.match(/\{[\s\S]*\}/);
  if (match) {
    try { return JSON.parse(match[0]); } catch { /* ignore */ }
  }
  // Last-resort repair for known malformed-JSON failure modes:
  //  - trailing `;` after the final string value before `}` (JS reflex)
  //  - unterminated final string with raw `\n` before `}`
  //  - truncated mid-stream: missing closing `}` and/or closing `"`
  // All seen despite `stop_reason: end_turn`.
  const repaired = repairTruncatedJson(stripped);
  if (repaired) {
    try { return JSON.parse(repaired); } catch { /* ignore */ }
  }
  return null;
}

function repairTruncatedJson(text) {
  let s = text.trim();
  // Drop anything before the first `{` (in case the model emitted prose first).
  const objStart = s.indexOf("{");
  if (objStart < 0) return null;
  s = s.slice(objStart);

  // Fix A: strip a stray `;` between the final string's closing quote and `}`.
  s = s.replace(/(")(\s*);(\s*})\s*$/, "$1$3");
  if (tryParse(s)) return s;

  // Fix B: if the JSON is missing its trailing `}`, append one — but first
  // close any unterminated final string.
  if (!s.endsWith("}")) {
    s = closeUnterminatedTailString(s, /*beforeBrace*/ false) + "}";
    if (tryParse(s)) return s;
  }

  // Fix C: it ends with `}` but parse still fails → unterminated string
  // somewhere before the trailing `}` (raw newline / missing closing quote).
  if (s.endsWith("}")) {
    s = closeUnterminatedTailString(s, /*beforeBrace*/ true);
    if (tryParse(s)) return s;
  }

  return null;
}

function tryParse(s) {
  try { JSON.parse(s); return true; } catch { return false; }
}

// If the input has an odd count of unescaped `"`, treat the suffix from the
// last unescaped `"` onward as an unterminated string body, escape its
// JSON-forbidden chars, and append a closing `"`. With `beforeBrace`, the
// closing brace at the end of `s` is preserved (the closing `"` is inserted
// just before it instead of at end).
function closeUnterminatedTailString(s, beforeBrace) {
  const body = beforeBrace ? s.slice(0, -1).replace(/\s+$/, "") : s;
  const lastOpen = lastUnescapedQuoteIdx(body);
  if (lastOpen < 0) return s;
  let q = 0;
  for (let i = 0; i < body.length; i++) {
    if (body[i] !== '"') continue;
    if (countTrailingBackslashes(body, i) % 2 === 0) q++;
  }
  if (q % 2 === 0) return s; // string already closed
  const head = body.slice(0, lastOpen + 1);
  const tail = body.slice(lastOpen + 1);
  const escaped = tail
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t");
  return beforeBrace ? head + escaped + '"' + "}" : head + escaped + '"';
}

function lastUnescapedQuoteIdx(s) {
  for (let i = s.length - 1; i >= 0; i--) {
    if (s[i] !== '"') continue;
    if (countTrailingBackslashes(s, i) % 2 === 0) return i;
  }
  return -1;
}

function countTrailingBackslashes(s, idx) {
  let n = 0;
  for (let j = idx - 1; j >= 0 && s[j] === "\\"; j--) n++;
  return n;
}
