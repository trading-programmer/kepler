// assistant/tools/knowledge.js — recall, entities, insights and the atlas lookups.

import { z } from "zod";
import { formatProfileAbout } from "../profiles.js";
import { readMemoriesForRange, readGitEventsForRange, readEmbeddingsForRange, searchEntities, readMemoriesByEntity } from "../../core/db.js";
import { dispatchChat, fastModel } from "../../core/llm.js";
import { getConfig } from "../../core/config.js";
import { assistantName, ownerName, languageName } from "../../core/identity.js";
import { formatLocalIsoDate } from "../../core/localTime.js";
import { voyageHealth } from "../../core/embeddings.js";
import { searchMemories, addMemory, deriveEntities, shareableWithColleagues } from "../memoryStore.js";
import { graphReady, seedsFromText, seedsFromFacts, associate, formatRelated } from "../activation.js";
import { peopleInText } from "../people.js";
import { searchAtlas, nodeRecord, formatNode, changesWith, codeOf, clustersOf, atlasHasPath, ATLAS_REPOS } from "../atlas/index.js";
import { excerptFor, notCovered } from "../../mcp/knowledgeTools.mjs";
import { turn } from "./turn.js";

async function handleRecallMemory({ query, topK = 5 }) {
  if (!query || typeof query !== 'string' || !query.trim()) {
    return 'Error: query is required.';
  }
  const q = query.trim();

  // recallMemory also serves Teams colleagues. Their turns get work facts only
  // (shareableWithColleagues) — no named-entity block (lookupEntity territory,
  // ownerOnly) and no associations, which would walk from a work fact to
  // whatever personal fact shares a tag with it.
  let memories = [];
  try {
    memories = await searchMemories(q, topK, undefined, turn.forOwner ? {} : { filter: shareableWithColleagues });
  } catch (e) {
    return `Memory search failed: ${e.message}`;
  }

  const rateLimited = voyageHealth.rateLimitedUntil > Date.now();
  const shown = new Set(memories.map(m => m.id));
  const named = turn.forOwner ? namedEntityFacts(`${turn.question ?? ''}\n${q}`, shown) : [];

  if (!memories.length && !named.length) {
    const note = rateLimited ? ' (embedding API rate-limited; lexical fallback active.)' : '';
    return `No matching memories for "${q.slice(0, 80)}".${note}`;
  }

  const lines = [];
  if (memories.length) lines.push('## Recalled memories', '');
  for (const m of memories) {
    const date = m.createdAt ? `[${m.createdAt.slice(0, 10)}] ` : '';
    lines.push(`- ${date}${excerptFor(m.content, `${turn.question ?? ''} ${q}`)}`);
  }
  if (rateLimited) {
    lines.push('', '_(Embedding API rate-limited; results from local lexical fallback — accuracy may be reduced.)_');
  }
  for (const n of named) {
    lines.push('', `## Linked to ${n.name}`, '');
    if (n.profile) lines.push(n.profile, '');
    for (const f of n.facts) lines.push(`- [${String(f.createdAt).slice(0, 10)}] ${f.content.length > NAMED_FACT_CHARS ? f.content.slice(0, NAMED_FACT_CHARS) + '…' : f.content}`);
  }
  // What belongs to the hits without sounding like the query: the entities
  // the query names and the top hits carry, spread through the knowledge net.
  if (!turn.forOwner) return lines.join('\n');
  await graphReady();
  const seeds = [...new Set([...seedsFromText(q), ...seedsFromFacts(memories.slice(0, 3).map(m => m.id))])];
  const related = await associate({ query: turn.question ?? q, seeds, exclude: shown, limit: 3 });
  if (related.length) lines.push('', formatRelated(related));
  return lines.join('\n');
}

// A colleague or ticket the question names outright brings its linked facts (and a colleague's contact profile),
// whatever the semantic search found: a bare name carries no meaning an embedding could match ("What do you know about
// Sam?").
const NAMED_ENTITIES = 2;
const NAMED_FACTS = 12;
const NAMED_FACT_CHARS = 400;
function namedEntityFacts(text, shown) {
  const keys = [...peopleInText(text), ...deriveEntities(text).filter(k => k.startsWith('ticket:'))].slice(0, NAMED_ENTITIES);
  return keys.map(key => {
    const name = key.replace(/^[a-z]+:/, '');
    const facts = readMemoriesByEntity(key).filter(f => !shown.has(f.id)).slice(0, NAMED_FACTS);
    for (const f of facts) shown.add(f.id);
    return { name, profile: key.startsWith('person:') ? formatProfileAbout(name) : '', facts };
  }).filter(n => n.facts.length || n.profile);
}

// The end recallPast reads up to, not including: a "to" without a time is that whole day — from=to=2026-10-01 read
// nothing, and to=2026-10-31 left the 31st out.
export const untilOf = (to) => (/^\d{4}-\d{2}-\d{2}$/.test(to) ? new Date(Date.parse(`${to}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10) : to);

async function handleRecallPast(args) {
  // Parse date range
  let from, to;
  if (args.from && args.to) {
    from = args.from;
    to = args.to;
  } else if (args.around) {
    const center = new Date(args.around);
    if (isNaN(center.getTime())) return 'Error: Invalid date. Use ISO format like 2025-04-24.';
    from = new Date(center.getTime() - 3 * 86400000).toISOString();
    to = new Date(center.getTime() + 4 * 86400000).toISOString();
  } else {
    return 'Error: Provide either "around" (single date) or "from"+"to" (range).';
  }

  // Gather data from 3 sources
  const until = untilOf(to);
  const gitEvents = readGitEventsForRange(from, until, 30);
  const memories = readMemoriesForRange(from, until, 20);
  const teamsRaw = readEmbeddingsForRange(from, until);
  // Cap Teams messages
  const teamsMessages = teamsRaw.slice(0, 20);

  const totalItems = gitEvents.length + memories.length + teamsMessages.length;
  if (totalItems === 0) return `No activity found between ${from.slice(0,10)} and ${to.slice(0,10)}.`;

  // Build context for narration
  let context = `## Activity from ${from.slice(0,10)} to ${to.slice(0,10)}\n\n`;

  if (gitEvents.length) {
    context += `### Git commits (${gitEvents.length})\n`;
    for (const e of gitEvents) {
      context += `- [${formatLocalIsoDate(e.ts)}] ${e.repo}: ${e.subject} (+${e.insertions}/-${e.deletions})\n`;
    }
    context += '\n';
  }

  if (memories.length) {
    context += `### Memories (${memories.length})\n`;
    for (const m of memories) {
      context += `- [${m.createdAt.slice(0,10)}] ${m.content}\n`;
    }
    context += '\n';
  }

  if (teamsMessages.length) {
    context += `### Teams messages (${teamsMessages.length})\n`;
    for (const t of teamsMessages) {
      context += `- [${t.timestamp?.slice(0,10) ?? '?'}] ${t.author ?? '?'}: ${t.text.slice(0, 200)}\n`;
    }
    context += '\n';
  }

  // Narrated by the fast model.
  const narratePrompt = `You are ${assistantName()}, ${ownerName()}'s personal assistant. Summarize the following activity log into a concise, vivid narrative addressed to ${ownerName()}. Focus on what they were working on, key themes, and notable events. Be brief (3-8 sentences). Answer in ${languageName()}.\n\n${context}`;

  try {
    // A question, as dispatchChat takes it (it has no `messages` parameter).
    const result = await dispatchChat({
      useCase: 'chat',
      question: narratePrompt,
      caller: 'recallPast',
      claudeContext: { model: fastModel(), maxTurns: 1 },
    });
    const summary = typeof result === 'string' ? result : result?.text ?? result?.content ?? JSON.stringify(result);
    return `**${from.slice(0,10)} → ${to.slice(0,10)}**\n\n${summary}\n\n---\n_Sources: ${gitEvents.length} commits, ${memories.length} memories, ${teamsMessages.length} Teams messages_`;
  } catch (err) {
    // Fallback: return raw data without narration
    return context + `\n_LLM narration failed (${err.message}), showing raw data above._`;
  }
}

export default [
  {
    name: 'recallMemory',
    fastLane: true,
    description: "Search the owner's long-term memory store (chat-distilled facts + curated Claude Code knowledge + facts mined from their coding sessions) by semantic similarity. Call this whenever the question references something the owner might have said, decided, prefers, knows, or experienced. Use a focused natural-language query — the same words the user used, or a paraphrase that captures the topic. Skip for chitchat/casual replies. Examples that warrant a recall: 'when was my dentist appointment', 'what did I decide about PostgreSQL', 'what did I say about Sam', 'my preferences for X'. Returns up to 5 memories ranked by relevance. Falls back to lexical search when the embedding API is unavailable. For questions about a SPECIFIC repo, ticket, person or pipeline, prefer lookupEntity — it returns ALL facts linked to that entity, not just semantic neighbors.",
    schema: {
      query: z.string().describe("Natural-language search query, e.g. 'dentist appointment' or 'PostgreSQL decision'"),
      topK: z.number().int().min(1).max(20).optional().describe('Max results (default 5)'),
    },
    jsonSchema: {
      query: { type: 'string' },
      topK: { type: 'integer', minimum: 1, maximum: 20 },
    },
    required: ['query'],
    handler: handleRecallMemory,
    dashboardOnly: false,
    condition: () => true,
  },
  {
    name: 'recordInsight',
    description: "File a CONCLUSION back into the knowledge net. Use this after you worked something out across several facts that was not written down anywhere before: a root cause you pieced together, a connection between two areas, a decision and its reason, a resolved contradiction. Do NOT use it for single facts (those already get distilled), for restating something you just read from the net, or for anything speculative. One insight = one durable sentence or two, self-contained, understandable in six months without this conversation. Insights become searchable knowledge and link the entities they mention.",
    schema: {
      insight: z.string().describe('The conclusion, self-contained, 1-2 sentences, no "as discussed" references'),
      entities: z.array(z.string()).optional().describe("Extra entity keys this connects, e.g. ['ticket:PROJ-123','repo:billing-service']"),
    },
    jsonSchema: {
      insight: { type: 'string', description: 'The conclusion, self-contained, 1-2 sentences' },
      entities: { type: 'array', items: { type: 'string' }, description: 'Extra entity keys this connects' },
    },
    required: ['insight'],
    handler: async ({ insight, entities }) => {
      const text = String(insight ?? '').trim();
      if (text.length < 25) return 'Insight too short to be useful — write a self-contained sentence.';
      const keys = [...new Set([...(deriveEntities(text) ?? []), ...(entities ?? []).filter(k => /^[a-z]+:.+/.test(k))])];
      const stored = await addMemory(text, { kind: 'insight', context: 'synthesised in conversation' }, null, { source: 'insight', entities: keys });
      if (!stored) return 'Not filed — the net already holds an equivalent insight (or embedding failed).';
      return `Insight filed and linked to: ${keys.length ? keys.join(', ') : '(no entities matched)'}.`;
    },
    ownerOnly: true,
    dashboardOnly: false,
    condition: () => true,
  },
  {
    name: 'atlasLookup',
    description: "Where something lives in the owner's repos and how it connects — the atlas, learned from the code's history and wiring. Per hit: what it is, the part of the system it belongs to, what usually changes with it, what it references, the tickets and people that changed it, and what happened around it. Use it first for 'where is …', 'which module / which repo …', 'how does X relate to Y', 'who knows X', before searching the repos. Query by name, path or topic ('payment gateway', 'API gateway', 'InvoiceController', 'deploy workflow').",
    schema: {
      query: z.string().describe("Component, path or topic, e.g. 'payment gateway', 'retry_settings', 'Invoice service'"),
      repo: z.string().optional().describe("Limit to one repo, e.g. 'infra'"),
    },
    jsonSchema: { query: { type: 'string' }, repo: { type: 'string' } },
    required: ['query'],
    handler: async ({ query, repo }) => {
      // A repo or files the atlas does not cover: said so, not the nearest units of its repos.
      const miss = notCovered(query, { repo, repos: ATLAS_REPOS, hasPath: atlasHasPath });
      if (miss) return `${miss}. The atlas covers ${ATLAS_REPOS.join(", ")} — search the repos (findRepoFiles, grepRepo).`;
      const hits = searchAtlas(query, { repo, limit: 5 });
      if (!hits.length) return `Nothing in the atlas for "${query}" — search the repos (findRepoFiles, grepRepo).`;
      const records = hits.map(nodeRecord);
      // What happened around the top hits beyond their own facts: what the
      // knowledge net ties to them (incidents, tickets, gotchas).
      // Seeds: the top hits and their repos (what the facts say about a repo
      // as a whole — a small repo's story often lives there, not on a unit).
      const own = new Set(records.flatMap(r => r.facts.map(f => f.id)));
      const repos = [...new Set(records.slice(0, 3).map(r => r.node?.repo).filter(Boolean))].map(r => `repo:${r}`);
      const history = await associate({ query: turn.question ?? query, seeds: [...hits.slice(0, 3), ...repos], exclude: own, limit: 4 });
      return [records.map((r, i) => formatNode(r, { facts: i < 2 })).join('\n\n'), formatRelated(history, "What happened around it — from the knowledge net")].filter(Boolean).join('\n\n');
    },
    ownerOnly: true,
    dashboardOnly: false,
    condition: () => true,
  },
  {
    name: 'atlasChangesWith',
    description: "Which other parts of the owner's repos usually change together with the given files — learned from how the code changed (tickets, commits) and what references what. Use it when a change is planned or under way ('what else do I need to touch', a PR, a delegated change) and name the likely missing places with their evidence. Paths repo-relative ('billing-service/src/…') or absolute.",
    schema: {
      paths: z.array(z.string()).describe("Files or folders being changed"),
      repo: z.string().optional().describe("Repo of repo-relative paths that don't start with the repo name"),
    },
    jsonSchema: { paths: { type: 'array', items: { type: 'string' } }, repo: { type: 'string' } },
    required: ['paths'],
    handler: async ({ paths, repo }) => {
      const { units, predicted } = changesWith({ paths, repo, limit: 10, context: 'chat' });
      if (!units.length) return `None of these paths is in the atlas (it covers ${ATLAS_REPOS.join(", ")}).`;
      const lines = predicted.map(p => `- ${p.name} [${p.key.slice(5)}] — ${p.via === 'history' ? `changed with it ${Math.round(Math.min(p.score, 1) * 100)}% of the time (${p.together} times together)` : 'referenced by it'}`);
      return `Touched: ${units.map(u => u.slice(5)).join(', ')}\nUsually changes too:\n${lines.join('\n') || '- nothing the history ties to it'}`;
    },
    ownerOnly: true,
    dashboardOnly: false,
    condition: () => true,
  },
  {
    name: 'lookupEntity',
    fastLane: true,
    description: "Look up ALL knowledge-net facts linked to a specific entity — a repo, Jira ticket, person, pipeline, service or topic. Use this when the conversation is clearly ABOUT one thing: 'what do we know about PROJ-123', 'what happened in billing-service lately', 'everything about Sam', 'how does Priya work'. Accepts a plain name ('PROJ-123', 'billing-service', 'Sam') or a canonical key ('ticket:PROJ-123'). Returns matching entities with their facts (sourced, dated, newest first); for a colleague also their contact profile (role, tone, what they know, recurring topics, how often you talk).",
    schema: {
      entity: z.string().describe("Entity name or canonical key, e.g. 'PROJ-123', 'billing-service', 'ticket:PROJ-123'"),
    },
    jsonSchema: { entity: { type: 'string' } },
    required: ['entity'],
    handler: async ({ entity }) => {
      // Any spelling of a colleague ("Sam", "Samantha Rivera") resolves to the roster person.
      const people = peopleInText(entity).flatMap(k => searchEntities(k).slice(0, 1));
      const matches = [...new Map([...people, ...searchEntities(entity)].map(e => [e.key, e])).values()];
      // Where-it-lives knowledge from the atlas, next to the facts.
      const atlas = searchAtlas(entity, { limit: 3 });
      if (!matches.length && !atlas.length) return `No entity matching "${entity}" in the knowledge net or the atlas.`;
      // The avatar turns its head toward the node Kepler is consulting.
      if (matches.length) import('../../core/keplerState.js').then(s => s.markFocus(matches[0].key)).catch(() => {});
      const parts = atlas.length ? [`# Atlas\n${atlas.map(k => formatNode(nodeRecord(k), { facts: false })).join('\n\n')}`] : [];
      for (const m of matches.slice(0, 2)) {
        const facts = readMemoriesByEntity(m.key).slice(0, 15);
        const profile = m.kind === 'person' ? formatProfileAbout(m.name) : '';
        // A ticket or a colleague: the code their commits changed.
        const code = m.kind === 'ticket' || m.kind === 'person' ? codeOf(m.key, { limit: 8 }) : [];
        const areas = m.kind === 'person' ? clustersOf(m.key).slice(0, 4) : [];
        parts.push(`## ${m.key} (${m.factCount} facts)\n` + (profile ? `${profile}\n\n` : '')
          + (code.length ? `Code ${m.kind === 'person' ? 'they worked on' : 'it changed'}: ${code.map(c => `${c.name} [${c.key.slice(5)}] (${c.commits} commits, last ${c.lastAt})`).join('; ')}\n` : '')
          + (areas.length ? `Parts of the system they work in: ${areas.map(a => `${a.name} (${Math.round(a.share * 100)}%)`).join(', ')}\n` : '')
          + (code.length ? '\n' : '')
          + (facts.length
            ? facts.map(f => `- [${f.sourceContext?.kind ?? f.source} ${String(f.createdAt).slice(0, 10)}] ${f.content}`).join('\n')
            : '(no unarchived facts)'));
      }
      return parts.join('\n\n');
    },
    ownerOnly: true,
    dashboardOnly: false,
    condition: () => true,
  },
  {
    name: 'recallPast',
    fastLane: true,
    description: 'Look up what the owner was doing around a specific date. Searches git commits, long-term memories, and Teams chat history for a time window. Use "around" for a single date (±3 days) or "from"/"to" for an explicit range. Great for questions like "What was I working on last April?" or "What happened a year ago?"',
    schema: {
      around: z.string().optional().describe('ISO date to center the search on, e.g. 2025-04-24'),
      from: z.string().optional().describe('Range start (ISO datetime)'),
      to: z.string().optional().describe('Range end (ISO datetime)'),
    },
    jsonSchema: {
      around: { type: 'string', description: 'ISO date to center the search on' },
      from: { type: 'string', description: 'Range start (ISO datetime)' },
      to: { type: 'string', description: 'Range end (ISO datetime)' },
    },
    required: [],
    handler: handleRecallPast,
    // The owner's commits, memories and chats of a time, unfiltered: never a colleague's to read.
    ownerOnly: true,
    dashboardOnly: false,
    condition: () => true,
  }
];
