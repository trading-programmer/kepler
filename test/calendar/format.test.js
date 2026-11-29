// How getCalendar tells the model when an event is: a multi-day one with its last day (a trip is more than its
// arrival), an all-day one with its date. In-memory database.
import { test } from "node:test";
import assert from "node:assert/strict";
import { replaceCalendarWindow } from "../../core/db.js";
import { eventWhen, formatUpcoming, searchCalendar } from "../../assistant/calendarSync.js";

const pad = (n) => String(n).padStart(2, "0");
const ddmm = (d) => `${pad(d.getDate())}.${pad(d.getMonth() + 1)}`;
const midnightIn = (days) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + days); return d; };

test("all-day: one day with its date, several days as first – last (the end is exclusive); timed across midnight both days", () => {
  const start = midnightIn(2), end = midnightIn(6), last = midnightIn(5);
  assert.match(eventWhen({ isAllDay: true, startAt: start.toISOString(), endAt: end.toISOString() }),
    new RegExp(`^\\w{3} ${ddmm(start)} – \\w{3} ${ddmm(last)} all-day$`));
  assert.match(eventWhen({ isAllDay: true, startAt: start.toISOString(), endAt: midnightIn(3).toISOString() }),
    new RegExp(`^\\w{3} ${ddmm(start)} all-day$`));

  const night = new Date(start); night.setHours(22);
  const morning = new Date(midnightIn(3)); morning.setHours(9);
  assert.match(eventWhen({ isAllDay: false, startAt: night.toISOString(), endAt: morning.toISOString() }),
    new RegExp(`^\\w{3} ${ddmm(start)} 22:00 – \\w{3} ${ddmm(midnightIn(3))} 09:00$`));
  const later = new Date(night); later.setHours(23);
  assert.match(eventWhen({ isAllDay: false, startAt: night.toISOString(), endAt: later.toISOString() }), /^\w{3} \d{2}\.\d{2} 22:00–23:00$/);
});

test("the schedule and the search show the trip's last day", () => {
  const start = midnightIn(2), end = midnightIn(6);
  replaceCalendarWindow({
    fromIso: midnightIn(-1).toISOString(), toIso: midnightIn(10).toISOString(),
    events: [{ id: "trip", subject: "Bari", startAt: start.toISOString(), endAt: end.toISOString(), isAllDay: true }],
  });
  const lastDay = ddmm(midnightIn(5));
  assert.match(formatUpcoming(7), new RegExp(`– \\w{3} ${lastDay} all-day: Bari`));
  assert.match(searchCalendar("bari"), new RegExp(`^- \\[\\w{3} ${ddmm(start)} – \\w{3} ${lastDay} all-day\\] Bari$`));
});
