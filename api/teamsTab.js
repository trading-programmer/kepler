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
  readValenceTrendForChat,
  readChatMeta,
  isGroupChat,
} from '../core/db.js';
import { getProfile, clearAutoReplyState } from '../assistant/profiles.js';
import { readPrompt } from '../core/workspace.js';
import { ownerFirstName } from '../core/identity.js';
import { getToken, pendingLogin, ownerUserId } from '../core/auth.js';
import { restartBackgroundTask } from '../background.js';
import { findSimilarReplies, upsertEntry as upsertLearningEntry, compareDraftToActual } from '../assistant/learningStore.js';
import { searchMemories } from '../assistant/memoryStore.js';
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
      res.json({ chats });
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
        const list = await readGraphMessages(chatId, 50);
        const me = ownerUserId();
        return res.json({
          mode: 'live',
          messages: list.reverse().map((m) => {
            const rich = extractMessageRich(m), mine = !!me && m.from?.user?.id === me;
            return {
              id: m.id, ts: m.createdDateTime, action: mine ? 'owner-replied' : 'group-message',
              sender: mine ? OWNER_SENDER : m.from?.user?.displayName ?? m.from?.application?.displayName ?? 'Unknown',
              message: rich.plain, messageHtml: rich.html, attachments: rich.attachments, messageId: m.id,
              reactions: (m.reactions ?? []).map((r) => reactionOf(r, me)),
            };
          }),
        });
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

  // GET /api/teams/context?chatId=X — sidebar payload: profile, similar replies,
  // memory hits, open TODOs, valence trend. Independent sections are computed
  // in parallel. Each section is best-effort — a failure in one (e.g. Voyage
  // rate-limit) leaves it null/empty rather than failing the whole call.
  router.get('/teams/context', async (req, res) => {
    const chatId = req.query.chatId;
    if (!chatId) return res.status(400).json({ error: 'chatId required' });

    const latestIncoming = readLatestIncomingForChat(chatId);
    const queryText = latestIncoming?.message?.slice(0, 500) ?? '';
    // isGroup is determined ONLY by chatTopic / @thread chatId — never by
    // missing senderId (older audit rows may simply lack it).
    const meta = readChatMeta(chatId);
    const { isGroup } = meta;
    const senderIdForProfile = latestIncoming?.senderId ?? meta.senderId;

    const profile = (!isGroup && senderIdForProfile)
      ? getProfile(senderIdForProfile)
      : null;

    // Run async lookups in parallel; swallow failures per-section.
    const [similar, memory] = await Promise.all([
      queryText
        ? findSimilarReplies(queryText, { chatId, threshold: 0.5, topK: 4 }).catch(() => [])
        : Promise.resolve([]),
      queryText
        ? searchMemories(queryText, 4, 0.55).catch(() => [])
        : Promise.resolve([]),
    ]);

    const valenceTrend = readValenceTrendForChat(chatId, 12);

    res.json({
      isGroup,
      latestIncoming: latestIncoming
        ? { ts: latestIncoming.ts, sender: latestIncoming.sender, message: latestIncoming.message }
        : null,
      profile: profile
        ? {
            displayName: profile.displayName,
            role: profile.role,
            tonality: profile.tonality,
            language: profile.language,
            knowledge: profile.knowledge ?? [],
            topics: profile.topics ?? [],
            pinnedNotes: profile.pinnedNotes ?? [],
            messageCount: profile.messageCount,
            valenceAvg: profile.valenceAvg,
            lastSeen: profile.lastSeen,
            replyMode: profile.replyMode,
          }
        : null,
      similar: (similar ?? []).map(s => ({
        incoming: s.incomingMessage,
        reply: s.reply,
        outcome: s.outcome,
        similarity: s.similarity,
        contactName: s.contactName,
      })),
      memory: (memory ?? []).map(m => ({
        content: m.content,
        score: m.score,
        similarity: m.similarity,
        createdAt: m.createdAt,
      })),
      valenceTrend,
    });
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

    const [similar, memory] = await Promise.all([
      queryText ? findSimilarReplies(queryText, { chatId, threshold: 0.45, topK: 4 }).catch(() => []) : [],
      queryText ? searchMemories(queryText, 3, 0.55).catch(() => []) : [],
    ]);

    // Recent thread context (last 8 audited messages, oldest-first)
    const recentThread = readChatMessages({ chatId, limit: 8 });

    // Build user prompt with structured context blocks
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
    if (recentThread.length) {
      const lines = recentThread.map(m => {
        const who = (m.sender === OWNER_SENDER || OUTGOING.has(m.action)) ? owner : (m.sender ?? '?');
        return `- ${who}: "${(m.message ?? '').slice(0, 200)}"`;
      }).join('\n');
      sections.push(`## Recent thread (chronological)\n${lines}`);
    }
    sections.push(`## Message to draft a reply for\nFrom: ${incoming.sender ?? '?'}\nText: "${queryText}"\n\nDraft ${owner}'s reply now. Output ONLY the reply text, nothing else.`);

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
