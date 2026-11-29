// assistant/knowledgeOverview.js — the orbit's Knowledge station (what there is to know about the knowledge net, the
// facts and the atlas): the net by state and source, the fact checks with what was settled
// today, the atlas's last run and what it sees in the code, the net's care (hygiene, embeddings, resolution, sync and evaluation)
// and its use by the knowledge tools. Read only; the station polls it every 60 s while it shows
// (GET /api/knowledge/overview).
import { knowledgeNetCounts, readSettledChecks, readFactChecks, readMemory, readLastAudit, countAtlasDescribed, getMeta } from "../core/db.js";
import { questionsOverview, queuedChecks } from "./factChecks.js";
import { atlasStatus, atlasSignals } from "./atlas/index.js";
import { knowledgeCallSummary } from "./knowledgeCalls.js";

const ms = (key) => Number(getMeta(key)) || null;
const parsed = (key) => JSON.parse(getMeta(key) ?? "null");

export function knowledgeOverview(now = new Date()) {
  const dayStart = new Date(now);
  dayStart.setHours(0, 0, 0, 0);
  const weekAgo = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const checking = readFactChecks("checking", { limit: 1 })[0];
  const researched = checking && readMemory(checking.fact);
  const atlas = atlasStatus();
  const hygiene = readLastAudit("knowledge-hygiene");
  const { recent, ...calls } = knowledgeCallSummary(7);
  return {
    net: { ...knowledgeNetCounts(weekAgo), lastSyncMs: ms("memory_last_sync_ms"), lastEvalMs: ms("memory_last_eval_ms") },
    checks: {
      ...questionsOverview(now),
      researching: researched ? { fact: researched.name ?? researched.content.slice(0, 300), source: researched.source } : null,
      settled: readSettledChecks(dayStart.toISOString()),
      queue: queuedChecks(),
    },
    // No unit yet (no repos picked, or not built yet): no atlas to tell of.
    atlas: atlas.nodes ? {
      running: atlas.running, repos: atlas.repos.length, nodes: atlas.nodes, clusters: atlas.clusters, links: atlas.links,
      described: countAtlasDescribed(), spentToday: atlas.spentToday, backtest: atlas.backtest,
      lastRun: atlas.lastRun && { at: atlas.lastRun.at, error: atlas.lastRun.error, stats: atlas.lastRun.stats },
      signals: atlasSignals(),
    } : null,
    care: {
      hygiene: hygiene && { ...hygiene, action: undefined, sender: undefined },
      embeddings: parsed("knowledge:embeddingHeal"),
      // Write-time resolution's backfill (assistant/factResolution.js): its totals, the facts left, its last run.
      resolution: parsed("factResolution:backfill"),
    },
    usage: { ...calls, recent: recent.slice(0, 6) },
  };
}
