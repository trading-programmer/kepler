// When its evening begins and when the morning comes, in the owner's time zone.
const MINUTE = 60_000, DAY_MIN = 24 * 60;
export const LATE_MIN = 6 * 60; // an evening Kepler slept through still begins this long after its time

/** "21:30" → minutes of the day; null when it is no time. */
export function minutesOf(hhmm) {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(hhmm ?? "").trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

export function localMinutes(now, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: tz }).formatToParts(now).map((x) => [x.type, x.value]));
  return Number(p.hour) * 60 + Number(p.minute);
}

const since = (from, to) => (to - from + DAY_MIN) % DAY_MIN;

/** Whether tonight's evening is due: its time has come, at most LATE_MIN ago, and none began since. last: ISO or null. */
export function eveningDue({ time, now, tz, last }) {
  const at = minutesOf(time);
  if (at === null) return false;
  const late = since(at, localMinutes(now, tz));
  return late < LATE_MIN && !(last && Date.parse(last) >= now - (late + 1) * MINUTE);
}

/** The next time the clock shows `time` after `from` (ms). */
export function nextAt({ time, from, tz }) {
  return from + since(localMinutes(from, tz), minutesOf(time)) * MINUTE;
}
