import axios from "axios";
import { getProfile, upsertProfile } from "./profiles.js";
import { addMemory } from "./memoryStore.js";
import { getToken, ownerUserId } from "../core/auth.js";
import { readAllEmbeddings } from "../core/db.js";
import { getConfig } from "../core/config.js";
import { ownerFirstName, assistantName } from "../core/identity.js";
import { dispatchChat, fastModel } from "../core/llm.js";

const GRAPH_TIMEOUT_MS = 15_000;
const MAX_PAGES = 20;

/**
 * Load the full 1:1 chat history with a given user from the local embeddings
 * store (both sides). Group chats are excluded — a chat counts as 1:1 when
 * the owner and the target user are the only identified human authors.
 *
 * Returns [] when embeddings.json is missing or has no match.
 */
function loadFromEmbeddings(userId, displayName, myUserId) {
  const store = readAllEmbeddings();
  if (!store.length) return [];

  const needle = (displayName ?? "").toLowerCase();
  const userSources = new Set();
  for (const c of store) {
    if (userId && c.authorId === userId) userSources.add(c.source);
    else if (needle && (c.author ?? "").toLowerCase() === needle) userSources.add(c.source);
  }
  if (!userSources.size) return [];

  const oneOnOne = new Set();
  for (const src of userSources) {
    const others = new Set();
    for (const c of store) {
      if (c.source !== src) continue;
      if (!c.authorId) continue;
      if (myUserId && c.authorId === myUserId) continue;
      others.add(c.authorId);
    }
    if (others.size === 1 && others.has(userId)) oneOnOne.add(src);
  }
  if (!oneOnOne.size) return [];

  return store
    .filter(c => oneOnOne.has(c.source))
    .map(c => ({
      authorId: c.authorId,
      author: c.author,
      timestamp: c.timestamp,
      text: c.text,
    }));
}

/**
 * Fetch the 1:1 Teams chat history with a user directly from Graph API.
 * Falls back when embeddings.json has nothing for that user.
 */
async function fetchFromGraph(userId, maxMessages = 200) {
  const token = await getToken();
  const headers = { Authorization: `Bearer ${token}` };

  // Find the 1:1 chat with this user
  // Graph API paginates chats — follow @odata.nextLink to find all 1:1 chats
  let match = null;
  let chatsUrl = "https://graph.microsoft.com/v1.0/me/chats?$expand=members&$filter=chatType eq 'oneOnOne'&$top=50";
  let chatPages = 0;
  while (chatsUrl && !match && chatPages < MAX_PAGES) {
    chatPages++;
    const chatsRes = await axios.get(chatsUrl, { headers, timeout: GRAPH_TIMEOUT_MS });
    match = (chatsRes.data.value ?? []).find(chat =>
      (chat.members ?? []).some(m => m.userId === userId),
    );
    chatsUrl = chatsRes.data["@odata.nextLink"] ?? null;
  }
  if (!match) return { chatId: null, messages: [] };

  // Pull messages (paginated — follow @odata.nextLink)
  const messages = [];
  let url = `https://graph.microsoft.com/v1.0/chats/${match.id}/messages?$top=50`;
  let msgPages = 0;
  while (url && messages.length < maxMessages && msgPages < MAX_PAGES) {
    msgPages++;
    const res = await axios.get(url, { headers, timeout: GRAPH_TIMEOUT_MS });
    for (const m of res.data.value ?? []) {
      const text = (m.body?.content ?? "").replace(/<[^>]+>/g, "").trim();
      if (!text) continue;
      if (!m.from?.user?.id) continue; // skip system / card messages
      messages.push({
        authorId: m.from.user.id,
        author: m.from.user.displayName,
        timestamp: m.createdDateTime,
        text,
      });
      if (messages.length >= maxMessages) break;
    }
    url = res.data["@odata.nextLink"] ?? null;
  }

  return { chatId: match.id, messages };
}

function tryParseJson(text) {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const raw = (fenced ? fenced[1] : text).trim();
  try { return JSON.parse(raw); } catch { return null; }
}

export async function seedProfile(userId) {
  const config = getConfig();
  const profile = getProfile(userId);
  if (!profile) throw new Error(`Profile ${userId} not found`);

  const myUserId = ownerUserId();
  const personName = profile.displayName || userId;
  const owner = ownerFirstName();

  // Prefer the local embeddings store; if empty, pull from Graph directly.
  let chunks = loadFromEmbeddings(userId, profile.displayName, myUserId);
  let graphChatId = null;

  if (!chunks.length) {
    try {
      const res = await fetchFromGraph(userId);
      chunks = res.messages;
      graphChatId = res.chatId;
    } catch (e) {
      return { ok: false, reason: `Graph fetch failed: ${e.message}` };
    }
    if (!chunks.length) {
      return { ok: false, reason: graphChatId
        ? "1:1 chat has no readable messages"
        : "no 1:1 chat with this user exists" };
    }
  }

  const sampled = chunks
    .sort((a, b) => (b.timestamp ?? "").localeCompare(a.timestamp ?? ""))
    .slice(0, 80)
    .reverse() // chronological order for the model
    .map(c => {
      const who = c.authorId === myUserId ? owner : personName;
      return `[${c.timestamp ?? "?"}] ${who}: ${c.text}`;
    })
    .join("\n");

  const prompt = `Below is a 1:1 Teams chat transcript between ${owner} and "${personName}". Characterize "${personName}" so ${owner}'s assistant ${assistantName()} can reply to them appropriately. Focus ONLY on "${personName}" — do not infer things about ${owner}.

Transcript:
"""
${sampled.slice(0, 20_000)}
"""

Return STRICT JSON with this shape, nothing else:
{
  "role": "one-line role / context (e.g. 'backend developer on the billing service')",
  "language": "de" | "en" | "mixed",
  "tonality": "short descriptor (e.g. 'casual, direct, technical')",
  "knowledge": ["bullet of what they already know / don't need explained", "..."],
  "topics": ["recurring topic 1", "recurring topic 2", "..."]
}

Infer conservatively. If unclear, use an empty string / array. No prose outside the JSON.`;

  const model = fastModel(config);
  const result = await dispatchChat({
    useCase: "profileSeed",
    question: prompt,
    systemInstruction: "You are a terse analyst. Output JSON only, no commentary.",
    claudeContext: { model, maxTurns: 1 },
  });
  const text = result.text;

  const parsed = tryParseJson(text);
  if (!parsed) return { ok: false, reason: "model did not return valid JSON", raw: text };

  const patch = {
    role: parsed.role ?? "",
    language: parsed.language ?? "",
    tonality: parsed.tonality ?? "",
    knowledge: Array.isArray(parsed.knowledge) ? parsed.knowledge : [],
    topics: Array.isArray(parsed.topics) ? parsed.topics : [],
    seededAt: new Date().toISOString(),
    seedFailedAt: null,
  };
  const updated = upsertProfile(userId, patch);

  try {
    const parts = [`Contact profile: ${personName}`];
    if (patch.role) parts.push(`— ${patch.role}`);
    if (patch.tonality) parts.push(`Tone: ${patch.tonality}.`);
    if (patch.topics?.length) parts.push(`Topics: ${patch.topics.join(", ")}.`);
    const summary = parts.join(" ");
    await addMemory(summary, `profileSeed:${userId}`);
  } catch (e) {
    console.warn("[profileSeed] memory storage failed:", e.message);
  }

  return { ok: true, profile: updated, chunksUsed: Math.min(chunks.length, 80) };
}
