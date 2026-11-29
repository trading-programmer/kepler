// Extracts long-term memories from a reflection insight. Mirrors the per-chat
// distillation pattern (assistant/memoryStore.js): pre-fetch existing memories
// related to the insight summary, feed them to the LLM as "ALREADY KNOWN
// FACTS" to suppress duplicates at extraction time, and let addMemory()'s
// cosine-similarity guard catch anything that slips through.

import { callBrainLlm } from "../../llm.js";
import { addMemory, searchMemories, pruneOldMemories, deriveEntities, cleanFactLine } from "../../../assistant/memoryStore.js";
import { fastModel } from "../../../core/llm.js";
import { ownerFirstName } from "../../../core/identity.js";

const META_PATTERNS = [
  /^(there are |there is )?(no|zero|0) (important |notable |significant )?(facts?|memories|information|details)/i,
  /nothing (worth|to) (remember|extract|store|note)/i,
  /no (meaningful|important|notable|significant) (facts?|information|details|memories)/i,
  /^(none|n\/a|not applicable|no facts?)\.?$/i,
  /meta-commentary/i,
  /^I (don'?t|do not|cannot|can'?t) (find|see|extract|identify)/i,
  /^(based on|looking at|reviewing|analyzing) (this|the) (insight|reflection|exchange)/i,
  // The extractor explaining itself instead of saying NONE ("This is a transient budget status update …"), and a
  // lead-in cut off at its colon ("The reflection reports current status for the release:").
  /^this is (a |an )?(transient|temporary|routine)\b/i,
  /\bno (new )?durable (facts?|preferences?|decisions?|knowledge|information|insights?|state)\b/i,
  /\btransient (state|status)\b/i,
  /:\s*$/,
  // Its verdicts on candidates, a label first ("Visible in git log: …", "Overlap with known facts: …",
  // "… — Already documented in ALREADY KNOWN FACTS", "Neither entry reveals a durable preference …").
  /^(visible in git log|overlap with known facts|no strategic settlement)\b/i,
  /\balready (documented|captured|known|recorded)\b|\bknown facts\b|\bexclusion criteria\b/i,
  /^neither (entry|observation|insight)\b/i,
];

// The reply asked for is NONE or three short lines: one far longer is the extractor reasoning about the insight, and
// the short lines of its reasoning are no facts.
const MAX_REPLY_CHARS = 1000;

const systemInstruction = (owner = ownerFirstName()) => `You extract durable, long-term facts about ${owner}'s work and projects from a reflection insight. Be extremely selective — most reflections produce zero new facts.

Output:
- Either the single word NONE
- Or 1-3 short factual sentences, one per line. Each fact must be self-contained, under 30 words, and would still be useful weeks from now.

Extract only:
- Durable preferences, decisions, or strategies ${owner} has settled on
- Architectural choices that will outlast the current sprint
- Long-term project state (e.g. "Project X is on hold until Q3")
- Stable patterns in ${owner}'s working style

Do NOT extract:
- Transient states ("${owner} is currently debugging X")
- Things that are just visible from git log
- Repeats of the ALREADY KNOWN FACTS section
- Meta-commentary about the reflection itself
- Vague observations or recommendations to ${owner}

If nothing durable comes out, respond exactly: NONE`;

function isMetaCommentary(line) {
  return META_PATTERNS.some(re => re.test(line));
}

function formatInsightForPrompt(insight) {
  const lines = [];
  if (insight.summary) lines.push(`Summary: ${insight.summary}`);
  if (insight.tone) lines.push(`Tone: ${insight.tone}`);
  if (insight.observations?.length) {
    lines.push(`Observations:`);
    for (const o of insight.observations) {
      const title = o.title ?? "";
      const detail = o.detail ?? "";
      lines.push(`- ${title}${detail ? `: ${detail}` : ""}`);
    }
  }
  return lines.join("\n");
}

/** The extractor's reply → the facts it names, stored as the reflection's
 *  (source 'reflection'; until 2026-10-15 they landed as 'chat'). */
export async function storeInsightFacts(text, insight) {
  if (text.length > MAX_REPLY_CHARS) {
    console.log(`[reflection-memory] rejected a reply of ${text.length} chars: reasoning, not facts`);
    return { candidates: [], storedCount: 0 };
  }
  const facts = text
    .split("\n")
    .map(cleanFactLine)
    .filter(l => l && l.length > 5 && l.length < 250 && l.toUpperCase() !== "NONE")
    .filter(l => {
      if (isMetaCommentary(l)) {
        console.log(`[reflection-memory] rejected meta-commentary: "${l.slice(0, 80)}"`);
        return false;
      }
      return true;
    })
    .slice(0, 3);

  const sourceContext = {
    kind: "reflection",
    insightTs: insight.ts,
    lookbackHours: insight.lookbackHours,
  };

  let storedCount = 0;
  for (const fact of facts) {
    try {
      const stored = await addMemory(fact, sourceContext, undefined, { source: "reflection", entities: deriveEntities(fact) });
      if (stored) {
        storedCount++;
        console.log(`[reflection-memory] stored: "${fact}"`);
      }
    } catch (e) {
      console.warn(`[reflection-memory] addMemory failed for "${fact.slice(0, 60)}":`, e.message);
    }
  }
  return { candidates: facts, storedCount };
}

export async function extractMemoriesFromInsight(insight, cfg) {
  const result = {
    storedCount: 0,
    candidates: [],
    tokensIn: 0,
    tokensOut: 0,
    cacheReadTokens: 0,
    costUsd: 0,
    durationMs: 0,
    skipped: false,
  };

  // Durable facts come from observations, not the filler summary. A reflection
  // with zero observations (e.g. the "All quiet, nothing notable" filler
  // insight) has nothing to distill — feeding it to the extractor just coaxes
  // the LLM into meta-commentary ("I'm missing the full reflection insight
  // text") that the phrase blocklist below can't reliably catch. Skip outright.
  if (!insight?.observations?.length) {
    result.skipped = true;
    result.reason = "no observations to extract from";
    return result;
  }

  // Pre-fetch related existing memories so the extractor knows what's already
  // remembered and can avoid re-proposing the same facts.
  const insightText = [insight.summary, ...(insight.observations || []).map(o => `${o.title ?? ""} ${o.detail ?? ""}`)].join(" ");
  let existingMems = [];
  try {
    existingMems = await searchMemories(insightText, 15, 0.25, { countRecall: false });
  } catch (e) {
    console.warn("[reflection-memory] pre-fetch failed:", e.message);
  }

  const existingBlock = existingMems.length
    ? `\n=== ALREADY KNOWN FACTS ===\n${existingMems.map(m => `- ${m.content}`).join("\n")}\n=== END ALREADY KNOWN FACTS ===\nDo NOT extract facts that overlap with or are redundant with the above.\n`
    : "";

  const prompt = `${formatInsightForPrompt(insight)}
${existingBlock}
Extract 0-3 durable long-term facts (NONE if nothing new).`;

  let llm;
  try {
    llm = await callBrainLlm({
      caller: "brain-reflection-memory",
      model: cfg?.memoryExtractModel ?? fastModel(),
      systemInstruction: systemInstruction(),
      question: prompt,
      maxTurns: 1,
    });
  } catch (e) {
    result.skipped = true;
    result.reason = `llm error: ${e.message}`;
    return result;
  }

  result.tokensIn = llm.tokensIn;
  result.tokensOut = llm.tokensOut;
  result.cacheReadTokens = llm.cacheReadTokens;
  result.costUsd = llm.costUsd;
  result.durationMs = llm.durationMs;

  const text = (llm.text || "").trim();
  if (!text || text.toUpperCase() === "NONE") return result;

  Object.assign(result, await storeInsightFacts(text, insight));

  if (result.storedCount > 0) {
    try { pruneOldMemories(); } catch (e) { console.warn("[reflection-memory] prune failed:", e.message); }
  }

  return result;
}
