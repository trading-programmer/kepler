// core/embeddings.js — text embeddings for the knowledge net, the chat history and the reply-style store, and the
// vector maths they share. Config `embeddings`: { provider, model, ollamaUrl }.
//
//   voyage  Voyage AI (VOYAGE_API_KEY), default model voyage-3-lite
//   openai  OpenAI (OPENAI_API_KEY), default model text-embedding-3-small
//   ollama  a local Ollama server (embeddings.ollamaUrl, default http://127.0.0.1:11434), default model nomic-embed-text
//   local   built in, no account: a feature-hashed bag of words and word pairs (512 dims). It matches shared words,
//           not meaning — "car" and "vehicle" are strangers to it. Use it to start; switch to a model for real recall.
//
// Every provider and model writes vectors of its own space; two spaces never compare. The space the stored vectors are
// in is kept in kv_meta `embeddings:space`. When the configured one differs, embed() refuses until the stored vectors
// are re-embedded (assistant/reembed.js, POST /api/system/embeddings/reembed) or the old provider is set back.
//
// A remote provider that fails or rate-limits returns local vectors instead, marked: whoever stores a vector or
// compares it against stored ones checks isLocalVector first (it is in another space).

import axios from "axios";
import { getConfig } from "./config.js";
import { insertAudit, getMeta, setMeta } from "./db.js";
import db from "./db.js";

const EMBED_TIMEOUT_MS = 10_000;
const LOCAL_DIM = 512;
const EMBED_CACHE_TTL_MS = 60_000;
const MAX_EMBED_CACHE = 100;
const RATELIMIT_BACKOFF_MS = 60_000;
const SPACE_KEY = "embeddings:space";
// The only space versions before the provider setting wrote.
const LEGACY_SPACE = "voyage:voyage-3-lite";

export const PROVIDERS = {
  voyage: { model: "voyage-3-lite", secret: "VOYAGE_API_KEY" },
  openai: { model: "text-embedding-3-small", secret: "OPENAI_API_KEY" },
  ollama: { model: "nomic-embed-text", secret: null },
  local: { model: `hash-${LOCAL_DIM}`, secret: null },
};

const embedCache = new Map(); // key → { vectors, ts }

export const embedHealth = { consecutiveFailures: 0, lastFailureAt: null, lastError: null, callCount: 0, totalLatencyMs: 0, maxLatencyMs: 0, fallbackUses: 0, rateLimitedUntil: 0 };
// The name callers used while Voyage was the only provider.
export const voyageHealth = embedHealth;

export class EmbeddingSpaceMismatch extends Error {
  constructor(stored, current) {
    super(`The stored vectors are in the "${stored}" embedding space, the config says "${current}". Re-embed them `
      + `(Settings › Knowledge, or POST /api/system/embeddings/reembed) or set embeddings.provider/model back.`);
    this.name = "EmbeddingSpaceMismatch";
    this.stored = stored;
    this.current = current;
  }
}

// { provider, model, ollamaUrl } as configured; provider voyage when unset (the setup wizard sets it).
export function embeddingsConfig(cfg = getConfig()) {
  const e = cfg.embeddings ?? {};
  const provider = e.provider ?? "voyage";
  if (!Object.hasOwn(PROVIDERS, provider)) throw new Error(`embeddings.provider "${provider}" is unknown: use ${Object.keys(PROVIDERS).join(", ")}`);
  const model = provider === "local" ? PROVIDERS.local.model : (e.model?.trim() || (provider === "voyage" ? cfg.embeddingModel : null) || PROVIDERS[provider].model);
  return { provider, model, ollamaUrl: (e.ollamaUrl?.trim() || "http://127.0.0.1:11434").replace(/\/+$/, "") };
}

export function embeddingSpace(cfg = getConfig()) {
  const { provider, model } = embeddingsConfig(cfg);
  return `${provider}:${model}`;
}

const hasVectorsStmt = db.prepare(`
  SELECT EXISTS (SELECT 1 FROM memories) OR EXISTS (SELECT 1 FROM embeddings)
      OR EXISTS (SELECT 1 FROM learning_events WHERE embedding IS NOT NULL) AS has
`);

// The space the stored vectors are in. A database without vectors takes the configured space (nothing to mix); one
// with vectors from before the marker existed is Voyage's.
export function storedEmbeddingSpace() {
  const stored = getMeta(SPACE_KEY);
  const current = embeddingSpace();
  if (stored === current) return stored;
  const has = Boolean(hasVectorsStmt.get().has);
  const space = !has ? current : stored ?? LEGACY_SPACE;
  if (space !== stored) setMeta(SPACE_KEY, space);
  return space;
}

export function setStoredEmbeddingSpace(space) {
  setMeta(SPACE_KEY, space);
}

// { current, stored, mismatch } for Settings and the health check.
export function embeddingSpaceStatus() {
  const current = embeddingSpace(), stored = storedEmbeddingSpace();
  return { current, stored, mismatch: current !== stored };
}

function assertSpace() {
  const current = embeddingSpace(), stored = storedEmbeddingSpace();
  if (current !== stored) throw new EmbeddingSpaceMismatch(stored, current);
}

function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

// The built-in embedding: a feature-hashed bag of words and word pairs, L2-normalized. Deterministic and free; the
// "local" provider's space, and the stand-in when a remote provider fails.
export function localEmbed(text) {
  const vec = new Array(LOCAL_DIM).fill(0);
  const cleaned = String(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ');
  const words = cleaned.split(/\s+/).filter(Boolean);
  for (const w of words) {
    const h = fnv1a(w);
    vec[(h >>> 1) % LOCAL_DIM] += (h & 1) ? 1 : -1;
  }
  for (let i = 0; i < words.length - 1; i++) {
    const h = fnv1a(words[i] + ' ' + words[i + 1]);
    vec[(h >>> 1) % LOCAL_DIM] += (h & 1) ? 0.5 : -0.5;
  }
  const mag = Math.sqrt(vec.reduce((s, v) => s + v * v, 0));
  if (mag === 0) return vec;
  for (let i = 0; i < vec.length; i++) vec[i] /= mag;
  return vec;
}

// One request to the configured provider, no cache, no fallback, no space check: errors throw (status on err.status).
export async function embedWith(conf, input) {
  if (conf.provider === "local") return input.map(localEmbed);
  try {
    if (conf.provider === "ollama") {
      const res = await axios.post(`${conf.ollamaUrl}/api/embed`, { model: conf.model, input }, { timeout: EMBED_TIMEOUT_MS * 3 });
      return res.data.embeddings;
    }
    const url = conf.provider === "openai" ? "https://api.openai.com/v1/embeddings" : "https://api.voyageai.com/v1/embeddings";
    const key = process.env[PROVIDERS[conf.provider].secret]?.trim() ?? "";
    const res = await axios.post(url, { input, model: conf.model }, { headers: { Authorization: `Bearer ${key}` }, timeout: EMBED_TIMEOUT_MS });
    return res.data.data.map(d => d.embedding);
  } catch (err) {
    err.status = err.response?.status ?? null;
    err.retryAfter = err.response?.headers?.['retry-after'] ?? null;
    throw err;
  }
}

export async function embed(texts) {
  const conf = embeddingsConfig();
  assertSpace();
  const input = Array.isArray(texts) ? texts : [texts];
  if (conf.provider === "local") return input.map(localEmbed);
  const cacheKey = JSON.stringify(input);

  const cached = embedCache.get(cacheKey);
  if (cached && (Date.now() - cached.ts) < EMBED_CACHE_TTL_MS) {
    // Move to end of Map (LRU refresh)
    embedCache.delete(cacheKey);
    embedCache.set(cacheKey, cached);
    return cached.vectors;
  }

  // No calls while a rate-limit backoff runs: each 429 would only extend the cooldown.
  if (embedHealth.rateLimitedUntil > Date.now()) {
    embedHealth.fallbackUses += input.length;
    return localVectors(input);
  }

  try {
    const t0 = Date.now();
    const vectors = await embedWith(conf, input);
    embedHealth.consecutiveFailures = 0;
    embedHealth.rateLimitedUntil = 0;
    const elapsed = Date.now() - t0;
    embedHealth.callCount++;
    embedHealth.totalLatencyMs += elapsed;
    if (elapsed > embedHealth.maxLatencyMs) embedHealth.maxLatencyMs = elapsed;
    embedCache.set(cacheKey, { vectors, ts: Date.now() });
    if (embedCache.size > MAX_EMBED_CACHE) embedCache.delete(embedCache.keys().next().value);
    return vectors;
  } catch (err) {
    console.warn(`[embed] ${conf.provider} failed, using local vectors for now: ${err.message}`);
    insertAudit({
      action: 'embeddingsFailed',
      provider: conf.provider,
      error: err.message,
      status: err.status,
      retryAfter: err.retryAfter,
      inputCount: input.length,
    });
    embedHealth.consecutiveFailures++;
    embedHealth.lastFailureAt = new Date().toISOString();
    embedHealth.lastError = err.message;
    embedHealth.fallbackUses += input.length;
    if (err.status === 429) {
      const retryMs = Number(err.retryAfter) > 0 ? Number(err.retryAfter) * 1000 : RATELIMIT_BACKOFF_MS;
      embedHealth.rateLimitedUntil = Date.now() + retryMs;
      console.warn(`[embed] ${conf.provider} rate-limited; local vectors for ${Math.round(retryMs / 1000)}s.`);
    }
    return localVectors(input);
  }
}

const LOCAL_VECTORS = new WeakSet();
function localVectors(input) {
  return input.map((t) => { const v = localEmbed(t); LOCAL_VECTORS.add(v); return v; });
}
// True for a stand-in vector embed() made locally because the configured remote provider failed: it is in another
// space than the stored vectors. Never true with the "local" provider, whose vectors are the stored space.
export const isLocalVector = (v) => LOCAL_VECTORS.has(v);

// One pass, both norms with the dot product (right for vectors not of unit length, too). Recomputing the norms per
// pair made all-pairs passes over the knowledge net tens of times slower.
export function cosine(a, b) {
  let dot = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i];
    dot += x * y; aa += x * x; bb += y * y;
  }
  return aa === 0 || bb === 0 ? 0 : dot / Math.sqrt(aa * bb);
}

export function isZeroVector(vec) {
  if (!vec || !vec.length) return true;
  return vec.every(v => v === 0);
}
