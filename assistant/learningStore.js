import crypto from "crypto";
import {
  insertLearningEvent,
  readAllLearning,
  readLearningByChat,
  upsertContactStyle,
  readContactStyle,
} from "../core/db.js";
import { embed, cosine, isZeroVector, isLocalVector } from '../core/embeddings.js';

export function getEntriesForChat(chatId) {
  return readLearningByChat(chatId);
}

/**
 * Upsert a learning entry by replyId.
 *
 * Pass `skipEmbedding: true` for bulk paths (e.g. historical backfill) to avoid
 * hammering the embedding provider — the entry stores fine without an embedding, and
 * findSimilarReplies falls back to Jaccard when no embedding is present.
 */
export async function upsertEntry({ replyId, chatId, contactName, incomingMessage, keplerReply, outcome, groundTruth, diff, skipEmbedding = false }) {
  const entry = {
    replyId: replyId || crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    chatId: chatId ?? "",
    contactName: contactName ?? "",
    incomingMessage: incomingMessage ?? "",
    keplerReply: keplerReply ?? "",
    outcome,
    groundTruth: groundTruth ?? null,
    diff: diff ?? null,
  };
  if (!skipEmbedding) {
    try {
      // A local fallback vector is never stored — it would be compared with
      // the provider's vectors later; without one the entry matches via Jaccard.
      const [vector] = await embed(entry.incomingMessage);
      if (!isLocalVector(vector) && !isZeroVector(vector)) entry.embedding = vector;
    } catch (e) {
      console.warn('[learning] embedding failed, storing without:', e.message);
    }
  }
  insertLearningEvent(entry);
  return { id: entry.replyId, ...entry };
}

/**
 * Simple text similarity: Jaccard over word sets.
 */
function jaccardSimilarity(a, b) {
  const wordsA = new Set(a.toLowerCase().split(/\s+/).filter(Boolean));
  const wordsB = new Set(b.toLowerCase().split(/\s+/).filter(Boolean));
  if (!wordsA.size && !wordsB.size) return 1;
  const intersection = [...wordsA].filter(w => wordsB.has(w)).length;
  const union = new Set([...wordsA, ...wordsB]).size;
  return union > 0 ? intersection / union : 0;
}

export async function compareDraftToActual(draft, actual) {
  let similarity;
  try {
    // A real and a local fallback vector side by side would score as unrelated: on any fallback use Jaccard instead.
    const [draftEmb, actualEmb] = await embed([draft, actual]);
    const fellBack = isLocalVector(draftEmb) || isLocalVector(actualEmb);
    if (!fellBack && !isZeroVector(draftEmb) && !isZeroVector(actualEmb)) {
      similarity = cosine(draftEmb, actualEmb);
    } else {
      similarity = jaccardSimilarity(draft, actual);
    }
  } catch {
    similarity = jaccardSimilarity(draft, actual);
  }
  const lenDiff = Math.abs(draft.length - actual.length);
  const outcome = similarity >= 0.5 ? "passive_match" : "passive_diverge";
  const diff = `similarity=${(similarity * 100).toFixed(0)}% lenDiff=${lenDiff}`;
  return { outcome, diff };
}

/**
 * Compute a style profile for a chatId from all learning entries.
 * Returns null if fewer than 2 entries exist.
 */
export function computeStyleForChat(chatId) {
  const entries = getEntriesForChat(chatId);
  if (entries.length < 2) return null;

  let positiveCount = 0;
  let correctionCount = 0;
  const lengths = [];
  const phrases = [];

  for (const e of entries) {
    // 'owner_manual' = the owner's own reply paired post-hoc; treated as positive
    // signal for style profiling because it IS the owner's actual voice.
    if (e.outcome === "positive" || e.outcome === "passive_match" || e.outcome === "owner_manual") {
      positiveCount++;
      const text = e.keplerReply || "";
      if (text) lengths.push(text.length);
    }
    if (e.outcome === "correction" || e.outcome === "passive_diverge") {
      correctionCount++;
      const text = e.groundTruth || "";
      if (text) {
        lengths.push(text.length);
        const words = text.split(/\s+/);
        if (words.length <= 5 && words.length >= 2) {
          phrases.push(text.trim());
        }
      }
    }
  }

  const avgLength = lengths.length > 0
    ? Math.round(lengths.reduce((s, l) => s + l, 0) / lengths.length)
    : null;

  let tone = "neutral";
  if (avgLength !== null) {
    if (avgLength < 60) tone = "short and direct";
    else if (avgLength < 150) tone = "medium, matter-of-fact";
    else tone = "detailed";
  }

  const samplePhrases = [...new Set(phrases)].slice(0, 5);

  return { avgLength, tone, samplePhrases, positiveCount, correctionCount };
}

/**
 * Recompute style for a chatId and persist it in SQLite.
 * Kept under the legacy name for existing call sites.
 */
export function updateStyleInMemory(chatId) {
  const style = computeStyleForChat(chatId);
  if (!style) return null;
  upsertContactStyle(chatId, style);
  return style;
}

export function getStyleForChat(chatId) {
  return readContactStyle(chatId);
}

/**
 * Find learning entries whose incomingMessage is similar to `message`.
 * Only entries with a usable reply are considered:
 *   - positive / passive_match / owner_manual → keplerReply
 *   - correction                              → groundTruth
 *
 * @param {string} message - Incoming Teams message to match against.
 * @param {{ chatId?: string, threshold?: number, topK?: number }} opts
 * @returns {{ incomingMessage, reply, contactName, similarity, outcome }[]}
 */
export async function findSimilarReplies(message, opts = {}) {
  const { chatId, threshold = 0.4, topK = 3 } = opts;
  const entries = chatId ? readLearningByChat(chatId) : readAllLearning();

  let queryEmb = null;
  try {
    // Fallback query vectors don't compare with the provider's stored ones → Jaccard.
    const [vec] = await embed(message);
    if (!isLocalVector(vec) && !isZeroVector(vec)) queryEmb = vec;
  } catch (e) {
    console.warn('[learning] query embedding failed, using Jaccard fallback:', e.message);
  }

  const results = [];
  for (const entry of entries) {
    let reply;
    if (entry.outcome === "positive" || entry.outcome === "passive_match" || entry.outcome === "owner_manual") {
      reply = entry.keplerReply;
    } else if (entry.outcome === "correction") {
      reply = entry.groundTruth;
    } else {
      continue;
    }
    if (!reply) continue;

    let similarity;
    if (queryEmb && entry.embedding) {
      similarity = cosine(queryEmb, entry.embedding);
    } else {
      similarity = jaccardSimilarity(message, entry.incomingMessage);
    }

    if (similarity >= threshold) {
      results.push({ incomingMessage: entry.incomingMessage, reply, contactName: entry.contactName, similarity, outcome: entry.outcome });
    }
  }

  return results
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, topK);
}
