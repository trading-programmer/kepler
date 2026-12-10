// assistant/mail.js — the owner's inbox, whichever provider fills it (mailCalendar.js):
// the sync tick, retention, and the views the briefing, the cockpit and the
// tools read. mailTriage.js reads each mail once it is in.

import { getConfig } from "../core/config.js";
import { upsertMail, readMailSince, readOpenMailTasks, readDroppedMail, pruneMail, pruneMailBodies, touchEntities, knownMailIds, getGoogleTokens } from "../core/db.js";
import { formatLocalDayTime, formatLocalIsoDate } from "../core/localTime.js";
import { mailCalendarProvider } from "./mailCalendar.js";
import { ingestMailDrop, resolveDropDirs } from "./mailDrop.js";
import { isConnected, SCOPE } from "../integrations/google/oauth.js";
import { DEFAULT_QUERY, listMessageIds, getMessage, normalizeGmail } from "../integrations/google/gmail.js";
import { ticketKeysIn } from "./memoryStore.js";

const RETENTION_DAYS = 90;
const BODY_RETENTION_DAYS = 30;   // afterwards only the triage + remembered facts stay
// Before this a mail's text is let go — and its files with it (keptFileMailIds).
export const mailTextCutoff = () => new Date(Date.now() - BODY_RETENTION_DAYS * 86400_000).toISOString();

// The inbox of the last two days (config mail.gmailQuery narrows it), only
// the mail not yet in — a mail is fetched once. Not connected yet: nothing to
// do, the Settings card says so; connected without Gmail: reconnect.
async function ingestGmail() {
  if (!isConnected()) return 0;
  if (!isConnected(SCOPE.gmail)) throw new Error("the Google connection has no Gmail access — reconnect it in Settings › Mail & Calendar");
  const account = getGoogleTokens().email ?? "gmail";
  const ids = await listMessageIds(getConfig().mail?.gmailQuery || DEFAULT_QUERY);
  const known = knownMailIds(ids);
  const fresh = ids.filter(id => !known.has(id)).reverse(); // oldest first
  for (const id of fresh) {
    const msg = normalizeGmail(await getMessage(id), account);
    upsertMail(msg);
    const tickets = ticketKeysIn(msg.subject ?? "");
    if (tickets.length) touchEntities(tickets.map(t => `ticket:${t}`));
  }
  if (fresh.length) console.log(`[mail] ingested ${fresh.length} Gmail message(s)`);
  return fresh.length;
}

/** The background tick: pull new mail from the provider, then retention. */
export async function syncMail() {
  const provider = mailCalendarProvider();
  if (provider === "microsoft") ingestMailDrop();
  if (provider === "google") await ingestGmail();
  pruneMail(new Date(Date.now() - RETENTION_DAYS * 86400_000).toISOString());
  pruneMailBodies(mailTextCutoff());
}

/** Connected = the provider can deliver mail (microsoft: a drop folder exists,
 *  or mail already arrived through one; google: Gmail access granted). */
export function mailConnected() {
  switch (mailCalendarProvider()) {
    case "microsoft": return resolveDropDirs().length > 0 || readMailSince(new Date(0).toISOString(), 1).length > 0;
    case "google": return isConnected(SCOPE.gmail);
    default: return false;
  }
}

/** Why mailConnected() is false, for the tool's answer. */
export function mailUnavailableReason() {
  switch (mailCalendarProvider()) {
    case "microsoft": return "Mail is not connected yet — the Power Automate drop folder (OneDrive/Kepler/mail) is not synced to this machine.";
    case "google": return "Gmail is not connected yet — connect the Google account in Settings › Mail & Calendar.";
    default: return "Mail is switched off (Settings › Mail & Calendar).";
  }
}

const RELEVANCE_ORDER = { needs_you: 0, info: 1, unknown: 2, noise: 3 };
const byRelevance = (a, b) => (RELEVANCE_ORDER[a.relevance ?? "info"] - RELEVANCE_ORDER[b.relevance ?? "info"]) || b.receivedAt.localeCompare(a.receivedAt);

/** Recent mail, "needs you" first. Noise (newsletters, automated mail) is
 *  left out unless asked for; untriaged mail counts as info until read. */
export function recentMail({ hours = 24, query, limit = 30, includeNoise = false } = {}) {
  const rows = readMailSince(new Date(Date.now() - hours * 3600_000).toISOString(), 300);
  const q = query?.trim().toLowerCase();
  return rows
    .filter(m => includeNoise || q || m.relevance !== "noise")
    .filter(m => !q || [m.fromAddr, m.subject, m.summary, m.preview, m.bodyText].some(v => (v ?? "").toLowerCase().includes(q)))
    .sort(byRelevance)
    .slice(0, limit);
}

/** Cockpit inbox: the mails the owner handed over as files first (pinned until Done), then the last 24h plus open
 *  "needs you" mail whose deadline is still ahead (pinned: true) — those stay until the due date has passed or the
 *  owner dismisses them. Dismissing hides mail here only; lookups still find it. */
export function cockpitMail({ limit = 6 } = {}) {
  const dropped = readDroppedMail(limit).map(m => ({ ...m, pinned: true }));
  const seen = new Set(dropped.map(m => m.id));
  const recent = recentMail({ hours: 24 }).filter(m => !m.dismissedAt && !seen.has(m.id));
  for (const m of recent) seen.add(m.id);
  const pinned = readOpenMailTasks(formatLocalIsoDate(), limit)
    .filter(m => !seen.has(m.id))
    .map(m => ({ ...m, pinned: true }));
  return [...dropped, ...[...recent, ...pinned].sort(byRelevance)].slice(0, limit);
}

/** The Mail station's list: the mails handed over as files (until Done), then the last `days` of mail not done and
 *  not noise, "needs you" first. */
export function stationMail({ days = 14, limit = 100 } = {}) {
  const dropped = readDroppedMail(50);
  const seen = new Set(dropped.map(m => m.id));
  const rest = recentMail({ hours: days * 24, limit: 300 }).filter(m => !m.dismissedAt && !seen.has(m.id));
  return [...dropped, ...rest].slice(0, limit);
}

/** Prompt/tool view. withBody adds the (quote-stripped) text — for the few
 *  hits of a targeted lookup, never for whole inbox listings; withIds the id
 *  a reply (sendMail) refers to. The account is named only when the rows come
 *  from more than one. */
export function formatMail(rows, { withBody = false, withIds = false } = {}) {
  const severalAccounts = new Set(rows.map(m => m.account)).size > 1;
  return rows.map(m => {
    const tag = m.relevance === "needs_you" ? "[NEEDS YOU] " : m.relevance === "noise" ? "[noise] " : "";
    const head = `- [${formatLocalDayTime(m.receivedAt)}] ${tag}${m.importance === "high" ? "[HIGH] " : ""}${m.fromAddr ?? "?"} — ${m.subject ?? "(no subject)"}` +
      `${m.hasAttachments ? " [attachment]" : ""}${severalAccounts ? ` (${m.account})` : ""}${withIds ? ` [id:${m.id}]` : ""}`;
    const gist = m.summary ? `\n  ${m.summary}` : m.preview ? `\n  ${m.preview.slice(0, 180)}` : "";
    const todo = m.action ? `\n  → ${m.action}${m.due ? ` (due ${m.due})` : ""}` : "";
    const body = withBody && m.bodyText ? `\n  ---\n  ${m.bodyText.slice(0, 2500).replace(/\n/g, "\n  ")}` : "";
    return head + gist + todo + body;
  }).join("\n");
}
