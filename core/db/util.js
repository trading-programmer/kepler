// core/db/util.js — small helpers the area modules share.

// Embeddings are stored as float32 blobs.
export function packEmbedding(arr) {
  const f32 = arr instanceof Float32Array ? arr : Float32Array.from(arr);
  return Buffer.from(f32.buffer, f32.byteOffset, f32.byteLength);
}

// A Float32Array of its own (a copy: not the SQLite buffer's memory) — no Array of doubles: the memory store keeps every
// memory's vector, and Array.from doubled their size and cost a conversion on every reload.
export function unpackEmbedding(buf) {
  return new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
}

export function safeParse(s) { try { return JSON.parse(s); } catch { return null; } }
