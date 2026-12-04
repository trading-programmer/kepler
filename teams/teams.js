import fs from "fs";
import path from "path";
import axios from "axios";
import { getToken, ownerUserId, ownerTenantId } from "../core/auth.js";
import { ownerName, assistantName } from "../core/identity.js";
import { phrase } from "../core/i18n.js";
import { pluginConfig } from "../core/plugins.js";
import { askKepler, shouldReply, classifyMessage, indexTeamsMessage } from "../assistant/chatAgent.js";
import { getChatMemory, appendChatMemory } from "../assistant/memory.js";
import { recordMessage as recordProfileMessage, upsertProfile, formatCompactProfileTag, getSenderValenceBaseline, getProfile, markAutoReplied, clearAutoReplyState } from "../assistant/profiles.js";
import { evaluateConversationState } from "../assistant/conversationState.js";
import { distillMemories } from "../assistant/memoryStore.js";
import { upsertEntry as upsertLearningEntry, updateStyleInMemory } from "../assistant/learningStore.js";
import { seedProfile } from "../assistant/profileSeed.js";
import { getConfig } from "../core/config.js";
import { hasOwnerReplyForMessageId, hasGroupMessageForMessageId, readLastSkippedManualBefore, insertAudit, readChatMeta, updateAuditPayloadByMessageId, readLastSentAt } from "../core/db.js";
import sanitizeHtml from "sanitize-html";
import { claudeReserve } from "../assistant/claudeReserve.js";

// Every message the assistant writes from the owner's account opens with this line, put there by the code and not
// asked of the model: the reader always knows who wrote it. It also tells a later poll that the message is the
// assistant's and not the owner's, whatever happened in between (a restart, a lost seen list), so it never comes back
// as the owner's reply, voice or approved template.
const SIGNATURE = {
  en: { signature: "[{assistant}, assistant to {owner}]" },
  de: { signature: "[{assistant}, Assistent von {owner}]" },
};
export const assistantSignature = () => phrase(SIGNATURE, "signature", { owner: ownerName() });
export const signedByAssistant = (text) => `${assistantSignature()}\n${text}`;
// Signed in any language (the owner may have switched since). A quote of the assistant's message in the owner's own
// reply is no message of the assistant's.
export const isAssistantMessage = (msg) => {
  const text = String(msg.body?.content ?? "").replace(/<blockquote[\s\S]*?<\/blockquote>/gi, "").replace(/<[^>]*>/g, "").trimStart();
  return Object.values(SIGNATURE).some((t) => text.startsWith(t.signature.replace("{assistant}", assistantName()).replace("{owner}", ownerName())));
};

// The sender of the owner's own messages in the audit log (action owner-replied): a fixed label, not the name, so a
// renamed owner keeps their history.
export const OWNER_SENDER = "owner";

// The owner's Microsoft user id; the poll and the routes ask after a token was taken, which signs in first.
function requireOwnerUserId() {
  const id = ownerUserId();
  if (!id) throw new Error("the owner's Microsoft user id is unknown: sign in to Teams first");
  return id;
}

// What a Graph message's mentions of the owner read as ("Alex"), or undefined: the poll keeps them with each message,
// so what reads its rows (the wire, a chat's thread) knows a group message names the owner.
export function ownerMentions(msg, me = ownerUserId()) {
  const texts = (msg?.mentions ?? []).filter((x) => me && x.mentioned?.user?.id === me).map((x) => x.mentionText).filter(Boolean);
  return texts.length ? texts : undefined;
}

// Auto-replies to colleagues: only when the owner switched them on (plugin setting autoReply).
export const autoReplyOn = () => pluginConfig("teams").autoReply === true;

// A group chat the owner watches: its topic contains one of Settings › Teams › Watched group chats.
export function isWatchedGroup(chat, cfg = getConfig()) {
  const title = chat.topic?.toLowerCase() ?? "";
  return (cfg.scanGroupChats?.watchedTopics ?? []).some((t) => title.includes(t.toLowerCase()));
}

const TEAMS_POLL_STATE_FILE = path.resolve("data/teamsPoll.state.json");

function decodeHtmlEntities(str) {
  const named = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&apos;': "'", '&nbsp;': ' ' };
  return str
    .replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/gi, m => named[m.toLowerCase()] ?? m)
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)));
}

function extractAdaptiveCardText(attachments) {
  try {
    if (!attachments || !attachments.length) return '';
    const segments = [];

    function walkCardElements(elements) {
      if (Array.isArray(elements)) {
        for (const el of elements) walkCardElements(el);
        return;
      }
      if (!elements || typeof elements !== 'object') return;
      const el = elements;
      const type = el.type ?? '';
      if (type === 'TextBlock') {
        if (el.text) segments.push(el.text);
      } else if (type === 'RichTextBlock') {
        walkCardElements(el.inlines);
      } else if (type === 'FactSet') {
        for (const fact of (el.facts ?? [])) {
          if (fact.title || fact.value) segments.push(`${fact.title ?? ''}: ${fact.value ?? ''}`);
        }
      } else if (type === 'Image') {
        if (el.altText) segments.push(el.altText);
      } else if (type === 'ActionSet') {
        walkCardElements(el.actions);
      } else if (type === 'Action.Submit' || type === 'Action.OpenUrl' || type === 'Action.ShowCard') {
        if (el.title) segments.push(el.title);
      } else if (type === 'Container') {
        walkCardElements(el.items);
      } else if (type === 'ColumnSet') {
        walkCardElements(el.columns);
      } else if (type === 'Column') {
        walkCardElements(el.items);
      } else if (type === 'Table') {
        for (const row of (el.rows ?? [])) {
          for (const cell of (row.cells ?? [])) {
            walkCardElements(cell.items);
          }
        }
      } else {
        if (el.items) walkCardElements(el.items);
        if (el.body) walkCardElements(el.body);
        if (el.columns) walkCardElements(el.columns);
        if (el.actions) walkCardElements(el.actions);
      }
    }

    const adaptive = attachments.filter(a => a.contentType === 'application/vnd.microsoft.card.adaptive');
    for (const attachment of adaptive) {
      let card;
      try {
        card = JSON.parse(attachment.content);
      } catch {
        continue;
      }
      walkCardElements(card.body);
      walkCardElements(card.actions);
    }

    return segments.join('\n').trim();
  } catch {
    return '';
  }
}

export function extractMessageText(msg) {
  const bodyText = decodeHtmlEntities((msg.body?.content ?? "").replace(/<[^>]+>/g, "")).trim();
  const cardText = extractAdaptiveCardText(msg.attachments);
  return [bodyText, cardText].filter(Boolean).join('\n').trim();
}

// Rich extractor: returns { plain, html, attachments } where:
// - plain: stripped text (legacy path — feeds embeddings, classification, AI)
// - html: SANITIZED HTML preserving formatting, with hosted-content image
//   srcs rewritten to our proxy endpoint so the browser (no Graph token) can
//   load them.
// - attachments: array describing non-inline attachments (file cards) + a
//   compact list of inline images (so the renderer can show them as thumbs
//   even if the HTML body is empty / card-only).
function rewriteHostedImageSrc(html) {
  if (!html) return html;
  // Graph hosts inline images at
  //   https://graph.microsoft.com/v1.0/chats/{chatId}/messages/{messageId}/hostedContents/{hostedContentId}/$value
  // The client can't auth Graph directly, so we proxy through Kepler.
  return html.replace(
    /src="[^"]*\/chats\/([^/"]+)\/messages\/([^/"]+)\/hostedContents\/([^/"]+)\/\$value[^"]*"/gi,
    (_, chatId, messageId, contentId) =>
      `src="/api/teams/attachment/${encodeURIComponent(chatId)}/${encodeURIComponent(messageId)}/${encodeURIComponent(contentId)}"`
  );
}

// Convert Teams' <emoji id="grinning_face" alt="😀" type="grinning_face"></emoji>
// into the unicode char (alt) so plain-text strip preserves it AND the
// HTML renderer doesn't show an empty box.
function normalizeEmojiTags(html) {
  if (!html) return html;
  return html.replace(/<emoji\b[^>]*\balt="([^"]+)"[^>]*\/?>(?:<\/emoji>)?/gi, (_, alt) => alt);
}

// <at id='...'>Display Name</at>  →  @Display Name
function normalizeAtTags(html) {
  if (!html) return html;
  return html.replace(/<at\b[^>]*>([^<]*)<\/at>/gi, (_, name) => `@${name}`);
}

function extractAttachments(msg) {
  const out = [];
  for (const a of (msg.attachments ?? [])) {
    const ct = a.contentType ?? '';
    if (ct === 'application/vnd.microsoft.card.adaptive') continue; // text already merged
    if (ct === 'messageReference') continue; // quote/reply pointers — ignore for now
    const isImage = /image\//i.test(ct) || /image|hosted/i.test(a.contentUrl ?? '');
    out.push({
      id: a.id ?? null,
      kind: isImage ? 'image' : 'file',
      name: a.name ?? null,
      contentType: ct || null,
      contentUrl: a.contentUrl ?? null,
      teamsAppId: a.teamsAppId ?? null,
      thumbnailUrl: a.thumbnailUrl ?? null,
    });
  }
  return out;
}

function extractInlineImages(html) {
  if (!html) return [];
  const ids = [];
  const re = /hostedContents\/([^/"]+)\/\$value/gi;
  let m;
  while ((m = re.exec(html)) !== null) ids.push(m[1]);
  return [...new Set(ids)];
}

export function extractMessageRich(msg) {
  const plain = extractMessageText(msg);
  const rawHtml = msg.body?.content ?? "";
  let html = rawHtml;
  html = normalizeEmojiTags(html);
  html = normalizeAtTags(html);
  html = rewriteHostedImageSrc(html);
  // Sanitize. Keep image src + width/height + a/href/target. Strip any
  // inline scripts/handlers/iframes/etc. sanitize-html drops unknown attrs
  // by default and rewrites event handlers / javascript: URLs.
  html = sanitizeHtml(html, {
    allowedTags: [
      'a','b','i','u','s','strong','em','br','p','div','span',
      'ul','ol','li','blockquote','pre','code',
      'table','thead','tbody','tr','td','th',
      'img','h1','h2','h3','h4','hr',
    ],
    allowedAttributes: {
      a:   ['href', 'target', 'rel', 'title'],
      img: ['src', 'alt', 'width', 'height', 'title'],
      '*': ['title'],
    },
    allowedSchemes: ['http', 'https', 'mailto', 'tel'],
    allowedSchemesByTag: { img: ['http', 'https', 'data'] },
    // Re-allow our same-origin proxy paths for inline images.
    allowedSchemesAppliedToAttributes: ['href', 'src'],
    transformTags: {
      a: (tagName, attribs) => ({
        tagName: 'a',
        attribs: { ...attribs, target: '_blank', rel: 'noopener noreferrer' },
      }),
    },
  });
  return {
    plain,
    html: html.trim() || null,
    attachments: extractAttachments(msg),
    inlineImageIds: extractInlineImages(rawHtml),
  };
}

// Owner-reply learning pairing: when the owner replies, find the most recent message of someone else in the same
// fetched batch (or a recent skipped-manual audit row) and record the (incoming → owner's reply) pair into
// learning_events as 'owner_manual', so style profiling sees the owner's actual voice. NOT 'positive': that is
// reserved for an explicit thumbs-up on a real draft.
const LEARNING_PAIR_WINDOW_MS = 60 * 60 * 1000; // 60 min

async function pairOwnerReplyForLearning({ chat, ownerMsg, ownerText, recentMessages, myUserId }) {
  if (!ownerText) return;
  const ownerTs = new Date(ownerMsg.createdDateTime).getTime();
  if (!Number.isFinite(ownerTs)) return;

  // 1. Prefer pairing within the same fetch batch
  let prev = null;
  for (const cand of recentMessages) {
    if (cand.id === ownerMsg.id) continue;
    if (cand.from?.user?.id === myUserId) continue;
    if (cand.messageType !== 'message' || cand.deletedDateTime || cand.eventDetail) continue;
    const t = new Date(cand.createdDateTime).getTime();
    if (!Number.isFinite(t)) continue;
    if (t >= ownerTs) continue;
    if (ownerTs - t > LEARNING_PAIR_WINDOW_MS) continue;
    if (!prev || t > new Date(prev.createdDateTime).getTime()) prev = cand;
  }

  let incomingText = null;
  let contactName = null;
  if (prev) {
    incomingText = extractMessageText(prev);
    contactName = prev.from?.user?.displayName ?? null;
  } else {
    // 2. Fallback: most recent skipped-manual audit in this chat within window
    const sinceIso = new Date(ownerTs - LEARNING_PAIR_WINDOW_MS).toISOString();
    const audit = readLastSkippedManualBefore(chat.id, ownerMsg.createdDateTime, sinceIso);
    if (audit?.message) {
      incomingText = audit.message;
      contactName = audit.sender ?? null;
    }
  }

  if (!incomingText) return;
  try {
    await upsertLearningEntry({
      replyId: ownerMsg.id,
      chatId: chat.id,
      contactName,
      incomingMessage: incomingText,
      keplerReply: ownerText,
      outcome: "owner_manual",
    });
  } catch (e) {
    console.warn("[teams] owner-reply learning pair failed:", e.message);
  }
}

async function recordOwnerReply({ chat, msg, recentMessages, auditLog, myUserId }) {
  const rich = extractMessageRich(msg);
  const text = rich.plain;
  if (hasOwnerReplyForMessageId(msg.id)) return text;

  auditLog({
    action: 'owner-replied',
    ts: msg.createdDateTime,
    chatId: chat.id,
    sender: OWNER_SENDER,
    message: text || '(empty / attachment-only)',
    messageHtml: rich.html ?? undefined,
    attachments: rich.attachments.length ? rich.attachments : undefined,
    inlineImageIds: rich.inlineImageIds.length ? rich.inlineImageIds : undefined,
    messageId: msg.id,
    chatTopic: chat.topic ?? undefined,
  });

  if (text) {
    indexTeamsMessage({
      chatId: chat.id,
      author: ownerName(),
      authorId: myUserId,
      timestamp: msg.createdDateTime,
      text,
    }).catch(() => { /* fire-and-forget */ });

    await pairOwnerReplyForLearning({ chat, ownerMsg: msg, ownerText: text, recentMessages, myUserId });
  }
  return text;
}

const _seedingInProgress = new Set();

function maybeAutoSeed(senderId, profile) {
  if (!senderId || !profile) return;
  if (profile.seededAt || _seedingInProgress.has(senderId)) return;
  if (profile.seedFailedAt && (Date.now() - new Date(profile.seedFailedAt).getTime()) < 24 * 60 * 60 * 1000) return;
  const threshold = getConfig().profileSeedThreshold ?? 3;
  if ((profile.messageCount ?? 0) < threshold) return;

  _seedingInProgress.add(senderId);
  seedProfile(senderId)
    .then(result => {
      if (result.ok) {
        console.log(`[teams] Auto-seeded profile for ${profile.displayName} (${result.chunksUsed} chunks)`);
      } else {
        console.warn(`[teams] Auto-seed skipped for ${profile.displayName}: ${result.reason}`);
        upsertProfile(senderId, { seedFailedAt: new Date().toISOString() });
      }
    })
    .catch(e => {
      console.warn(`[teams] Auto-seed failed for ${profile.displayName}:`, e.message);
      upsertProfile(senderId, { seedFailedAt: new Date().toISOString() });
    })
    .finally(() => _seedingInProgress.delete(senderId));
}

function detectToneShift(senderId, currentValence) {
  if (currentValence == null || !Number.isFinite(currentValence)) return null;
  const baseline = getSenderValenceBaseline(senderId);
  if (!baseline) return null;
  const threshold = getConfig().toneShiftThreshold ?? 0.4;
  const delta = currentValence - baseline.avg;
  if (Math.abs(delta) < threshold) return null;

  // Determine shift description based on direction and magnitude
  const magnitude = Math.abs(delta) >= 0.7 ? 'sharply' : 'notably';
  if (delta > 0) {
    return currentValence > 0.3 ? `${magnitude} warmer than usual` : `${magnitude} more positive than usual`;
  } else {
    return currentValence < -0.3 ? `${magnitude} more tense than usual` : `${magnitude} cooler than usual`;
  }
}

export const pollHealth = {
  consecutiveErrors: 0,
  lastError: null,
  lastSuccessAt: null,
  backoffUntil: null,
};

const sleep = ms => new Promise(r => setTimeout(r, ms));

const GRAPH_TIMEOUT_MS = 15_000;
const MAX_PAGES = 20;

// `retries`: the poll's reads take 1 — a 502 waited out inside its round would hold it past its interval, and the next
// round comes anyway; a backfill reads once and waits.
async function graphGet(url, headers, { retries = 3 } = {}) {
  const maxRetries = retries;
  let lastError;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const res = await axios.get(url, { headers, timeout: GRAPH_TIMEOUT_MS });
      pollHealth.consecutiveErrors = 0;
      pollHealth.lastSuccessAt = new Date().toISOString();
      pollHealth.backoffUntil = null;
      return res;
    } catch (error) {
      const status = error.response?.status;
      if (status === 429 || status === 502 || status === 503 || status === 504) {
        const retryAfter = error.response?.headers?.["retry-after"];
        const delaySec = retryAfter
          ? parseInt(retryAfter, 10)
          : Math.min(30 * Math.pow(2, attempt - 1), 300);
        console.warn(`[teams] Graph ${status} — retry ${attempt}/${maxRetries} in ${delaySec}s`);
        lastError = { status, message: error.message, delayMs: delaySec * 1000 };
        if (attempt < maxRetries) {
          await sleep(delaySec * 1000);
        }
      } else {
        throw error;
      }
    }
  }
  pollHealth.consecutiveErrors++;
  pollHealth.lastError = { status: lastError.status, message: lastError.message, timestamp: new Date().toISOString() };
  pollHealth.backoffUntil = new Date(Date.now() + lastError.delayMs).toISOString();
  throw new Error(`Graph request failed after ${maxRetries} ${maxRetries === 1 ? "try" : "tries"}: ${lastError.message}`);
}

const RECENT_CHATS_URL = "https://graph.microsoft.com/v1.0/me/chats?$expand=lastMessagePreview&$orderby=lastMessagePreview/createdDateTime%20desc&$top=50";

// The chats with a message after `oldest` — and the rest of the page that reaches back past it — newest first, for both
// polls at once. Filtered by type, Graph pages through every chat before it filters (many pages a round, and past
// MAX_PAGES a chat would never be read); ordered by the last message, a quiet round is one request. (Not
// lastUpdatedDateTime: some tenants do not move it with new messages.)
export async function listChatsSince(oldest, headers, { get = graphGet } = {}) {
  const chats = [];
  let url = RECENT_CHATS_URL, pages = 0;
  while (url && pages++ < MAX_PAGES) {
    const r = await get(url, headers, { retries: 1 });
    const page = r.data.value ?? [];
    chats.push(...page);
    const last = page.findLast((c) => c.lastMessagePreview?.createdDateTime);
    if (last && new Date(last.lastMessagePreview.createdDateTime) <= new Date(oldest)) break;
    url = r.data["@odata.nextLink"] ?? null;
  }
  return chats;
}

function loadTeamsPollState() {
  if (!fs.existsSync(TEAMS_POLL_STATE_FILE)) {
    return { lastPollTimestamp: null, lastGroupPollTimestamp: null, seenIds: [] };
  }
  try {
    const state = JSON.parse(fs.readFileSync(TEAMS_POLL_STATE_FILE, "utf-8"));
    const raw = state.seenIds ?? [];
    state.seenIds = raw.map(entry =>
      typeof entry === 'string' ? { id: entry, ts: Date.now() } : entry
    );
    // Backward compat: if lastGroupPollTimestamp is missing, fall back to the
    // shared lastPollTimestamp so we don't replay ancient group messages.
    if (state.lastGroupPollTimestamp == null) {
      state.lastGroupPollTimestamp = state.lastPollTimestamp ?? null;
    }
    return state;
  } catch {
    return { lastPollTimestamp: null, lastGroupPollTimestamp: null, seenIds: [] };
  }
}

function saveTeamsPollState(state) {
  fs.writeFileSync(TEAMS_POLL_STATE_FILE, JSON.stringify(state, null, 2), "utf-8");
}

// Whether the assistant answers a batch of one sender's messages: never while auto-replies are off; else a mention in
// any of them counts (the batch is oldest first), else the sender's reply mode. Then not when its newest message is
// older than maxReplyAgeMinutes (after a downtime an old mention is not answered days later), nor within
// cooldownMinutes of the assistant's last reply in the chat.
export function replyDecision(msgs, chatId, cfg, { now = Date.now(), lastSentAt = readLastSentAt, autoReply = autoReplyOn() } = {}) {
  if (!autoReply) return { reply: false, reason: "auto-reply off" };
  const decisions = msgs.map((m) => shouldReply(m));
  const decision = decisions.find((d) => d.reply && d.reason === "mention") ?? decisions.at(-1);
  if (!decision.reply) return decision;
  const newest = Math.max(...msgs.map((m) => new Date(m.createdDateTime).getTime()));
  if (now - newest > (cfg.scanTeamsMessages?.maxReplyAgeMinutes ?? 10) * 60_000) return { reply: false, mode: decision.mode, reason: "too old" };
  const last = lastSentAt(chatId);
  if (last && now - new Date(last).getTime() < (cfg.scanTeamsMessages?.cooldownMinutes ?? 30) * 60_000) return { reply: false, mode: decision.mode, reason: "cooldown" };
  return decision;
}

// The question an auto-reply's turn gets: the chat's last messages before the batch, oldest first, then the batch.
const THREAD_MESSAGES = 10;
export function withThread(recentMessages, batch, combinedText) {
  const inBatch = new Set(batch.map((b) => b.msg.id));
  const before = recentMessages.filter((m) => !inBatch.has(m.id))
    .sort((a, b) => new Date(a.createdDateTime) - new Date(b.createdDateTime)).slice(-THREAD_MESSAGES)
    .map((m) => `[${m.createdDateTime?.slice(0, 16)}] ${isAssistantMessage(m) ? assistantName() : m.from?.user?.displayName ?? "?"}: ${extractMessageRich(m).plain.slice(0, 400)}`);
  return before.length ? `=== EARLIER IN THIS CHAT (oldest first) ===\n${before.join("\n")}\n=== END ===\n\n${combinedText}` : combinedText;
}

// The chats' messages read a few at a time (Graph answers in 1-2 s; one after another a busy round would overrun its
// interval). Each item's answer or its error, in the items' order: the chats are then handled one by one, so the
// replies and the audit keep their order.
export async function readEach(items, read, width = 4) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      try { out[i] = { value: await read(items[i]) }; } catch (error) { out[i] = { error }; }
    }
  }));
  return out;
}
const chatMessagesUrl = (chatId) => `https://graph.microsoft.com/v1.0/me/chats/${chatId}/messages?$top=50`;

// `chats`: listed once for both polls, newest first (pollAllTeams, listChatsSince); each takes its type and its watermark.
async function pollTeamsMessages(since, { cfg, auditLog, sendTeamsMessage, seenIds, chatRetrySince, chats }) {
  if (cfg.scanTeamsMessages?.enabled === false) return chatRetrySince;

  const token = await getToken();
  const headers = { Authorization: `Bearer ${token}` };
  const me = requireOwnerUserId();

  // By the preview's createdDateTime: `lastUpdatedDateTime` on chats does not reliably move with new messages.
  const oneOnOneChats = [];
  for (const chat of chats) {
    if (chat.chatType !== "oneOnOne") continue;
    const lastMsgAt = chat.lastMessagePreview?.createdDateTime;
    if (!lastMsgAt) continue;
    const chatSince = chatRetrySince[chat.id] ?? since;
    if (new Date(lastMsgAt) <= new Date(chatSince)) continue;
    oneOnOneChats.push({ chat, chatSince });
  }

  // One failing chat (e.g. a persistent 403/404) used to abort the whole poll
  // and freeze the global watermark: every chat was re-fetched from the frozen
  // since, and once seenIds expired (2h) old messages were auto-replied again.
  // Now a failed chat keeps its own retry watermark (the since it failed from)
  // until it succeeds, so none of its messages are skipped, while the global
  // watermark advances. A chat with nothing newer than its watermark drops out.
  const failedChats = {};
  const fetched = await readEach(oneOnOneChats, ({ chat }) => graphGet(chatMessagesUrl(chat.id), headers, { retries: 1 }));
  for (const [i, { chat, chatSince }] of oneOnOneChats.entries()) {
    try {
      if (fetched[i].error) throw fetched[i].error;
      const messagesRes = fetched[i].value;

      const recentMessages = (messagesRes.data.value ?? []).filter(m =>
        new Date(m.createdDateTime) > new Date(chatSince) &&
        m.messageType === "message" &&
        !m.deletedDateTime &&
        !m.eventDetail
      );

      // Phase 0: record the owner's own replies and compute lastOwnerTs for this chat — not the assistant's, sent from
      // the same account.
      let lastOwnerTs = 0;
      let ownerRepliedThisCycle = false;
      for (const msg of recentMessages) {
        if (msg.from?.user?.id !== me) continue;
        if (isAssistantMessage(msg)) { seenIds.set(msg.id, Date.now()); continue; }
        const t = new Date(msg.createdDateTime).getTime();
        if (Number.isFinite(t) && t > lastOwnerTs) lastOwnerTs = t;
        if (!seenIds.has(msg.id)) {
          seenIds.set(msg.id, Date.now());
          await recordOwnerReply({ chat, msg, recentMessages, auditLog, myUserId: me });
          ownerRepliedThisCycle = true;
        }
      }
      // The owner took over → the next incoming message gets the introduction again. The contact comes from the
      // audit-derived chat meta (a 1:1 chat has exactly one other sender on record).
      if (ownerRepliedThisCycle) {
        const contactId = readChatMeta(chat.id)?.senderId;
        if (contactId) clearAutoReplyState(contactId);
      }

      // Phase 1: Collect incoming — mark seenIds before any LLM calls
      const batch = [];
      const skippedDueToOwner = [];
      for (const msg of recentMessages) {
        if (msg.from?.user?.id === me) continue;
        if (seenIds.has(msg.id)) continue;
        seenIds.set(msg.id, Date.now());

        const rich = extractMessageRich(msg);
        const text = rich.plain;
        const hasAttachments = rich.attachments.length > 0 || rich.inlineImageIds.length > 0;
        // Allow attachment-only messages (image/file from a contact) into the
        // pipeline so they show up in the Teams tab — even if there's no text.
        if (!text && !hasAttachments) continue;

        // Indexed whether or not the owner has answered it already (the guard below would leave those unindexed).
        if (text) {
          indexTeamsMessage({
            chatId: chat.id,
            author: msg.from?.user?.displayName,
            authorId: msg.from?.user?.id,
            timestamp: msg.createdDateTime,
            text,
          }).catch(() => { /* fire-and-forget */ });
        }

        // Intra-cycle guard: if the owner answered later in the same fetch, skip auto-reply.
        const msgTs = new Date(msg.createdDateTime).getTime();
        if (lastOwnerTs > 0 && msgTs < lastOwnerTs) {
          skippedDueToOwner.push({ msg, text, rich });
          continue;
        }

        batch.push({ msg, text, rich });
      }
      // Oldest first: Graph lists the newest first.
      batch.sort((a, b) => new Date(a.msg.createdDateTime) - new Date(b.msg.createdDateTime));

      for (const { msg, text, rich } of skippedDueToOwner) {
        auditLog({
          action: 'skipped-owner-replied',
          chatId: chat.id,
          sender: msg.from?.user?.displayName,
          senderId: msg.from?.user?.id,
          message: text,
          messageHtml: rich.html ?? undefined,
          attachments: rich.attachments.length ? rich.attachments : undefined,
          inlineImageIds: rich.inlineImageIds.length ? rich.inlineImageIds : undefined,
          messageId: msg.id,
          ts: msg.createdDateTime,
          ownerReplyTs: new Date(lastOwnerTs).toISOString(),
        });
      }

      if (batch.length === 0) continue;

      // Phase 2: Process batch as a single unit
      const firstMsg = batch[0].msg;
      const senderId = firstMsg.from?.user?.id;
      const senderName = firstMsg.from?.user?.displayName;
      const senderRoleTag = formatCompactProfileTag(senderId);

      // Claude in reserve (assistant/claudeReserve.js): no auto-reply — the message waits for the owner, and stays theirs
      // after the reset (not answered hours late).
      const decided = replyDecision(batch.map((b) => b.msg), chat.id, cfg);
      const { reply, mode, reason } = decided.reply && claudeReserve() ? { ...decided, reply: false, reason: "claude-reserve" } : decided;

      const combinedText = batch.length === 1
        ? batch[0].text
        : batch.map(b => b.text).join('\n---\n');
      const combinedHtml = batch.length === 1
        ? batch[0].rich.html
        : batch.map(b => b.rich.html).filter(Boolean).join('<hr>') || null;
      const combinedAttachments = batch.flatMap(b => b.rich.attachments);
      const combinedInlineImageIds = batch.flatMap(b => b.rich.inlineImageIds);
      const richTopLevel = {
        messageHtml: combinedHtml ?? undefined,
        attachments: combinedAttachments.length ? combinedAttachments : undefined,
        inlineImageIds: combinedInlineImageIds.length ? combinedInlineImageIds : undefined,
      };
      const messageIds = batch.map(b => b.msg.id);
      const messages = batch.map(b => ({
        id: b.msg.id,
        ts: b.msg.createdDateTime,
        text: b.text,
        messageHtml: b.rich.html ?? undefined,
        attachments: b.rich.attachments.length ? b.rich.attachments : undefined,
        inlineImageIds: b.rich.inlineImageIds.length ? b.rich.inlineImageIds : undefined,
        senderId: b.msg.from?.user?.id ?? senderId,
        sender: b.msg.from?.user?.displayName ?? senderName,
      }));

      const classification = await classifyMessage({ message: combinedText, sender: senderName, senderRole: senderRoleTag });
      const category = classification?.category ?? null;
      const valence = classification?.valence ?? null;
      const senderProfile = recordProfileMessage(senderId, senderName, valence);
      maybeAutoSeed(senderId, senderProfile);
      const toneShift = detectToneShift(senderId, valence);

      if (reply) {
        const t0 = Date.now();
        const { introMode, newTopic } = await evaluateConversationState(getProfile(senderId), combinedText);
        // Vision: collect inline images + image-kind attachments from the batch
        // and fetch their bytes so Claude sees what the contact sees.
        const visionImages = await collectImagesForVision(chat.id, batch);
        // The chat's last messages come along: without them the turn sees only the assistant's own exchanges.
        const { text: replyText, templates, toolDetails, stopReason } = await askKepler(withThread(recentMessages, batch, combinedText), {
          chatId: chat.id, senderName, senderId, introMode,
          images: visionImages.length ? visionImages : undefined,
        });
        const replyDurationMs = Date.now() - t0;
        // A turn cut off at its turn limit ends on a half-thought ("One moment, let me look…"): nothing goes out.
        if (replyText && stopReason === "max-turns") {
          auditLog({ action: "empty", reason: "max-turns", chatId: chat.id, sender: senderName, senderId, senderRole: senderRoleTag ?? undefined, message: combinedText, ...richTopLevel, reply: replyText, category, valence, toneShift, messageCount: batch.length, messageIds, messages });
        } else if (replyText) {
          if (cfg.scanTeamsMessages.dryRun) {
            markAutoReplied(senderId, { newTopic });
            auditLog({ action: "dry-run", chatId: chat.id, sender: senderName, senderId, senderRole: senderRoleTag ?? undefined, message: combinedText, ...richTopLevel, reply: replyText, templates: templates?.length ? templates : undefined, replyDurationMs, category, valence, toneShift, messageCount: batch.length, messageIds, messages, introMode });
            try {
              await upsertLearningEntry({
                replyId: firstMsg.id,
                chatId: chat.id,
                contactName: senderName,
                incomingMessage: combinedText,
                keplerReply: replyText,
                outcome: "passive_dryrun",
              });
              updateStyleInMemory(chat.id);
            } catch (e) {
              console.warn("[learning] style update error:", e.message);
            }
          } else {
            const sentId = await sendTeamsMessage(chat.id, signedByAssistant(replyText));
            if (sentId) seenIds.set(sentId, Date.now());
            markAutoReplied(senderId, { newTopic });
            auditLog({ action: "sent", sentMessageId: sentId ?? undefined, chatId: chat.id, sender: senderName, senderId, senderRole: senderRoleTag ?? undefined, message: combinedText, ...richTopLevel, reply: replyText, templates: templates?.length ? templates : undefined, replyDurationMs, category, valence, toneShift, messageCount: batch.length, messageIds, messages, introMode });
            try {
              await upsertLearningEntry({
                replyId: firstMsg.id,
                chatId: chat.id,
                contactName: senderName,
                incomingMessage: combinedText,
                keplerReply: replyText,
                // The assistant's own reply, sent unseen: nothing the owner approved, so never a template or their style.
                outcome: "kepler_sent",
              });
              updateStyleInMemory(chat.id);
            } catch (e) {
              console.warn("[learning] style update error:", e.message);
            }
          }
          appendChatMemory(chat.id, { question: combinedText, reply: replyText, sender: senderName, toolDetails });
          distillMemories(combinedText, replyText, chat.id, { name: senderName, role: senderProfile?.role }).catch(e => console.warn("[memory] distill error:", e.message));
        } else {
          auditLog({ action: "empty", chatId: chat.id, sender: senderName, senderId, senderRole: senderRoleTag ?? undefined, message: combinedText, ...richTopLevel, category, valence, toneShift, messageCount: batch.length, messageIds, messages });
        }
      } else {
        auditLog({ action: "skipped-manual", reason, chatId: chat.id, sender: senderName, senderRole: senderRoleTag ?? undefined, message: combinedText, ...richTopLevel, senderId, category, valence, toneShift, messageCount: batch.length, messageIds, messages });
      }

    } catch (e) {
      failedChats[chat.id] = chatSince;
      console.error(`[teams] 1:1 chat ${chat.id} failed — retrying from ${chatSince}:`, e.response?.data || e.message);
    }
  }
  return failedChats;
}

async function pollGroupChatMessages(since, { cfg, auditLog, seenIds, chatRetrySince, chats }) {
  if (!cfg.scanGroupChats?.enabled) return chatRetrySince;

  const token = await getToken();
  const headers = { Authorization: `Bearer ${token}` };
  const me = requireOwnerUserId();

  // By lastMessagePreview, as the 1:1 poll.
  const groupChats = [];
  for (const c of chats) {
    if (c.chatType !== "group") continue;
    const lastMsgAt = c.lastMessagePreview?.createdDateTime;
    const chatSince = chatRetrySince[c.id] ?? since;
    if (!lastMsgAt || new Date(lastMsgAt) <= new Date(chatSince)) continue;
    groupChats.push({ chat: c, chatSince });
  }

  // Per-chat retry watermark, same as the 1:1 poll: one failing group chat
  // no longer aborts the others or freezes the group watermark.
  const failedChats = {};
  const watched = groupChats.filter(({ chat }) => isWatchedGroup(chat, cfg));
  const fetched = await readEach(watched, ({ chat }) => graphGet(chatMessagesUrl(chat.id), headers, { retries: 1 }));
  for (const [i, { chat, chatSince }] of watched.entries()) {
    try {
      if (fetched[i].error) throw fetched[i].error;
      const messagesRes = fetched[i].value;

      const recentMessages = (messagesRes.data.value ?? []).filter(m =>
        new Date(m.createdDateTime) > new Date(chatSince) &&
        m.messageType === "message" &&
        !m.deletedDateTime &&
        !m.eventDetail
      );

      // Phase 0: record the owner's own replies and compute lastOwnerTs for this chat — not the assistant's, sent from
      // the same account.
      let lastOwnerTs = 0;
      for (const msg of recentMessages) {
        if (msg.from?.user?.id !== me) continue;
        if (isAssistantMessage(msg)) { seenIds.set(msg.id, Date.now()); continue; }
        const t = new Date(msg.createdDateTime).getTime();
        if (Number.isFinite(t) && t > lastOwnerTs) lastOwnerTs = t;
        if (!seenIds.has(msg.id)) {
          seenIds.set(msg.id, Date.now());
          await recordOwnerReply({ chat, msg, recentMessages, auditLog, myUserId: me });
        }
      }

      // Phase 1: collect valid messages into a batch
      const batch = [];
      const skippedDueToOwner = [];
      const profiledSenders = new Set();
      for (const msg of recentMessages) {
        if (msg.from?.user?.id === me) continue;
        if (seenIds.has(msg.id)) continue;
        seenIds.set(msg.id, Date.now());

        const rich = extractMessageRich(msg);
        const text = rich.plain;
        const hasAttachments = rich.attachments.length > 0 || rich.inlineImageIds.length > 0;
        if (!text && !hasAttachments) continue;

        const msgTs = new Date(msg.createdDateTime).getTime();
        if (lastOwnerTs > 0 && msgTs < lastOwnerTs) {
          skippedDueToOwner.push({ msg, text, rich });
          continue;
        }

        const senderId = msg.from?.user?.id;
        const senderName = msg.from?.user?.displayName;

        if (!profiledSenders.has(senderId)) {
          profiledSenders.add(senderId);
          const senderProfile = recordProfileMessage(senderId, senderName, undefined);
          maybeAutoSeed(senderId, senderProfile);
        }

        if (text) {
          indexTeamsMessage({
            chatId: chat.id,
            author: senderName,
            authorId: senderId,
            timestamp: msg.createdDateTime,
            text,
          }).catch(() => { /* fire-and-forget */ });
        }

        batch.push({ msg, text, rich, senderId, senderName });
      }

      for (const { msg, text, rich } of skippedDueToOwner) {
        auditLog({
          action: 'skipped-owner-replied',
          chatId: chat.id,
          sender: msg.from?.user?.displayName,
          senderId: msg.from?.user?.id,
          message: text,
          messageHtml: rich.html ?? undefined,
          attachments: rich.attachments.length ? rich.attachments : undefined,
          inlineImageIds: rich.inlineImageIds.length ? rich.inlineImageIds : undefined,
          messageId: msg.id,
          ts: msg.createdDateTime,
          ownerReplyTs: new Date(lastOwnerTs).toISOString(),
          groupTopic: chat.topic ?? undefined,
        });
      }

      // Phase 2: process the batch as a single unit
      if (batch.length === 0) continue;

      const combinedText = batch.length === 1
        ? batch[0].text
        : batch.map(b => `[${b.senderName}]: ${b.text}`).join('\n---\n');
      const combinedHtml = batch.length === 1
        ? batch[0].rich.html
        : batch.map(b => b.rich.html).filter(Boolean).join('<hr>') || null;
      const combinedAttachments = batch.flatMap(b => b.rich.attachments);
      const combinedInlineImageIds = batch.flatMap(b => b.rich.inlineImageIds);
      const richTopLevel = {
        messageHtml: combinedHtml ?? undefined,
        attachments: combinedAttachments.length ? combinedAttachments : undefined,
        inlineImageIds: combinedInlineImageIds.length ? combinedInlineImageIds : undefined,
      };

      const senderRoleTag = formatCompactProfileTag(batch[0].senderId);
      const classification = await classifyMessage({ message: combinedText, sender: batch[0].senderName, senderRole: senderRoleTag });
      const category = classification?.category ?? null;
      const valence = classification?.valence ?? null;
      const toneShift = detectToneShift(batch[0].senderId, valence);

      // Shared payload for the batch's audit row — identical whether or not the
      // batch warrants a TODO. Only action + reason differ between the two cases.
      const baseAudit = {
        chatId: chat.id,
        sender: batch[0].senderName,
        senderId: batch[0].senderId,
        senderRole: senderRoleTag ?? undefined,
        // chatTopic so the chat-list title resolves from the group's own rows,
        // even in watched groups where the owner never replied (no owner-replied row).
        chatTopic: chat.topic ?? undefined,
        message: combinedText,
        ...richTopLevel,
        // Order by the batch's newest message time so the conversation view
        // interleaves correctly with the owner-replied rows (which also use
        // message time), instead of clumping at poll time. ISO strings compare
        // lexicographically, and Graph's message order isn't guaranteed, so max.
        ts: batch.reduce((mx, b) => (b.msg.createdDateTime > mx ? b.msg.createdDateTime : mx), batch[0].msg.createdDateTime),
        category,
        valence,
        toneShift,
        messageCount: batch.length,
        messageIds: batch.map(b => b.msg.id),
        senders: [...new Set(batch.map(b => b.senderName))],
        messages: batch.map(b => ({
          id: b.msg.id,
          ts: b.msg.createdDateTime,
          text: b.text,
          messageHtml: b.rich.html ?? undefined,
          attachments: b.rich.attachments.length ? b.rich.attachments : undefined,
          inlineImageIds: b.rich.inlineImageIds.length ? b.rich.inlineImageIds : undefined,
          senderId: b.senderId,
          sender: b.senderName,
          mentionsMe: ownerMentions(b.msg),
        })),
      };

      // Record the incoming messages so the Teams-tab conversation view shows
      // the full group thread, not just the owner's own replies.
      auditLog({ action: "group-message", ...baseAudit });
    } catch (e) {
      failedChats[chat.id] = chatSince;
      console.error(`[teams] group chat ${chat.id} failed — retrying from ${chatSince}:`, e.response?.data || e.message);
    }
  }
  return failedChats;
}

export async function pollAllTeams({ cfg, auditLog, sendTeamsMessage }) {
  if (cfg.scanTeamsMessages?.enabled === false && !cfg.scanGroupChats?.enabled) return;

  if (pollHealth.backoffUntil && new Date(pollHealth.backoffUntil) > new Date()) {
    console.log(`[teams] in backoff until ${pollHealth.backoffUntil} — skipping poll`);
    return;
  }

  const pollState = loadTeamsPollState();
  const now = new Date();
  // On first run / state reset, only look back 2 minutes to avoid processing stale messages
  const since = pollState.lastPollTimestamp || new Date(now.getTime() - 120_000).toISOString();
  const groupSince = pollState.lastGroupPollTimestamp || since;
  const newSince = new Date(now.getTime()).toISOString();
  const SEEN_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
  const SEEN_CAP = 500;
  const nowMs = Date.now();

  // Build Map<id, ts> from persisted state, evicting expired entries
  const seenIds = new Map();
  for (const entry of pollState.seenIds) {
    if ((nowMs - entry.ts) < SEEN_TTL_MS) {
      seenIds.set(entry.id, entry.ts);
    }
  }

  let oneToOneOk = true;
  let groupOk = true;
  // chatId → since of 1:1 chats whose last fetch failed (see pollTeamsMessages)
  let chatRetrySince = pollState.chatRetrySince ?? {};
  let groupRetrySince = pollState.groupRetrySince ?? {};
  // One list for both polls, newest first, down to the oldest watermark either holds (listChatsSince). A list that
  // failed fails both: their watermarks stay.
  const oldest = [since, groupSince, ...Object.values(chatRetrySince), ...Object.values(groupRetrySince)]
    .reduce((a, b) => (new Date(b) < new Date(a) ? b : a));
  let chats = null;
  try {
    chats = await listChatsSince(oldest, { Authorization: `Bearer ${await getToken()}` });
  } catch (e) {
    oneToOneOk = groupOk = false;
    console.error("[teams] the chats were not listed:", e.response?.data || e.message);
  }
  // The 1:1 and the group poll side by side (one after the other they could overrun the interval). Their chats are
  // apart; seenIds holds message ids.
  if (chats) {
    const [oneToOne, group] = await Promise.allSettled([
      pollTeamsMessages(since, { cfg, auditLog, sendTeamsMessage, seenIds, chatRetrySince, chats }),
      pollGroupChatMessages(groupSince, { cfg, auditLog, seenIds, chatRetrySince: groupRetrySince, chats }),
    ]);
    if (oneToOne.status === "fulfilled") chatRetrySince = oneToOne.value;
    else {
      oneToOneOk = false;
      console.error("[teams] 1:1 chat poll failed:", oneToOne.reason?.response?.data || oneToOne.reason?.message);
    }
    if (group.status === "fulfilled") groupRetrySince = group.value;
    else {
      groupOk = false;
      console.error("[teams] group chat poll failed:", group.reason?.response?.data || group.reason?.message);
    }
  }

  // Keep last 500 IDs (TTL-evicted), persist as [{id,ts}]
  let seenArr = [...seenIds.entries()].map(([id, ts]) => ({ id, ts }));
  seenArr.sort((a, b) => a.ts - b.ts);
  if (seenArr.length > SEEN_CAP) seenArr = seenArr.slice(-SEEN_CAP);
  // Each watermark advances only if its own poll succeeded — so a group poll
  // failure does not cause the 1:1 path to replay, and vice versa.
  saveTeamsPollState({
    lastPollTimestamp: oneToOneOk ? newSince : since,
    lastGroupPollTimestamp: groupOk ? newSince : groupSince,
    chatRetrySince,
    groupRetrySince,
    seenIds: seenArr,
  });
}

/**
 * One-shot backfill for the Teams-tab conversation view: scan watched GROUP
 * chats for the last `days` days and insert each message of someone else as a
 * 'group-message' audit_log row (deduped via messageId against existing live
 * batched rows + prior backfill rows). 1:1 chats are skipped — their incoming
 * side is already captured by the reply pipeline. No LLM classification here
 * (historical bulk can be hundreds of messages), so category/valence stay null.
 *
 * Returns { chatsScanned, messagesFound, auditsInserted, skippedExisting, days }.
 */
export async function backfillGroupMessages({ days = 14 } = {}) {
  const cfg = getConfig();
  const sinceDate = new Date(Date.now() - days * 86_400_000);
  const token = await getToken();
  const headers = { Authorization: `Bearer ${token}` };
  const myUserId = requireOwnerUserId();

  // Collect watched group chats (mirror the live group poll's watched filter).
  const groupChats = [];
  let url = `https://graph.microsoft.com/v1.0/me/chats?$filter=${encodeURIComponent("chatType eq 'group'")}&$expand=lastMessagePreview&$top=50`;
  let pages = 0;
  while (url && pages < MAX_PAGES) {
    pages++;
    const res = await graphGet(url, headers);
    for (const chat of (res.data.value ?? [])) {
      if (chat.chatType !== 'group') continue;
      const lastMsgAt = chat.lastMessagePreview?.createdDateTime;
      if (!lastMsgAt || new Date(lastMsgAt) < sinceDate) continue;
      if (!isWatchedGroup(chat, cfg)) continue;
      groupChats.push(chat);
    }
    url = res.data["@odata.nextLink"] ?? null;
  }

  let messagesFound = 0;
  let auditsInserted = 0;
  let skippedExisting = 0;

  for (const chat of groupChats) {
    let mUrl = `https://graph.microsoft.com/v1.0/me/chats/${chat.id}/messages?$top=50`;
    let mPages = 0;
    let stop = false;
    while (mUrl && mPages < MAX_PAGES && !stop) {
      mPages++;
      let res;
      try {
        res = await graphGet(mUrl, headers);
      } catch (e) {
        console.warn(`[backfill-group] graph fetch failed for chat ${chat.id}:`, e.message);
        break;
      }
      for (const msg of (res.data.value ?? [])) {
        if (new Date(msg.createdDateTime) < sinceDate) { stop = true; break; }
        if (msg.messageType !== 'message' || msg.deletedDateTime || msg.eventDetail) continue;
        if (msg.from?.user?.id === myUserId) continue; // the owner's own → owner-replied path
        messagesFound++;
        if (hasGroupMessageForMessageId(msg.id)) { skippedExisting++; continue; }

        const rich = extractMessageRich(msg);
        const text = rich.plain;
        const hasAttachments = rich.attachments.length > 0 || rich.inlineImageIds.length > 0;
        if (!text && !hasAttachments) continue;

        insertAudit({
          ts: msg.createdDateTime,
          action: 'group-message',
          chatId: chat.id,
          sender: msg.from?.user?.displayName ?? 'Unknown',
          senderId: msg.from?.user?.id,
          message: text || '(attachment-only)',
          messageHtml: rich.html ?? undefined,
          attachments: rich.attachments.length ? rich.attachments : undefined,
          inlineImageIds: rich.inlineImageIds.length ? rich.inlineImageIds : undefined,
          messageId: msg.id,
          chatTopic: chat.topic ?? undefined,
          backfill: true,
        });
        auditsInserted++;
      }
      mUrl = res.data["@odata.nextLink"] ?? null;
    }
  }

  return { chatsScanned: groupChats.length, messagesFound, auditsInserted, skippedExisting, days };
}

// Cap per-evaluate to keep token cost predictable. Anthropic accepts more
// but we don't want a 20-image group thread to spike the bill.
const VISION_MAX_IMAGES_PER_TURN = 4;

/**
 * Walk a batch of incoming messages, fetch their hosted-content image bytes
 * via Graph, and return a Claude-vision-ready array of `{contentType, base64}`.
 * Best-effort: a fetch failure on one image doesn't block the reply.
 */
export async function collectImagesForVision(chatId, batch) {
  const tasks = [];
  outer: for (const b of batch) {
    const ids = Array.isArray(b.rich?.inlineImageIds) ? b.rich.inlineImageIds : [];
    for (const cid of ids) {
      if (tasks.length >= VISION_MAX_IMAGES_PER_TURN) break outer;
      tasks.push({ messageId: b.msg.id, contentId: cid });
    }
  }
  if (tasks.length === 0) return [];
  const results = await Promise.all(tasks.map(async t => {
    try {
      const { buffer, contentType } = await fetchHostedContent(chatId, t.messageId, t.contentId);
      // Anthropic supports png/jpeg/gif/webp. Anything else (svg, heic) is
      // dropped — Claude would reject it anyway.
      if (!/^image\/(png|jpe?g|gif|webp)$/i.test(contentType)) return null;
      return { contentType, base64: buffer.toString('base64') };
    } catch (e) {
      console.warn(`[teams-vision] fetch ${t.contentId} failed:`, e.message);
      return null;
    }
  }));
  return results.filter(Boolean);
}

/**
 * Fetch a hosted-content (inline image) byte-stream from Graph and return
 * { buffer, contentType }. Used by both the attachment proxy endpoint and
 * the auto-reply vision path. No caching here — the proxy adds disk cache;
 * the vision path needs raw bytes once per evaluate cycle.
 */
export async function fetchHostedContent(chatId, messageId, contentId) {
  const token = await getToken();
  const url = `https://graph.microsoft.com/v1.0/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}/hostedContents/${encodeURIComponent(contentId)}/$value`;
  const r = await axios.get(url, {
    headers: { Authorization: `Bearer ${token}` },
    responseType: 'arraybuffer',
    timeout: 20_000,
  });
  return {
    buffer: Buffer.from(r.data),
    contentType: r.headers['content-type'] ?? 'application/octet-stream',
  };
}

/**
 * Walk the user's 1:1 + watched group chats for the last `days` days, run
 * extractMessageRich() on each Graph message, and additively patch all
 * audit_log rows that reference the message id with the extracted html +
 * attachments. Existing fields are NEVER overwritten (additive only).
 *
 * Returns { chatsScanned, messagesScanned, rowsPatched }.
 */
export async function backfillRichContent({ days = 14 } = {}) {
  const cfg = getConfig();
  const sinceIso = new Date(Date.now() - days * 86_400_000).toISOString();
  const sinceDate = new Date(sinceIso);

  const token = await getToken();
  const headers = { Authorization: `Bearer ${token}` };

  // 1. Collect chats (mirror live polls)
  const allChats = [];
  for (const filter of ["chatType eq 'oneOnOne'", "chatType eq 'group'"]) {
    let url = `https://graph.microsoft.com/v1.0/me/chats?$filter=${encodeURIComponent(filter)}&$expand=lastMessagePreview&$top=50`;
    let pages = 0;
    while (url && pages < MAX_PAGES) {
      pages++;
      const r = await graphGet(url, headers);
      for (const chat of (r.data.value ?? [])) {
        const lastMsgAt = chat.lastMessagePreview?.createdDateTime;
        if (!lastMsgAt || new Date(lastMsgAt) < sinceDate) continue;
        if (chat.chatType === 'group' && !isWatchedGroup(chat, cfg)) continue;
        allChats.push(chat);
      }
      url = r.data["@odata.nextLink"] ?? null;
    }
  }

  let messagesScanned = 0;
  let rowsPatched = 0;

  for (const chat of allChats) {
    let url = `https://graph.microsoft.com/v1.0/me/chats/${chat.id}/messages?$top=50`;
    let pages = 0;
    let stop = false;
    while (url && pages < MAX_PAGES && !stop) {
      pages++;
      let res;
      try {
        res = await graphGet(url, headers);
      } catch (e) {
        console.warn(`[backfill-rich] graph fetch failed for chat ${chat.id}:`, e.message);
        break;
      }
      for (const m of (res.data.value ?? [])) {
        const ts = new Date(m.createdDateTime);
        if (ts < sinceDate) { stop = true; break; }
        if (m.messageType !== 'message' || m.deletedDateTime || m.eventDetail) continue;
        messagesScanned++;
        const rich = extractMessageRich(m);
        if (!rich.html && rich.attachments.length === 0 && rich.inlineImageIds.length === 0) continue;
        const patch = {
          messageHtml: rich.html ?? undefined,
          attachments: rich.attachments.length ? rich.attachments : undefined,
          inlineImageIds: rich.inlineImageIds.length ? rich.inlineImageIds : undefined,
        };
        const updated = updateAuditPayloadByMessageId(m.id, patch);
        rowsPatched += updated;
      }
      url = res.data["@odata.nextLink"] ?? null;
    }
  }

  return { chatsScanned: allChats.length, messagesScanned, rowsPatched, days };
}

// ── The owner's chats on request (assistant/tools/teams.js listTeamsChats, readTeamsChat) ─────────
// Every chat, not only the indexed history. Not through graphGet, whose health is the poll's.
const CHAT_PAGES = 8; // with its members a page holds 25 chats

// Every chat with its members and its last message (Graph does not sort them).
export async function listChats() {
  const headers = { Authorization: `Bearer ${await getToken()}` };
  const chats = [];
  let url = "https://graph.microsoft.com/v1.0/me/chats?$expand=members,lastMessagePreview&$top=50";
  for (let page = 0; url && page < CHAT_PAGES; page++) {
    const r = await axios.get(url, { headers, timeout: GRAPH_TIMEOUT_MS });
    chats.push(...(r.data.value ?? []));
    url = r.data["@odata.nextLink"] ?? null;
  }
  return chats;
}

// The chats with the latest message first, without their members (expanding them makes a page several times slower);
// chatMembers gives the names where a chat has no topic.
export async function listRecentChats(pages = 3) {
  const headers = { Authorization: `Bearer ${await getToken()}` };
  const chats = [];
  let url = RECENT_CHATS_URL;
  for (let page = 0; url && page < pages; page++) {
    const r = await axios.get(url, { headers, timeout: GRAPH_TIMEOUT_MS });
    chats.push(...(r.data.value ?? []));
    url = r.data["@odata.nextLink"] ?? null;
  }
  return chats;
}

// The members of chats, 20 chats a request (Graph $batch): chatId → [{ userId, displayName }].
export async function chatMembers(chatIds) {
  const headers = { Authorization: `Bearer ${await getToken()}` };
  const out = new Map();
  for (let i = 0; i < chatIds.length; i += 20) {
    const ids = chatIds.slice(i, i + 20);
    const requests = ids.map((id, k) => ({ id: String(k), method: "GET", url: `/chats/${encodeURIComponent(id)}/members` }));
    const r = await axios.post("https://graph.microsoft.com/v1.0/$batch", { requests }, { headers, timeout: GRAPH_TIMEOUT_MS });
    for (const res of r.data.responses ?? []) {
      if (res.status === 200) out.set(ids[Number(res.id)], (res.body?.value ?? []).map((m) => ({ userId: m.userId, displayName: m.displayName })));
    }
  }
  return out;
}

// A chat's latest messages, newest first; system events and deleted ones left out.
export async function readChatMessages(chatId, top = 30) {
  const headers = { Authorization: `Bearer ${await getToken()}` };
  const r = await axios.get(`https://graph.microsoft.com/v1.0/me/chats/${encodeURIComponent(chatId)}/messages?$top=${top}`, { headers, timeout: GRAPH_TIMEOUT_MS });
  return (r.data.value ?? []).filter((m) => m.messageType === "message" && !m.deletedDateTime);
}

// `message` is plain text (every caller passes plain text). Sent as escaped
// HTML: in a plain-text body Teams silently drops anything tag-like
// (List<string>, <REGION>).
// The sent message's id: the poll that sees it next knows it as sent. 20 s at most: a hung send held the poll.
export async function sendTeamsMessage(chatId, message) {
  const token = await getToken();
  const url = `https://graph.microsoft.com/v1.0/chats/${chatId}/messages`;
  const content = escapeHtml(message).replace(/\r?\n/g, '<br>');
  const r = await axios.post(url, { body: { contentType: 'html', content } }, { headers: { Authorization: `Bearer ${token}` }, timeout: 20_000 });
  return r.data?.id ?? null;
}

// The owner's reaction to a message, any emoji (Graph chatMessage setReaction / unsetReaction; ChatMessage.Send). 15 s
// at most, as a send.
export async function setTeamsReaction(chatId, messageId, reaction, { remove = false } = {}) {
  const token = await getToken();
  const url = `https://graph.microsoft.com/v1.0/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}/${remove ? 'unsetReaction' : 'setReaction'}`;
  await axios.post(url, { reactionType: reaction }, { headers: { Authorization: `Bearer ${token}` }, timeout: 15_000 });
}

// A chat hidden for the owner, as Teams' Hide does: gone from their chat list until its next message (Graph
// hideForUser, Chat.ReadWrite). There is no delete: Graph deletes a chat only with an application permission.
export async function hideTeamsChat(chatId) {
  const token = await getToken();
  const tenantId = ownerTenantId();
  if (!tenantId) throw new Error("the signed-in account's tenant is unknown");
  await axios.post(`https://graph.microsoft.com/v1.0/chats/${encodeURIComponent(chatId)}/hideForUser`,
    { user: { id: requireOwnerUserId(), tenantId } }, { headers: { Authorization: `Bearer ${token}` }, timeout: 15_000 });
}

// The owner leaves a group or meeting chat: their membership removed (Graph DELETE /chats/{id}/members/{membershipId}).
export async function leaveTeamsChat(chatId) {
  const headers = { Authorization: `Bearer ${await getToken()}` };
  const userId = requireOwnerUserId();
  const base = `https://graph.microsoft.com/v1.0/chats/${encodeURIComponent(chatId)}/members`;
  const members = (await axios.get(base, { headers, timeout: 15_000 })).data.value ?? [];
  const mine = members.find((m) => m.userId === userId);
  if (!mine) throw new Error('the owner is not a member of this chat');
  await axios.delete(`${base}/${encodeURIComponent(mine.id)}`, { headers, timeout: 15_000 });
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Send a Teams message with inline images. Each `images` entry is
 * `{ contentType, buffer }` — typically PNG/JPEG/GIF from a paste/drop.
 * We embed them via the Graph hostedContents temporaryId mechanism so the
 * final message renders inline (Teams clients show the image, not a link).
 *
 * `text` is plain text; we wrap it in <p>...</p> and concat the <img> tags.
 * Empty text + only images is fine.
 */
export async function sendTeamsMessageWithImages(chatId, text, images = []) {
  const token = await getToken();
  const url = `https://graph.microsoft.com/v1.0/chats/${encodeURIComponent(chatId)}/messages`;

  const hostedContents = images.map((img, i) => ({
    '@microsoft.graph.temporaryId': String(i + 1),
    contentBytes: img.buffer.toString('base64'),
    contentType: img.contentType || 'image/png',
  }));

  const imgTags = images.map((_, i) =>
    `<p><img src="../hostedContents/${i + 1}/$value" alt="image"></p>`
  ).join('');
  const textBlock = text?.trim() ? `<p>${escapeHtml(text.trim())}</p>` : '';
  const content = (textBlock + imgTags) || '<p></p>';

  const body = {
    body: { contentType: 'html', content },
    ...(hostedContents.length ? { hostedContents } : {}),
  };

  const r = await axios.post(url, body, {
    headers: { Authorization: `Bearer ${token}` },
    maxBodyLength: 32 * 1024 * 1024,
    maxContentLength: 32 * 1024 * 1024,
  });
  return r.data; // returns the new message object incl. id + populated body
}