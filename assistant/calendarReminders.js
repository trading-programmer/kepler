// assistant/calendarReminders.js — the assistant reminds the owner of a calendar event at the moments the event
// itself names (taking the bin out, a weekly game, a monthly report — generic, nothing per activity). An event carries
// them in Google's private extended properties, set by the chat tools createCalendarEvent / setEventReminders:
//   keplerRemind  "0,2h,1d@19:30" — minutes ("30", "30m"), hours ("2h") or days ("1d") before the start;
//                 "Nd@HH:MM" is that clock time N days before (0d@08:00 = the day itself at 8)
//   keplerAsk     "attend"        — each reminder asks whether the owner goes; a no ends that occurrence's
//                                   reminders, a yes turns the rest into plain reminders
// The calendar sync keeps them on calendar_events (remind, ask); a minute tick sends what is due through the
// proactive dispatcher — spoken at the PC, pushed to the phone when the owner is away — while Kepler runs. Google's
// own popup at the same moments is the backup (phoneBackup) for when it does not.

import { getConfig } from "../core/config.js";
import { readReminderEvents, readReminderLog, logReminder, pruneReminderLog } from "../core/db.js";
import { ownerFirstName, locale, timezone } from "../core/identity.js";
import { phrase } from "../core/i18n.js";
import { zonedDate } from "../integrations/google/calendar.js";

// The private extended properties on a Google event (data keys; renaming them would orphan existing reminders).
export const REMIND_KEY = "keplerRemind";
export const ASK_KEY = "keplerAsk";

const PHRASES = {
  en: {
    today: "today", tomorrow: "tomorrow", onDay: "on {day}", at: "{day} at {time}", event: "Event",
    question: "{subject} {when}: are you going?", reminder: "Reminder: {subject} {when}.", reminderNow: "Reminder: {subject}.",
  },
  de: {
    today: "heute", tomorrow: "morgen", onDay: "am {day}", at: "{day} um {time}", event: "Termin",
    question: "{subject} {when} — gehst du hin?", reminder: "Erinnerung: {subject} {when}.", reminderNow: "Erinnerung: {subject}.",
  },
};

const MINUTE = 60_000;
const DAY = 86_400_000;
// A reminder the computer missed (asleep, off) still goes out this late, never later.
const GRACE_MS = 60 * MINUTE;
// Google's popup reminders: five at most, four weeks ahead at most.
const MAX_PARTS = 5;
const MAX_POPUP_MINUTES = 40_320;

const PART_RE = /^(?:(\d+)(m|h|d)?|(\d+)d@(\d{1,2}):(\d{2}))$/;

/** "0,2h,1d@19:30" → its parts; throws on anything else. */
export function parseRemind(spec) {
  const raws = String(spec ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (!raws.length) throw new Error("remind: at least one moment, e.g. 0, 30m, 2h, 1d@19:30");
  if (raws.length > MAX_PARTS) throw new Error(`remind: ${MAX_PARTS} moments at most`);
  return raws.map((raw) => {
    const m = PART_RE.exec(raw);
    if (!m) throw new Error(`remind: "${raw}" is none of 30 / 30m / 2h / 1d / 1d@19:30`);
    if (m[1] !== undefined) return { raw, minutes: Number(m[1]) * ({ m: 1, h: 60, d: 1440 }[m[2] ?? "m"]) };
    const hh = Number(m[4]), mm = Number(m[5]);
    if (hh > 23 || mm > 59) throw new Error(`remind: "${raw}" is no clock time`);
    return { raw, days: Number(m[3]), hh, mm };
  });
}

/** When a part fires for an event starting at `start` (an instant, or a wall-clock string in the owner's timezone);
 *  "Nd@HH:MM" is that clock time in the owner's timezone. */
export function fireAt(start, part) {
  const s = typeof start === "string" && !/Z|[+-]\d\d:\d\d$/.test(start) ? zonedDate(start, timezone()) : new Date(start);
  if (part.minutes !== undefined) return new Date(s.getTime() - part.minutes * MINUTE);
  const day = new Intl.DateTimeFormat("sv-SE", { timeZone: timezone(), year: "numeric", month: "2-digit", day: "2-digit" }).format(s);
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - part.days);
  return zonedDate(`${d.toISOString().slice(0, 10)}T${String(part.hh).padStart(2, "0")}:${String(part.mm).padStart(2, "0")}`, timezone());
}

/** The private properties and Google's own reminders of an event the assistant reminds of. An empty remind turns
 *  them off (Google's default reminders come back). */
export function reminderFields({ start, remind, askAttendance = false, phoneBackup = true }) {
  if (!String(remind ?? "").trim()) {
    return { extendedProperties: { private: { [REMIND_KEY]: "", [ASK_KEY]: "" } }, reminders: { useDefault: true } };
  }
  const parts = parseRemind(remind);
  const startAt = fireAt(start, { minutes: 0 });
  const popups = phoneBackup
    ? parts.map((p) => Math.round((startAt - fireAt(start, p)) / MINUTE)).filter((m) => m >= 0 && m <= MAX_POPUP_MINUTES)
    : [];
  return {
    extendedProperties: { private: { [REMIND_KEY]: parts.map((p) => p.raw).join(","), [ASK_KEY]: askAttendance ? "attend" : "" } },
    // Without the backup no Google popup at all: its defaults would ring besides the assistant's.
    reminders: { useDefault: false, overrides: [...new Set(popups)].map((minutes) => ({ method: "popup", minutes })) },
  };
}

/** The reminders due now: per event the parts whose moment has come (within the grace), not yet sent,
 *  for an occurrence that has not ended and that the owner has not said no to. */
export function dueReminders(events, now, log) {
  const due = [];
  for (const e of events) {
    const done = log.get(e.id) ?? new Set();
    if (done.has("not-going") || now >= new Date(e.endAt)) continue;
    let parts;
    try { parts = parseRemind(e.remind); } catch (err) {
      console.warn(`[reminders] "${e.subject}": ${err.message}`);
      continue;
    }
    const ready = parts.filter((p) => {
      const t = fireAt(e.startAt, p);
      return t <= now && now - t < GRACE_MS && !done.has(p.raw);
    });
    if (ready.length) due.push({ event: e, parts: ready });
  }
  return due;
}

// The calendar day of an instant in the owner's timezone, as a UTC midnight (days apart = whole multiples of DAY).
const dayOf = (d) => new Date(`${new Intl.DateTimeFormat("sv-SE", { timeZone: timezone(), year: "numeric", month: "2-digit", day: "2-digit" }).format(d)}T00:00:00Z`);

/** "today at 18:00", "tomorrow at 18:00", "on Wed, 09/30 at 15:00" (in the owner's language, timezone and locale);
 *  an all-day event without the time. */
export function whenPhrase(e, now) {
  const start = new Date(e.startAt);
  const days = Math.round((dayOf(start) - dayOf(now)) / DAY);
  const day = days === 0 ? phrase(PHRASES, "today") : days === 1 ? phrase(PHRASES, "tomorrow")
    : phrase(PHRASES, "onDay", { day: new Intl.DateTimeFormat(locale(), { weekday: "short", day: "2-digit", month: "2-digit", timeZone: timezone() }).format(start) });
  if (e.isAllDay) return day;
  return phrase(PHRASES, "at", { day, time: new Intl.DateTimeFormat(locale(), { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: timezone() }).format(start) });
}

/** What the assistant says: the question whether the owner goes, or the plain reminder (at the start: just the subject). */
export function reminderText(e, now, { question }) {
  const subject = e.subject?.trim() || phrase(PHRASES, "event");
  if (question) return phrase(PHRASES, "question", { subject, when: whenPhrase(e, now) });
  return Math.abs(new Date(e.startAt) - now) < 5 * MINUTE
    ? phrase(PHRASES, "reminderNow", { subject })
    : phrase(PHRASES, "reminder", { subject, when: whenPhrase(e, now) });
}

const span = (now) => ({ fromIso: new Date(now.getTime() - DAY).toISOString(), toIso: new Date(now.getTime() + 15 * DAY).toISOString() });

/** The minute tick: sends what is due. A reminder is logged before it goes out, so a failure never repeats it.
 *  dispatch: the proactive dispatcher's (a test passes its own). */
export async function runCalendarReminders(now = new Date(), { dispatch } = {}) {
  const events = readReminderEvents(span(now));
  let sent = 0;
  if (events.length) {
    const log = readReminderLog(events.map((e) => e.id));
    const dispatchProactiveDecision = dispatch ?? (await import("./proactiveDispatcher.js")).dispatchProactiveDecision;
    for (const { event, parts } of dueReminders(events, now, log)) {
      // Several parts at once (the computer woke late): one message, all of them done.
      for (const p of parts) logReminder(event.id, p.raw, now);
      const question = event.ask === "attend" && !log.get(event.id)?.has("going");
      const message = reminderText(event, now, { question });
      await dispatchProactiveDecision({
        decision: { message, severity: "high", sources: [`calendar:${event.id}`] },
        triggerSource: "calendar-reminder", cfg: getConfig(),
      });
      console.log(`[reminders] ${question ? "asked" : "reminded"}: ${event.subject}`);
      sent++;
    }
  }
  pruneReminderLog(new Date(now.getTime() - 60 * DAY).toISOString());
  return sent;
}

/** The owner's answer to "are you going?": no ends the occurrence's reminders, yes keeps them as plain ones. */
export function answerEventQuestion(eventId, going, now = new Date()) {
  logReminder(eventId, going ? "going" : "not-going", now);
}

/** The chat's context: questions the assistant asked that the owner has not answered, for occurrences still ahead —
 *  so "no, not today" in any channel finds its event. */
export function openQuestionsBlock(now = new Date()) {
  const events = readReminderEvents(span(now)).filter((e) => e.ask === "attend" && new Date(e.endAt) > now);
  if (!events.length) return "";
  const log = readReminderLog(events.map((e) => e.id));
  const open = events.filter((e) => {
    const done = log.get(e.id);
    return done && !done.has("going") && !done.has("not-going");
  });
  if (!open.length) return "";
  const lines = open.map((e) => `- "${e.subject}" ${whenPhrase(e, now)} (eventId ${e.id})`);
  const owner = ownerFirstName();
  return `\n\n=== OPEN QUESTION: IS ${owner.toUpperCase()} GOING? ===\nYou asked ${owner} whether they are going to:\n${lines.join("\n")}\nWhen their message answers it, call answerEventQuestion (going true or false; false ends that day's reminders).`;
}
