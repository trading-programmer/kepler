// assistant/entityAliases.js — two names of one thing made one. The distillers tag facts as they please (APIM /
// api-mgmt, App Config / App Configuration, orders-router / orders-router-function, S Rivera / Sam Rivera), so the facts
// of one thing hang on several nodes. The hygiene's entity spellings (core/db/knowledge.js entityIdentity) only fold
// case and separators.
//
// Candidate pairs come from the names alone — one written inside the other, most words in common, a colleague's initial
// and surname, or names near in meaning (the names embedded) —, and one fast-model call judges a few pairs: one thing
// or two, and which name it goes by. One: the alias's facts carry the canonical key (core/db/knowledge.js aliasEntity;
// the alias row keeps the facts it retagged, and a search by the old name finds the entity), new facts tagged with the
// alias get the canonical key. Each pair is judged once (entity_pairs_judged). Tags of the wrong kind — a repo as a
// service, a pull request as a pipeline — are the repo's, without a model (fixEntityKinds).

import { getConfig } from "../core/config.js";
import { fastModel } from "../core/llm.js";
import { assistantName, ownerName } from "../core/identity.js";
import { readEntities, aliasEntity, recordEntityPair, judgedEntityPairs, readMemoriesByEntity } from "../core/db.js";
import { embed, cosine, isLocalVector } from "../core/embeddings.js";
import { callBrainLlm } from "../brain/llm.js";
import { rightKind, repoIdentities } from "./memoryStore.js";

// The kinds whose names the distillers write freely; persons are judged among persons. Tickets and repos have one
// spelling (the key, the registry).
const FREE = new Set(["service", "topic", "pipeline"]);
const NAME_SIM = 0.8;
export const PAIRS_PER_CALL = 8;

const compact = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const wordsOf = (s) => String(s).replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 2);
const nameOf = (key) => key.slice(key.indexOf(":") + 1);
const pairKey = (a, b) => (a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`);

// How alike two names read, 0..1: one written inside the other ("apim" in "api-mgmt", "orders-router" in
// "orders-router-function"), most words in common, for a colleague the same surname and the same initial (0.9).
export function nameLikeness(a, b, { person = false } = {}) {
  if (person) {
    const parts = (n) => String(n).toLowerCase().split(/[^\p{L}]+/u).filter(Boolean);
    const [x, y] = [parts(a), parts(b)];
    return x.length >= 2 && y.length >= 2 && x.at(-1) === y.at(-1) && x[0][0] === y[0][0] ? 0.9 : 0;
  }
  const [x, y] = [compact(a), compact(b)];
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  // Inside the other, the more of it the likelier: "azure" in "azure-app-configuration" is a word, not the thing.
  if (short.length >= 4 && long.includes(short)) return 0.5 + 0.4 * (short.length / long.length);
  const [wa, wb] = [new Set(wordsOf(a)), new Set(wordsOf(b))];
  const shared = [...wa].filter((w) => wb.has(w));
  if (!shared.some((w) => w.length >= 3)) return 0;
  return shared.length / new Set([...wa, ...wb]).size;
}

// A region or a stage that only one of the names says makes it an instance, not another name: china-apim is not APIM,
// orders-function-emea not orders-function. A small model folds such pairs despite its prompt, so they are never asked.
const QUALIFIERS = new Set(["china", "emea", "america", "americas", "us", "eu", "dev", "qa", "int", "test", "prod", "staging", "next", "latest", "legacy"]);
export const instanceOf = (a, b) => {
  const [wa, wb] = [new Set(wordsOf(a)), new Set(wordsOf(b))];
  return [...wa].some((w) => !wb.has(w) && QUALIFIERS.has(w)) || [...wb].some((w) => !wa.has(w) && QUALIFIERS.has(w));
};

// The pairs worth asking about, likeliest first: [{ a, b, score }] (entities with a fact, each pair not judged yet).
// vectors: key → the name's embedding (or none).
export function aliasCandidates(entities, { vectors = new Map(), judged = new Set(), limit = PAIRS_PER_CALL } = {}) {
  const free = entities.filter((e) => e.factCount > 0 && FREE.has(e.kind));
  const people = entities.filter((e) => e.factCount > 0 && e.kind === "person");
  const pairs = [];
  const consider = (list, person) => {
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const [a, b] = [list[i].key, list[j].key];
        if (judged.has(pairKey(a, b)) || (!person && instanceOf(nameOf(a), nameOf(b)))) continue;
        const like = nameLikeness(nameOf(a), nameOf(b), { person });
        const va = vectors.get(a), vb = vectors.get(b);
        const sim = !person && va && vb ? cosine(va, vb) : 0;
        if (person ? like >= 0.9 : like >= 0.5 || sim >= NAME_SIM) pairs.push({ a, b, score: Math.max(like, sim) });
      }
    }
  };
  consider(free, false);
  consider(people, true);
  return pairs.sort((x, y) => y.score - x.score).slice(0, limit);
}

export const system = () => `${assistantName()} tags the facts it notes about ${ownerName()}'s work with the things they name — a service, a pipeline, a topic, a colleague. Different models wrote the tags over months, so one thing may go by several names: an abbreviation, a longer or shorter form, another spelling. Two names of one thing split its facts between them. For each pair below, say whether both names mean one and the same thing, and which of the two names it should go by: the one a colleague would recognise first, the fuller one where both are as common.

One thing: whatever is said under either name is said of the very same thing, and would stand under the other name unchanged. Not one thing: something and a part of it; one instance of a kind and the kind, or another instance (China's APIM and APIM — a fact about China's is no fact about every APIM); a service and the repo it is built from; two things that work together. Judge by what the names mean. Facts of each are shown for where the names alone leave it open — but the tags were not written with care: a fact under one name may well be about the other. When unsure, they are different: a wrong merge mixes two things' facts.

Reply with one JSON object and nothing else:
{"pairs": [{"n": <number>, "same": true | false, "name": "a" | "b", "why": "<a few words>"}]}`;

const clip = (s, n) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
// samples: a few of a name's facts (its newest, its oldest).
const SAMPLES = 2;
const someFacts = (key) => { const fs = readMemoriesByEntity(key).map((f) => f.content); return fs.length > SAMPLES ? [fs[0], fs.at(-1)] : fs; };
export function aliasQuestion(pairs, samples = someFacts, counts = new Map()) {
  const one = (key) => `${key} (${counts.get(key) ?? "?"} fact${counts.get(key) === 1 ? "" : "s"}${samples(key).length ? `, e.g. ${samples(key).map((t) => `"${clip(t, 120)}"`).join("; ")}` : ""})`;
  return pairs.map((p, i) => `${i + 1}. a: ${one(p.a)}\n   b: ${one(p.b)}`).join("\n");
}

// One call on a few pairs, carried out: { called, aliased: [[alias, canonical]], judged, usage }.
export async function judgeAliases(pairs, { call = callBrainLlm, counts = new Map(), samples } = {}) {
  if (!pairs.length) return { called: false, aliased: [], judged: 0 };
  const res = await call({
    caller: "entity-aliases", model: fastModel(), systemInstruction: system(),
    question: aliasQuestion(pairs, samples, counts), disableThinking: true,
  });
  const out = { called: true, aliased: [], judged: 0, usage: { tokensIn: res.tokensIn ?? 0, tokensOut: res.tokensOut ?? 0, costUsd: res.costUsd ?? 0 } };
  const answers = Array.isArray(res.json?.pairs) ? res.json.pairs : null;
  if (!answers) throw new Error(`entity aliases: no answer to read (${clip(res.text, 120)})`);
  const done = new Set();
  // A name made an alias earlier in this batch stands for its canonical one (APIM ~ api-mgmt, then api-mgmt ~ …).
  const now = new Map();
  const current = (k) => { while (now.has(k)) k = now.get(k); return k; };
  for (const ans of answers) {
    const p = pairs[(ans?.n ?? 0) - 1];
    if (!p || done.has(ans.n) || typeof ans.same !== "boolean") continue;
    done.add(ans.n);
    recordEntityPair(p.a, p.b, ans.same, clip(ans.why, 200) || null);
    out.judged++;
    if (!ans.same) continue;
    const [canonical, alias] = (ans.name === "a" ? [p.a, p.b] : [p.b, p.a]).map(current);
    if (canonical === alias) continue;
    aliasEntity(alias, canonical, clip(ans.why, 200) || null);
    now.set(alias, canonical);
    out.aliased.push([alias, canonical]);
  }
  return out;
}

// Tags of the wrong kind written before canonicalTags checked them: the repo's key instead.
export function fixEntityKinds(entities = readEntities({ limit: 100_000 }), byIdentity = repoIdentities()) {
  const fixed = [];
  for (const e of entities) {
    if (!FREE.has(e.kind)) continue;
    const right = rightKind(e.key, byIdentity);
    if (right !== e.key) { aliasEntity(e.key, right, `a repo, not a ${e.kind}`); fixed.push([e.key, right]); }
  }
  return fixed;
}

// The names' vectors, kept for the process: a name is embedded once (Voyage); none while Voyage falls back.
const nameVectors = new Map();
export async function vectorsOf(entities) {
  const missing = entities.filter((e) => FREE.has(e.kind) && e.factCount > 0 && !nameVectors.has(e.key));
  for (let i = 0; i < missing.length; i += 128) {
    const batch = missing.slice(i, i + 128);
    const vs = await embed(batch.map((e) => e.name));
    if (vs.some(isLocalVector)) break;
    batch.forEach((e, k) => nameVectors.set(e.key, vs[k]));
  }
  return nameVectors;
}

// One round over the registry: the wrong kinds fixed, then one call on the likeliest pairs. `call`: the model.
export async function aliasRound({ call = callBrainLlm } = {}) {
  const fixed = fixEntityKinds();
  const entities = readEntities({ limit: 100_000 });
  const pairs = aliasCandidates(entities, { vectors: await vectorsOf(entities), judged: judgedEntityPairs() });
  const counts = new Map(entities.map((e) => [e.key, e.factCount]));
  const judged = await judgeAliases(pairs, { call, counts });
  return { fixed, pairs: pairs.length, ...judged };
}
