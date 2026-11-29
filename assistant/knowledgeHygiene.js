// assistant/knowledgeHygiene.js — deterministic nightly-ish consolidation of the
// knowledge net. No LLM: it costs nothing when the machine was off and the job
// simply runs on the first tick after boot (catch-up scheduling lives in
// background.js). Passes:
//   1. exact duplicates → keep the most-recalled/newest, archive the rest,
//      union the entity tags into the survivor
//   2. near duplicates (cosine ≥ threshold, same numbers and negations) →
//      same treatment, but the newer fact survives unless one is protected
//   3. expired temporal facts (valid_until in the past) → archive
//   4. evaluator-flagged "outdated" facts pending review for >14 days → archive
//      (the curation window has passed)
//   5. phantom repo entities (worktree clones like wt-kpi-*) → untag + delete
//   6. people → one canonical tag per colleague, plus the colleagues a fact
//      names (assistant/people.js; merged spellings lose their entity row)
//   7. every other entity → one spelling (core/db/knowledge.js entityIdentity:
//      APIM = apim, Cosmos DB = CosmosDB), the one with most facts; facts retagged
//   8. entity factCount recount
// Nothing is hard-deleted except phantom and merged entity rows; facts are
// archived. Passes 1-4 skip synced Claude Code notes (their file is the truth).

import {
  readAllMemories, recountEntityFacts, readEntities, insertAudit, setMeta, mergeEntitySpellings, flagExpiredNotes,
  archiveMemoriesBulk as archiveMemoriesBulkReal,
  setMemoryEntities as setMemoryEntitiesReal,
  deleteEntity as deleteEntityReal,
} from "../core/db.js";
import { listRepos } from "../git/repoRegistry.js";
import { cosine, embed, localEmbed, isLocalVector } from "../core/embeddings.js";
import { buildEmbedText } from "../brain/modules/memorySync/sync.js";
import { invalidateMemoryCache, factSignature } from "./memoryStore.js";
import { updateMemoryEmbedding, factsAwaitingOwner } from "../core/db.js";
import { linkMemoriesToPeople } from "./people.js";

// ── Embedding self-heal ──────────────────────────────────────────────
// When Voyage rate-limits, embed() falls back to a hashed bag-of-words
// vector and the fact is stored with it FOREVER — invisible to semantic
// search (304/1526 = 20% of the net, growing ~80/week). Those
// vectors are sparse (most dimensions exactly 0) while Voyage's are dense,
// so they are cheap to detect. Each tick re-embeds a small batch; if Voyage
// is still limited the batch comes back sparse and the tick stops without
// writing anything.
const isBlindVector = (v) => {
  if (!v || !v.length) return true;
  let zeros = 0;
  for (let i = 0; i < v.length; i++) if (v[i] === 0) zeros++;
  return zeros / v.length > 0.5;
};

// The text a row was embedded from: synced notes embed name + description +
// body (memorySync), everything else its content.
const embedTextOf = (m) => m.source === "claude-code" ? buildEmbedText(m) : m.content.slice(0, 8000);

// Long texts fill the hash vector densely, so the zero share misses them
// (0 of 146 blind notes, audit 2026-09-25) — a stored vector that equals the
// local embedding of its own text is a fallback vector too.
const isLocalCopy = (m) => cosine(m.embedding, localEmbed(embedTextOf(m))) > 0.99;

export async function healEmbeddings({ batch = 32 } = {}) {
  const blind = readAllMemories().filter(m => isBlindVector(m.embedding) || isLocalCopy(m));
  if (!blind.length) return { healed: 0, remaining: 0 };
  const slice = blind.slice(0, batch);
  const vectors = await embed(slice.map(embedTextOf));
  let healed = 0;
  for (let i = 0; i < slice.length; i++) {
    if (!vectors?.[i] || isLocalVector(vectors[i])) continue; // still fallback → leave it
    updateMemoryEmbedding(slice[i].id, vectors[i]);
    healed++;
  }
  if (healed) invalidateMemoryCache();
  const remaining = blind.length - healed;
  if (healed || remaining) console.log(`[knowledge] embedding heal: ${healed} restored, ${remaining} still blind${healed === 0 ? " (Voyage still limited)" : ""}`);
  return { healed, remaining };
}

// At 0.93 the pass never fired: the closest live pair stood at 0.877. A dry run (1500 facts, the signature
// gate below applied) folded only rephrasings from 0.86 up; at 0.852 it folded two different statements (which regions
// lack a storage service endpoint into which one has it).
const NEAR_DUP = 0.86;
const REVIEW_WINDOW_DAYS = 14;
const WORKTREE_RE = /^(wt[-_]|_wt|.*[-_]wt[-_]|.*worktree)/i;

function unionEntities(a, b) {
  const set = new Set();
  for (const raw of [a, b]) {
    try { for (const k of JSON.parse(raw ?? "[]")) set.add(k); } catch { /* skip */ }
  }
  return [...set];
}

// Survivor = protected > confirmed > more recalls > newer. A confirmed fact was archived for its unconfirmed duplicate,
// which became a fact check's candidate again.
function pickSurvivor(x, y) {
  if (x.protected !== y.protected) return x.protected ? x : y;
  if (!!x.confirmedAt !== !!y.confirmedAt) return x.confirmedAt ? x : y;
  if ((x.recallCount ?? 0) !== (y.recallCount ?? 0)) return (x.recallCount ?? 0) > (y.recallCount ?? 0) ? x : y;
  return x.createdAt >= y.createdAt ? x : y;
}

// Near duplicates are rephrasings, so the newer one carries the current state
// — recalls only measure how long the older one has been around. Protected
// and confirmed facts still win.
function pickNearSurvivor(x, y) {
  if (x.protected || y.protected || !!x.confirmedAt !== !!y.confirmedAt) return pickSurvivor(x, y);
  return x.createdAt >= y.createdAt ? x : y;
}

// The event loop's turn between the passes and inside the long one: after a boot the hygiene ran 5–29 s in one piece,
// and Kepler answered nothing meanwhile.
const breathe = () => new Promise((resolve) => setImmediate(resolve));
const BREATHE_EVERY_MS = 50;

export async function runKnowledgeHygiene({ dryRun = false } = {}) {
  const started = Date.now();
  const nowIso = new Date().toISOString();
  const mems = readAllMemories();
  const archived = new Set();
  const report = { exactDupes: 0, nearDupes: 0, expired: 0, staleReviews: 0, phantomEntities: 0, dryRun };
  // dryRun: compute the report, touch nothing
  const archiveMemoriesBulk = dryRun ? () => 0 : archiveMemoriesBulkReal;
  const setMemoryEntities = dryRun ? () => 0 : setMemoryEntitiesReal;
  const deleteEntity = dryRun ? () => 0 : deleteEntityReal;

  const fold = (loser, winner) => {
    if (archived.has(loser.id)) return;
    const merged = unionEntities(winner.entities, loser.entities);
    if (merged.length) { setMemoryEntities(winner.id, merged); winner.entities = JSON.stringify(merged); }
    archived.add(loser.id);
  };

  // Synced Claude Code notes are never archived here: their file is the source
  // of truth (Claude Code keeps loading it through MEMORY.md), so a DB-only
  // archive splits the two — notes are curated through the evaluator review.
  const facts = mems.filter(m => m.source !== "claude-code");

  // 1. exact duplicates (normalized text)
  const byText = new Map();
  for (const m of facts) {
    const key = m.content.replace(/\s+/g, " ").trim().toLowerCase();
    const prev = byText.get(key);
    if (!prev) { byText.set(key, m); continue; }
    const winner = pickSurvivor(prev, m);
    const loser = winner === prev ? m : prev;
    fold(loser, winner);
    byText.set(key, winner);
    report.exactDupes++;
  }
  if (archived.size) archiveMemoriesBulk([...archived], "duplicate (hygiene)");
  await breathe();

  // 2. near duplicates — O(n²) over ~1.5k facts is well under a second.
  //    Blind (fallback) vectors are skipped: bag-of-words overlap is no
  //    evidence of the same meaning.
  const live = facts.filter(m => !archived.has(m.id) && !isBlindVector(m.embedding));
  const nearArchived = [];
  let breathed = Date.now();
  for (let i = 0; i < live.length; i++) {
    if (Date.now() - breathed > BREATHE_EVERY_MS) { await breathe(); breathed = Date.now(); }
    const a = live[i];
    if (archived.has(a.id)) continue;
    for (let j = i + 1; j < live.length; j++) {
      const b = live[j];
      if (archived.has(b.id)) continue;
      if (cosine(a.embedding, b.embedding) < NEAR_DUP) continue;
      if (factSignature(a.content) !== factSignature(b.content)) continue;
      const winner = pickNearSurvivor(a, b);
      const loser = winner === a ? b : a;
      fold(loser, winner);
      nearArchived.push(loser.id);
      report.nearDupes++;
      if (loser === a) break;
    }
  }
  if (nearArchived.length) archiveMemoriesBulk(nearArchived, "near-duplicate (hygiene)");
  await breathe();

  // 3. expired temporal facts
  const expired = facts.filter(m => !archived.has(m.id) && m.validUntil && m.validUntil < nowIso && !m.protected).map(m => m.id);
  if (expired.length) { archiveMemoriesBulk(expired, "expired (valid_until passed)"); report.expired = expired.length; }
  // A synced note is not archived here (its file is the truth): an expired one goes to the owner as outdated.
  report.expiredNotes = dryRun ? 0 : flagExpiredNotes(nowIso);

  // 4. outdated verdicts nobody reviewed within the window
  //    — unless a fact check has put it to the owner (assistant/factChecks.js): then their answer decides.
  const cutoff = new Date(Date.now() - REVIEW_WINDOW_DAYS * 86_400_000).toISOString();
  const askedOwner = factsAwaitingOwner();
  const stale = facts.filter(m => !archived.has(m.id) && !m.protected && m.evaluationStatus === "outdated"
    && m.reviewState === "pending" && m.lastEvaluatedAt && m.lastEvaluatedAt < cutoff && !askedOwner.has(m.id)).map(m => m.id);
  // null keeps the evaluator's own reason — the only record of WHY the fact
  // went (it used to be overwritten with this pass's name).
  if (stale.length) { archiveMemoriesBulk(stale, null); report.staleReviews = stale.length; }

  // 5. phantom repo entities: repo:* keys that are not registered repos — a
  //    git worktree's (billing-service-worker) facts are retagged to its repo,
  //    ones that look like worktree clones lose the tag — and the entity row goes
  let registered = new Set();
  const worktrees = new Map(); // worktree name → its repo
  try {
    for (const r of listRepos()) {
      if (r.worktreeOf) worktrees.set(r.name.toLowerCase(), r.worktreeOf);
      else registered.add(r.name.toLowerCase());
    }
  } catch { /* registry unavailable — skip pass */ }
  if (registered.size) {
    for (const e of readEntities({ kind: "repo", limit: 2000 })) {
      const main = worktrees.get(e.name.toLowerCase());
      if (registered.has(e.name.toLowerCase()) || (!main && !WORKTREE_RE.test(e.name))) continue;
      for (const m of mems) {
        if (!m.entities || !m.entities.includes(e.key)) continue;
        let arr; try { arr = JSON.parse(m.entities); } catch { continue; }
        const next = [...new Set(arr.map(k => (k === e.key ? (main ? `repo:${main}` : null) : k)).filter(Boolean))];
        if (JSON.stringify(next) !== JSON.stringify(arr)) { setMemoryEntities(m.id, next); m.entities = JSON.stringify(next); }
      }
      deleteEntity(e.key);
      report.phantomEntities++;
    }
  }

  const summary = `hygiene${dryRun ? " (dry)" : ""}: ${report.exactDupes} exact + ${report.nearDupes} near dupes, ${report.expired} expired, ${report.staleReviews} stale reviews, ${report.phantomEntities} phantom repos (${Date.now() - started}ms)`;
  console.log(`[knowledge] ${summary}`);
  if (dryRun) return report;
  await breathe();

  // 6. people — the roster grows with every new Teams contact
  const people = linkMemoriesToPeople();
  report.personLinks = people.linked;
  report.personMerges = people.merged;
  console.log(`[knowledge] people: ${people.linked} facts relinked, ${people.merged} spellings merged`);
  await breathe();

  // 7. services, topics, pipelines, tickets — the distillers spell them freely
  const spellings = mergeEntitySpellings();
  report.spellingMerges = spellings.groups.reduce((n, g) => n + g.from.length, 0);
  report.spellingRetags = spellings.retagged;
  console.log(`[knowledge] entity spellings: ${spellings.retagged} facts retagged, ${report.spellingMerges} spellings merged${spellings.groups.length ? ` (${spellings.groups.map(g => `${g.from.join(", ")} → ${g.into}`).join("; ")})` : ""}`);
  await breathe();

  // 8. recount, drop the entities no fact names any more (21 stood in the registry since August, 2026-10-30; a new
  //    fact naming one brings it back), drop caches
  recountEntityFacts();
  report.emptyEntities = 0;
  for (const e of readEntities({ limit: 100_000 })) if (!e.factCount) report.emptyEntities += deleteEntity(e.key);
  invalidateMemoryCache();
  insertAudit({ action: "knowledge-hygiene", sender: "hygiene", ...report, durationMs: Date.now() - started });
  setMeta("hygiene:lastRunAt", nowIso);
  return report;
}
