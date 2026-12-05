// The mail and calendar chat tools: reading with any provider; with the Google account also sending, creating and
// answering. Every write has a confirmation gate: the first call returns exactly what would happen.

import { z } from "zod";
import { timezone } from "../../core/identity.js";
import { sourceLabels, mailCalendarProvider } from "../../assistant/mailCalendar.js";

const google = () => mailCalendarProvider() === "google";

// The change shows in the calendar table at once, not at the next sync. A failed refresh does not undo the change —
// the tick catches up.
async function resync() {
  const { syncCalendar } = await import("../../assistant/calendarSync.js");
  try { await syncCalendar(); } catch (e) { console.warn("[calendar] refresh after a change failed:", e.message); }
}

const REMIND_FORMAT = `remind = comma-separated moments before the start — "0" at the start, "30m", "2h", "1d@19:30" = the evening before at 19:30`;

// Named after the provider when the plugin activates (the tool set is built once; a provider switch takes a restart).
export function mailCalendarTools() {
  const source = sourceLabels();
  const tz = timezone();
  return [
    {
      name: "getCalendar",
      fastLane: true,
      description: `${source.calendar} — covers the last 7 + next 14 days. Two modes: (1) schedule — "what's on today", "am I free tomorrow" → omit query; (2) topic lookup — when the owner asks about a person, company or topic, pass query to search meeting subjects, organizers and attendees ACROSS THE WHOLE WINDOW including past days. Meetings are knowledge — check here when memory and chats come up empty on a name.`,
      schema: {
        days: z.number().optional().describe("Schedule mode: days ahead (default 2, max 14)"),
        query: z.string().optional().describe("Topic mode: keyword to search subjects/organizers/attendees, past AND future"),
      },
      jsonSchema: {
        days: { type: "number", description: "Schedule mode: days ahead (default 2, max 14)" },
        query: { type: "string", description: "Topic mode: keyword search across the whole window" },
      },
      required: [],
      handler: async ({ days, query }) => {
        const { formatUpcoming, searchCalendar } = await import("../../assistant/calendarSync.js");
        if (query?.trim()) {
          const text = searchCalendar(query.trim(), 15, { withIds: google() });
          return text || `No meetings matching "${query.trim()}" in the synced window.`;
        }
        const text = formatUpcoming(Math.min(Math.max(days ?? 2, 1), 14), { withIds: google() });
        return text || "No meetings in that window (or calendar not yet synced).";
      },
      ownerOnly: true,
    },
    {
      name: "getMail",
      fastLane: true,
      description: `${source.mail}, already read by you: each mail carries [NEEDS YOU] / info / noise, a one-line gist and — if it needs the owner — what to do and by when. Use for "any important mail?", "what came in today", "what do I still have to answer", "mail from X?", "what did X write about Y?" (pass query — up to 3 hits come with the mail text). Noise (newsletters, automated mail) is hidden unless includeNoise. No attachments.`,
      schema: {
        hours: z.number().optional().describe("Lookback in hours (default 24, max 720)"),
        query: z.string().optional().describe("Search sender, subject, gist and mail text"),
        includeNoise: z.boolean().optional().describe("Also list newsletters/automated mail (default false)"),
      },
      jsonSchema: {
        hours: { type: "number", description: "Lookback in hours (default 24, max 720)" },
        query: { type: "string", description: "Search sender, subject, gist and mail text" },
        includeNoise: { type: "boolean", description: "Also list newsletters/automated mail (default false)" },
      },
      required: [],
      handler: async ({ hours, query, includeNoise }) => {
        const { recentMail, formatMail, mailConnected, mailUnavailableReason } = await import("../../assistant/mail.js");
        if (!mailConnected()) return mailUnavailableReason();
        const rows = recentMail({ hours: Math.min(Math.max(hours ?? 24, 1), 720), query, includeNoise: !!includeNoise });
        if (!rows.length) return query?.trim() ? `No mail matching "${query.trim()}" in that window.` : "No mail in that window.";
        return formatMail(rows, { withBody: !!query?.trim() && rows.length <= 3, withIds: google() });
      },
      ownerOnly: true,
    },

    // ── Writing: the Google account only.
    {
      name: "sendMail",
      outward: true,
      description: `Send an e-mail from the owner's Gmail, or reply to one (replyToId = the [id:…] from getMail: same thread, the sender and "Re:" subject by default). Only when the owner asks for it. CONFIRMATION GATE: first call WITHOUT confirmed — it returns the exact mail; read recipients, subject and text back to the owner and call again with confirmed=true only after their explicit yes. Write in the owner's voice, signed as them, in the language of the thread.`,
      schema: {
        to: z.array(z.string()).optional().describe('Recipients (addresses, "Name <a@b>" allowed); a reply defaults to the sender'),
        cc: z.array(z.string()).optional(),
        subject: z.string().optional().describe('A reply defaults to "Re: <original>"'),
        body: z.string().describe("Plain text"),
        replyToId: z.string().optional().describe("The [id:…] of the mail being answered"),
        confirmed: z.boolean().optional().describe("true ONLY after the owner explicitly confirmed this exact mail"),
      },
      jsonSchema: {
        to: { type: "array", items: { type: "string" } }, cc: { type: "array", items: { type: "string" } },
        subject: { type: "string" }, body: { type: "string" }, replyToId: { type: "string" }, confirmed: { type: "boolean" },
      },
      required: ["body"],
      handler: async ({ to, cc, subject, body, replyToId, confirmed }) => {
        const { prepareMail, sendPrepared } = await import("../../integrations/google/gmail.js");
        const { getGoogleTokens } = await import("../../core/db.js");
        const mail = await prepareMail({ to, cc, subject, body, replyToId });
        const what = `send from ${getGoogleTokens()?.email ?? "Gmail"} to ${mail.to.join(", ")}${mail.cc.length ? `, cc ${mail.cc.join(", ")}` : ""}` +
          `${mail.threadId ? " (a reply in the thread)" : ""} — subject "${mail.subject}":\n---\n${mail.body}\n---`;
        if (!confirmed) return `CONFIRMATION REQUIRED — this would ${what}\nRead it back to the owner; call again with confirmed=true only after their explicit yes.`;
        const sent = await sendPrepared(mail);
        return `Sent (Gmail id ${sent.id}).`;
      },
      ownerOnly: true,
      condition: google,
    },
    {
      name: "createCalendarEvent",
      fastLane: true,
      outward: true,
      description: `Create an event in the owner's Google Calendar (primary unless calendarId). Times are local wall-clock in ${tz} as "YYYY-MM-DDTHH:mm" without an offset; allDay takes "YYYY-MM-DD". Without end: durationMinutes, else one hour. Attendees get Google's invitation mail. A series: recurrence as an RRULE from start (weekly on Tuesdays "FREQ=WEEKLY;BYDAY=TU", last weekday of the month "FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1"). Your own reminder ("remind me …"): ${REMIND_FORMAT} — spoken at the PC or pushed to the phone; askAttendance=true makes each one ask whether the owner goes (for things they decide week by week); phoneBackup (default true) adds Google's own phone popup at the same moments for when the computer is off. CONFIRMATION GATE: first call WITHOUT confirmed, tell the owner what will be created (and who gets invited), call again with confirmed=true only after their explicit yes.`,
      schema: {
        title: z.string(),
        start: z.string().describe(`"YYYY-MM-DDTHH:mm" in ${tz}, or "YYYY-MM-DD" with allDay`),
        end: z.string().optional(),
        durationMinutes: z.number().optional(),
        allDay: z.boolean().optional(),
        location: z.string().optional(),
        description: z.string().optional(),
        attendees: z.array(z.string()).optional().describe("E-mail addresses to invite"),
        recurrence: z.string().optional().describe("RRULE from start, e.g. FREQ=WEEKLY;BYDAY=TU"),
        remind: z.string().optional().describe('You remind the owner at these moments before the start: "0", "30m", "2h", "1d@19:30"'),
        askAttendance: z.boolean().optional().describe("Each reminder asks whether the owner goes"),
        phoneBackup: z.boolean().optional().describe("Google's own phone popup at the same moments (default true)"),
        calendarId: z.string().optional(),
        confirmed: z.boolean().optional().describe("true ONLY after the owner explicitly confirmed"),
      },
      jsonSchema: {
        title: { type: "string" }, start: { type: "string" }, end: { type: "string" }, durationMinutes: { type: "number" },
        allDay: { type: "boolean" }, location: { type: "string" }, description: { type: "string" },
        attendees: { type: "array", items: { type: "string" } }, recurrence: { type: "string" }, remind: { type: "string" },
        askAttendance: { type: "boolean" }, phoneBackup: { type: "boolean" }, calendarId: { type: "string" }, confirmed: { type: "boolean" },
      },
      required: ["title", "start"],
      handler: async ({ calendarId = "primary", confirmed, remind, askAttendance, phoneBackup, ...event }) => {
        const { eventBody, createEvent } = await import("../../integrations/google/calendar.js");
        const { reminderFields, REMIND_KEY } = await import("../../assistant/calendarReminders.js");
        const body = eventBody(event);
        if (remind) Object.assign(body, reminderFields({ start: event.start, remind, askAttendance, phoneBackup }));
        const when = body.start.date
          ? `all-day ${body.start.date}${event.end ? ` until ${body.end.date} (exclusive)` : ""}`
          : `${body.start.dateTime.slice(0, 16).replace("T", " ")}–${body.end.dateTime.slice(11, 16)} ${body.start.timeZone}`;
        const what = `create "${body.summary}" ${when} in ${calendarId === "primary" ? "the primary calendar" : calendarId}` +
          `${body.recurrence ? `, repeating ${body.recurrence[0]}` : ""}` +
          `${remind ? `, you reminding at ${body.extendedProperties.private[REMIND_KEY]}${askAttendance ? " (asking whether the owner goes)" : ""}${body.reminders.overrides.length ? " with Google's phone popup as backup" : ""}` : ""}` +
          `${body.location ? ` at ${body.location}` : ""}${body.attendees ? ` and invite ${body.attendees.map((a) => a.email).join(", ")} (Google mails them)` : ""}`;
        if (!confirmed) return `CONFIRMATION REQUIRED — this would ${what}. Ask the owner; call again with confirmed=true only after their explicit yes.`;
        const created = await createEvent(body, calendarId);
        await resync();
        return `Created: ${created.htmlLink}`;
      },
      ownerOnly: true,
      condition: google,
    },
    {
      name: "setEventReminders",
      fastLane: true,
      outward: true,
      description: `Give an event in the owner's Google Calendar your own reminder, change it, or take it off (remind "" = off). eventId = the [id:…] from getCalendar; wholeSeries=true sets it for every occurrence of a series. ${REMIND_FORMAT}; askAttendance=true makes each one ask whether the owner goes; phoneBackup (default true) adds Google's own phone popup at the same moments. Only the owner's reminders change — nobody is notified.`,
      schema: {
        eventId: z.string(),
        remind: z.string().describe('"0", "30m", "2h", "1d@19:30", comma-separated; "" takes the reminder off'),
        askAttendance: z.boolean().optional(),
        phoneBackup: z.boolean().optional(),
        wholeSeries: z.boolean().optional().describe("Every occurrence of the series, not just this one"),
      },
      jsonSchema: {
        eventId: { type: "string" }, remind: { type: "string" }, askAttendance: { type: "boolean" },
        phoneBackup: { type: "boolean" }, wholeSeries: { type: "boolean" },
      },
      required: ["eventId", "remind"],
      handler: async ({ eventId, remind, askAttendance, phoneBackup, wholeSeries }) => {
        const { getEvent, patchEvent } = await import("../../integrations/google/calendar.js");
        const { reminderFields } = await import("../../assistant/calendarReminders.js");
        let event = await getEvent(eventId);
        if (wholeSeries && event.recurringEventId) event = await getEvent(event.recurringEventId);
        const start = event.start.dateTime ?? `${event.start.date}T00:00:00`;
        await patchEvent(event.id, reminderFields({ start, remind, askAttendance, phoneBackup }));
        await resync();
        return remind.trim()
          ? `"${event.summary}"${wholeSeries ? " (every occurrence)" : ""}: you remind the owner at ${remind}${askAttendance ? ", asking whether they go" : ""}.`
          : `"${event.summary}": your reminder is off.`;
      },
      ownerOnly: true,
      condition: google,
    },
    {
      name: "answerEventQuestion",
      fastLane: true,
      outward: true,
      description: `The owner answered your reminder's question whether they go to an event (see the OPEN QUESTION block): going=false ends that occurrence's reminders ("no", "not today", "skip it"), going=true keeps the rest as plain reminders. Only for an event in that block.`,
      schema: {
        eventId: z.string().describe("The eventId from the OPEN QUESTION block"),
        going: z.boolean(),
      },
      jsonSchema: { eventId: { type: "string" }, going: { type: "boolean" } },
      required: ["eventId", "going"],
      handler: async ({ eventId, going }) => {
        const { answerEventQuestion } = await import("../../assistant/calendarReminders.js");
        answerEventQuestion(eventId, going);
        return going ? "Noted: they go — the rest stay plain reminders." : "Noted: they do not go — no more reminders for it.";
      },
      ownerOnly: true,
    },
    {
      name: "respondToCalendarEvent",
      fastLane: true,
      outward: true,
      description: `Answer an invitation in the owner's Google Calendar: accepted, declined or tentative (eventId = the [id:…] from getCalendar; the organizer is notified). CONFIRMATION GATE: first call WITHOUT confirmed, tell the owner which event gets which answer, call again with confirmed=true only after their explicit yes.`,
      schema: {
        eventId: z.string(),
        response: z.enum(["accepted", "declined", "tentative"]),
        comment: z.string().optional().describe("A note to the organizer"),
        confirmed: z.boolean().optional().describe("true ONLY after the owner explicitly confirmed"),
      },
      jsonSchema: {
        eventId: { type: "string" }, response: { type: "string", enum: ["accepted", "declined", "tentative"] },
        comment: { type: "string" }, confirmed: { type: "boolean" },
      },
      required: ["eventId", "response"],
      handler: async ({ eventId, response, comment, confirmed }) => {
        const { getEvent, respondToEvent } = await import("../../integrations/google/calendar.js");
        const event = await getEvent(eventId);
        const when = event.start?.dateTime ?? event.start?.date;
        const what = `answer "${event.summary ?? "(no title)"}" (${when}, organizer ${event.organizer?.displayName ?? event.organizer?.email ?? "?"}) with ${response}${comment ? ` and the note "${comment}"` : ""}`;
        if (!confirmed) return `CONFIRMATION REQUIRED — this would ${what}. Ask the owner; call again with confirmed=true only after their explicit yes.`;
        await respondToEvent(event, response, comment);
        await resync();
        return `Done: ${what}.`;
      },
      ownerOnly: true,
      condition: google,
    },
  ];
}
