// assistant/holodeck/context.js — what the assistant knows about a hologram's subject before it is drawn, so one of the
// owner's own systems is drawn as it is, not as a textbook one: the atlas units its name finds — what each is, the part
// of the system it belongs to, what it is wired to and changes with, as atlasLookup reads them — and the knowledge
// net's facts: the entities it names, then a semantic search. Local reads, one embedding; the search waits at most
// SEARCH_MS, then the hologram is drawn from what is there.

import { searchAtlas, nodeRecord, formatNode } from "../atlas/index.js";
import { searchEntities, readMemoriesByEntity } from "../../core/db.js";
import { searchMemories } from "../memoryStore.js";

const UNITS = 4;
const FACTS = 14;
const FACT_CHARS = 320;
const SEARCH_MS = 2500;

const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

// → { text (null: nothing known), units, facts, note (why the search added nothing, when it did not run to its end) }
// semantic false: the atlas and the entities the words name only (a change's words: "connect the two" is no subject).
export async function gatherContext(subject, { searchMs = SEARCH_MS, semantic = true } = {}) {
  const units = searchAtlas(subject, { limit: UNITS }).map(nodeRecord);
  const facts = [], seen = new Set();
  const add = (content) => {
    const c = clip(String(content ?? "").replace(/\s+/g, " ").trim(), FACT_CHARS);
    if (c && !seen.has(c) && facts.length < FACTS) { seen.add(c); facts.push(c); }
  };
  // "Billing Service" may be registered as BillingService: the name as said and without its spaces.
  const entityKeys = new Set();
  for (const term of new Set([subject, subject.replace(/\s+/g, "")])) for (const e of searchEntities(term).slice(0, 2)) entityKeys.add(e.key);
  for (const key of entityKeys) for (const m of readMemoriesByEntity(key).slice(0, 8)) add(m.content);

  let note = null, timer;
  if (!semantic) return result(units, facts, note);
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve(null), searchMs); timer.unref?.(); });
  try {
    const found = await Promise.race([searchMemories(subject, 8, 0.35, { countRecall: false }), late]);
    if (found === null) note = `the knowledge search took longer than ${searchMs / 1000} s`;
    else for (const m of found) add(m.content);
  } catch (e) {
    note = `the knowledge search failed: ${e.message}`;
  } finally {
    clearTimeout(timer);
  }

  return result(units, facts, note);
}

function result(units, facts, note) {
  const parts = [];
  if (units.length) parts.push("From the atlas (units of the owner's code):", units.map((r, i) => formatNode(r, { facts: i < 2 })).join("\n\n"));
  if (facts.length) parts.push("From the knowledge net:", facts.map((f) => `- ${f}`).join("\n"));
  return { text: parts.length ? parts.join("\n\n") : null, units: units.length, facts: facts.length, note };
}
