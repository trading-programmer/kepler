// Google Calendar as the calendar provider: events become the rows the ICS feed fills — plus the attendees, the owner's
// answer and the link — from every chosen calendar, every five minutes. In-memory database, Google stubbed.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { getConfig } from "../../core/config.js";
import { readCalendarEvents, upsertGoogleTokens } from "../../core/db.js";
import { normalizeGoogleEvent } from "../../integrations/google/calendar.js";
import { SCOPE } from "../../integrations/google/oauth.js";
import { syncCalendarIfDue } from "../../assistant/calendarSync.js";

test("an event: attendees without the owner and rooms, the owner's answer in the consumers' words; all-day at local midnight; cancelled gone", () => {
  const e = normalizeGoogleEvent({
    id: "ev1", status: "confirmed", summary: "Werft Termin", location: "Kiel", htmlLink: "https://calendar.google.com/event?eid=1",
    start: { dateTime: "2026-09-30T10:00:00+02:00" }, end: { dateTime: "2026-09-30T11:00:00+02:00" },
    organizer: { email: "tom@example.com", displayName: "Tom" },
    attendees: [
      { email: "owner@example.com", self: true, responseStatus: "tentative" },
      { email: "tom@example.com", displayName: "Tom", responseStatus: "accepted" },
      { email: "room@resource.calendar.google.com", resource: true },
    ],
  });
  assert.deepEqual(e, {
    id: "ev1", subject: "Werft Termin", startAt: "2026-09-30T08:00:00.000Z", endAt: "2026-09-30T09:00:00.000Z", isAllDay: false,
    location: "Kiel", organizer: "Tom", attendees: ["Tom"], responseStatus: "tentativelyAccepted", webLink: "https://calendar.google.com/event?eid=1",
    remind: null, ask: null, seriesId: null,
  });

  const allDay = normalizeGoogleEvent({ id: "ev2", start: { date: "2026-10-03" }, end: { date: "2026-10-04" }, summary: "Feiertag" });
  assert.equal(allDay.isAllDay, true);
  assert.equal(allDay.startAt, new Date("2026-10-03T00:00:00").toISOString());
  assert.equal(allDay.responseStatus, null); // his own event, nobody invited

  assert.equal(normalizeGoogleEvent({ id: "ev3", status: "cancelled", start: { date: "2026-10-03" } }), null);
});

const cfg = getConfig();
const saved = structuredClone({ mailCalendar: cfg.mailCalendar, calendar: cfg.calendar });
const realFetch = globalThis.fetch;
after(() => { Object.assign(cfg, saved); globalThis.fetch = realFetch; });

const inHours = (h) => new Date(Date.now() + h * 3600_000).toISOString();
const event = (id, h) => ({ id, summary: id, start: { dateTime: inHours(h) }, end: { dateTime: inHours(h + 1) } });
let calls = [];
globalThis.fetch = async (url) => {
  const u = new URL(String(url));
  calls.push(u);
  const cal = decodeURIComponent(u.pathname.split("/")[4]);
  const body = cal === "primary"
    ? (u.searchParams.get("pageToken") ? { items: [event("p2", 3)] } : { items: [event("p1", 2)], nextPageToken: "next" })
    : { items: [event("f1", 4), { id: "gone", status: "cancelled" }] };
  return new Response(JSON.stringify(body), { status: 200 });
};

test("every chosen calendar, every page, expanded by Google; the next sync only after five minutes", async () => {
  cfg.mailCalendar = { provider: "google" };
  cfg.calendar = { googleCalendars: ["primary", "family@group.calendar.google.com"] };
  upsertGoogleTokens({ accessToken: "a", refreshToken: "r", expiresAt: inHours(1), scope: `${SCOPE.gmail} ${SCOPE.calendarEvents}` });

  const now = Date.now();
  assert.deepEqual(await syncCalendarIfDue(now), { events: 3, tickets: 0 });
  assert.equal(calls[0].searchParams.get("singleEvents"), "true");
  const ids = readCalendarEvents({ fromIso: new Date().toISOString(), toIso: inHours(24) }).map((e) => e.id);
  assert.deepEqual(ids, ["p1", "p2", "f1"]);

  calls = [];
  assert.equal(await syncCalendarIfDue(now + 60_000), null);
  assert.equal(calls.length, 0);
  assert.ok(await syncCalendarIfDue(now + 301_000));
});
