// The owner away from work — a holiday, a leave: config away: { from, back }, local days (YYYY-MM-DD), back the first day
// they work again. It ends by itself. While it lasts work waits: the proactive check speaks up only for what cannot
// (awayRule), the watchdog only for an incident it is sure of (brain/modules/onCall/alert.js), and the first edition
// after it covers the whole time (assistant/edition.js). What the owner does themselves — sessions, timers, their own
// projects — goes on as ever.
import { getConfig, patchConfig } from "./config.js";
import { ownerFirstName } from "./identity.js";
import { formatLocalIsoDate, formatLocalLongDate } from "./localTime.js";

/** null for a day that exists (or none), else what is wrong — for the settings and the chat's tool. */
export function dayError(v) {
  if (v === null || v === undefined || v === "") return null;
  const at = /^\d{4}-\d\d-\d\d$/.test(v) ? new Date(`${v}T12:00:00Z`) : null;
  return at && !isNaN(at) && at.toISOString().slice(0, 10) === v ? null : "is not a day (like 2027-01-04)";
}

const span = () => { const { from = null, back = null } = getConfig().away ?? {}; return back ? { from, back } : null; };

/** { from, back } while the owner is away, else null. */
export function awayNow(now = new Date()) {
  const s = span(), today = formatLocalIsoDate(now);
  return s && (s.from ?? "") <= today && today < s.back ? s : null;
}

/** { from, back } of a time away that is over, else null: what the first edition after it covers. */
export function wasAway(now = new Date()) {
  const s = span();
  return s?.from && s.back <= formatLocalIsoDate(now) ? s : null;
}

/** from: today unless given. back null: back today, early — the time so far keeps its page; one not begun is dropped. → { from, back } or null. */
export function setAway({ from = null, back }, now = new Date()) {
  const bad = dayError(back) ?? dayError(from);
  if (bad) throw new Error(`"${dayError(back) ? back : from}" ${bad}`);
  const today = formatLocalIsoDate(now);
  if (!back) {
    const a = awayNow(now), over = a?.from && a.from < today ? { from: a.from, back: today } : null;
    patchConfig({ away: over });
    return over;
  }
  const start = from || today;
  if (back <= start) throw new Error(`back on ${back} is not after the first day away, ${start}`);
  if (back <= today) throw new Error(`${back} is not ahead`);
  patchConfig({ away: { from: start, back } });
  return { from: start, back };
}

const long = (day) => formatLocalLongDate(`${day}T12:00:00Z`);

/** A sentence for a prompt, "" when the owner is not away. */
export function awayNote(now = new Date()) {
  const a = awayNow(now);
  return a ? `${ownerFirstName()} is away from work${a.from ? ` since ${long(a.from)}` : ""} and back on ${long(a.back)}.` : "";
}

/** What that means for speaking up unasked. */
export function awayRule(now = new Date()) {
  const note = awayNote(now), owner = ownerFirstName();
  return note && `${note} Work waits until then: the repos, builds, tickets, mails, chats and meetings of their job. They get one page about all of it on the first day back. Speak up about work only when something real is down right now, or when somebody turned to ${owner} personally and it plainly cannot wait until they are back — somebody who says it can wait, or writes as on any other day, waits. Then severity "high". Their own projects and what they set going themselves are no work: about those speak up as always.`;
}
