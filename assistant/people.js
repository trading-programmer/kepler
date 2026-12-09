// assistant/people.js — which colleague a fact is about.
//
// Person entities carry whatever name the distilling LLM wrote, so one colleague
// would end up as several thin nodes (person:Chris, person:Christopher) and most
// facts naming them carry no tag at all. The roster fixes the spelling: every
// Teams sender when the teams plugin is active, else every git author, plus
// person entities that already carry a full name ("First Last"). Any spelling of
// a roster person resolves to person:<Full Name>:
//   - the full name, diacritics ignored ("Gunter" = "Günter")
//   - the first name, if no other roster person shares it
//   - a capitalised short form of exactly one first name: 5+ letters that cut
//     off at least 3 ("Chris" → Christopher; "Daniel" is not Daniela, it is
//     another name)
// The owner (core/identity.js isOwner) is never on the roster, their own name
// never resolves as a prefix of a longer one, and person tags on them are
// dropped: the owner is in nearly every fact, so the tag says nothing.

import {
  readTeamsAuthors, readGitAuthors, readEntities, readAllMemories, setMemoryEntities, touchEntities, deleteEntity, recountEntityFacts,
} from "../core/db.js";
import { ownerUserId } from "../core/auth.js";
import { ownerName, isOwner } from "../core/identity.js";
import { isPluginActive } from "../core/plugins.js";

const TTL_MS = 10 * 60_000;
const MIN_PREFIX = 5;
const MIN_CUT = 3;

const norm = (s) => String(s).normalize("NFD").replace(/\p{M}/gu, "").replace(/ł/g, "l").replace(/Ł/g, "L").replace(/ß/g, "ss").toLowerCase();
// A name as the roster compares names: case and diacritics aside ("Gędźba" = "gedzba").
export const foldName = norm;
const words = (s) => String(s).trim().split(/\s+/).filter(Boolean);
// A directory name as some tenants spell it, "Last First, DEPT" ("Weber Jonas, ENG-42"), as the roster spells everyone:
// "First Last" — else it would be a colleague of its own beside the first name.
const asFirstLast = (s) => {
  const m = /^([^,]+),\s*[A-Z0-9][A-Z0-9-]*$/.exec(String(s).trim());
  if (!m) return String(s).trim();
  const ws = words(m[1]);
  return ws.length >= 2 ? [ws.at(-1), ...ws.slice(0, -1)].join(" ") : m[1].trim();
};

let roster = null;
let builtAt = 0;

// Automation that commits under a name of its own ("github-actions[bot]", "Renovate Bot").
const BOT = /\[bot\]|\bbot\b|^(github-actions|dependabot|renovate)\b/i;

// The names the roster learns from: Teams senders where the teams plugin runs, else the git authors.
function sourceNames() {
  if (isPluginActive("teams")) {
    const myId = ownerUserId();
    return readTeamsAuthors().map((a) => ({ name: asFirstLast(a.author), own: !!myId && a.authorId === myId }));
  }
  return readGitAuthors()
    .filter((a) => !BOT.test(a.author) && !BOT.test(a.authorEmail ?? ""))
    .map((a) => ({ name: asFirstLast(a.author), own: false }));
}

function build() {
  // The owner's own name, plus every name a source gives them (their Teams display name, an alias in Settings).
  const owner = new Set(words(ownerName()).map(norm));
  const display = new Map(); // normalised full name → display name
  for (const { name, own } of sourceNames()) {
    if (own || isOwner(name) || norm(name) === norm(ownerName())) { for (const w of words(name)) owner.add(norm(w)); continue; }
    if (words(name).length >= 2) display.set(norm(name), name);
  }
  for (const e of readEntities({ kind: "person", limit: 2000 })) {
    const name = asFirstLast(e.name), ws = words(name);
    if (ws.length >= 2 && !owner.has(norm(ws[0])) && !display.has(norm(name))) display.set(norm(name), name);
  }
  const people = [...display].map(([full, name]) => ({ key: `person:${name}`, full, first: full.split(" ")[0] }));
  const byFirst = new Map();
  for (const p of people) byFirst.set(p.first, byFirst.has(p.first) ? null : p.key); // null = shared first name
  return {
    owner,
    people,
    byFull: new Map(people.map((p) => [p.full, p.key])),
    byFirst,
    maxWords: Math.max(0, ...people.map((p) => p.full.split(" ").length)),
  };
}

function current() {
  if (!roster || Date.now() - builtAt > TTL_MS) { roster = build(); builtAt = Date.now(); }
  return roster;
}

// Canonical person keys of the roster people a text names.
export function peopleInText(text) {
  const r = current();
  if (!text || !r.people.length) return [];
  const toks = [...String(text).matchAll(/\p{L}+/gu)].map((m) => ({ raw: m[0], n: norm(m[0]) }));
  const found = new Set();
  for (let i = 0; i < toks.length; i++) {
    let len = Math.min(r.maxWords, toks.length - i);
    for (; len >= 2; len--) {
      const key = r.byFull.get(toks.slice(i, i + len).map((t) => t.n).join(" "));
      if (key) { found.add(key); break; }
    }
    if (len >= 2) { i += len - 1; continue; }
    const t = toks[i];
    // Names are capitalised; the owner's own name is never a colleague.
    if (!/^\p{Lu}/u.test(t.raw) || r.owner.has(t.n)) continue;
    if (r.byFirst.has(t.n)) {
      if (r.byFirst.get(t.n)) found.add(r.byFirst.get(t.n));
      continue;
    }
    if (t.n.length < MIN_PREFIX) continue;
    const prefixOf = r.people.filter((p) => p.first.startsWith(t.n) && p.first.length - t.n.length >= MIN_CUT);
    if (prefixOf.length === 1) found.add(prefixOf[0].key);
  }
  return [...found];
}

// The roster's full names, the owner never among them (the swarm's deny list takes each first and last name on its own:
// peopleInText resolves no first name two colleagues share).
export const rosterNames = () => current().people.map((p) => p.key.slice("person:".length));

// person:<any spelling> → the roster person's key; everything else unchanged.
export function canonicalPersonKey(key) {
  const m = /^person:(.+)$/.exec(String(key));
  if (!m) return key;
  const hits = peopleInText(m[1]);
  return hits.length === 1 ? hits[0] : key;
}

// The owner by any spelling of their name (the atlas skips the owner's commits as a colleague's).
export const isOwnerName = (name) => current().owner.has(norm(words(name)[0] ?? ""));
const isOwnerKey = (key) => {
  const m = /^person:(.+)$/.exec(String(key));
  return !!m && isOwnerName(m[1]);
};

export function canonicalEntities(keys) {
  return [...new Set((keys ?? []).filter((k) => !isOwnerKey(k)).map(canonicalPersonKey))];
}

// Canonicalises the person tags of the active facts, adds the roster people a
// fact names and drops the entity rows of spellings that merged into a roster
// person. Once after startup, then in the daily hygiene (the roster grows with
// every new contact). Never removes a colleague from a fact — only tags on the
// owner go.
export function linkMemoriesToPeople() {
  roster = null;
  let linked = 0;
  for (const m of readAllMemories()) {
    let have;
    try { have = JSON.parse(m.entities ?? "[]") ?? []; } catch { continue; }
    const next = canonicalEntities(have);
    for (const k of peopleInText(m.content)) if (!next.includes(k)) next.push(k);
    if (next.length === have.length && next.every((k, i) => k === have[i])) continue;
    setMemoryEntities(m.id, next);
    touchEntities(next.filter((k) => !have.includes(k)));
    linked++;
  }
  let merged = 0;
  for (const e of readEntities({ kind: "person", limit: 2000 })) {
    if (isOwnerKey(e.key) || canonicalPersonKey(e.key) !== e.key) merged += deleteEntity(e.key);
  }
  recountEntityFacts();
  return { linked, merged };
}
