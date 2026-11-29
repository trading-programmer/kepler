// scripts/repair-fallback-embeddings.mjs — re-embed only the rows that were
// stored with local fallback vectors. On a Voyage error or 429, embed() returns
// hashed bag-of-words vectors instead of throwing; the paths that did not check
// voyageHealth.fallbackUses indexed them. Those vectors live in another space
// than every real one, so semantic search can never find the row. They are
// recognisable: the hashed vectors are sparse (mostly exact zeros), Voyage
// vectors are dense. On 2026-09-24 that was 1248 of 3514 Teams embeddings.
//
// Calls Voyage directly, so it can never write a
// fallback vector itself; a failed batch keeps its old vectors.
//
// Usage: node scripts/repair-fallback-embeddings.mjs [--dry]

import Database from "better-sqlite3";
import axios from "axios";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
(await import("dotenv")).config({ path: path.join(ROOT, ".env") });
const DRY = process.argv.includes("--dry");
const BATCH = 64;
const PACE_MS = 1_000;

const key = process.env.VOYAGE_API_KEY;
if (!key) { console.error("VOYAGE_API_KEY not set"); process.exit(1); }
const model = JSON.parse(fs.readFileSync(path.join(ROOT, "data", "config.json"), "utf8")).embeddingModel ?? "voyage-3-lite";

const toF32 = (buf) => new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
const zeroShare = (f32) => f32.reduce((n, v) => n + (v === 0 ? 1 : 0), 0) / f32.length;
const isFallback = (buf) => !!buf && zeroShare(toF32(buf)) > 0.5;

const db = new Database(path.join(ROOT, "data", "kepler.db"));
const TABLES = [
  { name: "embeddings", text: "text", where: "1 = 1" },
  { name: "memories", text: "content", where: "archived_at IS NULL" },
];

let done = 0, failed = 0;
for (const t of TABLES) {
  const rows = db.prepare(`SELECT id, ${t.text} AS text, embedding FROM ${t.name} WHERE ${t.where}`).all().filter((r) => isFallback(r.embedding));
  console.log(`[repair] ${t.name}: ${rows.length} fallback vectors${rows.length ? `, ${Math.ceil(rows.length / BATCH)} batches` : ""}`);
  if (DRY || !rows.length) continue;
  const upd = db.prepare(`UPDATE ${t.name} SET embedding = ? WHERE id = ?`);
  for (let i = 0; i < rows.length; i += BATCH) {
    const batch = rows.slice(i, i + BATCH);
    try {
      let res;
      for (let attempt = 1; ; attempt++) {
        try {
          res = await axios.post(
            "https://api.voyageai.com/v1/embeddings",
            { input: batch.map((r) => String(r.text).slice(0, 8_000)), model },
            { headers: { Authorization: `Bearer ${key}` }, timeout: 30_000 },
          );
          break;
        } catch (e) {
          if (e.response?.status !== 429 || attempt >= 6) throw e;
          console.warn(`[repair] 429 at ${t.name} ${i}, attempt ${attempt} — backing off 65s`);
          await new Promise((r) => setTimeout(r, 65_000));
        }
      }
      const vectors = res.data.data.map((d) => Float32Array.from(d.embedding));
      if (vectors.length !== batch.length) throw new Error(`vector count mismatch ${vectors.length}/${batch.length}`);
      if (vectors.some((v) => zeroShare(v) > 0.5)) throw new Error("Voyage returned sparse vectors — refusing to write");
      db.transaction(() => { for (let j = 0; j < batch.length; j++) upd.run(Buffer.from(vectors[j].buffer), batch[j].id); })();
      done += batch.length;
      console.log(`[repair] ${t.name} ${Math.min(i + BATCH, rows.length)}/${rows.length}`);
    } catch (e) {
      failed += batch.length;
      console.warn(`[repair] ${t.name} batch at ${i} FAILED (old vectors kept): ${e.response?.status ?? ""} ${e.message}`);
    }
    if (i + BATCH < rows.length) await new Promise((r) => setTimeout(r, PACE_MS));
  }
}
db.close();
console.log(`[repair] FINISHED: ${done} re-embedded, ${failed} kept old vectors${DRY ? " (dry run)" : ""}`);
