import express from 'express';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import axios from 'axios';
import multer from 'multer';
import {
  readChatList,
  readChatMessages,
  readChatMessagesSince,
  readAllChatReadState,
  setChatLastSeen,
  setChatMuted,
  mutedChatIds,
  readLatestIncomingForChat,
  readChatMeta,
  isGroupChat,
  readFactChecksOf,
  readGitEventsSince,
  readJiraTickets,
  readOpenJiraStories,
  readKnownJiraIssues,
  readKnownJiraProjects,
} from '../core/db.js';
import { getProfile, listProfiles, clearAutoReplyState } from '../assistant/profiles.js';
import { readPrompt, repoRoots } from '../core/workspace.js';
import { ownerFirstName, ownerName, timezone } from '../core/identity.js';
import { listRepos } from '../git/repoRegistry.js';
import { sessionRepos, sessionDraft, sessionBrief, pullRequestIn, pullRequestInText, TASK_MAX } from '../assistant/teamsSession.js';
import { getConfig } from '../core/config.js';
import { isPluginActive, pluginConfig } from '../core/plugins.js';
import { getToken, pendingLogin, ownerUserId } from '../core/auth.js';
import { restartBackgroundTask } from '../background.js';
import { findSimilarReplies, upsertEntry as upsertLearningEntry, compareDraftToActual } from '../assistant/learningStore.js';
import { searchMemories, cachedFacts } from '../assistant/memoryStore.js';
import { createInsights, rankInbox, waitsForOwner, threadLanguage, INBOX_INSIGHTS } from '../assistant/teamsInsight.js';
import { assembleContext, createRefs, personStats, MAX_KEYS, MAX_PRS } from '../assistant/teamsContext.js';
import { atlasOn, nodesInText, codeOf, displayOf, nodeRecord } from '../assistant/atlas/index.js';
import { dispatchChat, fastModel } from '../core/llm.js';
import { askKepler } from '../assistant/chatAgent.js';
import { appendChatMemory } from '../assistant/memory.js';
import {
  backfillRichContent, backfillGroupMessages, sendTeamsMessageWithImages, setTeamsReaction,
  listRecentChats, chatMembers, readChatMessages as readGraphMessages, extractMessageRich, extractMessageText, hideTeamsChat, leaveTeamsChat,
  OWNER_SENDER,
} from '../teams/teams.js';

const ATTACHMENT_CACHE_DIR = path.resolve('data/teams_attachments');
const ATTACHMENT_CACHE_MAX_BYTES = 256 * 1024 * 1024; // 256 MB rolling LRU
try { fs.mkdirSync(ATTACHMENT_CACHE_DIR, { recursive: true }); } catch { /* exists */ }

function attachmentCachePath(messageId, contentId) {
  const safe = crypto.createHash('sha1').update(`${messageId}::${contentId}`).digest('hex');
  return path.join(ATTACHMENT_CACHE_DIR, safe);
}

function pruneAttachmentCacheIfNeeded() {
  try {
    const files = fs.readdirSync(ATTACHMENT_CACHE_DIR)
      .map(name => {
        const p = path.join(ATTACHMENT_CACHE_DIR, name);
        const stat = fs.statSync(p);
        return { p, atime: stat.atimeMs, size: stat.size };
      })
      .sort((a, b) => a.atime - b.atime); // oldest access first
    let total = files.reduce((s, f) => s + f.size, 0);
    while (total > ATTACHMENT_CACHE_MAX_BYTES && files.length) {
      const old = files.shift();
      try { fs.unlinkSync(old.p); total -= old.size; } catch { /* ignore */ }
    }
  } catch { /* cache prune is best-effort */ }
}

const teamsImageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024, files: 6 },
  fileFilter: (_req, file, cb) => {
    cb(null, /^image\//i.test(file.mimetype || ''));
  },
});

// Draft prompt is intentionally separate from the auto-reply prompt: drafts are written in the owner's voice (they
// review and send them themselves), auto-replies are written by the assistant on the owner's behalf.
let _teamsPromptCache = null;
function loadTeamsPrompt() {
  _teamsPromptCache ??= readPrompt('teams-draft.md');
  return _teamsPromptCache;
}
// The station's read of a chat (assistant/teamsInsight.js): the same voice, three replies and the chat's topic as JSON.
let _insightPromptCache = null;
const loadInsightPrompt = () => (_insightPromptCache ??= readPrompt('teams-insight.md'));

// What a reply in the owner's voice is written from — the ✦ Draft button's and the station's reply chips': the
// contact's profile, the owner's own past replies to like messages in this chat (sent drafts and their corrections: the
// coaching), and what Kepler knows of the thread (replyMaterial, below).
function materialSections({ profile, similar, memory }) {
  const owner = ownerFirstName();
  const sections = [];
  if (profile) {
    const knowledge = (profile.knowledge ?? []).slice(0, 8).join(', ');
    sections.push(
      `## Contact profile\n` +
      `Name: ${profile.displayName ?? '?'}\n` +
      (profile.role ? `Role: ${profile.role}\n` : '') +
      (profile.tonality ? `Tonality: ${profile.tonality}\n` : '') +
      (knowledge ? `Knowledge: ${knowledge}\n` : '') +
      (profile.language ? `Language: ${profile.language}\n` : '')
    );
  }
  if (similar.length) {
    const lines = similar.map(s =>
      `- INCOMING: "${(s.incomingMessage ?? '').slice(0, 160)}"\n  ${owner.toUpperCase()} REPLIED: "${(s.reply ?? '').slice(0, 240)}"`
    ).join('\n');
    sections.push(`## Past similar exchanges (${owner}'s actual style — copy this)\n${lines}`);
  }
  if (memory.length) {
    const lines = memory.map(m => `- ${(m.content ?? '').slice(0, 200)}`).join('\n');
    sections.push(`## Long-term memory hits\n${lines}`);
  }
  return sections;
}
// A 1:1's contact profile: by the sender id the log has, else by the name Teams shows.
function contactProfile(chatId, name) {
  const meta = readChatMeta(chatId);
  if (meta.isGroup) return null;
  const byId = meta.senderId ? getProfile(meta.senderId) : null;
  if (byId || !name) return byId;
  const want = String(name).trim().toLowerCase();
  return listProfiles().find((p) => p.displayName?.trim().toLowerCase() === want) ?? null;
}

// Both 1:1 and group chats are polled by ONE background task (plugins/teams/server.js).
const POLL_TASK = 'teams-poll';
// Audit actions whose row stands for the owner's side of the thread.
const OUTGOING = new Set(['sent', 'dry-run', 'manual-reply', 'owner-replied']);

// The orbit's Teams pane reads Teams itself: the log has only what the poll read (1:1s since the plugin began, group
// chats of the watched topics) and nobody's reactions. The chat list: the 150 with the latest messages (Graph, ~2 s),
// the names of those without a topic from their members (one $batch call per 20, once — who is in a chat changes
// seldom). Served from what was read last, read again behind it once a minute old, so no pane waits for Graph.
const CHATS_TTL_MS = 60_000;
const graphChats = { at: 0, list: null, reading: null };
const memberNames = new Map(); // chatId → the others' names
async function readGraphChats() {
  const list = await listRecentChats(3), me = ownerUserId();
  const unnamed = list.filter((c) => !c.topic && !memberNames.has(c.id)).map((c) => c.id);
  if (unnamed.length) for (const [id, ms] of await chatMembers(unnamed)) memberNames.set(id, ms.filter((m) => m.userId !== me).map((m) => m.displayName).filter(Boolean));
  return list;
}
function allGraphChats() {
  if (!graphChats.reading && !(graphChats.list && Date.now() - graphChats.at < CHATS_TTL_MS)) {
    graphChats.reading = readGraphChats()
      .then((list) => { graphChats.list = list; graphChats.at = Date.now(); return list; })
      .finally(() => { graphChats.reading = null; });
    graphChats.reading.catch((e) => console.warn(`[teams] the chat list was not read again: ${e.message}`));
  }
  return graphChats.list ? Promise.resolve(graphChats.list) : graphChats.reading;
}
// A chat hidden or left: off the list served meanwhile, not only after the next read.
const dropChat = (chatId) => { graphChats.list = graphChats.list?.filter((c) => c.id !== chatId) ?? null; };
// Graph's old reaction names, before any emoji could be one.
const LEGACY_REACTIONS = { like: '👍', heart: '❤️', laugh: '😆', surprised: '😮', sad: '😢', angry: '😡' };
const reactionOf = (r, me) => ({
  type: LEGACY_REACTIONS[r.reactionType] ?? r.reactionType,
  by: r.user?.user?.displayName ?? null,
  mine: !!me && r.user?.user?.id === me,
});

// A chat's last 50 messages as Teams has them now (Graph), in the log's shape, oldest first: every message, everyone's
// reactions, and the owner's mentions (mentionsMe: the text each mention of the owner reads as). The open chat's poll
// reads it every 10 s; the station's read of the chat and its context panel take that read while it is fresh, and share
// one under way, so opening a chat reads Graph once.
const LIVE_MS = 15_000;
const liveThreads = new Map(), liveReads = new Map(); // chatId → { at, list } / the read under way
function liveShape(raw) {
  const me = ownerUserId();
  return raw.slice().reverse().map((m) => {
    const rich = extractMessageRich(m), mine = !!me && m.from?.user?.id === me;
    const mentionsMe = (m.mentions ?? []).filter((x) => me && x.mentioned?.user?.id === me).map((x) => x.mentionText).filter(Boolean);
    return {
      id: m.id, ts: m.createdDateTime, action: mine ? 'owner-replied' : 'group-message',
      sender: mine ? OWNER_SENDER : m.from?.user?.displayName ?? m.from?.application?.displayName ?? 'Unknown',
      message: rich.plain, messageHtml: rich.html, attachments: rich.attachments, messageId: m.id,
      reactions: (m.reactions ?? []).map((r) => reactionOf(r, me)),
      ...(mentionsMe.length && { mentionsMe }),
    };
  });
}
function liveThread(chatId, { maxAgeMs = LIVE_MS } = {}) {
  const kept = liveThreads.get(chatId);
  if (kept && Date.now() - kept.at < maxAgeMs) return Promise.resolve(kept.list);
  if (liveReads.has(chatId)) return liveReads.get(chatId);
  const read = readGraphMessages(chatId, 50).then((raw) => {
    const list = liveShape(raw);
    liveThreads.delete(chatId);
    liveThreads.set(chatId, { at: Date.now(), list });
    if (liveThreads.size > 200) liveThreads.delete(liveThreads.keys().next().value);
    return list;
  }).finally(() => liveReads.delete(chatId));
  liveReads.set(chatId, read);
  return read;
}
// The thread as the station's read and its context take it.
const threadOf = (list) => list.map((m) => ({ id: m.id, ts: m.ts, sender: m.sender, mine: m.action === 'owner-replied', text: m.message ?? '', mentionsMe: !!m.mentionsMe?.length }));

// The project keys a Jira key in a message must start with: memory.ticketProjects, the atlassian plugin's projects and
// those of the issues the syncs keep; none of them known — any key is asked (a miss is kept half an hour).
function jiraProjects() {
  const cfg = getConfig();
  return [...new Set([
    ...(cfg.memory?.ticketProjects ?? []),
    ...(isPluginActive('atlassian') ? pluginConfig('atlassian').projects ?? [] : []),
    ...readKnownJiraProjects(),
  ].map((p) => String(p).trim().toUpperCase()).filter(Boolean))];
}
// Jira and GitHub through their plugins' clients, while those run and are set up; the syncs' rows where Jira is not.
// Every chat Teams lists (Graph), with what the log knows of it: the newer of Graph's last message and the log's, its
// last action (a message the poll never read: the owner's own is owner-replied, another's group-message or, in a 1:1,
// skipped-manual — as the poll would have logged it), the read state. The last list is kept by chat for the routes that
// take one chat (its name, group or not).
const chatInfo = new Map();
async function allChats() {
  const graph = await allGraphChats();
  const me = ownerUserId();
  const audit = new Map(readChatList({ sinceIso: new Date(Date.now() - 180 * 86400_000).toISOString() }).map((r) => [r.chatId, r]));
  const readState = readAllChatReadState(), muted = mutedChatIds();
  const chats = [];
  for (const c of graph) {
    if (c.viewpoint?.isHidden) continue; // hidden in Teams (or from the orbit): until its next message
    // Graph's last message only when someone wrote it: a meeting chat's is often an event ("meeting ended"), which
    // neither waits for the owner nor tells what was said.
    const a = audit.get(c.id), last = c.lastMessagePreview;
    const p = last && (last.messageType ?? 'message') === 'message' && !last.eventDetail && !last.isDeleted ? last : null;
    if (!a && !p) continue; // a chat nobody wrote in
    const isGroup = c.chatType !== 'oneOnOne';
    const others = memberNames.get(c.id) ?? [];
    const contactName = isGroup ? (a?.contactName ?? p?.from?.user?.displayName ?? null) : (others[0] ?? a?.contactName ?? null);
    const pTs = p?.createdDateTime ?? null, mineP = !!me && p?.from?.user?.id === me;
    const fromGraph = pTs && (!a || pTs > a.lastTs);
    chats.push({
      chatId: c.id,
      isGroup,
      title: c.topic || (isGroup ? others.slice(0, 3).join(', ') + (others.length > 3 ? ` +${others.length - 3}` : '') : others[0]) || a?.chatTopic || a?.contactName || 'Unknown',
      contactName,
      contactId: a?.contactId ?? null,
      contactRole: !isGroup && a?.contactId ? getProfile(a.contactId)?.role ?? null : null,
      lastTs: fromGraph ? pTs : a.lastTs,
      // read here or in Teams itself (a message read in the Teams app waits no more)
      lastSeenTs: [readState.get(c.id), c.viewpoint?.lastMessageReadDateTime].filter(Boolean).sort().at(-1) ?? null,
      lastMessage: fromGraph ? extractMessageText(p) : a.lastMessage ?? '',
      lastAction: fromGraph ? (mineP ? 'owner-replied' : isGroup ? 'group-message' : 'skipped-manual') : a.lastAction ?? '',
      lastSender: fromGraph ? (mineP ? OWNER_SENDER : p.from?.user?.displayName ?? null) : null,
      polled: !!a,
      ...(muted.has(c.id) && { muted: true }),
    });
  }
  chats.sort((x, y) => y.lastTs.localeCompare(x.lastTs));
  for (const c of chats) chatInfo.set(c.chatId, c);
  return chats;
}
// One chat as the list had it last, or what the log says of it.
function chatOf(chatId) {
  const c = chatInfo.get(chatId);
  if (c) return c;
  const meta = readChatMeta(chatId);
  return { chatId, isGroup: meta.isGroup, title: meta.chatTopic ?? null, contactName: null };
}

const jiraClient = () => import('../work/jira.js'), githubClient = () => import('../work/github.js');
const refs = createRefs({
  jira: {
    on: () => isPluginActive('atlassian'),
    projects: jiraProjects,
    known: readKnownJiraIssues,
    live: async () => (await jiraClient()).isConfigured(),
    brief: async (key) => (await jiraClient()).issueBrief(key),
  },
  github: {
    on: () => isPluginActive('github'),
    live: async () => (await githubClient()).isConfigured(),
    parse: async (url) => (await githubClient()).pullRequestOf(url),
    brief: async (repo, number) => (await githubClient()).pullRequestBrief(repo, number),
  },
});

// The replies' material beyond the draft's: what the station's context panel knows of the thread (assistant/teamsContext.js:
// the knowledge net's facts with their trust, the code it names, the issues and pull requests mentioned) with who changes
// that code, and the watchdog's last day. 2026-12-02: from the contact and three memory hits alone, the replies guessed
// ("the service is mine, I'll check") where the watchdog or the atlas knew more.
const clipTo = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
function changedBy(key) {
  const owner = ownerName().toLowerCase();
  let people;
  try { people = (nodeRecord(key)?.people ?? []).map((p) => p.key.slice('person:'.length)).filter((n) => n.toLowerCase() !== owner); }
  catch { return ''; } // a unit the atlas no longer has: the line without its people
  return people.length ? ` — changed most by ${people.slice(0, 3).join(', ')}` : '';
}
export function contextSections(c) {
  if (!c) return [];
  const out = [];
  if (c.facts.length) out.push(`## What the knowledge net knows about it\n${c.facts.map((f) => `- ${f.text} (${[f.source, f.said].filter(Boolean).join(', ')})`).join('\n')}`);
  if (c.code.length) out.push(`## The code it is about (the atlas)\n${c.code.map((u) => `- ${u.name} (${u.where})${u.summary ? `: ${clipTo(u.summary, 160)}` : ''}${changedBy(u.key)}`).join('\n')}`);
  const { jira, prs } = c.mentioned;
  if (jira.length || prs.length) {
    out.push(`## Issues and pull requests mentioned\n${[
      ...jira.map((r) => `- ${r.key}: ${r.title ?? '?'} — ${r.status ?? 'status unknown'}${r.assignee ? `, ${r.assignee}` : ''}`),
      ...prs.map((p) => `- ${p.title ?? p.url ?? 'a pull request'}${p.state ? ` — ${p.state}` : ''}`),
    ].join('\n')}`);
  }
  return out;
}
const hhmm = (iso) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: timezone() });
async function watchdogNow(now = Date.now()) {
  if (!isPluginActive('watchdog')) return [];
  const { readRounds, getMeta } = await import('../brain/modules/onCall/store.js');
  const alerts = readRounds({ since: new Date(now - 86_400_000).toISOString(), limit: 100 })
    .filter((r) => r.verdict?.alert && r.verdict.title).slice(0, 5)
    .map((r) => `- alert at ${hhmm(r.alertedAt ?? r.createdAt)}: ${r.verdict.title}${r.verdict.scope ? ` (${r.verdict.scope})` : ''} — ${clipTo(r.verdict.message, 200)}`);
  const pass = getMeta('lastPass');
  const outliers = pass && now - Date.parse(pass.at) < 3_600_000
    ? (pass.outliers ?? []).slice(0, 5).map((o) => `- out of its usual range now: ${o.name}${o.scope ? ` (${o.scope})` : ''} — ${o.value}, usually ${o.usual}`)
    : [];
  return alerts.length || outliers.length ? [`## The watchdog (the last 24 hours)\n${[...alerts, ...outliers].join('\n')}`] : [];
}

// A reply's material, the chips' and the draft's alike: the contact, the owner's past replies to like messages, what the
// context panel knows of the thread and the watchdog's last day. thread: oldest first, { sender, mine, text }.
async function replyMaterial({ chatId, chat, thread, text, profile }) {
  const leftOut = (what) => (e) => { console.warn(`[teams] a reply without ${what}: ${e.message}`); return null; };
  const [similar, context, watch] = await Promise.all([
    text ? findSimilarReplies(text, { chatId, threshold: 0.45, topK: 4 }).catch(() => []) : [],
    assembleContext({ chat, thread, insight: null, sources: contextSources }).catch(leftOut('the context')),
    watchdogNow().catch(leftOut("the watchdog's view")),
  ]);
  return [...materialSections({ profile, similar, memory: [] }), ...contextSections(context), ...(watch ?? [])];
}

// The station's read of a chat: the reply material (replyMaterial), the fast model, the owner's call; the thread from
// the live read.
const insights = createInsights({
  readThread: async (chatId) => threadOf(await liveThread(chatId)),
  llm: ({ question }) => dispatchChat({
    systemInstruction: loadInsightPrompt(),
    question,
    model: fastModel(),
    caller: 'teams-insight',
    interactive: true, // the owner looks at the chat or the inbox
    useCase: 'teams-insight',
    claudeContext: { bare: true, disableThinking: true, maxTurns: 1 },
  }),
  material: ({ chatId, chat, thread, incoming }) => replyMaterial({
    chatId, chat, thread, text: (incoming?.text ?? '').slice(0, 800),
    profile: chat.isGroup ? null : contactProfile(chatId, chat.contactName ?? chat.title),
  }),
  owner: ownerFirstName,
});

// The context panel's, per chat and last message, a few minutes: the knowledge net's search is an embedding call.
const CONTEXT_MS = 5 * 60_000;
const contexts = new Map();
const contextSources = {
  // The knowledge net's facts on the topic, with what the trust rule reads (assistant/factTrust.js). Browsing: no recall.
  facts: async (query) => {
    const hits = await searchMemories(query, 4, 0.5, { countRecall: false });
    if (!hits.length) return [];
    const byId = new Map(cachedFacts().map((f) => [f.id, f]));
    const checks = new Map(readFactChecksOf(hits.map((h) => h.id)).map((c) => [c.fact, c]));
    return hits.map((h) => {
      const f = byId.get(h.id) ?? {};
      return { id: h.id, content: h.content, source: f.source ?? null, createdAt: f.createdAt ?? h.createdAt ?? null, confirmedAt: f.confirmedAt ?? null,
        evaluation: f.evaluationStatus ?? null, validUntil: f.validUntil ?? null, check: checks.get(h.id) ?? null };
    });
  },
  // The code the messages name (paths, unit names) and the code the mentioned issues changed.
  code: (text, keys) => {
    if (!atlasOn()) return [];
    const units = new Set(nodesInText(text).filter((k) => k.startsWith('code:')));
    for (const k of keys) for (const c of codeOf(`ticket:${k}`, { limit: 2 })) units.add(c.key);
    return [...units].map((key) => ({ key, ...displayOf(key) })).filter((u) => !u.hidden).slice(0, 5)
      .map((u) => ({ key: u.key, name: u.name, where: u.key.slice(5), summary: u.summary }));
  },
  refs: (r) => refs.resolve(r),
  person: (name) => personStats(name, {
    profiles: listProfiles(),
    commits: readGitEventsSince(new Date(Date.now() - 7 * 86400_000).toISOString(), 5000),
    tickets: [...readJiraTickets({ inSprintOnly: true }), ...readOpenJiraStories()],
  }),
};
export default function createTeamsTabRouter({ auditLog, sendTeamsMessage }) {
  const router = express.Router();

  // GET /api/teams/chats — list of distinct chats with metadata + unread counts
  router.get('/teams/chats', (req, res) => {
    const days = Math.max(1, Math.min(180, parseInt(req.query.days, 10) || 60));
    const sinceIso = new Date(Date.now() - days * 86400_000).toISOString();
    try {
      const rows = readChatList({ sinceIso });
      const readState = readAllChatReadState();

      // Actions where the owner or the assistant (not the contact) was the last actor.
      // If the most recent audit row for a chat is one of these, the chat
      // is implicitly "seen" — treating it as unread would double-count
      // the owner's own outgoing messages.
      const OWN_ACTIONS = new Set([
        'sent',                    // the assistant sent a reply
        'dry-run',                 // the assistant would have sent (logged only)
        'manual-reply',            // the owner replied from Kepler
        'owner-replied',           // the owner replied directly in Teams
        'skipped-owner-replied',   // the owner had already replied
        'skipped-manual',          // skipped: the owner answers it
      ]);

      const chats = rows.map(r => {
        const profile = r.contactId ? getProfile(r.contactId) : null;
        const isGroup = isGroupChat(r.chatId, r.chatTopic);
        const lastSeenTs = readState.get(r.chatId) ?? null;
        const lastWasFromUs = OWN_ACTIONS.has(r.lastAction);
        const unread = !lastWasFromUs && lastSeenTs && r.lastTs > lastSeenTs ? 1 : 0;
        return {
          chatId: r.chatId,
          isGroup,
          title: r.chatTopic || r.contactName || 'Unknown',
          contactName: r.contactName ?? null,
          contactId: r.contactId ?? null,
          contactRole: profile?.role ?? null,
          lastTs: r.lastTs,
          lastSeenTs,
          unread,
          lastMessage: r.lastMessage ?? '',
          lastAction: r.lastAction ?? '',
          messageCount: r.messageCount,
        };
      });
      res.json({ chats });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // GET /api/teams/login — the sign-in Microsoft waits for (core/auth.js): its code, where to enter it and until when;
  // null while none is under way. The orbit shows it.
  router.get('/teams/login', (req, res) => {
    res.json({ login: pendingLogin() });
  });

  // GET /api/teams/messages?chatId=X[&before=ISO][&since=ISO][&limit=200]
  // - `before` (default = now): paginate older messages
  // - `since`: incremental delta poll (returns ascending, no limit)
  // GET /api/teams/all-chats — every chat Teams lists (Graph), with what the log knows of it: the newer of Graph's last
  // message and the log's, its last action (a message the poll never read: the owner's own is owner-replied, another's
  // group-message or, in a 1:1, skipped-manual — as the poll would have logged it), the read state. Same shape as
  // /teams/chats.
  router.get('/teams/all-chats', async (req, res) => {
    try {
      res.json({ chats: await allChats() });
    } catch (e) {
      res.status(502).json({ error: e.response?.data?.error?.message ?? e.message });
    }
  });

  router.get('/teams/messages', async (req, res) => {
    const chatId = req.query.chatId;
    if (!chatId) return res.status(400).json({ error: 'chatId required' });
    // live=1: the chat's last 50 messages as Teams has them now (Graph) — every message, the poll's or not, with
    // everyone's reactions; in the log's shape (the orbit's Teams pane).
    if (req.query.live === '1') {
      try {
        return res.json({ mode: 'live', messages: await liveThread(chatId, { maxAgeMs: 0 }) });
      } catch (e) {
        return res.status(502).json({ error: e.response?.data?.error?.message ?? e.message });
      }
    }
    const since = req.query.since;
    const before = req.query.before;
    const limit = Math.max(1, Math.min(500, parseInt(req.query.limit, 10) || 200));
    try {
      if (since) {
        const messages = readChatMessagesSince({ chatId, sinceTs: since });
        return res.json({ messages, mode: 'since' });
      }
      const messages = readChatMessages({ chatId, before, limit });
      return res.json({ messages, mode: 'history' });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // POST /api/teams/mute { chatId, muted } — a chat that waits for the owner no more and wakes nothing (or again)
  router.post('/teams/mute', (req, res) => {
    const { chatId, muted } = req.body ?? {};
    if (!chatId || typeof muted !== 'boolean') return res.status(400).json({ error: 'chatId + muted (boolean) required' });
    setChatMuted(chatId, muted);
    res.json({ ok: true, chatId, muted });
  });

  // POST /api/teams/mark-seen { chatId, ts } — record lastSeenTs for unread tracking
  router.post('/teams/mark-seen', (req, res) => {
    const { chatId, ts } = req.body ?? {};
    if (!chatId || !ts) return res.status(400).json({ error: 'chatId + ts required' });
    try {
      setChatLastSeen(chatId, ts);
      res.json({ ok: true });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // POST /api/teams/send — sends a Teams message with optional inline images.
  //
  // Two content types are supported:
  //   - application/json    { chatId, text, draftReplyId?, draftOriginal?, draftIncoming?, draftIncomingSender? }
  //     → text-only send (legacy path)
  //   - multipart/form-data with `chatId`, `text`, draft fields, and `images` files
  //     → text + up to 6 inline images (≤25 MB each), embedded via Graph hostedContents
  //
  // Coaching (if draft metadata is included):
  //   - sent text === draftOriginal → outcome: 'positive' (draft accepted as-is)
  //   - sent text edited            → outcome: 'correction' (groundTruth = sent text)
  router.post('/teams/send', teamsImageUpload.array('images', 6), async (req, res) => {
    const body = req.body ?? {};
    const chatId = body.chatId;
    const text = body.text ?? '';
    const draftReplyId = body.draftReplyId;
    const draftOriginal = body.draftOriginal;
    const draftIncoming = body.draftIncoming;
    const draftIncomingSender = body.draftIncomingSender;
    const images = (req.files ?? []).map(f => ({
      contentType: f.mimetype,
      buffer: f.buffer,
      filename: f.originalname,
    }));

    if (!chatId) return res.status(400).json({ error: 'chatId required' });
    if (!text?.trim() && images.length === 0) {
      return res.status(400).json({ error: 'text or at least one image required' });
    }
    const sentText = (text ?? '').trim();

    try {
      if (images.length > 0) {
        await sendTeamsMessageWithImages(chatId, sentText, images);
      } else {
        await sendTeamsMessage(chatId, sentText);
      }
      auditLog({
        action: 'manual-reply',
        chatId,
        reply: sentText || (images.length === 1 ? '(image)' : `(${images.length} images)`),
        attachmentCount: images.length || undefined,
      });

      // The owner took over → clear auto-reply state so the next incoming message gets the introduction again.
      const meta = readChatMeta(chatId);
      if (!meta?.isGroup && meta?.senderId) clearAutoReplyState(meta.senderId);

      // Coaching: record draft outcome if this send originated from a draft.
      // Only meaningful for text-only sends; with images the owner is composing
      // something materially different from the draft, so skip the comparison.
      if (draftReplyId && draftOriginal && draftIncoming && images.length === 0) {
        try {
          const original = draftOriginal.trim();
          const accepted = sentText === original;
          await upsertLearningEntry({
            replyId: draftReplyId,
            chatId,
            contactName: draftIncomingSender ?? null,
            incomingMessage: draftIncoming,
            keplerReply: original,
            outcome: accepted ? 'positive' : 'correction',
            groundTruth: accepted ? null : sentText,
            diff: accepted ? null : `edited: ${original.length}→${sentText.length} chars`,
          });
        } catch (e) {
          console.warn('[teams-tab] learning event write failed:', e.message);
        }
      }

      res.json({ ok: true, imageCount: images.length });
    } catch (e) {
      res.status(502).json({ error: e.message });
    }
  });

  // POST /api/teams/hide { chatId } — the chat hidden for the owner, in Teams too, until its next message.
  // POST /api/teams/leave { chatId } — the owner leaves a group or meeting chat.
  // The orbit's Teams pane, after the owner confirmed it (a meeting's chat outlives its meeting).
  router.post('/teams/hide', async (req, res) => {
    const chatId = req.body?.chatId;
    if (!chatId) return res.status(400).json({ error: 'chatId required' });
    try { await hideTeamsChat(String(chatId)); dropChat(String(chatId)); res.json({ ok: true }); }
    catch (e) { res.status(502).json({ error: e.response?.data?.error?.message ?? e.message }); }
  });
  router.post('/teams/leave', async (req, res) => {
    const chatId = req.body?.chatId;
    if (!chatId) return res.status(400).json({ error: 'chatId required' });
    try { await leaveTeamsChat(String(chatId)); dropChat(String(chatId)); res.json({ ok: true }); }
    catch (e) { res.status(502).json({ error: e.response?.data?.error?.message ?? e.message }); }
  });

  // POST /api/teams/react { chatId, messageId, reaction, remove? } — the owner's reaction (an emoji) to a message, or
  // taken back; the orbit's Teams pane.
  router.post('/teams/react', async (req, res) => {
    const { chatId, messageId, reaction, remove } = req.body ?? {};
    const r = typeof reaction === 'string' ? reaction.trim() : '';
    if (!chatId || !messageId || !r || r.length > 16) return res.status(400).json({ error: 'chatId, messageId and reaction (an emoji) required' });
    try {
      await setTeamsReaction(String(chatId), String(messageId), r, { remove: !!remove });
      res.json({ ok: true });
    } catch (e) {
      res.status(502).json({ error: e.response?.data?.error?.message ?? e.message });
    }
  });

  // GET /api/teams/insight?chatId=X[&lastTs=ISO] — the station's read of a chat as it stands (assistant/teamsInsight.js):
  // its topic, whether it wants the owner's answer and why, three replies in their voice. One fast-model call per last
  // message, on the owner's behalf (never held by the background budget); the station asks it only for the chat it shows
  // and the inbox's top chats. lastTs (the list's time of the last message) spares the thread's read when it is known.
  router.get('/teams/insight', async (req, res) => {
    const chatId = String(req.query.chatId ?? '');
    if (!chatId) return res.status(400).json({ error: 'chatId required' });
    try {
      res.json({ insight: await insights.insightFor(chatId, { lastTs: req.query.lastTs ? String(req.query.lastTs) : null, chat: chatOf(chatId) }) });
    } catch (e) {
      res.status(502).json({ error: e.response?.data?.error?.message ?? e.message });
    }
  });

  // GET /api/teams/context?chatId=X — what the station shows beside a chat (assistant/teamsContext.js): the topic of its
  // recent messages, the knowledge net's facts on it with their trust, the atlas's code it names, the Jira issues and pull
  // requests mentioned, the person. Kept per last message for a few minutes; the topic is the chat's insight (one call
  // with the reply chips').
  router.get('/teams/context', async (req, res) => {
    const chatId = String(req.query.chatId ?? '');
    if (!chatId) return res.status(400).json({ error: 'chatId required' });
    try {
      const thread = threadOf(await liveThread(chatId));
      const key = thread.at(-1)?.id ?? null, kept = contexts.get(chatId);
      if (kept && kept.key === key && Date.now() - kept.at < CONTEXT_MS) return res.json({ context: kept.data });
      const chat = chatOf(chatId);
      const insight = thread.length
        ? await insights.insightFor(chatId, { chat }).catch((e) => { console.warn(`[teams] context without a topic: ${e.message}`); return null; })
        : null;
      const data = await assembleContext({ chat, thread, insight, sources: contextSources });
      contexts.set(chatId, { key, at: Date.now(), data });
      if (contexts.size > 100) contexts.delete(contexts.keys().next().value);
      res.json({ context: data });
    } catch (e) {
      res.status(502).json({ error: e.response?.data?.error?.message ?? e.message });
    }
  });

  // GET /api/teams/inbox — the owner's "For you": every chat that waits for them, the most urgent first
  // (assistant/teamsInsight.js rankInbox). The top INBOX_INSIGHTS are read for their replies and whether they want one at
  // all, kept per last message; what is not read yet is asked for behind the answer and named in `reading`, so the page
  // asks again shortly.
  router.get('/teams/inbox', async (req, res) => {
    try {
      const waiting = (await allChats()).filter((c) => waitsForOwner(c));
      const read = new Map(), reading = [];
      for (const it of rankInbox(waiting).slice(0, INBOX_INSIGHTS)) {
        const kept = insights.peek(it.chatId, it.ts);
        if (kept?.insight) { read.set(it.chatId, kept.insight); continue; }
        if (kept?.error) continue; // a failed read holds a while: no replies for it meanwhile
        reading.push(it.chatId);
        if (!kept?.busy) insights.insightFor(it.chatId, { lastTs: it.ts, chat: chatOf(it.chatId) })
          .catch((e) => console.warn(`[teams] a chat not read for the inbox: ${e.message}`));
      }
      res.json({ items: rankInbox(waiting, read), reading });
    } catch (e) {
      res.status(502).json({ error: e.response?.data?.error?.message ?? e.message });
    }
  });

  // GET /api/teams/refs?keys=A-1,B-2&pr=<url>&pr=<url> — the Jira issues and pull requests a thread names, with their
  // status; null for one Kepler cannot resolve (its plugin off, not this host's, none such): the page shows the plain key.
  router.get('/teams/refs', async (req, res) => {
    const keys = String(req.query.keys ?? '').split(',').map((k) => k.trim()).filter((k) => /^[A-Z][A-Z0-9]{1,9}-\d{1,6}$/.test(k)).slice(0, MAX_KEYS);
    const prs = [].concat(req.query.pr ?? []).map(String).filter((u) => /^https:\/\/\S+$/.test(u)).slice(0, MAX_PRS);
    try {
      res.json(await refs.resolve({ keys, prs }));
    } catch (e) {
      res.status(502).json({ error: e.message });
    }
  });

  // A Claude session started from a chat (assistant/teamsSession.js; the orbit's host starts it as New session does).
  // A pull request named: its card's facts where the github plugin reads them, else its address alone.
  async function pullRequestOf(url) {
    const pr = pullRequestIn(url);
    if (!pr) return null;
    const brief = (await refs.resolve({ prs: [pr.url] })).prs[pr.url];
    return { ...pr, ...(brief ?? {}) };
  }
  // GET /api/teams/session-draft?chatId=X[&pr=<url>][&messageId=Y] — what the popover offers: the task (a PR's review,
  // help with one message or with the chat, by its read and the message that waits), the local checkouts and the one it
  // most likely belongs to. From what is kept of the chat (its live read, its insight, its context): no model call.
  router.get('/teams/session-draft', async (req, res) => {
    const chatId = String(req.query.chatId ?? '');
    if (!chatId) return res.status(400).json({ error: 'chatId required' });
    try {
      const thread = await liveThread(chatId);
      const pr = req.query.pr ? await pullRequestOf(String(req.query.pr)) : null;
      res.json(sessionDraft({
        chat: chatOf(chatId), thread, insight: insights.peek(chatId)?.insight ?? null, context: contexts.get(chatId)?.data ?? null,
        pr, messageId: req.query.messageId ? String(req.query.messageId) : null, repos: sessionRepos(listRepos()),
      }));
    } catch (e) {
      res.status(502).json({ error: e.response?.data?.error?.message ?? e.message });
    }
  });

  // POST /api/teams/session-brief { chatId, task, repo, messageId?, pr? } → { cwd, prompt, title }: where the session
  // works (a local checkout by its path or name; none: the first repo root) and its first prompt — the task, the chat's
  // last messages as data, the pull request's facts (the one named, else one the task links). Starts nothing.
  router.post('/teams/session-brief', async (req, res) => {
    const { chatId, task, repo, messageId, pr } = req.body ?? {};
    if (!chatId || typeof chatId !== 'string') return res.status(400).json({ error: 'chatId required' });
    if (typeof task !== 'string' || !task.trim()) return res.status(400).json({ error: 'a task is needed' });
    if (task.length > TASK_MAX) return res.status(400).json({ error: `a task has at most ${TASK_MAX} characters` });
    let cwd;
    if (repo) {
      const r = sessionRepos(listRepos()).find((x) => x.path === repo || x.name.toLowerCase() === String(repo).toLowerCase());
      if (!r) return res.status(400).json({ error: `no such repository here: ${repo}` });
      cwd = r.path;
    } else {
      cwd = repoRoots()[0] ?? null;
      if (!cwd) return res.status(400).json({ error: 'no repository root is set (Settings › Workspace): pick a repository' });
    }
    try {
      const thread = await liveThread(chatId);
      const tz = timezone() || undefined;
      const prRef = await pullRequestOf(pr || pullRequestInText(task)?.url);
      const { prompt, title } = sessionBrief({
        chat: chatOf(chatId), thread, task, pr: prRef, messageId: messageId ? String(messageId) : null, owner: ownerFirstName(),
        time: (iso) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: tz }),
        day: (iso) => new Date(iso).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: tz }),
      });
      res.json({ cwd, prompt, title });
    } catch (e) {
      res.status(502).json({ error: e.response?.data?.error?.message ?? e.message });
    }
  });

  // POST /api/teams/draft { chatId, messageId? } — generate an on-demand reply
  // draft using profile + similar past replies + memory hits as context.
  // No automatic drafting — the owner asks for each draft.
  router.post('/teams/draft', async (req, res) => {
    const { chatId, messageId } = req.body ?? {};
    if (!chatId) return res.status(400).json({ error: 'chatId required' });

    // Resolve incoming message: by messageId if given, else latest incoming
    let incoming;
    if (messageId) {
      const recent = readChatMessages({ chatId, limit: 200 });
      incoming = recent.find(m => m.messageId === messageId || String(m.id) === String(messageId));
    }
    if (!incoming) {
      const li = readLatestIncomingForChat(chatId);
      if (!li) return res.status(404).json({ error: 'No incoming message found in this chat.' });
      incoming = { ts: li.ts, sender: li.sender, message: li.message, senderId: li.senderId };
    }

    const queryText = (incoming.message ?? '').slice(0, 800);
    const meta = readChatMeta(chatId);
    const senderId = incoming.senderId ?? meta.senderId;
    const profile = (!meta.isGroup && senderId) ? getProfile(senderId) : null;

    // Recent thread context (last 8 audited messages, oldest-first)
    const recentThread = readChatMessages({ chatId, limit: 8 });
    const mineOf = (m) => m.sender === OWNER_SENDER || OUTGOING.has(m.action);
    const thread = recentThread.map((m) => ({ sender: m.sender, mine: mineOf(m), text: m.message ?? '' }));

    // Build user prompt with structured context blocks
    const owner = ownerFirstName();
    const sections = await replyMaterial({ chatId, chat: chatOf(chatId), thread, text: queryText, profile });
    if (recentThread.length) {
      const lines = recentThread.map(m => {
        const who = mineOf(m) ? owner : (m.sender ?? '?');
        return `- ${who}: "${(m.message ?? '').slice(0, 200)}"`;
      }).join('\n');
      sections.push(`## Recent thread (chronological)\n${lines}`);
    }
    // The language set here, not by the model: the owner's profile speaks of their chat with the assistant.
    const lang = threadLanguage([...thread, { mine: false, text: queryText }]);
    sections.push(`## Message to draft a reply for\nFrom: ${incoming.sender ?? '?'}\nText: "${queryText}"\n\nDraft ${owner}'s reply now${lang ? ` in ${lang} — the language of this chat, whatever language the other blocks are in` : ''}. Output ONLY the reply text, nothing else.`);

    const userPrompt = sections.join('\n\n');
    const systemPrompt = loadTeamsPrompt();

    let draft = '';
    try {
      const r = await dispatchChat({
        systemInstruction: systemPrompt,
        question: userPrompt,
        model: fastModel(),
        caller: 'teams-draft',
        interactive: true, // the owner's click
        maxTurns: 1,
        useCase: 'teams-draft',
      });
      draft = (r?.text ?? '').trim();
      // Strip surrounding quotes if the model wrapped its output
      if (draft.startsWith('"') && draft.endsWith('"') && draft.length > 1) {
        draft = draft.slice(1, -1);
      }
    } catch (e) {
      return res.status(502).json({ error: `Draft generation failed: ${e.message}` });
    }

    if (!draft) return res.status(502).json({ error: 'LLM returned empty draft.' });

    const draftReplyId = crypto.randomUUID();
    res.json({
      draft,
      draftReplyId,
      sources: {
        profileUsed: !!profile,
        profileName: profile?.displayName ?? null,
        similarCount: similar.length,
        memoryCount: memory.length,
        threadCount: recentThread.length,
      },
      incoming: {
        ts: incoming.ts,
        sender: incoming.sender,
        message: incoming.message,
      },
    });
  });

  // POST /api/teams/discuss { chatId, question }
  // Talk to the assistant ABOUT the current Teams thread (opinion / analysis / info),
  // not a draft to send. Uses a per-Teams-chat dashboard chatId so it inherits
  // the owner's channel (full tool set) and keeps its own multi-turn memory. The recent thread is injected
  // fresh each turn so the assistant always sees the latest messages; only the owner's raw
  // question is persisted to keep the conversation memory clean. No long-term
  // memory distillation here — this is exploratory discussion, not durable facts.
  router.post('/teams/discuss', async (req, res) => {
    const { chatId, question } = req.body ?? {};
    if (!chatId) return res.status(400).json({ error: 'chatId required' });
    if (!question?.trim()) return res.status(400).json({ error: 'question required' });

    const discussChatId = `dashboard:teams-discuss:${chatId}`;
    try {
      const owner = ownerFirstName();
      const meta = readChatMeta(chatId);
      const title = meta?.chatTopic || null;
      const thread = readChatMessages({ chatId, limit: 30 });
      const lines = thread.map(m => {
        const who = (m.sender === OWNER_SENDER || OUTGOING.has(m.action)) ? owner : (m.sender || 'Unknown');
        return `[${who}]: ${(m.message || '').replace(/\s+/g, ' ').slice(0, 500)}`;
      }).join('\n');

      const composed =
`=== TEAMS CONVERSATION${title ? ` — ${title}` : ''} ===
Below is the recent Teams conversation ${owner} is looking at. They want to discuss it with you — give your opinion, analysis, or pull in relevant info with your tools (repositories, memories, connected work systems). This is a private discussion between you and ${owner}; do NOT send anything to the Teams chat.

${lines || '(no messages captured yet)'}
=== END CONVERSATION ===

${owner}'s message: ${question.trim()}`;

      const { text, toolsUsed, toolDetails } = await askKepler(composed, {
        chatId: discussChatId,
        senderName: owner,
        interactive: true,
      });
      if (text) appendChatMemory(discussChatId, { question: question.trim(), reply: text, sender: owner, toolDetails });
      res.json({ reply: text || '', toolsUsed: toolsUsed || [], toolDetails: toolDetails || [] });
    } catch (e) {
      console.error('[teams-discuss] failed:', e);
      res.status(500).json({ error: e.message });
    }
  });

  // GET /api/teams/attachment/:chatId/:messageId/:contentId
  // Proxies a Graph hostedContent (inline image) byte-stream through Kepler.
  // Browser can't auth Graph directly. We disk-cache to avoid re-fetching.
  router.get('/teams/attachment/:chatId/:messageId/:contentId', async (req, res) => {
    const { chatId, messageId, contentId } = req.params;
    const cachedPath = attachmentCachePath(messageId, contentId);
    const metaPath = cachedPath + '.meta';
    try {
      if (fs.existsSync(cachedPath)) {
        let mime = 'application/octet-stream';
        try { mime = fs.readFileSync(metaPath, 'utf8').trim() || mime; } catch { /* ignore */ }
        // Touch atime so LRU pruning sees it as recently used.
        try { fs.utimesSync(cachedPath, new Date(), fs.statSync(cachedPath).mtime); } catch { /* ignore */ }
        res.setHeader('Content-Type', mime);
        res.setHeader('Cache-Control', 'private, max-age=86400');
        return fs.createReadStream(cachedPath).pipe(res);
      }
      const token = await getToken();
      const url = `https://graph.microsoft.com/v1.0/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}/hostedContents/${encodeURIComponent(contentId)}/$value`;
      const r = await axios.get(url, {
        headers: { Authorization: `Bearer ${token}` },
        responseType: 'arraybuffer',
        timeout: 20_000,
      });
      const buf = Buffer.from(r.data);
      const mime = r.headers['content-type'] ?? 'application/octet-stream';
      try {
        fs.writeFileSync(cachedPath, buf);
        fs.writeFileSync(metaPath, mime);
        // Async-ish prune; runs once per fetch which is rare enough.
        setImmediate(pruneAttachmentCacheIfNeeded);
      } catch (e) {
        console.warn('[teams-attachment] cache write failed:', e.message);
      }
      res.setHeader('Content-Type', mime);
      res.setHeader('Cache-Control', 'private, max-age=86400');
      res.send(buf);
    } catch (e) {
      const status = e.response?.status ?? 502;
      res.status(status).json({ error: `attachment fetch failed: ${e.message}` });
    }
  });

  // POST /api/teams/backfill-rich { days?: 14 }
  // Re-fetches Graph messages for the last N days and patches existing
  // audit_log rows with messageHtml + attachments. Additive — never overwrites.
  router.post('/teams/backfill-rich', async (req, res) => {
    const days = Math.max(1, Math.min(60, parseInt(req.body?.days, 10) || 14));
    try {
      const result = await backfillRichContent({ days });
      res.json({ ok: true, ...result });
    } catch (e) {
      console.error('[teams-backfill-rich] failed:', e);
      res.status(500).json({ error: e.message });
    }
  });

  // POST /api/teams/backfill-group { days?: 14 }
  // One-shot: re-fetch watched group chats from Graph and insert each other person's
  // message as a 'group-message' audit row, so historical group threads show the
  // full conversation (live capture is forward-only). Deduped via messageId.
  router.post('/teams/backfill-group', async (req, res) => {
    const days = Math.max(1, Math.min(60, parseInt(req.body?.days, 10) || 14));
    try {
      const result = await backfillGroupMessages({ days });
      res.json({ ok: true, ...result });
    } catch (e) {
      console.error('[teams-backfill-group] failed:', e);
      res.status(500).json({ error: e.message });
    }
  });

  // POST /api/teams/sync-now — trigger immediate poll for both 1:1 and group chats
  router.post('/teams/sync-now', (req, res) => {
    const restarted = restartBackgroundTask(POLL_TASK) ? [POLL_TASK] : [];
    res.json({ ok: true, restarted });
  });

  return router;
}
