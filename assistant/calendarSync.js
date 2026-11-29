// assistant/calendarSync.js — pulls the owner's calendar into calendar_events from
// the provider of Settings › Mail & Calendar (mailCalendar.js) and links
// meetings into the knowledge net (ticket keys in subjects touch their
// entities). Window: 7 days back, 14 days ahead.
//
// microsoft: the published Outlook ICS feed (the OUTLOOK_ICS_URL secret — secret-like,
// never log it); no Graph permission needed. Recurrences are expanded locally.
// google: the calendars chosen in Settings (cfg.calendar.googleCalendars,
// default the primary one), every 5 minutes.

import { getConfig } from "../core/config.js";
import { replaceCalendarWindow, readCalendarEvents, touchEntities } from "../core/db.js";
import { formatLocalDayTime, formatLocalTime } from "../core/localTime.js";
import { mailCalendarProvider } from "./mailCalendar.js";
import { isConnected, SCOPE } from "../integrations/google/oauth.js";
import { fetchGoogleEvents } from "../integrations/google/calendar.js";
import { ticketKeysIn } from "./memoryStore.js";

const INTERVAL_SEC = {
  microsoft: () => getConfig().calendar?.syncIntervalSec ?? 1800,
  google: () => 300,
};

async function fetchViaIcs(icsUrl, from, to) {
  const ical = await import("node-ical");
  const data = await ical.default.async.fromURL(icsUrl);
  const events = [];
  const push = (e, start, end) => {
    if (!(start < to && end > from)) return;
    // Outlook marks cancelled occurrences in the SUBJECT (in the mailbox's language), not always in STATUS.
    if (/^(canceled|cancelled|abgesagt):/i.test(e.summary ?? "")) return;
    events.push({
      id: `${e.uid}:${start.toISOString()}`,
      subject: e.summary ?? null,
      startAt: start.toISOString(),
      endAt: end.toISOString(),
      isAllDay: e.datetype === "date",
      location: e.location || null,
      organizer: e.organizer?.params?.CN ?? null,
      attendees: [], // published feeds strip attendee lists
      responseStatus: null,
      webLink: null,
    });
  };
  for (const e of Object.values(data)) {
    if (e.type !== "VEVENT" || e.status === "CANCELLED") continue;
    const durMs = (e.end?.getTime() ?? 0) - (e.start?.getTime() ?? 0);
    if (!e.rrule) { push(e, e.start, e.end ?? e.start); continue; }
    // Recurring: expand instances in the window, honoring EXDATEs and
    // per-instance overrides (moved occurrences).
    const exdates = new Set(Object.values(e.exdate ?? {}).map(d => new Date(d).getTime()));
    const isAllDay = e.datetype === "date" || !!e.start?.dateOnly;
    for (const d of e.rrule.between(from, to, true)) {
      if (exdates.has(d.getTime())) continue;
      // node-ical keys overrides like its own expandRecurringEvent looks them
      // up: all-day by the LOCAL date (rrule yields local midnight), timed by
      // the exact ISO instant. A UTC date misses both across local midnight.
      const overrideKey = isAllDay
        ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
        : d.toISOString();
      const ov = e.recurrences?.[overrideKey];
      if (ov) { if (ov.status !== "CANCELLED") push(ov, ov.start, ov.end ?? new Date(ov.start.getTime() + durMs)); continue; }
      push(e, d, new Date(d.getTime() + durMs));
    }
  }
  return events;
}

// The provider's events in the window, or null while it has nothing to sync
// from (switched off, no ICS feed entered, Google not connected yet).
async function fetchEvents(provider, from, to) {
  if (provider === "microsoft") {
    const icsUrl = process.env.OUTLOOK_ICS_URL?.trim();
    return icsUrl ? fetchViaIcs(icsUrl, from, to) : null;
  }
  if (provider === "google") {
    if (!isConnected()) return null;
    if (!isConnected(SCOPE.calendarEvents)) throw new Error("the Google connection has no Calendar access — reconnect it in Settings › Mail & Calendar");
    const ids = getConfig().calendar?.googleCalendars;
    return fetchGoogleEvents(ids?.length ? ids : ["primary"], from, to);
  }
  return null;
}

let lastSynced = null; // the events the last sync wrote

export async function syncCalendar() {
  const from = new Date(Date.now() - 7 * 86400_000);
  const to = new Date(Date.now() + 14 * 86400_000);
  const events = await fetchEvents(mailCalendarProvider(), from, to);
  if (!events) return null;
  replaceCalendarWindow({ fromIso: from.toISOString(), toIso: to.toISOString(), events });

  // Knowledge net: meetings about tickets keep those entities warm — a ticket
  // project's keys, like a fact's (UTF-8 and CN-260824 are none).
  const tickets = new Set();
  for (const e of events) for (const t of ticketKeysIn(e.subject ?? "")) tickets.add(`ticket:${t}`);

  // Only when the events changed: otherwise every sync would log a line, count
  // the tickets' facts up and drop the cached knowledge graph.
  const synced = JSON.stringify(events);
  if (synced !== lastSynced) {
    if (tickets.size) touchEntities([...tickets]);
    console.log(`[calendar] synced ${events.length} events (${tickets.size} ticket links)`);
  }
  lastSynced = synced;
  return { events: events.length, tickets: tickets.size };
}

// The background task ticks every minute; a sync runs at the provider's
// cadence, and at once when the provider was switched. The attempt counts,
// so a failing feed is retried at the cadence, not every minute.
let lastSync = { provider: null, at: 0 };

export async function syncCalendarIfDue(now = Date.now()) {
  const provider = mailCalendarProvider();
  if (provider === "off") return null;
  if (provider === lastSync.provider && now - lastSync.at < INTERVAL_SEC[provider]() * 1000) return null;
  lastSync = { provider, at: now };
  return syncCalendar();
}

const RESPONSE_TAG = { declined: " [declined]", tentativelyAccepted: " [tentative]", notResponded: " [not answered]" };
// withIds: for the tool, whose answers can come back to respondToCalendarEvent.
const idTag = (e, withIds) => (withIds ? ` [id:${e.id}]` : "");
// The assistant's own reminders of the event (assistant/calendarReminders.js), as the chat tools read them.
const remindTag = (e) => (e.remind ? ` [you remind at ${e.remind}${e.ask === "attend" ? ", asking whether the owner goes" : ""}]` : "");

const dayOf = (iso) => formatLocalDayTime(iso).slice(0, -6); // "Wed 07.10"
/** When an event is, with its last day when it spans several (a trip is more than its arrival). An all-day event's
 *  end is exclusive: its last day is the day before. */
export function eventWhen(e) {
  if (e.isAllDay) {
    const first = dayOf(e.startAt), last = dayOf(new Date(Date.parse(e.endAt) - 60_000).toISOString());
    return first === last ? `${first} all-day` : `${first} – ${last} all-day`;
  }
  return dayOf(e.startAt) === dayOf(e.endAt)
    ? `${formatLocalDayTime(e.startAt)}–${formatLocalTime(e.endAt)}`
    : `${formatLocalDayTime(e.startAt)} – ${formatLocalDayTime(e.endAt)}`;
}

/** Formatted upcoming events for briefing/chat — lines stamped in the owner's timezone. */
export function formatUpcoming(days = 2, { withIds = false } = {}) {
  const now = new Date();
  const rows = readCalendarEvents({
    fromIso: new Date(now.getTime() - 60 * 60_000).toISOString(), // still-running meetings count
    toIso: new Date(now.getTime() + days * 86400_000).toISOString(),
  });
  if (!rows.length) return "";
  return rows.map(e => {
    const who = e.organizer ? ` (${e.organizer})` : "";
    return `- ${eventWhen(e)}: ${e.subject ?? "(no subject)"}${who}${RESPONSE_TAG[e.responseStatus] ?? ""}${remindTag(e)}${idTag(e, withIds)}`;
  }).join("\n");
}

/** Keyword search across the WHOLE synced window (past 7d + next 14d) —
 * subjects, organizers, attendees. For "what do I know about X"-style questions. */
export function searchCalendar(q, limit = 15, { withIds = false } = {}) {
  const needle = String(q).toLowerCase();
  const rows = readCalendarEvents({
    fromIso: new Date(Date.now() - 7 * 86400_000).toISOString(),
    toIso: new Date(Date.now() + 14 * 86400_000).toISOString(),
  }).filter(e =>
    (e.subject ?? "").toLowerCase().includes(needle) ||
    (e.organizer ?? "").toLowerCase().includes(needle) ||
    (e.attendees ?? []).some(a => a.toLowerCase().includes(needle))
  ).slice(0, limit);
  if (!rows.length) return "";
  return rows.map(e =>
    `- [${eventWhen(e)}] ${e.subject ?? "(no subject)"}${e.organizer ? ` (${e.organizer})` : ""}${e.attendees?.length ? ` — with: ${e.attendees.slice(0, 6).join(", ")}` : ""}${remindTag(e)}${idTag(e, withIds)}`
  ).join("\n");
}

/** True while a non-declined, non-all-day meeting is running right now. */
export function inMeetingNow() {
  const nowIso = new Date().toISOString();
  return readCalendarEvents({ fromIso: nowIso, toIso: nowIso })
    .some(e => !e.isAllDay && e.responseStatus !== "declined");
}
