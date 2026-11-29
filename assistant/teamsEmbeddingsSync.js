// Periodic reconciler between audit_log and the embeddings table.
// The live indexer (indexTeamsMessage, called from teams.js) is fire-and-
// forget; when the embedding provider is rate-limited or down it drops rows. This
// module re-runs the backfill from audit_log, so any message captured by
// the Teams poll eventually gets indexed once the provider recovers. Dedup via
// embeddingExists ensures idempotency.
//
// Watermark semantics: lastTeamsEmbeddingsSyncAt is advanced ONLY if no
// embedding failures happened in the cycle. On any failure we keep the old
// watermark so the missed rows are retried next tick. Same rule as the
// Teams poll watermarks — never advance past a row that wasn't fully
// processed.

import fs from "fs";
import path from "path";
import { readTeamsFeed, insertEmbedding, embeddingExists } from "../core/db.js";
import { embed, isZeroVector, isLocalVector } from "../core/embeddings.js";

const BATCH_SIZE = 32;
const INTER_BATCH_DELAY_MS = 400;
const RATE_LIMIT_BACKOFF_MS = 25_000;
const MAX_RETRIES_PER_BATCH = 3;

const STATE_FILE = path.resolve("data/teamsEmbeddingsSync.state.json");

function loadSyncState() {
  if (!fs.existsSync(STATE_FILE)) return { lastTeamsEmbeddingsSyncAt: null };
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, "utf-8"));
  } catch {
    return { lastTeamsEmbeddingsSyncAt: null };
  }
}

function saveSyncState(state) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), "utf-8");
}

function sanitise(raw) {
  if (!raw) return "";
  return String(raw)
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Reconcile the embeddings table with audit_log. Walks recent Teams feed
 * rows newer than the persisted watermark, filters to those not already
 * embedded, embeds them in batches, and inserts. Watermark advances to the
 * scan-start time ONLY if zero embedding failures occurred — otherwise it
 * stays put so the missed rows are retried next tick.
 *
 * @param {object} opts
 * @param {number} [opts.feedLimit=500]  how many audit rows to consider
 * @param {number} [opts.sinceMs]        optional epoch-ms override for the
 *                                       watermark (used by tests / manual
 *                                       catch-up)
 */
export async function runTeamsEmbeddingsSync({ feedLimit = 500, sinceMs } = {}) {
  const state = loadSyncState();
  const effectiveSinceMs = sinceMs != null
    ? sinceMs
    : (state.lastTeamsEmbeddingsSyncAt ? Date.parse(state.lastTeamsEmbeddingsSyncAt) : null);
  const scanStartedAt = new Date().toISOString();

  // Audit rows newer than the watermark, that carry per-message data.
  // Older rows (pre-fix) without messages[] are skipped — they were already
  // (double-)indexed by the live indexer, retrying them would only add more
  // duplicates with audit-write timestamps instead of the real createdDateTime.
  const auditRows = readTeamsFeed(feedLimit, effectiveSinceMs != null ? new Date(effectiveSinceMs).toISOString() : null)
    .filter((r) => !!r.chatId && Array.isArray(r.messages) && r.messages.length > 0);

  const rows = auditRows.flatMap((r) =>
    r.messages
      .filter((m) => m && m.text && m.senderId && m.ts)
      .map((m) => ({
        chatId: r.chatId,
        senderId: m.senderId,
        sender: m.sender,
        ts: m.ts,
        cleanText: sanitise(m.text),
      }))
  ).filter((m) => m.cleanText.length >= 3);

  const pending = [];
  let dup = 0;
  for (const r of rows) {
    const source = `teams:${r.chatId}`;
    if (embeddingExists({ source, authorId: r.senderId, timestamp: r.ts })) {
      dup++;
      continue;
    }
    pending.push({ ...r, source });
  }

  if (!pending.length) {
    // Nothing to do — safe to advance the watermark (no skipped rows to retry).
    if (sinceMs == null) saveSyncState({ lastTeamsEmbeddingsSyncAt: scanStartedAt });
    return { scanned: rows.length, pending: 0, ok: 0, dup, failed: 0 };
  }

  let ok = 0;
  let failed = 0;

  for (let i = 0; i < pending.length; i += BATCH_SIZE) {
    const batch = pending.slice(i, i + BATCH_SIZE);

    // On a provider error or 429 embed() returns local lexical vectors instead
    // of throwing. Indexing those would be permanent (embeddingExists blocks a
    // re-index), so they count as failed.
    let vectors = null;
    let fellBack = false;
    for (let attempt = 0; attempt < MAX_RETRIES_PER_BATCH; attempt++) {
      vectors = await embed(batch.map((p) => p.cleanText)).catch(() => null);
      fellBack = !!vectors?.some(isLocalVector);
      if (vectors && vectors.length && !fellBack && !vectors.every(isZeroVector)) break;
      if (attempt < MAX_RETRIES_PER_BATCH - 1) {
        await new Promise((resolve) => setTimeout(resolve, RATE_LIMIT_BACKOFF_MS * (attempt + 1)));
      }
    }

    if (!vectors || !vectors.length || fellBack || vectors.every(isZeroVector)) {
      failed += batch.length;
    } else {
      for (let j = 0; j < batch.length; j++) {
        const p = batch[j];
        const v = vectors?.[j];
        if (!v || isZeroVector(v)) { failed++; continue; }
        insertEmbedding({
          source: p.source,
          type: null,
          author: p.sender,
          authorId: p.senderId,
          timestamp: p.ts,
          chunk: 0,
          text: p.cleanText,
          embedding: v,
        });
        ok++;
      }
    }

    if (i + BATCH_SIZE < pending.length) {
      await new Promise((resolve) => setTimeout(resolve, INTER_BATCH_DELAY_MS));
    }
  }

  // Advance the watermark only on clean runs. Any embed failure means we
  // skipped rows that must be retried next tick — keep the old watermark.
  // Manual invocations (sinceMs passed explicitly) must not persist state.
  if (failed === 0 && sinceMs == null) {
    saveSyncState({ lastTeamsEmbeddingsSyncAt: scanStartedAt });
  }

  return { scanned: rows.length, pending: pending.length, ok, dup, failed };
}
