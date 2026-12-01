// core/db/knowledge.js — the knowledge net: memories (facts), entities, knowledge MCP calls.

import db from "./connection.js";
import "./schema.js";
import { packEmbedding, safeParse, unpackEmbedding } from "./util.js";
import { ANSWER_HOLDS_MS, ANSWER_HOLDS } from "./factChecks.js";

// ######################## WRITE COUNT ########################

// Counts the writes that can change what the knowledge graph shows (api/knowledge.js): facts, their
// tags and expiry, entities, the atlas (core/db/atlas.js) and its read model (assistant/atlas). The graph
// is kept until the count moves — a rebuild on every request would block the server for seconds.
// Kepler is the one writer (core/db.js), so no write goes uncounted.
let netWrites = 0;
export const knowledgeNetVersion = () => netWrites;
export const knowledgeNetChanged = () => { netWrites++; };
// The facts' own write count, kept by SQLite (core/db/schema.js memory_rows_version): every write of a fact but a recall.
const memoryRowsVersionStmt = db.prepare(`SELECT v FROM memory_rows_version WHERE id = 1`);
export const memoryRowsVersion = () => memoryRowsVersionStmt.get().v;

// ######################## MEMORIES ########################

const insertMemoryStmt = db.prepare(`
  INSERT INTO memories (content, embedding, created_at, source_context, source, entities)
  VALUES (@content, @embedding, @createdAt, @sourceContext, @source, @entities)
`);

export function insertMemory({ content, embedding, sourceContext, source = 'chat', entities = null }) {
  knowledgeNetChanged();
  // In the registry's spelling: a new spelling would hang the fact on a node of its own.
  const keys = Array.isArray(entities) ? canonicalEntityKeys(entities) : [];
  const entitiesJson = keys.length ? JSON.stringify(keys) : null;
  if (entitiesJson) touchEntities(keys);
  let serialized = null;
  if (sourceContext != null) {
    serialized = typeof sourceContext === "string" ? sourceContext : JSON.stringify(sourceContext);
  }
  return insertMemoryStmt.run({
    content,
    embedding: packEmbedding(embedding),
    createdAt: new Date().toISOString(),
    sourceContext: serialized,
    source,
    entities: entitiesJson,
  });
}

const touchEntityStmt = db.prepare(`
  INSERT INTO entities (key, kind, name, factCount, lastSeenAt)
  VALUES (@key, @kind, @name, 1, @now)
  ON CONFLICT(key) DO UPDATE SET factCount = factCount + 1, lastSeenAt = @now
`);
// Keys are canonical 'kind:Name', in the registry's spelling (canonicalEntityKeys).
// Malformed keys are dropped silently — the distiller LLMs occasionally emit
// junk and it must not break the insert.
export function touchEntities(keys) {
  knowledgeNetChanged();
  const now = new Date().toISOString();
  for (const key of canonicalEntityKeys(keys)) {
    const m = ENTITY_KEY_RE.exec(key);
    if (!m) continue;
    touchEntityStmt.run({ key, kind: m[1], name: m[2], now });
  }
}

const ENTITY_KEY_RE = /^([a-z]+):(.{1,80})$/;
// Spelled elsewhere: persons by the roster (assistant/people.js), repos by the
// repo registry (canonicalTags) — and the knowledge MCP matches repo keys exactly.
const SPELLED_ELSEWHERE = new Set(["person", "repo"]);

// One entity per thing, however a distiller spells it (service:APIM and
// service:apim, Cosmos DB and CosmosDB would be two nodes otherwise):
// its identity is the kind plus the name case-folded, spaces, hyphens,
// underscores and dots dropped — "Cosmos DB" = "CosmosDB" = "cosmos-db". The key
// keeps a readable spelling (canonicalEntityKeys, mergeEntitySpellings).
// null for a malformed key and the kinds spelled elsewhere.
export function entityIdentity(key) {
  const m = ENTITY_KEY_RE.exec(String(key).trim());
  if (!m || SPELLED_ELSEWHERE.has(m[1])) return null;
  return `${m[1]}:${m[2].toLowerCase().replace(/[\s._-]+/g, "")}`;
}

const entityKeysOfKindStmt = db.prepare(`SELECT key FROM entities WHERE kind = ? ORDER BY factCount DESC, key`).pluck();
// The aliases by their identity (any spelling of the alias) → the canonical key; read again after an alias is made.
let aliasMap = null;
const aliasesNow = () => (aliasMap ??= new Map(db.prepare(`SELECT alias, canonical FROM entity_aliases`).all()
  .map((a) => [entityIdentity(a.alias) ?? a.alias, a.canonical])));
// Each key in the spelling the registry already has for its entity, an alias as its canonical key
// (assistant/entityAliases.js); spellings of one entity within the list become one key.
export function canonicalEntityKeys(keys) {
  const byIdentity = new Map();
  const out = [];
  for (const raw of keys ?? []) {
    const trimmed = String(raw).trim();
    const key = aliasesNow().get(entityIdentity(trimmed) ?? trimmed) ?? trimmed;
    const id = entityIdentity(key);
    if (!id) { out.push(key); continue; }
    if (!byIdentity.has(id)) {
      const known = entityKeysOfKindStmt.all(id.slice(0, id.indexOf(":"))).find((k) => entityIdentity(k) === id);
      byIdentity.set(id, known ?? key);
    }
    out.push(byIdentity.get(id));
  }
  return [...new Set(out)];
}

// The spellings of one entity become the one with the most active facts — on a
// tie the first in code-point order, which puts the capitalised and spaced
// spelling first ("Cosmos DB" before "CosmosDB"). Every fact is retagged,
// archived ones too (a fact check may bring one back), and the other rows go.
// Idempotent: the next run finds one row per identity and nothing to retag.
export function mergeEntitySpellings() {
  const facts = db.prepare(`SELECT id, entities, archived_at FROM memories WHERE entities IS NOT NULL AND entities != '[]'`).all()
    .map((r) => ({ id: r.id, active: !r.archived_at, keys: safeParse(r.entities) ?? [] }));
  const activeFacts = new Map();
  for (const f of facts) if (f.active) for (const k of f.keys) activeFacts.set(k, (activeFacts.get(k) ?? 0) + 1);
  const spellings = new Map(); // identity → the keys of its rows
  for (const key of db.prepare(`SELECT key FROM entities`).pluck().all()) {
    const id = entityIdentity(key);
    if (id) spellings.set(id, [...(spellings.get(id) ?? []), key]);
  }
  const into = new Map();
  const groups = [];
  for (const [id, ks] of spellings) {
    ks.sort((a, b) => (activeFacts.get(b) ?? 0) - (activeFacts.get(a) ?? 0) || (a < b ? -1 : 1));
    into.set(id, ks[0]);
    if (ks.length > 1) groups.push({ into: ks[0], from: ks.slice(1) });
  }
  let retagged = 0;
  db.transaction(() => {
    for (const f of facts) {
      const next = [...new Set(f.keys.map((k) => into.get(entityIdentity(k)) ?? k))];
      if (next.length === f.keys.length && next.every((k, i) => k === f.keys[i])) continue;
      setMemoryEntitiesStmt.run(JSON.stringify(next), f.id);
      retagged++;
    }
    for (const g of groups) for (const k of g.from) deleteEntityStmt.run(k);
  })();
  if (groups.length || retagged) knowledgeNetChanged(); // the graph drew the merged rows
  return { groups, retagged };
}

// Two names of one thing made one (assistant/entityAliases.js): every fact's alias tag becomes the canonical one, archived
// facts too, the alias's row goes; the alias keeps the ids it retagged. A canonical key no row has yet is registered.
export function aliasEntity(alias, canonical, reason = null) {
  if (alias === canonical) throw new Error(`an entity is no alias of itself: ${alias}`);
  const m = ENTITY_KEY_RE.exec(canonical);
  if (!m) throw new Error(`no entity key: ${canonical}`);
  const facts = db.prepare(`SELECT m.id, m.entities FROM memories m, json_each(m.entities) je WHERE je.value = ?`).all(alias);
  db.transaction(() => {
    for (const f of facts) {
      const tags = [...new Set((safeParse(f.entities) ?? []).map((k) => (k === alias ? canonical : k)))];
      setMemoryEntitiesStmt.run(JSON.stringify(tags), f.id);
    }
    db.prepare(`INSERT INTO entity_aliases (alias, canonical, facts, reason, decidedAt) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(alias) DO UPDATE SET canonical = excluded.canonical, facts = excluded.facts, reason = excluded.reason, decidedAt = excluded.decidedAt`)
      .run(alias, canonical, JSON.stringify(facts.map((f) => f.id)), reason, new Date().toISOString());
    // An alias made earlier that pointed here now points where this one does: one hop to the name the facts carry.
    db.prepare(`UPDATE entity_aliases SET canonical = ? WHERE canonical = ?`).run(canonical, alias);
    deleteEntityStmt.run(alias);
    db.prepare(`INSERT OR IGNORE INTO entities (key, kind, name, factCount, lastSeenAt) VALUES (?, ?, ?, 0, ?)`).run(canonical, m[1], m[2], new Date().toISOString());
  })();
  aliasMap = null;
  knowledgeNetChanged();
  recountEntityFacts();
  return facts.length;
}
export const readEntityAliases = () => db.prepare(`SELECT alias, canonical, facts, reason, decidedAt FROM entity_aliases ORDER BY decidedAt`).all()
  .map((a) => ({ ...a, facts: safeParse(a.facts) ?? [] }));
// A pair of entity keys the model judged, same or not: never asked again.
export function recordEntityPair(x, y, same, reason = null) {
  const [a, b] = x < y ? [x, y] : [y, x];
  db.prepare(`INSERT OR REPLACE INTO entity_pairs_judged (a, b, same, reason, judgedAt) VALUES (?, ?, ?, ?, ?)`).run(a, b, same ? 1 : 0, reason, new Date().toISOString());
}
export const judgedEntityPairs = () => new Set(db.prepare(`SELECT a, b FROM entity_pairs_judged`).all().map((p) => `${p.a}\u0000${p.b}`));

const readEntitiesStmt = db.prepare(`
  SELECT * FROM entities WHERE (@kind IS NULL OR kind = @kind)
  ORDER BY lastSeenAt DESC LIMIT @limit
`);
export function readEntities({ kind = null, limit = 300 } = {}) {
  return readEntitiesStmt.all({ kind, limit });
}

// Every commit author git_events knows, with their latest e-mail: the people roster where Teams does not run
// (assistant/people.js).
const readGitAuthorsStmt = db.prepare(`
  SELECT author, MAX(author_email) AS authorEmail, COUNT(*) AS commits FROM git_events
  WHERE author IS NOT NULL AND author != ''
  GROUP BY author
`);
export function readGitAuthors() {
  return readGitAuthorsStmt.all();
}

// An alias's name finds its canonical entity (assistant/entityAliases.js).
const searchEntitiesStmt = db.prepare(`
  SELECT * FROM entities
  WHERE key = @term OR name = @name OR name LIKE @like
    OR key IN (SELECT canonical FROM entity_aliases WHERE alias = @term OR substr(alias, instr(alias, ':') + 1) LIKE @like)
  ORDER BY factCount DESC LIMIT 5
`);
export function searchEntities(term) {
  const name = String(term).replace(/^[a-z]+:/, "");
  return searchEntitiesStmt.all({ term: String(term), name, like: `%${name}%` });
}

// An expired fact is no fact any more: lookupEntity, the chat's named facts and the Knowledge page still showed one.
const readMemoriesByEntityStmt = db.prepare(`
  SELECT m.id, m.content, m.created_at, m.source, m.source_context, m.entities
  FROM memories m, json_each(m.entities) je
  WHERE je.value = ? AND m.archived_at IS NULL AND (m.valid_until IS NULL OR m.valid_until > ?)
  ORDER BY m.created_at DESC LIMIT 200
`);
export function readMemoriesByEntity(entityKey) {
  return readMemoriesByEntityStmt.all(entityKey, new Date().toISOString()).map(r => ({
    id: r.id, content: r.content, createdAt: r.created_at, source: r.source,
    sourceContext: r.source_context ? safeParse(r.source_context) : null,
    entities: r.entities ? safeParse(r.entities) : [],
  }));
}

// A live fact as the memory cache (assistant/memoryStore.js) holds it: the columns it reads, m being memories.
const MEMORY_COLUMNS = `m.id, m.content, m.embedding, m.created_at, m.source_context, m.source, m.source_scope, m.name, m.description,
  m.entities, m.protected_flag, m.recall_count, m.last_recalled_at, m.valid_until, m.evaluation_status, m.review_state,
  m.last_evaluated_at, m.confirmed_at`;

// Newest first, the later id first on the same moment (the index's own order, made explicit: the cache sorts so too).
const selectAllMemoriesStmt = db.prepare(`
  SELECT ${MEMORY_COLUMNS}
  FROM memories m
  WHERE m.archived_at IS NULL
  ORDER BY m.created_at DESC, m.id DESC
`);

export function readAllMemories() {
  return selectAllMemoriesStmt.all().map(memoryOf);
}

// The number of the latest change of a fact (core/db/schema.js memory_changes), 0 before the first.
const memoryChangeSeqStmt = db.prepare(`SELECT COALESCE(MAX(seq), 0) AS seq FROM memory_changes`);
export const memoryChangeSeq = () => memoryChangeSeqStmt.get().seq;

// The facts changed after change `seq`, in one read: each one live as readAllMemories gives it (facts), the ids of
// those deleted or archived (gone), and the number of the latest change read (to).
const memoriesChangedSinceStmt = db.prepare(`
  SELECT c.seq AS change_seq, c.id AS change_id, ${MEMORY_COLUMNS}
  FROM memory_changes c LEFT JOIN memories m ON m.id = c.id AND m.archived_at IS NULL
  WHERE c.seq > ?
`);
export function readMemoriesChangedSince(seq) {
  const out = { to: seq, facts: [], gone: [] };
  for (const r of memoriesChangedSinceStmt.all(seq)) {
    out.to = Math.max(out.to, r.change_seq);
    if (r.id === null) out.gone.push(r.change_id);
    else out.facts.push(memoryOf(r));
  }
  return out;
}

function memoryOf(r) {
  return {
    id: r.id,
    content: r.content,
    embedding: unpackEmbedding(r.embedding),
    createdAt: r.created_at,
    sourceContext: r.source_context,
    source: r.source,
    scope: r.source_scope,
    name: r.name,
    description: r.description,
    entities: r.entities,
    protected: !!r.protected_flag,
    recallCount: r.recall_count ?? 0,
    lastRecalledAt: r.last_recalled_at,
    validUntil: r.valid_until,
    evaluationStatus: r.evaluation_status,
    reviewState: r.review_state,
    lastEvaluatedAt: r.last_evaluated_at,
    confirmedAt: r.confirmed_at,
  };
}

const updateMemoryEmbeddingStmt = db.prepare(`UPDATE memories SET embedding = ? WHERE id = ?`);
export function updateMemoryEmbedding(id, vector) {
  return updateMemoryEmbeddingStmt.run(packEmbedding(vector), id).changes;
}

const bumpRecallStmt = db.prepare(`
  UPDATE memories SET recall_count = recall_count + 1, last_recalled_at = ? WHERE id = ?
`);
export function bumpMemoryRecalls(ids) {
  const now = new Date().toISOString();
  const tx = db.transaction((list) => { for (const id of list) bumpRecallStmt.run(now, id); });
  tx(ids);
}

const archiveMemoryStmt = db.prepare(`
  UPDATE memories SET archived_at = ?, stale_reason = COALESCE(?, stale_reason), review_state = 'approved'
  WHERE id = ? AND archived_at IS NULL
`);
export function archiveMemoriesBulk(ids, reason = null) {
  const now = new Date().toISOString();
  let n = 0;
  const tx = db.transaction((list) => { for (const id of list) n += archiveMemoryStmt.run(now, reason, id).changes; });
  tx(ids);
  if (n) knowledgeNetChanged();
  return n;
}

const setMemoryEntitiesStmt = db.prepare(`UPDATE memories SET entities = ? WHERE id = ?`);
export function setMemoryEntities(id, entities) {
  knowledgeNetChanged();
  return setMemoryEntitiesStmt.run(JSON.stringify(entities ?? []), id).changes;
}

const deleteEntityStmt = db.prepare(`DELETE FROM entities WHERE key = ?`);
export function deleteEntity(key) {
  knowledgeNetChanged();
  return deleteEntityStmt.run(key).changes;
}

// Only the counts that changed, so the knowledge graph is not rebuilt for nothing. Counted in one pass: a count per
// entity held the event loop for seconds on a large net.
const countFactsStmt = db.prepare(`SELECT e.value AS key, COUNT(*) AS n FROM memories m, json_each(m.entities) e WHERE m.archived_at IS NULL GROUP BY e.value`);
const entityCountsStmt = db.prepare(`SELECT key, factCount FROM entities`);
const setFactCountStmt = db.prepare(`UPDATE entities SET factCount = ? WHERE key = ?`);
export function recountEntityFacts() {
  const counts = new Map(countFactsStmt.all().map((r) => [r.key, r.n]));
  const changed = entityCountsStmt.all().filter((e) => e.factCount !== (counts.get(e.key) ?? 0));
  if (!changed.length) return 0;
  db.transaction(() => { for (const e of changed) setFactCountStmt.run(counts.get(e.key) ?? 0, e.key); })();
  knowledgeNetChanged();
  return changed.length;
}

const countMemoriesStmt = db.prepare(`SELECT COUNT(*) AS n FROM memories`);
export function countMemories() {
  return countMemoriesStmt.get().n;
}

const sumMemoryContentLengthStmt = db.prepare(`SELECT COALESCE(SUM(LENGTH(content)), 0) AS total FROM memories`);
export function sumMemoryContentLength() {
  return sumMemoryContentLengthStmt.get().total;
}

// Count-cap prune. When over the cap, shed the most disposable rows first —
// archived, then outdated, then oldest — and NEVER touch protected (pinned)
// rows. Protected rows still count toward the total, so heavy pinning makes
// the cap soft rather than ever deleting something the user chose to keep.
// Count-cap prune applies ONLY to chat distillates. The memories table also
// holds the knowledge net (source 'session'/'claude-code', 1000+ rows) —
// capping the whole table at maxMemories (500) would shred it. Those rows
// are governed by the evaluator (archive/outdated), not by count.
const pruneMemoriesStmt = db.prepare(`
  DELETE FROM memories WHERE id IN (
    SELECT id FROM memories
    WHERE protected_flag = 0 AND source = 'chat'
    ORDER BY
      (archived_at IS NOT NULL) DESC,
      (evaluation_status = 'outdated') DESC,
      created_at ASC
    LIMIT ?
  )
`);
const countChatMemoriesStmt = db.prepare(`SELECT COUNT(*) AS n FROM memories WHERE source = 'chat'`);

export function pruneMemories(keepCount) {
  const total = countChatMemoriesStmt.get().n;
  if (total <= keepCount) return 0;
  knowledgeNetChanged();
  const toDelete = total - keepCount;
  return pruneMemoriesStmt.run(toDelete).changes;
}

const deleteMemoryByIdStmt = db.prepare(`DELETE FROM memories WHERE id = ?`);
export function deleteMemoryById(id) {
  knowledgeNetChanged();
  return deleteMemoryByIdStmt.run(id).changes;
}

// Not an archived one (a check may have refuted it). An expired one was true then.
const selectMemoriesForRangeStmt = db.prepare(`
  SELECT id, content, created_at, source_context
  FROM memories
  WHERE created_at >= ? AND created_at < ? AND archived_at IS NULL
  ORDER BY created_at DESC
  LIMIT ?
`);

export function readMemoriesForRange(sinceIso, untilIso, limit = 20) {
  return selectMemoriesForRangeStmt.all(sinceIso, untilIso, limit).map(r => ({
    id: r.id,
    content: r.content,
    createdAt: r.created_at,
    sourceContext: r.source_context,
  }));
}

export const insertKnowledgeCall = ({ tool, cwd, input, chars, empty, ms, error = null }) => db.prepare(`INSERT INTO knowledge_calls (ts, tool, cwd, input, chars, empty, ms, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
  .run(new Date().toISOString(), tool, cwd ?? null, input, chars, empty ? 1 : 0, ms, error);
export const readKnowledgeCallsSince = (sinceIso) => db.prepare(`SELECT * FROM knowledge_calls WHERE ts >= ? ORDER BY id DESC`).all(sinceIso)
  .map((c) => ({ ...c, empty: !!c.empty }));

// Active facts with their entity tags, for linking them to atlas components.
export function readActiveMemoryTexts() {
  return db.prepare("SELECT id, content, entities, source, source_scope FROM memories WHERE archived_at IS NULL").all()
    .map((r) => ({ id: r.id, content: r.content, source: r.source, scope: r.source_scope, entities: r.entities ? safeParse(r.entities) ?? [] : [] }));
}

// The facts a hosted session's first task may be given (assistant/sessionPrimer.js): live — not archived, not expired, no
// evaluator's doubt pending — each with its fact check's last word, if it had one. Not a synced note's whole text (up
// to 40k chars): its name and description say what it holds.
export function readPrimerFacts(now = new Date().toISOString()) {
  return db.prepare(`SELECT m.id, m.source, m.source_context AS sourceContext, m.source_path AS sourcePath, m.name, m.description,
      substr(m.content, 1, 600) AS content, m.created_at AS createdAt, m.entities, f.verdict, f.answer
    FROM memories m LEFT JOIN fact_checks f ON f.fact = m.id
    WHERE m.archived_at IS NULL AND (m.valid_until IS NULL OR m.valid_until > ?) AND m.review_state != 'pending'`).all(now)
    .map((r) => ({ ...r, entities: r.entities ? safeParse(r.entities) ?? [] : [] }));
}

export const selectTimelineMemoriesStmt = db.prepare(`
  SELECT id, content, created_at, source_context FROM memories
  WHERE source_context LIKE '%' || ? || '%'
  ORDER BY created_at DESC
  LIMIT ?
`);

const selectMemoryEntityArraysStmt = db.prepare(`
  SELECT entities FROM memories
  WHERE archived_at IS NULL AND entities IS NOT NULL AND entities != '[]'
`);
export function readMemoryEntityArrays() {
  const out = [];
  for (const r of selectMemoryEntityArraysStmt.all()) {
    try { const a = JSON.parse(r.entities); if (Array.isArray(a) && a.length > 1) out.push(a); } catch { /* skip */ }
  }
  return out;
}

// ######################## UNIFIED MEMORIES (chat + claude-code) ########################
//
// One table, two sources. Chat memories come from Haiku distillation after
// every conversation turn. Claude-code memories are sync'd from .md files
// under ~/.claude/memory + ~/.claude/projects/<slug>/memory. Both share
// the same evaluation pipeline (eval/classify/review/archive) and the
// same UI surface — distinguished by the `source` column.
//
// Naming convention: column names use snake_case here (matches the
// existing memories.created_at), exposed as camelCase on returned objects
// via rowToMemory().

function rowToMemory(row) {
  if (!row) return null;
  return {
    id: row.id,
    source: row.source ?? "chat",
    content: row.content,
    embedding: row.embedding ? unpackEmbedding(row.embedding) : null,
    createdAt: row.created_at,
    sourceContext: row.source_context,
    sourcePath: row.source_path,
    sourceScope: row.source_scope,
    name: row.name,
    description: row.description,
    type: row.type,
    contentHash: row.content_hash,
    classification: row.classification,
    evaluationStatus: row.evaluation_status,
    staleReason: row.stale_reason,
    proposedContent: row.proposed_content,
    confidence: row.confidence,
    lastSyncedAt: row.last_synced_at,
    lastEvaluatedAt: row.last_evaluated_at,
    reviewState: row.review_state ?? "none",
    reviewedAt: row.reviewed_at,
    archivedAt: row.archived_at,
    protected: !!row.protected_flag,
    entities: row.entities ? safeParse(row.entities) ?? [] : [],
    recallCount: row.recall_count ?? 0,
    confirmedAt: row.confirmed_at ?? null,
  };
}

// ─── Sync from disk: claude-code source ──────────────────────────────
const upsertSyncedMemoryStmt = db.prepare(`
  INSERT INTO memories (
    source, source_path, source_scope, name, description, type, content,
    content_hash, embedding, entities, last_synced_at, created_at, review_state
  ) VALUES (
    @source, @sourcePath, @sourceScope, @name, @description, @type, @content,
    @contentHash, @embedding, @entities, @lastSyncedAt, @lastSyncedAt, 'none'
  )
  ON CONFLICT(source, source_path) DO UPDATE SET
    source_scope = excluded.source_scope,
    name = excluded.name,
    description = excluded.description,
    type = excluded.type,
    content = excluded.content,
    content_hash = excluded.content_hash,
    embedding = excluded.embedding,
    -- the file is the source of truth: its tags are recomputed with it
    entities = excluded.entities,
    last_synced_at = excluded.last_synced_at,
    -- content changed → invalidate previous evaluation + reset review
    evaluation_status = NULL,
    stale_reason = NULL,
    proposed_content = NULL,
    confidence = NULL,
    last_evaluated_at = NULL,
    review_state = 'none',
    reviewed_at = NULL,
    archived_at = NULL,
    -- the expiry was the old text's: a rewritten note stayed hidden
    valid_until = NULL,
    -- and so was a confirmation: a rewritten note is no confirmed one
    confirmed_at = NULL,
    -- and its resolution against the net (assistant/factResolution.js): the new text is resolved again
    resolved_at = NULL
  WHERE memories.content_hash IS NOT excluded.content_hash
`);

const touchSyncedMemoryStmt = db.prepare(`
  UPDATE memories SET last_synced_at = ? WHERE source = ? AND source_path = ?
`);
// A note whose frontmatter alone changed: the hash covers the body, so its new name, description and type are written
// here, with the vector made from them; its evaluation stays — the body is what was judged.
const updateSyncedMetaStmt = db.prepare(`
  UPDATE memories SET name = @name, description = @description, type = @type, embedding = @embedding
  WHERE source = @source AND source_path = @sourcePath AND (name IS NOT @name OR description IS NOT @description OR type IS NOT @type)
`);

export function upsertSyncedMemory({ source = "claude-code", sourcePath, sourceScope, name, description, type, content, contentHash, embedding, entities = [], lastSyncedAt }) {
  const isoNow = lastSyncedAt || new Date().toISOString();
  const blob = embedding ? packEmbedding(embedding) : null;
  const res = upsertSyncedMemoryStmt.run({
    source, sourcePath, sourceScope,
    name: name ?? null,
    description: description ?? null,
    type: type ?? null,
    content, contentHash,
    embedding: blob,
    entities: JSON.stringify(entities),
    lastSyncedAt: isoNow,
  });
  // If content unchanged, the WHERE on the upsert clause skipped the UPDATE.
  // Bump last_synced_at anyway so the deletion detector doesn't false-positive.
  if (res.changes === 0) {
    touchSyncedMemoryStmt.run(isoNow, source, sourcePath);
    if (updateSyncedMetaStmt.run({ source, sourcePath, name: name ?? null, description: description ?? null, type: type ?? null, embedding: blob }).changes) knowledgeNetChanged();
  } else knowledgeNetChanged();
  return res;
}

// Keeps a synced note (old content, hash and vector) when its new version
// could not be embedded — the deletion pass would drop it otherwise, and the
// unchanged hash makes the next sync retry.
export function touchSyncedMemory(source, sourcePath, isoNow = new Date().toISOString()) {
  return touchSyncedMemoryStmt.run(isoNow, source, sourcePath).changes;
}

const getMemoryBySourcePathStmt = db.prepare(`
  SELECT * FROM memories WHERE source = ? AND source_path = ?
`);
export function getMemoryBySourcePath(source, sourcePath) {
  return rowToMemory(getMemoryBySourcePathStmt.get(source, sourcePath));
}

const notSyncedSinceStmt = db.prepare(`SELECT id, source_path, source_scope FROM memories WHERE source = ? AND last_synced_at < ?`);
// The rows a sync pass did not touch, of the scopes it read (inScope(scope)): their files are gone. A row of a scope the
// pass did not read stays as it is — a scope out of the config is no file deleted (2026-12-01: Kepler's first sync
// would have deleted 101 notes of the "work" scope its default scopes leave out, with their links and confirmations).
export function deleteMemoriesNotSyncedSince(source, isoCutoff, inScope) {
  if (typeof inScope !== "function") throw new Error("deleteMemoriesNotSyncedSince needs the scopes the pass read");
  const removed = db.transaction(() => notSyncedSinceStmt.all(source, isoCutoff).filter((r) => inScope(r.source_scope ?? ""))
    .map((r) => { deleteMemoryByIdStmt.run(r.id); return { id: r.id, source_path: r.source_path }; }))();
  if (removed.length) knowledgeNetChanged();
  return removed;
}

// ─── Listing / counting (any source) ────────────────────────────────
const listAllMemoriesStmt = db.prepare(`
  SELECT * FROM memories ORDER BY source, created_at DESC
`);
export function listAllMemories() {
  return listAllMemoriesStmt.all().map(rowToMemory);
}

// ─── Eval pipeline ──────────────────────────────────────────────────
//
// Smart due-selection (per-row dedup):
//   • last_evaluated_at IS NULL                       → never eval'd
//   • evaluation_status='current' AND old enough      → periodic re-check
// Skipped:
//   • archived_at set                                 → dead row
//   • review_state='pending'                          → waiting on the owner
//   • protected_flag=1                                → user-pinned
//
// The optional `source` filter lets the evaluator run separate prompts for
// chat vs claude-code memories (different drift questions, different output
// schemas). Pass null for both.
function buildNeedingEvalStmt(filterSource) {
  // needs-update rows come back after the recheck window too, pending or not:
  // their proposal was written against the code of that day, and approving a
  // months-old proposal writes stale content back into the file. Outdated rows
  // do not — the hygiene review window must be able to run out.
  // Early, from @early on, a note whose repo has commits since its last check — the evaluation or a fact check's
  // research, whichever came later: code moves on, and a note about it may not. The repo is the note's tag (memorySync
  // tags a project note with its own repo), its commits the git station's git_events. Not one pending: a fact check has it.
  const where = [
    "archived_at IS NULL",
    "protected_flag = 0",
    `(last_evaluated_at IS NULL
      OR (evaluation_status = 'current' AND review_state != 'pending' AND last_evaluated_at < @cutoff)
      OR (evaluation_status = 'needs-update' AND last_evaluated_at < @cutoff)
      OR (@early IS NOT NULL AND evaluation_status IN ('current', 'needs-update') AND review_state != 'pending' AND last_evaluated_at < @early
        AND EXISTS (SELECT 1 FROM json_each(memories.entities) je JOIN git_events g ON g.repo = substr(je.value, 6)
          WHERE je.value LIKE 'repo:%' AND g.ts > MAX(memories.last_evaluated_at,
            COALESCE((SELECT f.checkedAt FROM fact_checks f WHERE f.fact = memories.id), '')))))`,
  ];
  // Not while the owner's answer on it holds: their answer stands, and judging the note again would only queue the same
  // question for the day the hold ends.
  where.push(`NOT EXISTS (SELECT 1 FROM fact_checks f WHERE f.fact = memories.id AND f.state = 'done'
    AND f.answer IN ('true', 'false', 'other') AND ${ANSWER_HOLDS("f", "memories.content_hash", "@heldSince")})`);
  if (filterSource) where.push("source = @source");
  return db.prepare(`
    SELECT * FROM memories
    WHERE ${where.join(" AND ")}
    ORDER BY
      CASE WHEN last_evaluated_at IS NULL THEN 0 ELSE 1 END,
      source,
      source_scope,
      COALESCE(last_evaluated_at, '0') ASC,
      id ASC
    LIMIT @limit
  `);
}
const listMemoriesNeedingEvalStmtAll  = buildNeedingEvalStmt(null);
const listMemoriesNeedingEvalStmtChat = buildNeedingEvalStmt("chat");
const listMemoriesNeedingEvalStmtCC   = buildNeedingEvalStmt("claude-code");
const listMemoriesNeedingEvalStmtSession = buildNeedingEvalStmt("session");

// earlyBeforeIso: a note checked before it is due early when its repo moved on since (null: only by recheckBeforeIso).
export function listMemoriesNeedingEval({ source = null, recheckBeforeIso, earlyBeforeIso = null, limit = 50, heldSince = new Date(Date.now() - ANSWER_HOLDS_MS).toISOString() } = {}) {
  const stmt = source === "chat" ? listMemoriesNeedingEvalStmtChat
             : source === "claude-code" ? listMemoriesNeedingEvalStmtCC
             : source === "session" ? listMemoriesNeedingEvalStmtSession
             : listMemoriesNeedingEvalStmtAll;
  return stmt.all({ cutoff: recheckBeforeIso, early: earlyBeforeIso, limit, source, heldSince }).map(rowToMemory);
}

const updateMemoryEvaluationStmt = db.prepare(`
  UPDATE memories SET
    classification    = @classification,
    evaluation_status = @evaluationStatus,
    stale_reason      = @staleReason,
    proposed_content  = @proposedContent,
    confidence        = @confidence,
    last_evaluated_at = @lastEvaluatedAt,
    review_state      = @reviewState,
    archived_at       = @archivedAt
  WHERE id = @id
`);
const setMemoryValidUntilStmt = db.prepare(`UPDATE memories SET valid_until = ? WHERE id = ?`);
// A note the owner confirmed past its expiry is no expired one.
export const clearMemoryValidUntil = (id) => setMemoryValidUntilStmt.run(null, id).changes;
export const setMemoryValidUntil = (id, iso) => setMemoryValidUntilStmt.run(iso, id).changes;
export function updateMemoryEvaluation({ id, classification, evaluationStatus, staleReason, proposedContent, confidence, reviewState, archivedAt, validUntil }) {
  knowledgeNetChanged();
  const r = updateMemoryEvaluationStmt.run({
    id,
    classification: classification ?? null,
    evaluationStatus: evaluationStatus ?? null,
    staleReason: staleReason ?? null,
    proposedContent: proposedContent ?? null,
    confidence: confidence ?? null,
    lastEvaluatedAt: new Date().toISOString(),
    reviewState: reviewState ?? "none",
    archivedAt: archivedAt ?? null,
  });
  // Temporal facts carry an expiry the hygiene job enforces; only set when
  // the evaluator produced a parseable date.
  if (validUntil && !Number.isNaN(Date.parse(validUntil))) setMemoryValidUntilStmt.run(new Date(validUntil).toISOString(), id);
  return r;
}

// Synced notes past their expiry, put to the owner as outdated (a False deletes the file): the evaluator's own date ran
// out, and Claude Code still loads them through MEMORY.md. Not one already put to the owner, nor one settled after its
// expiry; settled before it, it is due again.
const flagExpiredNotesStmt = db.prepare(`
  UPDATE memories SET evaluation_status = 'outdated', review_state = 'pending', reviewed_at = NULL, proposed_content = NULL,
    stale_reason = 'Its expiry, ' || substr(valid_until, 1, 10) || ', has passed.'
  WHERE source = 'claude-code' AND archived_at IS NULL AND protected_flag = 0 AND valid_until IS NOT NULL AND valid_until < ?
    AND review_state != 'pending' AND NOT (review_state = 'rejected' AND COALESCE(reviewed_at, '') >= valid_until)
`);
export function flagExpiredNotes(nowIso = new Date().toISOString()) {
  const n = flagExpiredNotesStmt.run(nowIso).changes;
  if (n) knowledgeNetChanged();
  return n;
}

const setMemoryReviewStmt = db.prepare(`
  UPDATE memories SET review_state = ?, reviewed_at = ? WHERE id = ?
`);
export function setMemoryReview(id, reviewState) {
  return setMemoryReviewStmt.run(reviewState, new Date().toISOString(), id).changes;
}

// One fact as the fact check needs it (no embedding), archived or not.
const readMemoryStmt = db.prepare(`SELECT id, content, created_at, source, source_path, name, description, entities, evaluation_status,
  stale_reason, proposed_content, review_state, archived_at, protected_flag, recall_count, confirmed_at, source_context, content_hash FROM memories WHERE id = ?`);
export function readMemory(id) {
  const r = readMemoryStmt.get(id);
  return r && {
    id: r.id, content: r.content, createdAt: r.created_at, source: r.source ?? "chat", sourcePath: r.source_path, name: r.name, description: r.description,
    entities: r.entities ? safeParse(r.entities) ?? [] : [], evaluationStatus: r.evaluation_status, staleReason: r.stale_reason,
    proposedContent: r.proposed_content, reviewState: r.review_state ?? "none", archivedAt: r.archived_at, protected: !!r.protected_flag,
    recallCount: r.recall_count ?? 0, confirmedAt: r.confirmed_at, sourceContext: r.source_context, contentHash: r.content_hash,
  };
}

// A fact a source or the owner confirmed; null takes it back.
export function setMemoryConfirmed(id, at = new Date().toISOString()) {
  return db.prepare(`UPDATE memories SET confirmed_at = ? WHERE id = ?`).run(at, id).changes;
}

// An archived fact back in the net (the owner said it is true after all) — one resolution merged or superseded too, its
// marks gone with it.
export function unarchiveMemory(id) {
  knowledgeNetChanged();
  return db.prepare(`UPDATE memories SET archived_at = NULL, stale_reason = NULL, review_state = 'none', merged_into = NULL, superseded_by = NULL,
    invalid_at = NULL WHERE id = ? AND archived_at IS NOT NULL`).run(id).changes;
}

// ─── Write-time resolution (assistant/factResolution.js) ───────────────
// Folded into `into`, which says the same: archived with its mark, and what was folded into it before goes along (one
// hop to the survivor). Never a protected fact.
export function mergeFacts(into, ids, reason) {
  const now = new Date().toISOString();
  let n = 0;
  db.transaction(() => {
    for (const id of ids) {
      n += db.prepare(`UPDATE memories SET archived_at = @now, stale_reason = @reason, review_state = 'approved', merged_into = @into
        WHERE id = @id AND archived_at IS NULL AND protected_flag = 0`).run({ id, into, now, reason }).changes;
      db.prepare(`UPDATE memories SET merged_into = @into WHERE merged_into = @id`).run({ id, into });
    }
  })();
  if (n) knowledgeNetChanged();
  return n;
}
// Made history by `by`, a newer fact it cannot hold beside: archived with when it stopped holding.
export function supersedeFact(id, by, invalidAt, reason) {
  const n = db.prepare(`UPDATE memories SET archived_at = @now, stale_reason = @reason, review_state = 'approved', superseded_by = @by, invalid_at = @invalidAt
    WHERE id = @id AND archived_at IS NULL AND protected_flag = 0`).run({ id, by, invalidAt, reason, now: new Date().toISOString() }).changes;
  if (n) knowledgeNetChanged();
  return n;
}
// A fact resolution may not touch (one of the owner's notes, a confirmed one) that a newer fact contradicts: a doubt for the
// fact checks to research, as the evaluator's would be (pending, needs-update, the reason) — counted as its evaluation,
// or the evaluator would judge it at once without the contradiction and drop the doubt. Not one pending already.
export function flagContradicted(id, reason) {
  const n = db.prepare(`UPDATE memories SET evaluation_status = 'needs-update', stale_reason = @reason, proposed_content = NULL,
    review_state = 'pending', reviewed_at = NULL, last_evaluated_at = @now WHERE id = @id AND archived_at IS NULL AND review_state != 'pending'`)
    .run({ id, reason, now: new Date().toISOString() }).changes;
  if (n) knowledgeNetChanged();
  return n;
}
export const markResolved = (id) => db.prepare(`UPDATE memories SET resolved_at = ? WHERE id = ?`).run(new Date().toISOString(), id).changes;
export const resolvedAt = (id) => db.prepare(`SELECT resolved_at FROM memories WHERE id = ?`).pluck().get(id) ?? null;
// The live facts no resolution has looked at yet: [{ id, entities }] from the index (idx_memories_unresolved).
export const readUnresolvedFacts = () => db.prepare(`SELECT id, entities FROM memories INDEXED BY idx_memories_unresolved
  WHERE resolved_at IS NULL AND archived_at IS NULL`).all().map((r) => ({ id: r.id, entities: r.entities ? safeParse(r.entities) ?? [] : [] }));

const setMemoryProtectedStmt = db.prepare(`
  UPDATE memories SET protected_flag = ? WHERE id = ?
`);
export function setMemoryProtected(id, protectedFlag) {
  return setMemoryProtectedStmt.run(protectedFlag ? 1 : 0, id).changes;
}

const countMemoryStatsStmt = db.prepare(`
  SELECT
    source,
    COUNT(*) AS total,
    SUM(CASE WHEN archived_at IS NOT NULL THEN 1 ELSE 0 END) AS archived,
    SUM(CASE WHEN review_state = 'pending' THEN 1 ELSE 0 END) AS pending,
    SUM(CASE WHEN classification = 'general' THEN 1 ELSE 0 END) AS general,
    SUM(CASE WHEN evaluation_status = 'current' THEN 1 ELSE 0 END) AS current_,
    SUM(CASE WHEN evaluation_status IS NULL THEN 1 ELSE 0 END) AS unevaluated,
    SUM(CASE WHEN protected_flag = 1 THEN 1 ELSE 0 END) AS protected_
  FROM memories
  GROUP BY source
`);
// The net at a glance (the orbit's Knowledge station, assistant/knowledgeOverview.js): its live facts by state and by
// source, what came since weekAgo, what was never recalled, the most recalled, the entities by kind.
export function knowledgeNetCounts(weekAgoIso) {
  const LIVE = "archived_at IS NULL";
  const n = (where, ...a) => db.prepare(`SELECT COUNT(*) AS n FROM memories WHERE ${where}`).get(...a).n;
  return {
    live: n(LIVE),
    archived: n("archived_at IS NOT NULL"),
    pending: n(`${LIVE} AND review_state = 'pending'`),
    // Doubted and not yet decided: most "outdated" ones were kept by the owner or a fact check.
    outdated: n(`${LIVE} AND evaluation_status IN ('outdated', 'needs-update') AND COALESCE(review_state, 'none') NOT IN ('rejected', 'approved')`),
    confirmed: n(`${LIVE} AND confirmed_at IS NOT NULL`),
    neverRecalled: n(`${LIVE} AND recall_count = 0`),
    newThisWeek: n(`${LIVE} AND created_at >= ?`, weekAgoIso),
    bySource: db.prepare(`SELECT source, COUNT(*) AS n FROM memories WHERE ${LIVE} GROUP BY source ORDER BY n DESC`).all(),
    mostRecalled: db.prepare(`SELECT id, source, COALESCE(name, substr(content, 1, 200)) AS text, recall_count AS recalls, last_recalled_at AS lastAt
      FROM memories WHERE ${LIVE} AND recall_count > 0 ORDER BY recall_count DESC, last_recalled_at DESC LIMIT 5`).all(),
    entities: db.prepare(`SELECT kind, COUNT(*) AS n FROM entities WHERE factCount > 0 GROUP BY kind ORDER BY n DESC`).all(),
  };
}

export function countMemoryStats() {
  const rows = countMemoryStatsStmt.all();
  const out = {};
  for (const r of rows) {
    out[r.source] = {
      total: r.total,
      archived: r.archived,
      pending: r.pending,
      general: r.general,
      current: r.current_,
      unevaluated: r.unevaluated,
      protected: r.protected_,
    };
  }
  return out;
}
