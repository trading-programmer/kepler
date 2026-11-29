// Re-embeds every stored vector (knowledge net facts, the indexed chat history, the reply-style store) in the
// configured embedding space, after embeddings.provider or embeddings.model changed. Until it has finished, embed()
// refuses (core/embeddings.js): vectors of two spaces never meet. One run at a time; progress in reembedStatus().

import db, { packEmbedding } from "../core/db.js";
import { embeddingsConfig, embeddingSpace, embedWith, setStoredEmbeddingSpace, storedEmbeddingSpace } from "../core/embeddings.js";
import { buildEmbedText } from "../brain/modules/memorySync/sync.js";
import { invalidateMemoryCache } from "./memoryStore.js";

const BATCH = 64;
const MAX_RETRIES = 5;

// Each table: its rows' keys and texts, and how a new vector is written back. A synced note is embedded as the
// memory sync embeds it (name, description, content); every other fact by its content.
const TABLES = [
  {
    name: "memories",
    rows: () => db.prepare(`SELECT id, content, source, name, description FROM memories`).all()
      .map(r => ({ key: r.id, text: r.source === "claude-code" ? buildEmbedText(r) : r.content.slice(0, 8000) })),
    write: db.prepare(`UPDATE memories SET embedding = ? WHERE id = ?`),
  },
  {
    name: "embeddings",
    rows: () => db.prepare(`SELECT id, text FROM embeddings`).all().map(r => ({ key: r.id, text: r.text })),
    write: db.prepare(`UPDATE embeddings SET embedding = ? WHERE id = ?`),
  },
  {
    name: "learning_events",
    rows: () => db.prepare(`SELECT replyId, incomingMessage FROM learning_events WHERE embedding IS NOT NULL AND incomingMessage IS NOT NULL`).all()
      .map(r => ({ key: r.replyId, text: r.incomingMessage })),
    write: db.prepare(`UPDATE learning_events SET embedding = ? WHERE replyId = ?`),
  },
];

let running = null;
let status = { state: "idle", from: null, to: null, done: 0, total: 0, startedAt: null, finishedAt: null, error: null };

export function reembedStatus() {
  return { ...status, stored: storedEmbeddingSpace(), current: embeddingSpace() };
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function embedBatch(conf, texts) {
  for (let attempt = 0; ; attempt++) {
    try {
      const vectors = await embedWith(conf, texts);
      if (!Array.isArray(vectors) || vectors.length !== texts.length) throw new Error(`${conf.provider} returned ${vectors?.length ?? 0} vectors for ${texts.length} texts`);
      return vectors;
    } catch (e) {
      // A rate limit waits and tries again; anything else ends the run (the stored space stays the old one).
      if (e.status !== 429 || attempt >= MAX_RETRIES) throw e;
      await sleep(Number(e.retryAfter) > 0 ? Number(e.retryAfter) * 1000 : 20_000 * (attempt + 1));
    }
  }
}

// Starts a run (resolves when it ends). Rows already written in the new space are written again on a second run:
// the run is idempotent, only the marker at its end switches the space.
export function reembedAll() {
  if (running) throw new Error("A re-embed is already running");
  const conf = embeddingsConfig();
  const to = embeddingSpace();
  const from = storedEmbeddingSpace();
  const work = TABLES.map(t => ({ ...t, list: t.rows() }));
  status = { state: "running", from, to, done: 0, total: work.reduce((n, t) => n + t.list.length, 0), startedAt: new Date().toISOString(), finishedAt: null, error: null };
  console.log(`[reembed] ${status.total} vectors: ${from} → ${to}`);
  running = (async () => {
    try {
      for (const t of work) {
        for (let i = 0; i < t.list.length; i += BATCH) {
          const slice = t.list.slice(i, i + BATCH);
          const vectors = await embedBatch(conf, slice.map(r => r.text || " "));
          db.transaction(() => slice.forEach((r, j) => t.write.run(packEmbedding(vectors[j]), r.key)))();
          status.done += slice.length;
        }
      }
      setStoredEmbeddingSpace(to);
      invalidateMemoryCache();
      status = { ...status, state: "done", finishedAt: new Date().toISOString() };
      console.log(`[reembed] done: ${status.done} vectors now in ${to}`);
    } catch (e) {
      status = { ...status, state: "failed", finishedAt: new Date().toISOString(), error: e.message };
      console.error(`[reembed] failed after ${status.done} of ${status.total}: ${e.message}`);
      throw e;
    } finally {
      running = null;
    }
  })();
  return running;
}
