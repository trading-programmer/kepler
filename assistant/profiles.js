import fs from "fs";
import path from "path";
import { readTimelineForContact } from "../core/db.js";
import { ownerFirstName } from "../core/identity.js";
import { renameOver } from "../core/renameOver.js";

const PROFILES_FILE = path.resolve("data/profiles.json");
const FLUSH_DELAY = 5000;

let _store = null;
let _dirty = false;
let _flushTimer = null;

function getStore() {
  if (_store === null) {
    if (fs.existsSync(PROFILES_FILE)) {
      // Never reset a corrupt file to {} — the next flush would overwrite
      // every profile with nothing. Fail loudly until it is fixed/restored.
      try { _store = JSON.parse(fs.readFileSync(PROFILES_FILE, "utf-8")); }
      catch (e) { throw new Error(`[profiles] ${PROFILES_FILE} is not valid JSON (${e.message}) — fix or restore it by hand`); }
    } else {
      _store = {};
    }
  }
  return _store;
}

export function flushSync() {
  if (!_dirty) return;
  if (_flushTimer) { clearTimeout(_flushTimer); _flushTimer = null; }
  // tmp + rename: a crash mid-write leaves the old file intact, never a torn one.
  const tmp = `${PROFILES_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(_store, null, 2));
  renameOver(tmp, PROFILES_FILE);
  _dirty = false;
}

function scheduleSave() {
  _dirty = true;
  if (_flushTimer) clearTimeout(_flushTimer);
  _flushTimer = setTimeout(flushSync, FLUSH_DELAY);
}

process.on("exit", flushSync);

function emptyProfile(userId, displayName) {
  return {
    userId,
    displayName: displayName ?? "",
    role: "",
    language: "",
    tonality: "",
    knowledge: [],
    topics: [],
    pinnedNotes: [],
    replyMode: null,
    lastAutoReplyAt: null,
    lastAutoReplyTopic: null,
    lastSeen: null,
    messageCount: 0,
    seededAt: null,
    seedFailedAt: null,
    updatedAt: new Date().toISOString(),
  };
}

export function getProfile(userId) {
  if (!userId) return null;
  const store = getStore();
  return store[userId] ?? null;
}

export function listProfiles() {
  const store = getStore();
  return Object.values(store).sort((a, b) => {
    const ad = a.lastSeen ?? "";
    const bd = b.lastSeen ?? "";
    return bd.localeCompare(ad);
  });
}

export function upsertProfile(userId, patch) {
  if (!userId) throw new Error("userId required");
  const store = getStore();
  const existing = store[userId] ?? emptyProfile(userId, patch?.displayName);
  const merged = { ...existing, ...patch, userId, updatedAt: new Date().toISOString() };
  store[userId] = merged;
  scheduleSave();
  return merged;
}

export function recordMessage(userId, displayName, valence) {
  if (!userId) return;
  const store = getStore();
  if (!store[userId]) store[userId] = emptyProfile(userId, displayName);
  const p = store[userId];
  if (displayName) p.displayName = displayName;
  p.lastSeen = new Date().toISOString();
  p.messageCount = (p.messageCount ?? 0) + 1;
  if (Number.isFinite(valence)) {
    p.valenceSum = (p.valenceSum ?? 0) + valence;
    p.valenceCount = (p.valenceCount ?? 0) + 1;
    p.valenceAvg = p.valenceSum / p.valenceCount;
  }
  store[userId] = p;
  scheduleSave();
  return p;
}

export function getSenderValenceBaseline(userId) {
  const store = getStore();
  const p = store[userId];
  if (!p || (p.valenceCount ?? 0) < 5) return null;
  return { avg: p.valenceAvg, count: p.valenceCount };
}

// Auto-reply conversation tracking. The intro decision (in conversationState.js)
// reads these; teams.js writes them after a successful auto-reply / owner reply.
export function markAutoReplied(userId, { newTopic } = {}) {
  if (!userId) return;
  const store = getStore();
  if (!store[userId]) return;
  store[userId].lastAutoReplyAt = new Date().toISOString();
  if (newTopic) store[userId].lastAutoReplyTopic = newTopic;
  scheduleSave();
}

export function clearAutoReplyState(userId) {
  if (!userId) return;
  const store = getStore();
  const p = store[userId];
  if (!p) return;
  if (p.lastAutoReplyAt == null && p.lastAutoReplyTopic == null) return;
  p.lastAutoReplyAt = null;
  p.lastAutoReplyTopic = null;
  scheduleSave();
}

function relativeTime(isoString) {
  if (!isoString) return null;
  const diffMs = Date.now() - new Date(isoString).getTime();
  const secs = Math.floor(diffMs / 1000);
  if (secs < 60) return "just now";
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 14) return `${days} day${days === 1 ? "" : "s"} ago`;
  const weeks = Math.floor(days / 7);
  if (weeks < 8) return `${weeks} week${weeks === 1 ? "" : "s"} ago`;
  const months = Math.floor(days / 30);
  return `${months} month${months === 1 ? "" : "s"} ago`;
}

function formatTimelineEntry(entry) {
  const rel = relativeTime(entry.ts) ?? "unknown";
  if (entry.type === "message") {
    let text = "";
    if (entry.payload && typeof entry.payload === "object") {
      text = entry.payload.message ?? entry.payload.text ?? entry.payload.question ?? "";
    } else if (typeof entry.payload === "string") {
      text = entry.payload;
    }
    if (text.length > 60) text = text.slice(0, 60) + "...";
    return `${rel} — ${entry.action ?? "message"}: ${text}`;
  }
  if (entry.type === "memory") {
    let content = entry.content ?? "";
    if (content.length > 60) content = content.slice(0, 60) + "...";
    return `${rel} — memory: ${content}`;
  }
  if (entry.type === "learning") {
    let msg = entry.incomingMessage ?? "";
    if (msg.length > 60) msg = msg.slice(0, 60) + "...";
    return `${rel} — learning (${entry.outcome ?? "?"}): ${msg}`;
  }
  return `${rel} — ${entry.type}`;
}

// The sender's profile for a turn that answers them: what tailors the reply, not the owner's own view of them — the
// owner's notes, the tone read in their messages and the recent interactions (mail, memories about them) never reach
// the prompt of the very person they are about.
export function formatProfileForPrompt(userId) {
  const p = getProfile(userId);
  if (!p) return "";
  const lines = profileLines(p, { forThem: true });
  if (!lines.length) return "";
  return `\n\n=== ABOUT THIS PERSON ===\n${lines.join("\n")}\n=== END ABOUT THIS PERSON ===\nTailor tone and depth to what they already know. Don't re-explain basics they've shown they grasp.`;
}

// The same profile when the owner asks ABOUT a colleague ("what is Sam like to work with") —
// the sender block above only reaches the prompt when that person writes.
// Matched by display name: the people roster uses the same Teams names.
export function formatProfileAbout(displayName) {
  const name = String(displayName).trim().toLowerCase();
  const p = listProfiles().find((x) => x.displayName?.trim().toLowerCase() === name);
  const lines = p ? profileLines(p) : [];
  return lines.length ? `Contact profile:\n${lines.join("\n")}` : "";
}

export function profileLines(p, { forThem = false } = {}) {
  const lines = [];
  if (p.displayName) lines.push(`Name: ${p.displayName}`);
  if (p.role) lines.push(`Role: ${p.role}`);
  if (p.language) lines.push(`Preferred language: ${p.language}`);
  if (p.tonality && !forThem) lines.push(`Tonality: ${p.tonality}`);
  if (p.knowledge?.length) lines.push(`Already knows: ${p.knowledge.join("; ")}`);
  if (p.topics?.length) lines.push(`Recurring topics: ${p.topics.join(", ")}`);
  if (p.pinnedNotes?.length && !forThem) lines.push(`${ownerFirstName()}'s notes:\n- ${p.pinnedNotes.join("\n- ")}`);
  if (p.messageCount > 0) {
    const count = p.messageCount;
    const label = count <= 3 ? "new contact"
      : count <= 20 ? "occasional contact"
      : count <= 100 ? "regular contact"
      : "well-known contact";
    const rel = relativeTime(p.lastSeen);
    const detail = rel ? `${count} messages, last seen ${rel}` : `${count} messages`;
    lines.push(`Familiarity: ${label} (${detail})`);
  }
  if (p.displayName && !forThem) {
    try {
      const recentEntries = readTimelineForContact(p.displayName, 3);
      if (recentEntries.length > 0) {
        const summaries = recentEntries.map(formatTimelineEntry);
        lines.push(`Recent interactions:\n- ${summaries.join("\n- ")}`);
      }
    } catch { /* timeline unavailable — skip silently */ }
  }
  return lines;
}

export function formatCompactProfileTag(userId) {
  const p = getProfile(userId);
  if (!p) return null;
  const parts = [];
  if (p.role) parts.push(`Role: ${p.role}`);
  const count = p.messageCount ?? 0;
  if (count > 0) {
    const label = count <= 3 ? "new contact"
      : count <= 20 ? "occasional contact"
      : count <= 100 ? "regular contact"
      : "well-known contact";
    parts.push(label);
  }
  if (!parts.length) return null;
  return parts.join(" | ");
}

export { flushSync as flushProfiles };
