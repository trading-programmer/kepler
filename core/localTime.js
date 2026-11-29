// Time formatting for LLM-facing strings, in the owner's timezone (identity.timezone()).
//
// LLMs misread bare UTC ISO stamps ("2026-07-22T05:56:24.778Z"): they take the time literally or guess the weekday
// wrong while converting. Every date or time put into a prompt goes through here, so the model sees an unambiguous
// local string with weekday and zone.

import { timezone } from "./identity.js";

function partsIn(date, opts) {
  return new Intl.DateTimeFormat('en-US', { timeZone: timezone(), hour12: false, ...opts })
    .formatToParts(date)
    .reduce((acc, p) => { acc[p.type] = p.value; return acc; }, {});
}

// "Wed 2026-07-22 07:58 America/New_York"
export function formatLocalStamp(input) {
  if (!input) return '';
  try {
    const d = input instanceof Date ? input : new Date(input);
    if (isNaN(d.getTime())) return String(input);
    const p = partsIn(d, {
      weekday: 'short',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit',
    });
    return `${p.weekday} ${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute} ${timezone()}`;
  } catch { return String(input); }
}

// "Tue 21.07 19:42": compact but date-unambiguous, for event lists that span several days (chat feed, git log). A
// bare HH:MM makes the model guess the day, and it guesses wrong.
export function formatLocalDayTime(input) {
  if (!input) return '??';
  try {
    const d = input instanceof Date ? input : new Date(input);
    if (isNaN(d.getTime())) return '??';
    const p = partsIn(d, {
      weekday: 'short', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit',
    });
    return `${p.weekday} ${p.day}.${p.month} ${p.hour}:${p.minute}`;
  } catch { return '??'; }
}

// "07:58" local, for compact tables.
export function formatLocalTime(input) {
  if (!input) return '??:??';
  try {
    const d = input instanceof Date ? input : new Date(input);
    if (isNaN(d.getTime())) return '??:??';
    const p = partsIn(d, { hour: '2-digit', minute: '2-digit' });
    return `${p.hour}:${p.minute}`;
  } catch { return '??:??'; }
}

// "Wednesday, 22 July 2026", for human-readable headers.
export function formatLocalLongDate(input) {
  const d = input ? (input instanceof Date ? input : new Date(input)) : new Date();
  const p = partsIn(d, { weekday: 'long', year: 'numeric', month: 'long', day: '2-digit' });
  return `${p.weekday}, ${p.day} ${p.month} ${p.year}`;
}

// "2026-07-22", the local ISO date: the key of things that happen once per local day (daily caps, editions).
export function formatLocalIsoDate(input) {
  const d = input ? (input instanceof Date ? input : new Date(input)) : new Date();
  const p = partsIn(d, { year: 'numeric', month: '2-digit', day: '2-digit' });
  return `${p.year}-${p.month}-${p.day}`;
}
