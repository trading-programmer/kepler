// Diffs scanner output against `memories` rows where source='claude-code':
//   • new files                 → embed + insert
//   • content hash changed      → re-embed + update (resets evaluation)
//   • content hash unchanged    → just bump last_synced_at
//   • file gone since last sync → delete row
// New and changed notes are tagged like every other fact (noteEntities).
//
// Chat memories live in the same table (source='chat') but are written by
// assistant/memoryStore.js after every conversation turn; this sync only
// touches claude-code rows.

import { embed, isZeroVector, isLocalVector } from "../../../core/embeddings.js";
import { deriveEntities, repoOfSlug } from "../../../assistant/memoryStore.js";
import { peopleInText } from "../../../assistant/people.js";
import {
  upsertSyncedMemory,
  touchSyncedMemory,
  getMemoryBySourcePath,
  deleteMemoriesNotSyncedSince,
  setMemoryEntities,
  touchEntities,
  recountEntityFacts,
  getMeta,
  setMeta,
} from "../../../core/db.js";
import { scanAllMemories, scopeFilter } from "./scanner.js";

export function buildEmbedText(rec) {
  const parts = [];
  if (rec.name) parts.push(rec.name);
  if (rec.description) parts.push(rec.description);
  parts.push(rec.content);
  return parts.join("\n\n");
}

// A note's tags, by the rules addMemory applies to every other fact: the
// tickets and repos it names, and colleagues. Name and description count too —
// they often carry the repo. A project note is about its own repo, named or
// not. The code it is about the atlas links on its run. repos: the registry's
// unless a test gives its own.
export function noteEntities(rec, repos) {
  const text = buildEmbedText(rec);
  const slug = /^project:(.+)$/.exec(rec.sourceScope ?? "")?.[1];
  const own = slug ? repoOfSlug(slug, repos) : null;
  return [...new Set([...(own ? [`repo:${own}`] : []), ...deriveEntities(text, { repos }), ...peopleInText(text)])];
}

const EMBED_BATCH = 50; // well below every embeddings provider's per-call limit

// Files that yielded no embedding (e.g. no letters/digits → zero vector) —
// warned about once per file, not every tick.
const reportedUnembeddable = new Set();

async function embedBatch(texts) {
  if (!texts.length) return [];
  try {
    const vectors = await embed(texts);
    // A local fallback vector counts as a failed embed: stored, it would make
    // the note invisible to search for good.
    return vectors.map(v => (!v || isZeroVector(v) || isLocalVector(v)) ? null : v);
  } catch (e) {
    console.warn(`[memorySync] batch embed failed (${texts.length} items): ${e.message}`);
    return texts.map(() => null);
  }
}

export async function runSync() {
  const startedAt = new Date().toISOString();
  const inScope = scopeFilter();
  const records = await scanAllMemories(inScope);

  // First pass: figure out which records need (re-)embedding without doing it yet.
  const toEmbed = []; // { rec, idxInRecords }
  const carriedEmbeddings = new Array(records.length).fill(null);
  const wasNew = new Array(records.length).fill(false);
  const wasUpdated = new Array(records.length).fill(false);
  const rows = new Array(records.length).fill(null);

  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    const existing = rows[i] = getMemoryBySourcePath("claude-code", rec.sourcePath);
    if (!existing) {
      wasNew[i] = true;
      toEmbed.push({ rec, idx: i });
    } else if (existing.contentHash !== rec.contentHash) {
      wasUpdated[i] = true;
      toEmbed.push({ rec, idx: i });
    } else if (existing.name !== rec.name || existing.description !== rec.description || existing.type !== rec.type) {
      // Its frontmatter alone changed: embedded anew with it (upsertSyncedMemory), its evaluation stays.
      toEmbed.push({ rec, idx: i });
    } else if (!existing.embedding) {
      // Previous embed failed; retry.
      toEmbed.push({ rec, idx: i });
      carriedEmbeddings[i] = null;
    } else {
      carriedEmbeddings[i] = existing.embedding;
    }
  }

  // Second pass: batched embedding.
  let embedFailures = 0;
  for (let start = 0; start < toEmbed.length; start += EMBED_BATCH) {
    const slice = toEmbed.slice(start, start + EMBED_BATCH);
    const texts = slice.map(s => buildEmbedText(s.rec));
    const vectors = await embedBatch(texts);
    vectors.forEach((vec, j) => {
      const idx = slice[j].idx;
      if (vec) carriedEmbeddings[idx] = vec;
      else { embedFailures++; carriedEmbeddings[idx] = null; }
    });
  }

  // Third pass: upsert all. `embedding` is NOT NULL — a record without one is
  // skipped (a throwing upsert would abort the whole sync every tick). Its
  // old row, if any, then falls to the deletion pass below until the file
  // embeds again.
  // A new or changed note gets its tags recomputed from the file. Notes
  // synced before notes were tagged get theirs once (kv notes:taggedAt),
  // added to what they carry.
  const backfill = !getMeta("notes:taggedAt");
  let ingested = 0, updated = 0, unchanged = 0, skipped = 0, tagged = 0;
  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    if (!wasNew[i] && !wasUpdated[i]) {
      if (backfill) {
        const have = rows[i].entities;
        const add = noteEntities(rec).filter((k) => !have.includes(k));
        if (add.length) { setMemoryEntities(rows[i].id, [...have, ...add]); touchEntities(add); tagged++; }
      }
    }
    if (!carriedEmbeddings[i]) {
      skipped++;
      // An existing note keeps its last good version until the new one embeds.
      if (!wasNew[i]) touchSyncedMemory("claude-code", rec.sourcePath, startedAt);
      if (!reportedUnembeddable.has(rec.sourcePath)) {
        reportedUnembeddable.add(rec.sourcePath);
        console.warn(`[memorySync] no embedding for ${rec.sourcePath} — skipped until it embeds`);
      }
      continue;
    }
    reportedUnembeddable.delete(rec.sourcePath);
    const changed = wasNew[i] || wasUpdated[i];
    const entities = changed ? noteEntities(rec) : rows[i].entities;
    upsertSyncedMemory({
      source: "claude-code",
      sourcePath: rec.sourcePath,
      sourceScope: rec.sourceScope,
      name: rec.name,
      description: rec.description,
      type: rec.type,
      content: rec.content,
      contentHash: rec.contentHash,
      embedding: carriedEmbeddings[i],
      entities,
      lastSyncedAt: startedAt,
    });
    if (changed && entities.length) { touchEntities(entities); tagged++; }
    if (wasNew[i]) ingested++;
    else if (wasUpdated[i]) updated++;
    else unchanged++;
  }
  if (backfill) setMeta("notes:taggedAt", startedAt);

  // Anything of the scopes read that this pass did not touch is gone from disk → delete (claude-code source only); a
  // note of a scope not read stays.
  const removed = deleteMemoriesNotSyncedSince("claude-code", startedAt, inScope);
  // touchEntities only counts up; retagged and deleted notes need a recount.
  if (tagged || updated || removed.length) recountEntityFacts();

  return {
    ingested,
    updated,
    unchanged,
    tagged,
    embedFailures,
    skipped,
    deleted: removed.length,
    deletedPaths: removed.map(r => r.sourcePath),
    total: records.length,
    startedAt,
    finishedAt: new Date().toISOString(),
  };
}
