// core/db/audit.js — the audit log and tool-call stats.

import db from "./connection.js";
import "./schema.js";

// ######################## AUDIT LOG ########################

const insertAuditStmt = db.prepare(`
  INSERT INTO audit_log (ts, action, chatId, sender, payload)
  VALUES (@ts, @action, @chatId, @sender, @payload)
`);

// A row the database is too busy for is lost, said once on the console — never thrown: the audit is written in error
// paths (a background task's, the process's own unhandledRejection/uncaughtException handlers), and there a throw would
// take the server down. Any other error (a broken statement) still throws.
// Counts the writes the chat list (readChatList, below) reads again after.
let chatRowsVersion = 0;
export function insertAudit(entry) {
  const ts = entry.ts ?? new Date().toISOString();
  if (entry.chatId) chatRowsVersion++; // the chat list (readChatList) is read again
  writeUnlessBusy(() => insertAuditStmt.run({
    ts,
    action: entry.action ?? null,
    chatId: entry.chatId ?? null,
    sender: entry.sender ?? null,
    payload: JSON.stringify({ ts, ...entry }),
  }), entry.action ?? "an entry");
}
// The write, or — the database busy or locked past the busy timeout — a warning instead; any other error throws.
export function writeUnlessBusy(write, what, warn = (m) => console.warn(m)) {
  try { write(); } catch (e) {
    if (e?.code !== "SQLITE_BUSY" && e?.code !== "SQLITE_LOCKED") throw e;
    warn(`[audit] ${what} not written, the database was busy: ${e.message}`);
  }
}

const selectAuditRecentStmt = db.prepare(`
  SELECT payload FROM audit_log ORDER BY ts DESC LIMIT ?
`);

export function readRecentAudit(limit = 50) {
  return selectAuditRecentStmt.all(limit)
    .map(r => { try { return JSON.parse(r.payload); } catch { return null; } })
    .filter(Boolean);
}

// The latest row of one action (the knowledge hygiene's report), or null.
export function readLastAudit(action) {
  const r = db.prepare(`SELECT payload FROM audit_log WHERE action = ? ORDER BY ts DESC LIMIT 1`).get(action);
  return r ? JSON.parse(r.payload) : null;
}

// By the action column and its index (idx_audit_action_ts), from `since` on: json_extract over every row's payload,
// filtered by time in JS after, would hold the event loop for seconds on a large log — the embeddings sync asks every
// minute. No `since`: the newest `limit`, at any age.
const selectTeamsFeedStmt = db.prepare(`
  SELECT payload FROM audit_log
  WHERE action IN (
    'sent', 'dry-run', 'skipped-manual', 'cooldown-skip',
    'empty', 'group-mention', 'channel-mention', 'manual-reply'
  ) AND ts >= @since
  ORDER BY id DESC LIMIT @limit
`);

export function readTeamsFeed(limit = 40, since = null) {
  return selectTeamsFeedStmt.all({ limit, since: since ?? "" })
    .map(r => { try { return JSON.parse(r.payload); } catch { return null; } })
    .filter(Boolean);
}

// The watched groups' newest `limit` messages from `since` on, oldest first: the morning edition (assistant/edition.js). Its
// own action and the (action, ts) index; readTeamsFeed leaves them out (its actions are Kepler's and the mentions).
const selectGroupMessagesStmt = db.prepare(`SELECT payload FROM audit_log WHERE action = 'group-message' AND ts >= ? ORDER BY ts DESC LIMIT ?`);
export function readGroupMessagesSince(sinceIso, limit = 400) {
  return selectGroupMessagesStmt.all(sinceIso, limit).reverse().map((r) => { try { return JSON.parse(r.payload); } catch { return null; } }).filter(Boolean);
}

const selectRecentTeamsStmt = db.prepare(`
  SELECT payload FROM audit_log
  WHERE action IN ('sent', 'dry-run', 'skipped-manual', 'cooldown-skip',
    'group-mention', 'channel-mention', 'manual-reply', 'owner-replied',
    'skipped-owner-replied')
  AND ts >= ?
  ORDER BY ts DESC LIMIT 200
`);

// Take the most recent 200 rows (DESC), then return them in chronological
// order for downstream prompts. ASC + LIMIT would silently drop the newest
// events in heavy 48h windows.
export function readRecentTeamsActivity(hours = 48) {
  const cutoff = new Date(Date.now() - hours * 3600_000).toISOString();
  return selectRecentTeamsStmt.all(cutoff)
    .map(r => { try { return JSON.parse(r.payload); } catch { return null; } })
    .filter(Boolean)
    .reverse();
}

// Contact digests: 1:1 audit actions that carry an incoming message from the
// contact (sender = contact name). The owner's own replies are 'owner-replied'
// rows with sender 'owner' (teams/teams.js OWNER_SENDER), so they are joined in via the contact's chatIds.
const DIGEST_INCOMING_ACTIONS = `'sent', 'dry-run', 'skipped-manual', 'skipped-owner-replied', 'empty'`;

const selectAuditForContactDateStmt = db.prepare(`
  SELECT * FROM audit_log
  WHERE ts >= @startISO AND ts < @endISO
    AND ((sender = @sender AND action IN (${DIGEST_INCOMING_ACTIONS}))
      OR (action = 'owner-replied' AND chatId IN (
        SELECT chatId FROM audit_log
        WHERE sender = @sender AND action IN (${DIGEST_INCOMING_ACTIONS})
          AND ts >= @startISO AND ts < @endISO)))
  ORDER BY ts ASC
`);

export function readAuditForContactDate(sender, startISO, endISO) {
  return selectAuditForContactDateStmt.all({ sender, startISO, endISO })
    .map(r => ({
      ts: r.ts,
      action: r.action,
      chatId: r.chatId,
      sender: r.sender,
      payload: (() => { try { return JSON.parse(r.payload); } catch { return r.payload; } })(),
    }));
}

// ---- Teams-tab helpers (chat list + per-chat history + read state) ----

// Actions that represent real Teams messages we want to display in the
// Teams-tab conversation view. Excludes operational/skip rows that carry
// no message body (cooldown-skip, empty, bg-error, etc.).
const TEAMS_TAB_ACTIONS = [
  'sent', 'dry-run', 'manual-reply', 'owner-replied',
  'skipped-manual', 'skipped-owner-replied',
  'group-mention', 'channel-mention', 'group-message',
];
const teamsTabActionsPlaceholder = TEAMS_TAB_ACTIONS.map(() => '?').join(',');

const selectChatListStmt = db.prepare(`
  SELECT a.chatId,
    MAX(a.ts) AS lastTs,
    COUNT(*) AS messageCount,
    (SELECT json_extract(payload,'$.message') FROM audit_log
       WHERE chatId = a.chatId
         AND action IN (${teamsTabActionsPlaceholder})
       ORDER BY ts DESC LIMIT 1) AS lastMessage,
    (SELECT action FROM audit_log
       WHERE chatId = a.chatId
         AND action IN (${teamsTabActionsPlaceholder})
       ORDER BY ts DESC LIMIT 1) AS lastAction,
    (SELECT sender FROM audit_log
       WHERE chatId = a.chatId
         AND sender IS NOT NULL AND sender != '' AND sender != 'owner'
       ORDER BY ts DESC LIMIT 1) AS contactName,
    (SELECT json_extract(payload,'$.senderId') FROM audit_log
       WHERE chatId = a.chatId
         AND sender IS NOT NULL AND sender != '' AND sender != 'owner'
         AND json_extract(payload,'$.senderId') IS NOT NULL
       ORDER BY ts DESC LIMIT 1) AS contactId,
    (SELECT json_extract(payload,'$.chatTopic') FROM audit_log
       WHERE chatId = a.chatId
         AND json_extract(payload,'$.chatTopic') IS NOT NULL
       ORDER BY ts DESC LIMIT 1) AS chatTopic
  FROM audit_log a
  WHERE a.chatId IS NOT NULL AND a.chatId != ''
    AND a.action IN (${teamsTabActionsPlaceholder})
    AND a.ts >= ?
  GROUP BY a.chatId
  ORDER BY lastTs DESC
`);

// The chat list changes only with a chat's audit row, written or completed here (insertAudit, the payload backfill):
// read again only then, per window day (the orbit asks for it every 20 s, and read cold the query can hold the event
// loop for seconds). Its rows frozen: a caller that changed one would change the cache. The
// daily prune of old rows reaches it with the next chat's row. (chatRowsVersion: by insertAudit.)
const chatLists = new Map(); // `${version}|${window's first day}` → rows
export function readChatList({ sinceIso }) {
  const key = `${chatRowsVersion}|${sinceIso.slice(0, 10)}`;
  let rows = chatLists.get(key);
  if (!rows) {
    const args = [...TEAMS_TAB_ACTIONS, ...TEAMS_TAB_ACTIONS, ...TEAMS_TAB_ACTIONS, sinceIso];
    rows = selectChatListStmt.all(...args).map((r) => Object.freeze(r));
    for (const k of chatLists.keys()) if (!k.startsWith(`${chatRowsVersion}|`)) chatLists.delete(k);
    chatLists.set(key, rows);
  }
  return rows;
}

const selectChatMessagesStmt = db.prepare(`
  SELECT id, ts, action, sender, payload FROM audit_log
  WHERE chatId = ?
    AND action IN (${teamsTabActionsPlaceholder})
    AND ts < ?
  ORDER BY ts DESC
  LIMIT ?
`);

function shapeChatMessageRow(r) {
  let payload = {};
  try { payload = JSON.parse(r.payload); } catch {}
  return {
    id: r.id,
    ts: r.ts,
    action: r.action,
    sender: r.sender,
    message: payload.message ?? payload.reply ?? '',
    messageHtml: payload.messageHtml ?? null,
    attachments: payload.attachments ?? null,
    inlineImageIds: payload.inlineImageIds ?? null,
    messageId: payload.messageId ?? null,
    // An incoming row may stand for several messages the poll took at once: their Graph ids (a reaction goes to one).
    messageIds: payload.messageIds ?? null,
    senderId: payload.senderId ?? null,
    chatTopic: payload.chatTopic ?? null,
  };
}

export function readChatMessages({ chatId, before, limit = 200 }) {
  const beforeIso = before ?? new Date(Date.now() + 60_000).toISOString();
  const rows = selectChatMessagesStmt.all(chatId, ...TEAMS_TAB_ACTIONS, beforeIso, limit);
  return rows.map(shapeChatMessageRow).reverse();
}

const selectChatMessagesSinceStmt = db.prepare(`
  SELECT id, ts, action, sender, payload FROM audit_log
  WHERE chatId = ?
    AND action IN (${teamsTabActionsPlaceholder})
    AND ts > ?
  ORDER BY ts ASC
`);

export function readChatMessagesSince({ chatId, sinceTs }) {
  const rows = selectChatMessagesSinceStmt.all(chatId, ...TEAMS_TAB_ACTIONS, sinceTs);
  return rows.map(shapeChatMessageRow);
}

// Used by the rich-content backfill: re-fetch a Graph message and merge the
// extracted html / attachments into all audit_log rows that reference its
// messageId. We DO NOT touch existing fields (message text, senderId,
// classification etc.) — the backfill is purely additive.
const selectAuditByMessageIdStmt = db.prepare(`
  SELECT id, payload FROM audit_log
  WHERE json_extract(payload, '$.messageId') = ?
`);
const updateAuditPayloadStmt = db.prepare(`
  UPDATE audit_log SET payload = ? WHERE id = ?
`);
export function updateAuditPayloadByMessageId(messageId, patch) {
  const rows = selectAuditByMessageIdStmt.all(messageId);
  let updated = 0;
  for (const r of rows) {
    let payload;
    try { payload = JSON.parse(r.payload); } catch { continue; }
    const merged = { ...payload };
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) continue;
      // Only fill if missing — never overwrite live data
      if (merged[k] == null) merged[k] = v;
    }
    updateAuditPayloadStmt.run(JSON.stringify(merged), r.id);
    updated++;
  }
  if (updated) chatRowsVersion++; // a filled chatTopic or senderId shows in the chat list
  return updated;
}

const selectLatestIncomingForChatStmt = db.prepare(`
  SELECT ts, sender, json_extract(payload,'$.message') AS message,
         json_extract(payload,'$.senderId') AS senderId
  FROM audit_log
  WHERE chatId = ?
    AND sender IS NOT NULL AND sender != '' AND sender != 'owner'
    AND json_extract(payload,'$.message') IS NOT NULL
  ORDER BY ts DESC LIMIT 1
`);
export function readLatestIncomingForChat(chatId) {
  return selectLatestIncomingForChatStmt.get(chatId) ?? null;
}

const selectMostRecentSenderIdStmt = db.prepare(`
  SELECT json_extract(payload,'$.senderId') AS senderId
  FROM audit_log
  WHERE chatId = ?
    AND sender IS NOT NULL AND sender != '' AND sender != 'owner'
    AND json_extract(payload,'$.senderId') IS NOT NULL
  ORDER BY ts DESC LIMIT 1
`);
const selectChatTopicStmt = db.prepare(`
  SELECT json_extract(payload,'$.chatTopic') AS chatTopic
  FROM audit_log
  WHERE chatId = ?
    AND json_extract(payload,'$.chatTopic') IS NOT NULL
  ORDER BY ts DESC LIMIT 1
`);
// When Kepler last sent a reply into a chat (an auto-reply's cooldown), null if never.
const selectLastSentStmt = db.prepare(`SELECT ts FROM audit_log WHERE chatId = ? AND action = 'sent' ORDER BY id DESC LIMIT 1`);
export const readLastSentAt = (chatId) => selectLastSentStmt.get(chatId)?.ts ?? null;

// A group chat: one with a topic, or a thread — but a 1:1 with someone outside the tenant (a federated chat) is a thread
// too, its id 19:uni01_…@thread.v2.
export const isGroupChat = (chatId, chatTopic) => !!chatTopic || (/@thread/.test(chatId ?? '') && !/^19:uni01_/.test(chatId ?? ''));

export function readChatMeta(chatId) {
  const senderRow = selectMostRecentSenderIdStmt.get(chatId);
  const topicRow = selectChatTopicStmt.get(chatId);
  return {
    senderId: senderRow?.senderId ?? null,
    chatTopic: topicRow?.chatTopic ?? null,
    isGroup: isGroupChat(chatId, topicRow?.chatTopic),
  };
}

const selectValenceTrendForChatStmt = db.prepare(`
  SELECT ts, json_extract(payload,'$.valence') AS valence,
         json_extract(payload,'$.sender') AS sender
  FROM audit_log
  WHERE chatId = ?
    AND json_extract(payload,'$.valence') IS NOT NULL
  ORDER BY ts DESC LIMIT ?
`);
export function readValenceTrendForChat(chatId, limit = 12) {
  const rows = selectValenceTrendForChatStmt.all(chatId, limit);
  return rows
    .map(r => ({ ts: r.ts, valence: Number(r.valence), sender: r.sender }))
    .filter(r => Number.isFinite(r.valence))
    .reverse();
}

// ---- Owner-replied helpers (audit_log action='owner-replied') ----

const selectOwnerReplyByMsgIdStmt = db.prepare(`
  SELECT 1 FROM audit_log
  WHERE action = 'owner-replied'
    AND json_extract(payload, '$.messageId') = ?
  LIMIT 1
`);
export function hasOwnerReplyForMessageId(messageId) {
  if (!messageId) return false;
  return !!selectOwnerReplyByMsgIdStmt.get(messageId);
}

// True if an incoming group message is already captured anywhere — as a
// per-message backfill row (top-level messageId), or inside a live batched row
// (messageIds[] / messages[].id). Lets backfillGroupMessages stay idempotent and
// avoid duplicating messages the live poll already grabbed in a batch.
const selectGroupMsgByMsgIdStmt = db.prepare(`
  SELECT 1 FROM audit_log
  WHERE action IN ('group-message', 'group-mention', 'channel-mention', 'skipped-owner-replied')
    AND (
      json_extract(payload, '$.messageId') = $mid
      OR EXISTS (SELECT 1 FROM json_each(payload, '$.messageIds') WHERE value = $mid)
      OR EXISTS (SELECT 1 FROM json_each(payload, '$.messages') WHERE json_extract(value, '$.id') = $mid)
    )
  LIMIT 1
`);
export function hasGroupMessageForMessageId(messageId) {
  if (!messageId) return false;
  return !!selectGroupMsgByMsgIdStmt.get({ mid: messageId });
}

const selectOwnerReplyTsByChatStmt = db.prepare(`
  SELECT chatId, MAX(ts) AS ts FROM audit_log
  WHERE action = 'owner-replied' AND ts >= ?
  GROUP BY chatId
`);
export function readOwnerReplyTimestampsSince(isoDate) {
  const map = new Map();
  for (const row of selectOwnerReplyTsByChatStmt.all(isoDate)) {
    if (row.chatId) map.set(row.chatId, row.ts);
  }
  return map;
}

const selectLastSkippedManualBeforeStmt = db.prepare(`
  SELECT payload FROM audit_log
  WHERE chatId = ?
    AND action = 'skipped-manual'
    AND ts < ?
    AND ts >= ?
  ORDER BY ts DESC
  LIMIT 1
`);
export function readLastSkippedManualBefore(chatId, beforeIso, sinceIso) {
  const row = selectLastSkippedManualBeforeStmt.get(chatId, beforeIso, sinceIso);
  if (!row) return null;
  try { return JSON.parse(row.payload); } catch { return null; }
}

const selectLateNightActivityStmt = db.prepare(`
  SELECT ts FROM audit_log
  WHERE ts >= ? AND ts < ?
  ORDER BY ts DESC LIMIT 1
`);

export function readLateNightActivity(dateStr, lateHourStart = 22) {
  // dateStr is ISO date like '2026-04-24'
  // We want activity from dateStr 22:00 to dateStr+1 06:00
  const eveningStart = `${dateStr}T${String(lateHourStart).padStart(2, '0')}:00:00`;
  const nextDay = new Date(dateStr + 'T00:00:00');
  nextDay.setDate(nextDay.getDate() + 1);
  const morningEnd = `${nextDay.toISOString().slice(0, 10)}T06:00:00`;

  const rows = selectLateNightActivityStmt.all(eveningStart, morningEnd);
  return rows.length > 0 ? rows[0].ts : null;
}

// ######################## TOOL CALLS ########################

const insertToolCallStmt = db.prepare(`
  INSERT INTO tool_calls (ts, toolName, caller, durationMs, success, error)
  VALUES (@ts, @toolName, @caller, @durationMs, @success, @error)
`);

export function insertToolCall(entry) {
  insertToolCallStmt.run({
    ts: entry.ts ?? new Date().toISOString(),
    toolName: entry.toolName,
    caller: entry.caller ?? null,
    durationMs: entry.durationMs ?? null,
    success: entry.success ? 1 : 0,
    error: entry.error ?? null,
  });
}

const selectTeamsCountsBySenderStmt = db.prepare(`
  SELECT sender,
         COUNT(*) AS msgCount,
         MAX(ts) AS lastTs
  FROM audit_log
  WHERE sender IS NOT NULL
    AND action IN ('sent', 'dry-run', 'skipped-manual', 'cooldown-skip',
      'group-mention', 'channel-mention', 'manual-reply')
    AND ts >= ?
  GROUP BY sender
  ORDER BY msgCount DESC
  LIMIT 20
`);
export function readTeamsCountsBySender(isoDate) {
  return selectTeamsCountsBySenderStmt.all(isoDate);
}

// ######################## CONTACT TIMELINE ########################

export const selectTimelineAuditStmt = db.prepare(`
  SELECT ts, action, sender, payload FROM audit_log
  WHERE sender = ?
  ORDER BY ts DESC
  LIMIT ?
`);

const selectDigestContactsForDateStmt = db.prepare(`
  SELECT DISTINCT sender FROM audit_log
  WHERE action IN (${DIGEST_INCOMING_ACTIONS}) AND ts >= ? AND ts < ? AND sender IS NOT NULL
`);

export function getActiveContactsForDate(dateStr) {
  const nextDate = new Date(new Date(dateStr).getTime() + 86400000).toISOString().slice(0, 10);
  return selectDigestContactsForDateStmt.all(dateStr + 'T00:00:00.000Z', nextDate + 'T00:00:00.000Z')
    .map(r => r.sender)
    .filter(Boolean);
}
