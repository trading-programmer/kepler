// Persistent semantic long-term memory for Kepler.
// Stores distilled facts (1-2 sentences) with embeddings for retrieval.
// Designed to inject max ~300 tokens of relevant memories per request.

import { embed, cosine, isZeroVector, isLocalVector, voyageHealth } from "../core/embeddings.js";
import { insertMemory, readAllMemories, readMemoriesChangedSince, memoryChangeSeq, pruneMemories, countMemories, bumpMemoryRecalls, archiveMemoriesBulk, setMemoryValidUntil } from "../core/db.js";
import { getConfig } from "../core/config.js";
import { workspaceSetting, repoRoots } from "../core/workspace.js";
import { ownerName, assistantName } from "../core/identity.js";
import { isPluginActive, pluginConfig } from "../core/plugins.js";
import { dispatchChat, fastModel } from "../core/llm.js";
import { listRepos } from "../git/repoRegistry.js";
import { repoAllowed } from "../brain/modules/memorySync/scanner.js";
import { factHasCode, linkFact } from "./atlas/index.js";
import { peopleInText, canonicalEntities } from "./people.js";
import { claudeReserve } from "./claudeReserve.js";

const META_PATTERNS = [
  /^(there are |there is )?(no|zero|0) (important |notable |significant )?(facts?|memories|information|details)/i,
  /nothing (worth|to) (remember|extract|store|note)/i,
  /no (meaningful|important|notable|significant) (facts?|information|details|memories)/i,
  /the (conversation|exchange|message|chat) (is|was|seems|appears) (casual|routine|transient|small talk)/i,
  /^(none|n\/a|not applicable|no facts?)\.?$/i,
  /meta-commentary/i,
  /^I (don'?t|do not|cannot|can'?t) (find|see|extract|identify)/i,
  /^(based on|looking at|reviewing|analyzing) (this|the) (conversation|exchange)/i,
];

// One fact per line of an LLM list: bullets, numbering, check marks and
// markdown bold go ("**X** does Y" would be stored as "*X** does Y", "1. …"
// would keep its number).
export function cleanFactLine(line) {
  return String(line).trim()
    .replace(/^(?:[-•*✓✔]+|\d+[.)])\s*/, "")
    .replace(/\*\*/g, "")
    .replace(/^\*+|\*+$/g, "")
    .trim();
}

function isMetaCommentary(line) {
  return META_PATTERNS.some(re => re.test(line));
}

// All live facts with their embeddings, newest first: read whole once, then only the facts changed since the last read
// (core/db/schema.js memory_changes: SQLite logs every writer's writes, recalls too) — those read again, the deleted
// and archived ones dropped. A read of all of them on each write held the event loop 1–5 s on a PC that pages. Each
// refresh is a new array, as a full read was: a caller holding the last one keeps it as it was.
let _cache = null;
let _cacheSeq = 0;
let _distillQueue = Promise.resolve();
let _distillDepth = 0;

// readAllMemories' order: created_at descending, the later id first on the same moment.
const newestFirst = (a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : b.id - a.id);

function getCache() {
  if (!_cache) {
    _cacheSeq = memoryChangeSeq(); // first: a write between the two reads is read again next time
    _cache = readAllMemories();
  } else if (memoryChangeSeq() !== _cacheSeq) {
    const { to, facts, gone } = readMemoriesChangedSince(_cacheSeq);
    const byId = new Map(_cache.map((m) => [m.id, m]));
    for (const id of gone) byId.delete(id);
    for (const m of facts) byId.set(m.id, m);
    _cache = [...byId.values()].sort(newestFirst);
    _cacheSeq = to;
  }
  return _cache;
}

// The live facts with their vectors, as recall reads them (assistant/factResolution.js finds a new fact's neighbours here).
export const cachedFacts = () => getCache();

// Deterministic entity derivation for distilled facts: ticket keys via
// regex, repo names via the repo registry. LLM-provided entities (session
// miner) are merged on top by the caller.
const TICKET_KEY_RE = /\b[A-Z][A-Z0-9]{1,9}-\d{1,6}\b/g;
// Only keys of these projects are tickets: memory.ticketProjects plus the projects the atlassian plugin follows.
// Everything else shaped like one — VNET-SPOKE-AMS-1441, UTF-8, SHA-256, TCP-8080 — is not. Numbers may be
// zero-padded (a backlog's COCKPIT-03).
const ticketProjects = () => new Set([
  ...(getConfig().memory?.ticketProjects ?? []),
  ...(isPluginActive("atlassian") ? pluginConfig("atlassian").projects ?? [] : []),
].map((p) => String(p).toUpperCase()));
export function ticketKeysIn(text) {
  const projects = ticketProjects();
  return [...new Set((String(text).match(TICKET_KEY_RE) ?? [])
    .filter(k => projects.has(k.split("-")[0])))];
}
// Only the repos in this instance's memory scopes (workspace memoryScopes).
const instanceRepos = () => listRepos().filter(r => !r.worktreeOf && repoAllowed(r));

// The registered repo a Claude Code project folder (~/.claude/projects/<slug>,
// the path with every character but a letter or digit as '-', as Claude Code
// names it: /Users/alex.doe/code/web_app → -Users-alex-doe-code-web-app) is, or
// null: the folder above the repos is none of them (its last segment is no
// repo). A worktree is its repo's.
export function repoOfSlug(slug, repos = listRepos()) {
  const norm = String(slug).toLowerCase();
  const r = repos.find(r => r.path.replace(/[^A-Za-z0-9]/g, "-").toLowerCase() === norm);
  return r ? (r.worktreeOf ?? r.name) : null;
}
// A repo's other spellings that name it in prose like its registered one
// (workspace repoAliases, e.g. {"atlas": ["Atlas"]}: an all-lowercase name
// counts only as code otherwise).
const REPO_ALIASES = workspaceSetting("repoAliases", {});
// A repo name's identity: case and separators aside ("Signal Desk" = signal-desk).
const repoIdentity = (s) => String(s).toLowerCase().replace(/[\s_.-]+/g, "");
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// repos, aliases: the registry's and the workspace's unless a test gives its own.
export function deriveEntities(text, { repos, aliases = REPO_ALIASES } = {}) {
  const out = new Set();
  for (const key of ticketKeysIn(text)) out.add(`ticket:${key}`);
  try {
    const lower = String(text).toLowerCase();
    // In the exact spelling, on word boundaries.
    const said = (s) => new RegExp(`(^|[^A-Za-z0-9])${esc(s)}([^A-Za-z0-9]|$)`).test(text);
    for (const r of repos ?? instanceRepos()) {
      if ((aliases[r.name] ?? []).some(said)) { out.add(`repo:${r.name}`); continue; }
      const name = r.name.toLowerCase();
      if (name.length < 5) continue;
      // Word-boundary match, not substring: prose about "bridges" must not
      // tag the Bridge repo. A compound name matches with any separator or
      // none between its parts — "Signal Desk", "billing_service",
      // "WebApp".
      const re = new RegExp("(^|[^a-z0-9])" + name.split(/[-_.]/).map(esc).join("[\\s_.-]?") + "(s)?([^a-z0-9]|$)", "i");
      // Single dictionary-ish words need an exact hit of the registered
      // spelling ("Kepler", not "kepler.db") or an alias; an all-lowercase one
      // only counts as code — in backticks, as a path segment or next to
      // "repo" — since "the network bridge" is no mention of the bridge repo.
      // Compound names (with a separator) are distinctive enough on their own.
      if (!/[-_.]/.test(name) && name.length < 8) {
        const hit = r.name !== name
          ? said(r.name)
          : new RegExp(`\`${esc(name)}\`|[/\\\\]${esc(name)}([^a-z0-9]|$)|(^|[^a-z0-9])${esc(name)}[/\\\\]|${esc(name)} repo\\b|\\brepo ${esc(name)}\\b`).test(text);
        if (hit) out.add(`repo:${r.name}`);
        continue;
      }
      if (re.test(lower)) out.add(`repo:${r.name}`);
    }
  } catch { /* registry unavailable */ }
  return [...out];
}

// The distillers' own tags, checked before they are stored: a ticket only when
// its key stands in the fact itself (a miner would spread every key of a
// transcript over its facts), a repo only when it is a registered repo of this
// instance — in any spelling of its name or an alias —, person spellings
// resolved to the roster person.
// A repo's identity (any spelling, the workspace's aliases) → its registered name.
const reposByIdentity = (repos, aliases) => {
  const byIdentity = new Map();
  for (const r of repos ?? instanceRepos()) {
    for (const s of [r.name, ...(aliases[r.name] ?? [])]) byIdentity.set(repoIdentity(s), r.name);
  }
  return byIdentity;
};
// A tag of the wrong kind, as the distillers write them: a repo is no service, topic or pipeline (service:web-app), and
// a pull request no pipeline (pipeline:web-app/pull/520) — both are the repo's. The repo's key, else the tag as it is.
export function rightKind(key, byIdentity) {
  const m = /^(service|topic|pipeline):(.+)$/.exec(String(key));
  if (!m) return key;
  const repo = byIdentity.get(repoIdentity(m[2].replace(/\/pulls?\/\d+$/i, "")));
  return repo ? `repo:${repo}` : key;
}
// The registry's repos for rightKind (assistant/entityAliases.js fixes the tags written before).
export const repoIdentities = ({ repos, aliases = REPO_ALIASES } = {}) => reposByIdentity(repos, aliases);

export function canonicalTags(entities, text, { repos, aliases = REPO_ALIASES } = {}) {
  const inText = new Set(ticketKeysIn(text));
  const byIdentity = reposByIdentity(repos, aliases);
  const out = [];
  for (const raw of canonicalEntities(entities)) {
    const key = rightKind(String(raw).trim(), byIdentity);
    const ticket = /^ticket:(.+)$/i.exec(key);
    if (ticket) { if (inText.has(ticket[1].toUpperCase())) out.push(`ticket:${ticket[1].toUpperCase()}`); continue; }
    const repo = /^repo:(.+)$/i.exec(key);
    if (repo) { const name = byIdentity.get(repoIdentity(repo[1])); if (name) out.push(`repo:${name}`); continue; }
    out.push(key);
  }
  return [...new Set(out)];
}

// Facts that differ in a number/date or in a negation are not duplicates, even
// when their embeddings nearly match ("planned 2026-10-01" vs "... 2026-10-15",
// "X is enabled" vs "X is not enabled") — folding would drop one side.
const NEGATION_RE = /\b(?:not|nicht|kein\w*|never|nie|niemals|no)\b|n't\b/gi;
export function factSignature(text) {
  const digits = (text.match(/\d+/g) ?? []).join(" ");
  const negations = (text.match(NEGATION_RE) ?? [])
    .map(n => /^kein/i.test(n) ? "kein" : /n't$/i.test(n) ? "not" : n.toLowerCase())
    .sort()
    .join(" ");
  return `${digits}|${negations}`;
}

// supersedes(memory): a near-duplicate it says yes to is archived once the new fact is stored, instead of stopping it.
// validDays: how long the fact holds (a mail's news, an on-call verdict), then the hygiene lets it go.
export async function addMemory(text, sourceContext, cachedMemories, { source = 'chat', entities = [], supersedes = null, validDays = null } = {}) {
  if (!text || typeof text !== "string" || !text.trim()) return null;
  const trimmed = text.trim();
  const [vector] = await embed(trimmed);

  if (isZeroVector(vector)) {
    console.warn(`[memory] skipped store (zero-vector embedding, API likely failed): "${trimmed.slice(0, 60)}"`);
    return null;
  }
  // A local fallback vector would be stored blind and makes the dedup below
  // compare across two vector spaces. Callers retry — the session miner
  // re-mines the transcript on its next cycle.
  if (isLocalVector(vector)) throw new Error("Embedding provider unavailable — fact not stored");

  // Dedup: skip if a near-identical memory already exists
  const config = getConfig();
  // From 0.86, as the hygiene folds (knowledgeHygiene.js NEAR_DUP): just below it, pairs are still two statements.
  const dedupThreshold = config.memory?.dedupThreshold ?? 0.86;
  const existing = cachedMemories ?? getCache();
  let bestScore = 0;
  const superseded = [];
  const signature = factSignature(trimmed);
  for (const m of existing) {
    const score = cosine(vector, m.embedding);
    if (score > bestScore) bestScore = score;
    // Supersede stays on cosine alone: an on-call answer carries its round's date, so it would never replace the
    // earlier lesson of another day.
    if (score >= dedupThreshold && supersedes?.(m)) { superseded.push(m.id); continue; }
    // Another number or a negation is another fact, as in the hygiene (a new date is no duplicate of the old one).
    if (score >= dedupThreshold && factSignature(m.content) === signature) {
      console.log(`[memory] skipped duplicate (score=${score.toFixed(3)}): "${trimmed.slice(0, 60)}"`);
      return null;
    }
  }

  // A fact that names a ticket, repo or colleague is tagged with it (the
  // distiller's own tags are checked, canonicalTags); the atlas links it to the
  // code it names.
  const tagged = [...new Set([...canonicalTags(entities, trimmed), ...deriveEntities(trimmed), ...peopleInText(trimmed)])];
  const result = insertMemory({ content: trimmed, embedding: vector, sourceContext, source, entities: tagged });
  if (result) linkFact({ id: Number(result.lastInsertRowid), content: trimmed, entities: tagged, source });
  if (_cache && result) {
    _cache.push({ id: result.lastInsertRowid, content: trimmed, embedding: vector, sourceContext, source, createdAt: new Date().toISOString() });
  }
  if (result && validDays) setMemoryValidUntil(Number(result.lastInsertRowid), new Date(Date.now() + validDays * 86_400_000).toISOString());
  if (result && superseded.length) {
    archiveMemoriesBulk(superseded, `Superseded by #${result.lastInsertRowid}`);
  }
  // Resolved against the net after it is written (assistant/factResolution.js): what says the same folded, what it makes
  // history superseded. Never awaited — the writer goes on.
  if (result) {
    const id = Number(result.lastInsertRowid);
    import("./factResolution.js").then((m) => m.queueResolution(id)).catch((e) => console.warn(`[memory] #${id} not queued for resolution: ${e.message}`));
  }
  return result;
}

// What a colleague's turn (Teams) may recall: work knowledge only — session facts
// anchored to a work ticket, repo or code the atlas links them to, and Claude Code
// notes of the "work" scope or a work repo's project. Work repos are the ones under
// the workspace's colleagueRepoRoots (default: every repo root). Personal and
// private-project facts and anything tagged with a person stay on the owner's
// channels. Deliberately conservative: a work fact that names a colleague is
// lost to colleague replies, a personal one never leaks.
const normPath = (p) => String(p).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
const workRoots = () => workspaceSetting("colleagueRepoRoots", repoRoots()).map(normPath);
let _workRepos = null;
let _workReposFrom = null;
function workRepoNames() {
  const repos = listRepos(); // cached array — rebuild the set only when it changes
  if (repos !== _workReposFrom) {
    _workReposFrom = repos;
    const roots = workRoots();
    _workRepos = new Set(repos.filter(r => roots.some(root => normPath(r.path).startsWith(`${root}/`))).map(r => r.name.toLowerCase()));
  }
  return _workRepos;
}
// A Claude Code project note of a folder under a work root: its scope is the folder's slug (separators as '-').
const isWorkScope = (scope) => {
  const s = String(scope ?? "").toLowerCase();
  return s === "work" || workRoots().some(root => s.startsWith(`project:${root.replace(/[:/]/g, "-")}-`));
};
export function shareableWithColleagues(m) {
  let tags;
  try { tags = JSON.parse(m.entities ?? "[]") ?? []; } catch { return false; }
  if (tags.some(k => k.startsWith("person:"))) return false;
  if (m.source === "claude-code") return isWorkScope(m.scope);
  if (m.source !== "session") return false;
  const repos = tags.filter(k => k.startsWith("repo:")).map(k => k.slice(5).toLowerCase());
  if (repos.some(r => !workRepoNames().has(r))) return false;
  return repos.length > 0 || tags.some(k => k.startsWith("ticket:")) || factHasCode(m.id);
}

// countRecall: false for browsing (the atlas history) — only real recalls
// should reinforce a fact. filter: which cached facts may be returned at all
// (shareableWithColleagues for Teams turns).
export async function searchMemories(queryText, topK, threshold, { countRecall = true, filter = null } = {}) {
  if (!queryText || typeof queryText !== "string" || !queryText.trim()) return [];
  const config = getConfig();
  const minScore = threshold ?? config.memory?.similarityThreshold ?? 0.35;
  const k = topK ?? config.memory?.topK ?? 5;

  const allMemories = getCache();
  if (!allMemories.length) return [];

  const [qEmb] = await embed(queryText.trim());

  if (isZeroVector(qEmb)) {
    console.warn('[memory] search aborted (zero-vector query embedding, API likely failed)');
    return [];
  }

  const halfLife = config.memory?.recencyHalfLifeDays ?? 14;
  const rWeight = config.memory?.recencyWeight ?? 0.2;
  const now = Date.now();
  const nowIso = new Date(now).toISOString();

  // Recall reinforcement (mem0-style): facts that keep getting retrieved rank
  // up to 1.5x, facts nobody has touched for months sink toward 0.7x. Fresh
  // facts (<14d) and protected ones stay neutral so nothing is buried before
  // it had a chance — and pinned facts never decay. A confirmed fact (a source
  // or the owner, assistant/factChecks.js) never sinks below neutral.
  const recallFactor = (m) => {
    if (m.protected) return 1;
    const floor = m.confirmedAt ? 1 : 0.7;
    const ageDays = (now - new Date(m.createdAt).getTime()) / 86_400_000;
    if (ageDays < 14) return 1;
    if (!m.lastRecalledAt) return Math.max(floor, 1 - ageDays / 400);
    const sinceRecall = (now - new Date(m.lastRecalledAt).getTime()) / 86_400_000;
    const boost = 1 + Math.min(0.5, (m.recallCount ?? 0) * 0.08);
    return Math.max(floor, Math.min(1.5, boost * Math.pow(0.5, sinceRecall / 45) + 0.7 * (1 - Math.pow(0.5, sinceRecall / 45))));
  };

  const hits = allMemories
    .filter(m => !m.validUntil || m.validUntil > nowIso) // expired temporal facts are invisible
    .filter(m => !filter || filter(m))
    .map(m => {
      const similarity = cosine(qEmb, m.embedding);
      const ageDays = (now - new Date(m.createdAt).getTime()) / 86_400_000;
      const recency = Math.pow(0.5, ageDays / halfLife);
      const score = ((1 - rWeight) * similarity + rWeight * recency) * recallFactor(m);
      return { id: m.id, content: m.content, score, similarity, recency, createdAt: m.createdAt, sourceContext: m.sourceContext };
    })
    .filter(m => m.similarity >= minScore)
    .sort((a, b) => b.score - a.score)
    .slice(0, k);

  if (hits.length && countRecall) {
    try { bumpMemoryRecalls(hits.map(h => h.id)); } catch { /* stats only */ }
    for (const h of hits) {
      const cached = allMemories.find(m => m.id === h.id);
      if (cached) { cached.recallCount = (cached.recallCount ?? 0) + 1; cached.lastRecalledAt = nowIso; }
    }
  }
  return hits;
}

// Cosine similarity of a query to the given facts — the relevance gate for
// associative recall (assistant/activation.js). One embedding call; the fact
// vectors come from the cache. null when the embedding API failed.
export async function similarityToQuery(queryText, ids) {
  const fallbacksBefore = voyageHealth.fallbackUses;
  const [q] = await embed(String(queryText).trim());
  // A local fallback vector (Voyage down or rate-limited) lives in another
  // space than the stored Voyage vectors — its cosines are noise.
  if (isZeroVector(q) || voyageHealth.fallbackUses > fallbacksBefore) return null;
  const want = new Set(ids);
  return new Map(getCache().filter(m => want.has(m.id)).map(m => [m.id, cosine(q, m.embedding)]));
}

export function pruneOldMemories() {
  const config = getConfig();
  const maxCount = config.memory?.maxMemories ?? 500;
  return pruneMemories(maxCount);
}

const NO_OP_WORDS = new Set([
  'ok', 'okay', 'yes', 'no', 'yep', 'nope', 'ja', 'nein', 'jo', 'nö',
  'danke', 'thanks', 'thx', 'ty', 'k', 'kk', 'cool', 'nice', 'sure',
  'alright', 'gut', 'passt', 'top', 'super', 'perfect', 'done', 'noted',
  'ack', 'lol', 'haha', 'hmm', 'ah', 'oh', 'hi', 'hey', 'hello', 'hallo',
  'bye', 'ciao', 'moin',
]);

const RE_EMOJI_ONLY = /^[\p{Emoji_Presentation}\p{Extended_Pictographic}\s]+$/u;
const RE_REPEATED_CHAR = /^(.)\1*$/;
const RE_LAUGH_FILLER = /^(ha|he|lo){2,}$/i;
const RE_PUNCTUATION_ONLY = /^[.!?]+$/;

export function shouldDistill(userMessage) {
  if (!userMessage || typeof userMessage !== 'string') return false;
  const trimmed = userMessage.trim();
  if (trimmed.length === 0) return false;
  if (trimmed.length <= 3) return false;
  if (RE_EMOJI_ONLY.test(trimmed)) return false;
  const lower = trimmed.toLowerCase();
  if (NO_OP_WORDS.has(lower)) return false;
  if (RE_REPEATED_CHAR.test(trimmed)) return false;
  if (RE_LAUGH_FILLER.test(trimmed) || RE_PUNCTUATION_ONLY.test(trimmed)) return false;
  return true;
}

async function _distillMemoriesInner(userMessage, assistantReply, sourceContext, senderInfo) {
  if (!userMessage?.trim() || !assistantReply?.trim()) return;
  if (!shouldDistill(userMessage)) {
    console.log(`[memory] skipped distillation (no-op): "${userMessage.trim().slice(0, 40)}"`);
    return;
  }

  const owner = ownerName(), assistant = assistantName();
  const sender = senderInfo?.name || owner;
  const senderLabel = senderInfo?.role ? `${sender} (${senderInfo.role})` : sender;

  const config = getConfig();
  const uSlice = userMessage.slice(0, 500);
  const aSlice = assistantReply.slice(0, 500);

  // Pre-fetch relevant existing memories to avoid extracting duplicates
  let existingMemoriesSection = "";
  try {
    const existingMems = await searchMemories(userMessage, 10, 0.25, { countRecall: false });
    if (existingMems.length > 0) {
      const lines = existingMems.map(m => `- ${m.content}`).join("\n");
      existingMemoriesSection = `\n=== ALREADY KNOWN FACTS ===\n${lines}\n=== END ALREADY KNOWN FACTS ===\nDo NOT extract facts that overlap with or are redundant with the above.\n`;
    }
  } catch (err) {
    console.warn("[memory] pre-fetch for distillation failed, continuing without context:", err.message);
  }

  const prompt = `The message was sent by ${senderLabel}.
User message: "${uSlice}"
${assistant} reply: "${aSlice}"
${existingMemoriesSection}`;

  const systemInstruction = `You extract concise factual memories from conversations. Be extremely selective — most exchanges have nothing worth remembering. Output NONE or 1-2 short factual sentences, one per line. If nothing is worth remembering, respond with exactly NONE — never explain why.

Your ENTIRE response must be either the single word NONE, or 1-2 factual sentences (one per line). No other text, no explanations, no meta-commentary.

Extract 0-2 important facts worth remembering long-term from this exchange. Focus ONLY on:
- Factual statements or decisions ${owner} made
- Preferences or opinions ${owner} expressed
- Project decisions, deadlines, or commitments
- Technical choices or architecture decisions

Do NOT extract:
- Greetings, small talk, or transient status updates
- Things ${assistant} said (only extract what ${owner} said/decided)
- Anything vague or conversational
- Meta-commentary about the conversation (e.g. "nothing worth remembering", "no facts to extract")

If nothing is worth remembering, respond with exactly: NONE
Otherwise respond with one fact per line (max 2 lines). Each fact must be a complete, self-contained sentence under 30 words.

=== EXAMPLES ===
GOOD: "${owner} decided to use PostgreSQL instead of CosmosDB for the new service."
GOOD: "${owner}'s vacation is scheduled for July 14-25."
GOOD: NONE
BAD: "There are no important facts in this exchange." (this is meta-commentary, say NONE instead)
BAD: "The conversation is casual small talk." (this is meta-commentary, say NONE instead)`;

  try {
    const { text } = await dispatchChat({
      useCase: 'chat',
      question: prompt,
      systemInstruction,
      claudeContext: {
        model: fastModel(config),
        maxTurns: 1,
      },
    });

    if (!text || text.trim().toUpperCase() === "NONE") return;

    const facts = text
      .split("\n")
      .map(cleanFactLine)
      .filter(l => l && l.length > 5 && l.length < 200 && l.toUpperCase() !== "NONE")
      .filter(l => {
        if (isMetaCommentary(l)) {
          console.log(`[memory] rejected meta-commentary: "${l.slice(0, 80)}"`);
          return false;
        }
        return true;
      });

    // Pre-fetch all memories once for dedup across all addMemory calls
    const cachedMems = getCache();

    let storedCount = 0;
    for (const fact of facts.slice(0, 2)) {
      const stored = await addMemory(fact, sourceContext, cachedMems, { entities: deriveEntities(fact) });
      if (stored) {
        storedCount++;
        console.log(`[memory] stored: "${fact}"`);
      }
    }

    // Auto-prune if we exceeded the limit
    if (storedCount > 0) pruneOldMemories();
  } catch (e) {
    console.warn("[memory] distillation failed:", e.message);
  }
}

export function distillMemories(userMessage, assistantReply, sourceContext, senderInfo) {
  // Claude in reserve (assistant/claudeReserve.js): what a chat left to remember waits for no one — it is let go.
  if (claudeReserve()) return Promise.resolve();
  _distillDepth++;
  if (_distillDepth > 1) {
    console.log(`[memory] distillation queued (depth: ${_distillDepth})`);
  }
  let release;
  const prev = _distillQueue;
  _distillQueue = new Promise(r => { release = r; });
  // Return the queued promise so callers CAN await if they want (but don't have to)
  return prev.then(() => _distillMemoriesInner(userMessage, assistantReply, sourceContext, senderInfo))
    .catch(e => console.warn('[memory] queued distillation failed:', e.message))
    .finally(() => { _distillDepth--; release(); });
}
