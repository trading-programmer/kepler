// The assistant's reminders of calendar events (assistant/calendarReminders.js): the moments live on the event —
// "0", "30m", "2h", "1d@19:30" — and an event can ask whether the owner goes; nothing per activity.
// Local times: the owner's timezone is left unset, so it is this machine's. In-memory database, no dispatcher.
import { test } from "node:test";
import assert from "node:assert/strict";
import { getConfig } from "../../core/config.js";
import { replaceCalendarWindow } from "../../core/db.js";
import { eventBody, normalizeGoogleEvent } from "../../integrations/google/calendar.js";
import {
  parseRemind, fireAt, reminderFields, dueReminders, reminderText, runCalendarReminders, answerEventQuestion, openQuestionsBlock,
} from "../../assistant/calendarReminders.js";

const local = (s) => new Date(s);            // "2026-09-29T18:00" — local wall-clock
getConfig().identity = { ownerName: "Alex Morgan", language: "en" };
const iso = (s) => local(s).toISOString();

test("the moments: minutes, hours, days, and a clock time days before; anything else throws", () => {
  assert.deepEqual(parseRemind("0, 30m,2h,1D,1d@19:30"), [
    { raw: "0", minutes: 0 }, { raw: "30m", minutes: 30 }, { raw: "2h", minutes: 120 }, { raw: "1d", minutes: 1440 },
    { raw: "1d@19:30", days: 1, hh: 19, mm: 30 },
  ]);
  assert.throws(() => parseRemind("tomorrow"), /none of/);
  assert.throws(() => parseRemind("1d@25:00"), /no clock time/);
  assert.throws(() => parseRemind(""), /at least one/);
  assert.throws(() => parseRemind("1,2,3,4,5,6"), /5 moments at most/);

  const start = local("2026-09-29T18:00");
  assert.equal(fireAt(start, parseRemind("1d@19:30")[0]).getTime(), local("2026-09-28T19:30").getTime());
  assert.equal(fireAt(start, parseRemind("2h")[0]).getTime(), local("2026-09-29T16:00").getTime());
  assert.equal(fireAt(start, parseRemind("0")[0]).getTime(), start.getTime());
});

test("a series with the assistant's reminder: RRULE, private properties, Google's popup at the same moments as backup", () => {
  const body = eventBody({ title: "Football", start: "2026-09-29T18:00", durationMinutes: 90, recurrence: "RRULE:FREQ=WEEKLY;BYDAY=TU" });
  assert.deepEqual(body.recurrence, ["RRULE:FREQ=WEEKLY;BYDAY=TU"]);
  assert.deepEqual(eventBody({ title: "x", start: "2026-09-30T15:00", recurrence: "FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1" }).recurrence,
    ["RRULE:FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1"]);
  assert.throws(() => eventBody({ title: "x", start: "2026-09-30T15:00", recurrence: "every tuesday" }), /RRULE like/);

  assert.deepEqual(reminderFields({ start: "2026-09-29T18:00", remind: "1d@19:30, 2h", askAttendance: true }), {
    extendedProperties: { private: { keplerRemind: "1d@19:30,2h", keplerAsk: "attend" } },
    reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 1350 }, { method: "popup", minutes: 120 }] },
  });
  assert.deepEqual(reminderFields({ start: "2026-09-29T21:30", remind: "0", phoneBackup: false }).reminders, { useDefault: false, overrides: [] });
  assert.deepEqual(reminderFields({ start: "2026-09-29T21:30", remind: "" }),
    { extendedProperties: { private: { keplerRemind: "", keplerAsk: "" } }, reminders: { useDefault: true } });

  const row = normalizeGoogleEvent({
    id: "fb_20260929T160000Z", recurringEventId: "fb", summary: "Football",
    start: { dateTime: "2026-09-29T18:00:00+02:00" }, end: { dateTime: "2026-09-29T19:30:00+02:00" },
    extendedProperties: { private: { keplerRemind: "1d@19:30,2h", keplerAsk: "attend" } },
  });
  assert.equal(row.remind, "1d@19:30,2h");
  assert.equal(row.ask, "attend");
  assert.equal(row.seriesId, "fb");
});

test("what is due: its moment has come within the hour, not sent, the occurrence not over and not declined", () => {
  const ev = { id: "e1", subject: "Take the bin out", startAt: iso("2026-09-29T21:30"), endAt: iso("2026-09-29T21:45"), remind: "0,30m" };
  const log = new Map();
  assert.deepEqual(dueReminders([ev], local("2026-09-29T20:59"), log), []);
  assert.deepEqual(dueReminders([ev], local("2026-09-29T21:00"), log).map((d) => d.parts.map((p) => p.raw)), [["30m"]]);
  // The computer woke at 21:35: both moments have come — one message for both.
  assert.deepEqual(dueReminders([ev], local("2026-09-29T21:35"), log)[0].parts.map((p) => p.raw), ["0", "30m"]);
  log.set("e1", new Set(["30m"]));
  assert.deepEqual(dueReminders([ev], local("2026-09-29T21:35"), log)[0].parts.map((p) => p.raw), ["0"]);
  assert.deepEqual(dueReminders([ev], local("2026-09-29T21:50"), log), []);       // over
  log.set("e1", new Set(["not-going"]));
  assert.deepEqual(dueReminders([ev], local("2026-09-29T21:35"), log), []);

  const far = { ...ev, id: "e2", remind: "2h" };                                   // missed by more than the grace
  assert.deepEqual(dueReminders([far], local("2026-09-29T20:31"), new Map()), []);
});

test("the words: a question, a reminder ahead with the day, just the subject at the start", () => {
  const ev = { subject: "Football", startAt: iso("2026-09-29T18:00"), isAllDay: false };
  assert.equal(reminderText(ev, local("2026-09-28T19:30"), { question: true }), "Football tomorrow at 18:00: are you going?");
  assert.equal(reminderText(ev, local("2026-09-29T16:00"), { question: false }), "Reminder: Football today at 18:00.");
  assert.equal(reminderText(ev, local("2026-09-29T18:00"), { question: false }), "Reminder: Football.");
  assert.equal(reminderText(ev, local("2026-09-26T10:00"), { question: false }), "Reminder: Football on Tue, 09/29 at 18:00.");
  getConfig().identity.language = "de";
  assert.equal(reminderText(ev, local("2026-09-28T19:30"), { question: true }), "Football morgen um 18:00 — gehst du hin?");
  assert.match(reminderText(ev, local("2026-09-26T10:00"), { question: false }), /^Erinnerung: Football am Di\., 29\.09\. um 18:00\.$/);
  getConfig().identity.language = "en";
});

test("the tick asks, the chat carries the open question, a no ends the day's reminders", async () => {
  replaceCalendarWindow({
    fromIso: iso("2026-09-28T00:00"), toIso: iso("2026-10-01T00:00"),
    events: [
      { id: "fb1", subject: "Football", startAt: iso("2026-09-29T18:00"), endAt: iso("2026-09-29T19:30"), remind: "1d@19:30,2h", ask: "attend", seriesId: "fb" },
      { id: "bin1", subject: "Take the bin out", startAt: iso("2026-09-29T21:30"), endAt: iso("2026-09-29T21:45"), remind: "0" },
      { id: "plain", subject: "Standup", startAt: iso("2026-09-29T09:00"), endAt: iso("2026-09-29T09:15") },
    ],
  });
  const sent = [];
  const dispatch = async ({ decision }) => { sent.push(decision); };

  assert.equal(await runCalendarReminders(local("2026-09-28T19:31"), { dispatch }), 1);
  assert.equal(sent[0].message, "Football tomorrow at 18:00: are you going?");
  assert.equal(sent[0].severity, "high");
  assert.equal(await runCalendarReminders(local("2026-09-28T19:32"), { dispatch }), 0);    // never twice

  assert.match(openQuestionsBlock(local("2026-09-28T19:40")), /"Football" tomorrow at 18:00 \(eventId fb1\)/);
  answerEventQuestion("fb1", false, local("2026-09-28T19:40"));
  assert.equal(openQuestionsBlock(local("2026-09-28T19:41")), "");
  assert.equal(await runCalendarReminders(local("2026-09-29T16:00"), { dispatch }), 0);     // no 2h reminder after a no

  assert.equal(await runCalendarReminders(local("2026-09-29T21:30"), { dispatch }), 1);
  assert.equal(sent.at(-1).message, "Reminder: Take the bin out.");
});
