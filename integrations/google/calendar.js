// Google Calendar over the Google account connection: the calendars there
// are, and the events of a window turned into calendar_events rows (the shape
// the ICS feed fills, plus attendees, the owner's answer and the link).

import { googleFetch } from "./client.js";
import { timezone } from "../../core/identity.js";

// The instant of a wall-clock time ("YYYY-MM-DDTHH:mm[:ss]") in an IANA timezone.
export function zonedDate(wall, tz) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(wall);
  if (!m) throw new Error(`not a wall-clock time: ${wall}`);
  const asUtc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0));
  const offset = (t) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
      .formatToParts(new Date(t)).map((x) => [x.type, x.value]));
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - t;
  };
  // Twice: the offset at the guess may differ from the offset at the result across a DST change.
  const first = asUtc - offset(asUtc);
  return new Date(asUtc - offset(first));
}

const API = "https://www.googleapis.com/calendar/v3";

async function allPages(url, params) {
  const items = [];
  let pageToken;
  do {
    const q = new URLSearchParams({ ...params, ...(pageToken ? { pageToken } : {}) });
    const data = await googleFetch(`${url}?${q}`);
    items.push(...(data?.items ?? []));
    pageToken = data?.nextPageToken;
  } while (pageToken);
  return items;
}

/** The calendars of the account: id, name, primary, the owner's access. */
export async function listCalendars() {
  const items = await allPages(`${API}/users/me/calendarList`, { maxResults: "250" });
  return items.map((c) => ({ id: c.id, name: c.summaryOverride ?? c.summary, primary: !!c.primary, accessRole: c.accessRole }));
}

// Google's answers in the words the consumers know (Graph's).
const RESPONSE = { accepted: "accepted", declined: "declined", tentative: "tentativelyAccepted", needsAction: "notResponded" };

// An all-day date is midnight in the owner's timezone.
const at = (t) => (t.dateTime ? new Date(t.dateTime) : zonedDate(`${t.date}T00:00`, timezone())).toISOString();

/** A Google event as a calendar_events row; null for a cancelled one. */
export function normalizeGoogleEvent(e) {
  if (e.status === "cancelled") return null;
  const self = e.attendees?.find((a) => a.self);
  return {
    id: e.id,
    subject: e.summary ?? null,
    startAt: at(e.start),
    endAt: at(e.end ?? e.start),
    isAllDay: !!e.start.date,
    location: e.location || null,
    organizer: e.organizer?.displayName ?? e.organizer?.email ?? null,
    attendees: (e.attendees ?? []).filter((a) => !a.self && !a.resource).map((a) => a.displayName ?? a.email),
    responseStatus: self ? RESPONSE[self.responseStatus] ?? null : null,
    webLink: e.htmlLink ?? null,
    // The assistant's reminders (assistant/calendarReminders.js REMIND_KEY, ASK_KEY); an instance carries its series'.
    remind: e.extendedProperties?.private?.keplerRemind || null,
    ask: e.extendedProperties?.private?.keplerAsk || null,
    seriesId: e.recurringEventId ?? null,
  };
}

// ── Writing ────────────────────────────────────────────────────────────────

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const LOCAL_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/;
// Wall-clock arithmetic: a wall-clock string read and written as if it were UTC (no offset ever applies).
const wall = (s) => new Date(`${s.length === 16 ? `${s}:00` : s}Z`);
const wallStamp = (d) => d.toISOString().slice(0, 19);

/** The request body of a new event. Times are wall-clock in the owner's timezone without an offset; an all-day
 *  event takes dates, its end exclusive. Without an end: an hour, or the one day. recurrence: an RRULE
 *  ("FREQ=WEEKLY;BYDAY=TU", "RRULE:" optional) that repeats it from start. */
export function eventBody({ title, start, end, durationMinutes, allDay = false, location, description, attendees = [], recurrence }) {
  if (!String(title ?? "").trim()) throw new Error("the event has no title");
  let startT, endT;
  if (allDay) {
    if (!DATE_RE.test(start ?? "") || (end && !DATE_RE.test(end))) throw new Error("an all-day event takes dates as YYYY-MM-DD");
    const next = new Date(`${start}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    startT = { date: start };
    endT = { date: end ?? next.toISOString().slice(0, 10) };
  } else {
    if (!LOCAL_RE.test(start ?? "") || (end && !LOCAL_RE.test(end))) throw new Error("times are local wall-clock as YYYY-MM-DDTHH:mm, without an offset");
    const s = wall(start);
    const e = end ? wall(end) : new Date(s.getTime() + (durationMinutes ?? 60) * 60_000);
    if (!(e > s)) throw new Error("the event ends before it starts");
    const tz = timezone();
    startT = { dateTime: wallStamp(s), timeZone: tz };
    endT = { dateTime: wallStamp(e), timeZone: tz };
  }
  let rrule = null;
  if (recurrence) {
    rrule = String(recurrence).trim().replace(/^RRULE:/i, "");
    if (!/^FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY)(;[A-Z]+=[A-Z0-9,+-]+)*$/.test(rrule)) throw new Error(`recurrence: an RRULE like FREQ=WEEKLY;BYDAY=TU, not "${recurrence}"`);
  }
  return {
    summary: String(title).trim(),
    start: startT,
    end: endT,
    ...(location ? { location } : {}),
    ...(description ? { description } : {}),
    ...(attendees.length ? { attendees: attendees.map((email) => ({ email })) } : {}),
    ...(rrule ? { recurrence: [`RRULE:${rrule}`] } : {}),
  };
}

/** Creates the event; invitees get Google's invitation mail. */
export function createEvent(body, calendarId = "primary") {
  const q = new URLSearchParams({ sendUpdates: body.attendees?.length ? "all" : "none" });
  return googleFetch(`${API}/calendars/${encodeURIComponent(calendarId)}/events?${q}`, { method: "POST", body });
}

export function getEvent(eventId, calendarId = "primary") {
  return googleFetch(`${API}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`);
}

/** Changes fields of an event (a series' id changes every occurrence); nobody is notified. */
export function patchEvent(eventId, body, calendarId = "primary") {
  return googleFetch(`${API}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}?sendUpdates=none`, {
    method: "PATCH", body,
  });
}

const ANSWERS = new Set(["accepted", "declined", "tentative"]);

/** The owner's answer to an invitation; the organizer is notified. Google takes
 *  the whole attendee list back, with the owner's entry changed. */
export async function respondToEvent(event, response, comment, calendarId = "primary") {
  if (!ANSWERS.has(response)) throw new Error(`the answer is one of ${[...ANSWERS].join(", ")}`);
  if (!event.attendees?.some((a) => a.self)) throw new Error("the owner is not invited to this event — nothing to answer");
  const attendees = event.attendees.map((a) => (a.self ? { ...a, responseStatus: response, ...(comment ? { comment } : {}) } : a));
  return googleFetch(`${API}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(event.id)}?sendUpdates=all`, {
    method: "PATCH", body: { attendees },
  });
}

/** Every event of the given calendars in [from, to), recurrences expanded by Google. */
export async function fetchGoogleEvents(calendarIds, from, to) {
  const rows = [];
  for (const id of calendarIds) {
    const items = await allPages(`${API}/calendars/${encodeURIComponent(id)}/events`, {
      timeMin: from.toISOString(), timeMax: to.toISOString(), singleEvents: "true", orderBy: "startTime", maxResults: "250",
    });
    for (const e of items) {
      const row = normalizeGoogleEvent(e);
      if (row) rows.push(row);
    }
  }
  return rows;
}
