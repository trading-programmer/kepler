// assistant/mailCalendar.js — where the owner's mail and calendar come from: one
// switch, Settings › Mail & Calendar (config mailCalendar.provider).
//
//   microsoft — Outlook without any Graph permission: a Power Automate flow drops
//               each mail as JSON into OneDrive (mailDrop.js); the calendar is the
//               published Outlook ICS feed.
//   google    — the owner's Google account (integrations/google): Gmail and
//               Google Calendar.
//   off       — neither.
//
// Everything past the sync — the mail_messages and calendar_events tables,
// triage, briefing, cockpit, presence, tools — does not care which one it is.

import { getConfig } from "../core/config.js";

export const PROVIDERS = ["off", "microsoft", "google"];

export function mailCalendarProvider() {
  const p = getConfig().mailCalendar?.provider ?? "off";
  if (!PROVIDERS.includes(p)) throw new Error(`mailCalendar.provider "${p}" is none of ${PROVIDERS.join(", ")}`);
  return p;
}

const LABELS = {
  off: { mail: "The owner's inbox (not connected)", calendar: "The owner's calendar (not connected)", mailShort: "Mail" },
  microsoft: {
    mail: "The owner's Outlook inbox (Power Automate mail drop)",
    calendar: "The owner's Outlook calendar (published ICS feed, synced every 30 min)",
    mailShort: "Outlook",
  },
  google: {
    mail: "The owner's Gmail inbox",
    calendar: "The owner's Google Calendar (synced every 5 min)",
    mailShort: "Gmail",
  },
};

/** How prompts and tool descriptions name the sources. */
export function sourceLabels() {
  return LABELS[mailCalendarProvider()];
}
