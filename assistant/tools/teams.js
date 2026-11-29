// assistant/tools/teams.js — Teams history search, the owner's chats (listing, reading) and sending.

import { z } from "zod";
import { readAllEmbeddings } from "../../core/db.js";
import { embed, cosine, isZeroVector } from "../../core/embeddings.js";
import { ownerUserId } from "../../core/auth.js";
import { timezone } from "../../core/identity.js";
import { sendTeamsMessage, signedByAssistant, listChats, readChatMessages, extractMessageText, isWatchedGroup } from "../../teams/teams.js";

const CHATS_LISTED = 40;
const PREVIEW_CHARS = 120;
const MESSAGE_CHARS = 1500;
// Words that name the kind of chat, not the chat: "the release group chat" is "release". German ones too: the owner
// may ask in German.
const KIND_WORDS = new Set(["chat", "chats", "group", "groupchat", "gruppe", "gruppenchat", "teams"]);

const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}…` : text);
// "2026-11-27 14:05" in the owner's timezone.
const at = (iso) => (iso ? new Date(iso).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short", timeZone: timezone() }) : "?");
const oneLine = (text) => text.replace(/\s+/g, " ").trim();

// A group's topic; a chat without one is named by its other members.
function chatName(chat, me) {
  if (chat.topic) return chat.topic;
  const others = (chat.members ?? []).filter((m) => m.userId !== me).map((m) => m.displayName).filter(Boolean);
  return others.join(", ") || "(no name)";
}

function describeChats(chats) {
  const me = ownerUserId();
  return chats
    .map((c) => {
      const name = chatName(c, me);
      const last = c.lastMessagePreview;
      return {
        id: c.id,
        kind: c.chatType,
        name,
        watched: c.chatType === "group" && isWatchedGroup(c),
        lastAt: last?.createdDateTime ?? c.lastUpdatedDateTime ?? null,
        lastFrom: last?.from?.user?.displayName ?? null,
        lastText: last ? oneLine(extractMessageText(last)) : "",
      };
    })
    .sort((a, b) => (b.lastAt ?? "").localeCompare(a.lastAt ?? ""));
}

const chatLine = (c) =>
  `[${c.kind}] ${c.name}${c.watched ? " (watched)" : ""} — ${at(c.lastAt)}` +
  (c.lastText ? ` ${c.lastFrom ?? "?"}: ${clip(c.lastText, PREVIEW_CHARS)}` : "") +
  ` · chatId ${c.id}`;

// Every word of the query (the chat-kind words aside) is part of the chat's name.
function matchName(chats, query) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const named = words.filter((w) => !KIND_WORDS.has(w));
  const wanted = named.length ? named : words;
  return chats.filter((c) => wanted.every((w) => c.name.toLowerCase().includes(w)));
}

async function handleListTeamsChats({ query, kind } = {}) {
  let chats = describeChats(await listChats());
  if (kind) chats = chats.filter((c) => c.kind === kind);
  if (query?.trim()) chats = matchName(chats, query.trim());
  if (!chats.length) return query ? `No Teams chat of the owner's is named like "${query}".` : "The owner has no Teams chats of that kind.";
  const shown = chats.slice(0, CHATS_LISTED).map(chatLine);
  if (chats.length > shown.length) shown.push(`… ${chats.length - shown.length} older chats not shown; narrow with query.`);
  return shown.join("\n");
}

async function handleReadTeamsChat({ chat, limit }) {
  const wanted = chat.trim();
  let found;
  if (wanted.startsWith("19:")) {
    found = { id: wanted, name: wanted };
  } else {
    const matches = matchName(describeChats(await listChats()), wanted);
    if (!matches.length) return `No Teams chat of the owner's is named like "${wanted}". listTeamsChats shows them all.`;
    const exact = matches.filter((c) => c.name.toLowerCase() === wanted.toLowerCase());
    if (matches.length > 1 && exact.length !== 1) {
      return `Several chats match "${wanted}"; ask the owner which one, or read it by its chatId:\n${matches.slice(0, 10).map(chatLine).join("\n")}`;
    }
    found = exact[0] ?? matches[0];
  }
  const messages = await readChatMessages(found.id, limit ?? 30);
  if (!messages.length) return `${found.name}: no messages.`;
  const lines = messages
    .slice()
    .reverse()
    .map((m) => `[${at(m.createdDateTime)}] ${m.from?.user?.displayName ?? m.from?.application?.displayName ?? "?"}: ${clip(extractMessageText(m), MESSAGE_CHARS) || "(attachment only)"}`);
  const head = messages.length === 1 ? "the latest message" : `the latest ${messages.length} messages, oldest first`;
  return `${found.name} — ${head}:\n${lines.join("\n")}`;
}

async function handleSearchTeamsHistory(args) {
  const q = args?.query;
  const author = args?.author?.trim();
  if (!q && !author) return "Error: provide at least one of 'query' or 'author'.";

  const store = readAllEmbeddings();
  if (!store.length) return "No history indexed yet.";

  // Optional author filter — case-insensitive substring match against the
  // sender's display name. Embedded text rarely contains the sender's own
  // name, so semantic search alone can't answer "the last message from X".
  const filtered = author
    ? store.filter(i => (i.author ?? "").toLowerCase().includes(author.toLowerCase()))
    : store;

  if (!filtered.length) return author ? `No messages indexed from "${author}".` : "No matches.";

  let ranked;
  if (q) {
    const [qEmb] = await embed(String(q));
    if (isZeroVector(qEmb)) return "Embedding service unavailable — cannot search.";
    ranked = filtered
      .map(i => ({ ...i, score: cosine(qEmb, i.embedding) }))
      .sort((a, b) => b.score - a.score);
  } else {
    // Author-only query → most recent first, no embedding round-trip
    ranked = filtered
      .slice()
      .sort((a, b) => (b.timestamp ?? "").localeCompare(a.timestamp ?? ""));
  }

  return ranked
    .slice(0, 5)
    .map(i => `[${i.author ?? "?"} @ ${i.timestamp ?? "?"}]\n${i.text}`)
    .join("\n---\n") || "No matches.";
}

// The assistant writes as itself: what the owner has it send goes out under the owner's account, so it says whose it is.
async function handleSendTeamsMessage({ chatId, message }) {
  await sendTeamsMessage(chatId, signedByAssistant(message));
  return `Message sent to chat ${chatId}.`;
}

export default [
  {
    name: 'searchTeamsHistory',
    description: 'Search indexed Teams chat history. Both params are optional but at least one is required: `query` runs semantic search over the message text; `author` (case-insensitive substring of the sender display name, e.g. "Sam") restricts results to that person. Use `author` alone for "last message from X" — semantic search alone cannot find that, because the sender\'s own name is not in their message text. Combine both to find a topic-specific message from a person. Returns top-5 messages, recent-first when only `author` is set.',
    schema: { query: z.string().optional(), author: z.string().optional() },
    jsonSchema: { query: { type: 'string' }, author: { type: 'string' } },
    required: [],
    handler: handleSearchTeamsHistory,
    // Every indexed chat, the owner's 1:1s with others among them: never a colleague's to search.
    ownerOnly: true,
    dashboardOnly: false,
    condition: () => true,
  },
  {
    name: 'listTeamsChats',
    description: "List the owner's Teams chats (groups, 1:1s, meeting chats) — you can see all of them through their account, not only the indexed history. Each line: kind, name (a group's topic, otherwise the other members), whether you watch it, the last message with its sender, and the chatId. Newest activity first. `query` keeps the chats whose name contains every word (e.g. \"release\", \"Priya\"); `kind` keeps one kind. Use readTeamsChat to read one.",
    schema: {
      query: z.string().optional().describe('Words of the chat name, e.g. "release"'),
      kind: z.enum(['group', 'oneOnOne', 'meeting']).optional(),
    },
    jsonSchema: {
      query: { type: 'string', description: 'Words of the chat name, e.g. "release"' },
      kind: { type: 'string', enum: ['group', 'oneOnOne', 'meeting'] },
    },
    required: [],
    handler: handleListTeamsChats,
    ownerOnly: true,
    dashboardOnly: false,
    condition: () => true,
  },
  {
    name: 'readTeamsChat',
    description: "Read the latest messages of one of the owner's Teams chats, live from Teams — for \"what's going on in the release chat\" or \"what did Priya write me\". `chat` is the chat's name or words of it (a group's topic like \"release\", or a person for a 1:1) or its chatId (19:…). If several chats match, you get them listed to choose from. Returns the last `limit` messages (default 30, max 50) oldest first with sender and time.",
    schema: {
      chat: z.string().describe('Chat name, words of it, or a chatId'),
      limit: z.number().int().min(1).max(50).optional(),
    },
    jsonSchema: {
      chat: { type: 'string', description: 'Chat name, words of it, or a chatId' },
      limit: { type: 'integer', minimum: 1, maximum: 50 },
    },
    required: ['chat'],
    handler: handleReadTeamsChat,
    ownerOnly: true,
    dashboardOnly: false,
    condition: () => true,
  },
  {
    name: 'sendTeamsMessage',
    description: "Send a message to a Teams chat on the owner's behalf (it goes out signed as yours). Use the chatId from listTeamsChats or from the conversation context.",
    schema: { chatId: z.string(), message: z.string() },
    jsonSchema: { chatId: { type: 'string' }, message: { type: 'string' } },
    required: ['chatId', 'message'],
    handler: handleSendTeamsMessage,
    dashboardOnly: true,
    condition: () => true,
  }
];
