// core/db/teams.js — Teams learning, contact styles, embeddings, digests, read state, persona changelog.

import db from "./connection.js";
import "./schema.js";
import { selectTimelineAuditStmt } from "./audit.js";
import { selectTimelineMemoriesStmt } from "./knowledge.js";
import { packEmbedding, unpackEmbedding } from "./util.js";

const upsertReadStateStmt = db.prepare(`
  INSERT INTO chat_read_state (chatId, lastSeenTs, updatedAt) VALUES (?, ?, ?)
  ON CONFLICT(chatId) DO UPDATE SET lastSeenTs=excluded.lastSeenTs, updatedAt=excluded.updatedAt
`);
export function setChatLastSeen(chatId, lastSeenTs) {
  upsertReadStateStmt.run(chatId, lastSeenTs, new Date().toISOString());
}

const selectAllReadStateStmt = db.prepare(`SELECT chatId, lastSeenTs FROM chat_read_state`);
export function readAllChatReadState() {
  const map = new Map();
  for (const r of selectAllReadStateStmt.all()) map.set(r.chatId, r.lastSeenTs);
  return map;
}

// Muted chats: listed, never waiting for the owner, waking nothing.
const muteChatStmt = db.prepare(`INSERT INTO chat_mute (chatId, mutedAt) VALUES (?, ?) ON CONFLICT(chatId) DO NOTHING`);
const unmuteChatStmt = db.prepare(`DELETE FROM chat_mute WHERE chatId = ?`);
export function setChatMuted(chatId, muted) {
  if (muted) muteChatStmt.run(chatId, new Date().toISOString());
  else unmuteChatStmt.run(chatId);
}
const selectMutedChatsStmt = db.prepare(`SELECT chatId FROM chat_mute`);
export function mutedChatIds() {
  return new Set(selectMutedChatsStmt.all().map((r) => r.chatId));
}

// ######################## LEARNING ########################

const upsertLearningStmt = db.prepare(`
  INSERT INTO learning_events
    (replyId, timestamp, chatId, contactName, incomingMessage, keplerReply, outcome, groundTruth, diff, embedding)
  VALUES (@replyId, @timestamp, @chatId, @contactName, @incomingMessage, @keplerReply, @outcome, @groundTruth, @diff, @embedding)
  ON CONFLICT(replyId) DO UPDATE SET
    timestamp = excluded.timestamp,
    chatId = excluded.chatId,
    contactName = excluded.contactName,
    incomingMessage = excluded.incomingMessage,
    keplerReply = excluded.keplerReply,
    outcome = excluded.outcome,
    groundTruth = excluded.groundTruth,
    diff = excluded.diff,
    embedding = excluded.embedding
`);

function hydrateLearning(row) {
  if (!row) return null;
  return {
    id: row.replyId,
    timestamp: row.timestamp,
    chatId: row.chatId ?? "",
    contactName: row.contactName ?? "",
    incomingMessage: row.incomingMessage ?? "",
    keplerReply: row.keplerReply ?? "",
    outcome: row.outcome,
    groundTruth: row.groundTruth ?? null,
    diff: row.diff ?? null,
    embedding: row.embedding ? new Float32Array(row.embedding.buffer.slice(row.embedding.byteOffset, row.embedding.byteOffset + row.embedding.byteLength)) : null,
  };
}

export function insertLearningEvent(entry) {
  upsertLearningStmt.run({
    replyId: entry.replyId,
    timestamp: entry.timestamp,
    chatId: entry.chatId ?? null,
    contactName: entry.contactName ?? null,
    incomingMessage: entry.incomingMessage ?? null,
    keplerReply: entry.keplerReply ?? null,
    outcome: entry.outcome,
    groundTruth: entry.groundTruth ?? null,
    diff: entry.diff ?? null,
    embedding: entry.embedding ? packEmbedding(entry.embedding) : null,
  });
}

const selectLearningAllStmt = db.prepare(`SELECT * FROM learning_events ORDER BY timestamp DESC`);
export function readAllLearning() {
  return selectLearningAllStmt.all().map(hydrateLearning);
}

const selectLearningByChatStmt = db.prepare(`SELECT * FROM learning_events WHERE chatId = ? ORDER BY timestamp ASC`);
export function readLearningByChat(chatId) {
  return selectLearningByChatStmt.all(chatId).map(hydrateLearning);
}

const selectLearningSinceStmt = db.prepare(
  `SELECT timestamp, chatId, contactName, incomingMessage, keplerReply, outcome, groundTruth, diff
   FROM learning_events WHERE timestamp >= ? ORDER BY timestamp ASC`
);
export function readLearningSince(isoDate) {
  return selectLearningSinceStmt.all(isoDate);
}

// ######################## CONTACT STYLES ########################

const upsertStyleStmt = db.prepare(`
  INSERT INTO contact_styles
    (chatId, avgLength, tone, samplePhrases, positiveCount, correctionCount, updatedAt)
  VALUES (@chatId, @avgLength, @tone, @samplePhrases, @positiveCount, @correctionCount, @updatedAt)
  ON CONFLICT(chatId) DO UPDATE SET
    avgLength = excluded.avgLength,
    tone = excluded.tone,
    samplePhrases = excluded.samplePhrases,
    positiveCount = excluded.positiveCount,
    correctionCount = excluded.correctionCount,
    updatedAt = excluded.updatedAt
`);

export function upsertContactStyle(chatId, style) {
  upsertStyleStmt.run({
    chatId,
    avgLength: style.avgLength ?? null,
    tone: style.tone ?? null,
    samplePhrases: JSON.stringify(style.samplePhrases ?? []),
    positiveCount: style.positiveCount ?? 0,
    correctionCount: style.correctionCount ?? 0,
    updatedAt: new Date().toISOString(),
  });
}

const selectStyleStmt = db.prepare(`SELECT * FROM contact_styles WHERE chatId = ?`);
export function readContactStyle(chatId) {
  const row = selectStyleStmt.get(chatId);
  if (!row) return null;
  return {
    avgLength: row.avgLength,
    tone: row.tone,
    samplePhrases: row.samplePhrases ? JSON.parse(row.samplePhrases) : [],
    positiveCount: row.positiveCount,
    correctionCount: row.correctionCount,
  };
}

const insertEmbeddingStmt = db.prepare(`
  INSERT INTO embeddings (source, type, author, authorId, timestamp, chunk, text, embedding)
  VALUES (@source, @type, @author, @authorId, @timestamp, @chunk, @text, @embedding)
`);

export const insertEmbeddingsTx = db.transaction((rows) => {
  for (const r of rows) {
    insertEmbeddingStmt.run({
      source: r.source ?? null,
      type: r.type ?? null,
      author: r.author ?? null,
      authorId: r.authorId ?? null,
      timestamp: r.timestamp ?? null,
      chunk: r.chunk ?? 0,
      text: r.text,
      embedding: packEmbedding(r.embedding),
    });
  }
  return rows.length;
});

export function insertEmbedding(row) {
  insertEmbeddingsTx([row]);
}

const selectAllEmbeddingsStmt = db.prepare(`
  SELECT source, type, author, authorId, timestamp, chunk, text, embedding FROM embeddings
`);

export function readAllEmbeddings() {
  return selectAllEmbeddingsStmt.all().map(r => ({
    source: r.source,
    type: r.type,
    author: r.author,
    authorId: r.authorId,
    timestamp: r.timestamp,
    chunk: r.chunk,
    text: r.text,
    embedding: unpackEmbedding(r.embedding),
  }));
}

const selectEmbeddingsForRangeStmt = db.prepare(`
  SELECT text, embedding, author, timestamp FROM embeddings
  WHERE timestamp >= ? AND timestamp < ?
`);

export function readEmbeddingsForRange(sinceIso, untilIso) {
  return selectEmbeddingsForRangeStmt.all(sinceIso, untilIso).map(r => ({
    text: r.text,
    embedding: unpackEmbedding(r.embedding),
    author: r.author,
    timestamp: r.timestamp,
  }));
}

const countEmbeddingsStmt = db.prepare(`SELECT COUNT(*) AS n FROM embeddings`);
export function countEmbeddings() {
  return countEmbeddingsStmt.get().n;
}

const embeddingExistsStmt = db.prepare(
  `SELECT 1 FROM embeddings WHERE source = ? AND authorId = ? AND timestamp = ? LIMIT 1`
);
export function embeddingExists({ source, authorId, timestamp }) {
  if (!source || !authorId || !timestamp) return false;
  return !!embeddingExistsStmt.get(source, authorId, timestamp);
}

// Clear all embeddings (used by train.js for full re-index)
export function clearEmbeddings() {
  db.exec(`DELETE FROM embeddings`);
}

// Teams senders — the people roster (assistant/people.js).
const readTeamsAuthorsStmt = db.prepare(`
  SELECT author, authorId, COUNT(*) AS messages FROM embeddings
  WHERE author IS NOT NULL AND author != '' AND authorId IS NOT NULL
  GROUP BY author, authorId
`);
export function readTeamsAuthors() {
  return readTeamsAuthorsStmt.all();
}

const selectTimelineLearningStmt = db.prepare(`
  SELECT timestamp, chatId, incomingMessage, keplerReply, outcome FROM learning_events
  WHERE contactName = ?
  ORDER BY timestamp DESC
  LIMIT ?
`);

const selectTimelineDigestsStmt = db.prepare(`
  SELECT * FROM contact_digests WHERE contactName = ? ORDER BY digestDate DESC LIMIT ?
`);

export function readTimelineForContact(displayName, limit = 50) {
  const auditRows = selectTimelineAuditStmt.all(displayName, limit * 2).map(r => ({
    ts: r.ts,
    type: 'message',
    action: r.action,
    sender: r.sender,
    payload: (() => { try { return JSON.parse(r.payload); } catch { return r.payload; } })(),
  }));

  const memoryRows = selectTimelineMemoriesStmt.all(displayName, limit).map(r => ({
    ts: r.created_at,
    type: 'memory',
    content: r.content,
    sourceContext: r.source_context,
  }));

  const learningRows = selectTimelineLearningStmt.all(displayName, limit).map(r => ({
    ts: r.timestamp,
    type: 'learning',
    chatId: r.chatId,
    incomingMessage: r.incomingMessage,
    keplerReply: r.keplerReply,
    outcome: r.outcome,
  }));

  const digestRows = selectTimelineDigestsStmt.all(displayName, limit).map(r => ({
    ts: r.generatedAt,
    type: 'digest',
    digestDate: r.digestDate,
    summary: r.summary,
    openThreads: r.openThreads ? JSON.parse(r.openThreads) : [],
    commitments: r.commitments ? JSON.parse(r.commitments) : [],
    messageCount: r.messageCount,
  }));

  return [...auditRows, ...memoryRows, ...learningRows, ...digestRows]
    .sort((a, b) => (b.ts > a.ts ? 1 : b.ts < a.ts ? -1 : 0))
    .slice(0, limit);
}

// ######################## CONTACT DIGESTS ########################

const insertDigestStmt = db.prepare(`
  INSERT OR IGNORE INTO contact_digests (contactName, chatId, digestDate, summary, openThreads, commitments, messageCount, generatedAt)
  VALUES (@contactName, @chatId, @digestDate, @summary, @openThreads, @commitments, @messageCount, @generatedAt)
`);

const selectDigestStmt = db.prepare(`
  SELECT * FROM contact_digests WHERE contactName = ? AND digestDate = ? LIMIT 1
`);

export function insertContactDigest(entry) {
  return insertDigestStmt.run({
    contactName: entry.contactName,
    chatId: entry.chatId ?? null,
    digestDate: entry.digestDate,
    summary: entry.summary,
    openThreads: entry.openThreads ? JSON.stringify(entry.openThreads) : null,
    commitments: entry.commitments ? JSON.stringify(entry.commitments) : null,
    messageCount: entry.messageCount ?? 0,
    generatedAt: entry.generatedAt ?? new Date().toISOString(),
  });
}

export function getContactDigest(contactName, digestDate) {
  const row = selectDigestStmt.get(contactName, digestDate);
  if (!row) return null;
  return {
    ...row,
    openThreads: row.openThreads ? JSON.parse(row.openThreads) : [],
    commitments: row.commitments ? JSON.parse(row.commitments) : [],
  };
}

const digestsExistForDateStmt = db.prepare(
  `SELECT 1 FROM contact_digests WHERE digestDate = ? LIMIT 1`
);

export function digestsExistForDate(dateStr) {
  return !!digestsExistForDateStmt.get(dateStr);
}

// ##################### PERSONA CHANGELOG #####################

const insertPersonaChangeStmt = db.prepare(
  `INSERT INTO persona_changelog (ts, trigger, reason, diff, fullText, previousText, reverted)
   VALUES (?, ?, ?, ?, ?, ?, ?)`
);
export function insertPersonaChange({ ts, trigger, reason, diff, fullText, previousText, reverted }) {
  return insertPersonaChangeStmt.run(ts, trigger, reason ?? null, diff ?? null, fullText, previousText ?? null, reverted ?? 0);
}
