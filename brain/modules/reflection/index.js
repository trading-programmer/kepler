// Reflection brain module. Wraps the existing runReflection() pipeline so it
// runs under the unified brain scheduler — same telemetry (brain_runs), same
// token-cap honour, same dashboard surface. Adds a memory-extraction stage at
// the end that distills durable facts from the insight into long-term memory.

import { runReflection } from "../../../assistant/reflect.js";
import { extractMemoriesFromInsight } from "./memoryExtract.js";

export const configKey = 'brainReflection';
// Its cadence when the config names none: a config with only `enabled` ran it every tick (60 s).
export const intervalSeconds = 4 * 3600;

export async function evaluate({ symbol, config }) {
  const stages = [];
  let tokensIn = 0, tokensOut = 0, cacheReadTokens = 0, costUsd = 0;

  // --- Reflection ---
  const reflStart = Date.now();
  const result = await runReflection(config);
  const reflDuration = Date.now() - reflStart;

  if (result?.skipped) {
    stages.push({ name: "reflection-skipped", reason: result.reason, durationMs: reflDuration });
    return { outcome: "no-signal", stages, tokensIn, tokensOut, cacheReadTokens, costUsd };
  }

  const { insight, llmMeta } = result;
  if (llmMeta) {
    tokensIn += llmMeta.tokensIn || 0;
    tokensOut += llmMeta.tokensOut || 0;
    cacheReadTokens += llmMeta.cacheReadTokens || 0;
    costUsd += llmMeta.costUsd || 0;
  }
  stages.push({
    name: "reflection",
    durationMs: llmMeta?.durationMs ?? reflDuration,
    tokensIn: llmMeta?.tokensIn || 0,
    tokensOut: llmMeta?.tokensOut || 0,
    costUsd: llmMeta?.costUsd || 0,
    output: {
      summary: insight.summary,
      observationCount: insight.observations?.length || 0,
      tone: insight.tone,
      eventsConsidered: insight.eventsConsidered,
      teamsConsidered: insight.teamsConsidered,
      jenkinsConsidered: insight.jenkinsConsidered,
    },
  });

  // --- Memory extraction (optional, off unless memoryExtraction.enabled: half the facts it stored were false) ---
  if (config?.memoryExtraction?.enabled === true) {
    const memStart = Date.now();
    const mem = await extractMemoriesFromInsight(insight, config?.memoryExtraction || {});
    tokensIn += mem.tokensIn || 0;
    tokensOut += mem.tokensOut || 0;
    cacheReadTokens += mem.cacheReadTokens || 0;
    costUsd += mem.costUsd || 0;

    stages.push({
      name: "memory-extract",
      durationMs: mem.durationMs ?? (Date.now() - memStart),
      tokensIn: mem.tokensIn || 0,
      tokensOut: mem.tokensOut || 0,
      costUsd: mem.costUsd || 0,
      output: {
        candidates: mem.candidates,
        stored: mem.storedCount,
        skipped: mem.skipped || false,
        skipReason: mem.reason,
      },
    });
  }

  return { outcome: "insight", stages, tokensIn, tokensOut, cacheReadTokens, costUsd };
}
