// The rules of a flight search, without I/O: what a search may be, which date pairs a run asks for, when it runs (local
// times in the owner's zone), when it is over, and when a price is cheap enough to tell the owner.

export const MAX_COMBOS = 30; // date pairs a run asks for: two page fetches each (~2 MB a page)
export const MIN_POINTS = 7; // runs of its own history before a price counts as cheap or not
export const RETRY_MS = 60 * 60_000; // a run that got nothing is tried again after this — twice as long after each further one

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const IATA = /^[A-Z]{3}$/;

const isDay = (s) => DAY.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const daysOf = (list, what) => {
  const days = [...new Set((Array.isArray(list) ? list : []).map((d) => String(d).trim()).filter(Boolean))].sort();
  for (const d of days) if (!isDay(d)) throw new Error(`${what}: "${d}" is not a date (YYYY-MM-DD)`);
  return days;
};
const flag = (v, dflt) => (v === undefined || v === null ? dflt : v === true || v === 1 || v === "1" || v === "true");
const whole = (v, dflt, min, max, what) => {
  const n = v === undefined || v === null || v === "" ? dflt : Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${what} must be a whole number from ${min} to ${max}`);
  return n;
};

// A search as the station sends it → the record kept, or an error that says what is wrong. today: the owner's local date.
export function searchOf(input, today) {
  const origin = String(input?.origin ?? "").trim().toUpperCase();
  const destination = String(input?.destination ?? "").trim().toUpperCase();
  if (!IATA.test(origin)) throw new Error("From needs an airport's three-letter IATA code, e.g. CGN");
  if (!IATA.test(destination)) throw new Error("To needs an airport's three-letter IATA code, e.g. PMI");
  if (origin === destination) throw new Error("From and To are the same airport");
  const roundTrip = flag(input.roundTrip, true);
  const outboundDates = daysOf(input.outboundDates, "Outbound");
  if (!outboundDates.length) throw new Error("Give at least one outbound date");
  if (outboundDates.at(-1) < today) throw new Error("Every outbound date has passed");
  const returnDates = roundTrip ? daysOf(input.returnDates, "Return") : [];
  if (roundTrip && !returnDates.length) throw new Error("A round trip needs at least one return date");
  const times = [...new Set((Array.isArray(input.times) ? input.times : []).map((t) => String(t).trim()).filter(Boolean))].sort();
  if (!times.length) throw new Error("Give at least one time a day to run (HH:MM)");
  for (const t of times) if (!TIME.test(t)) throw new Error(`"${t}" is not a time of day (HH:MM)`);
  if (times.length > 6) throw new Error("At most 6 runs a day");
  const search = {
    origin, destination, roundTrip, outboundDates, returnDates,
    adults: whole(input.adults, 1, 1, 9, "Passengers"),
    nonstop: flag(input.nonstop, false),
    carryOn: flag(input.carryOn, true),
    times,
    alert: flag(input.alert, false),
    alertPercent: whole(input.alertPercent, 15, 1, 90, "The alert's percent"),
  };
  const pairs = combosOf(search, today).length;
  if (!pairs) throw new Error("No return date is on or after an outbound date that is still ahead");
  if (pairs > MAX_COMBOS) throw new Error(`${pairs} date combinations: at most ${MAX_COMBOS} a search (each costs two page fetches)`);
  return search;
}

// What a run asks for: every outbound date still ahead, with every return date on or after it (round trip).
export function combosOf(search, today) {
  const outs = search.outboundDates.filter((d) => d >= today);
  if (!search.roundTrip) return outs.map((out) => ({ out, ret: null }));
  return outs.flatMap((out) => search.returnDates.filter((ret) => ret >= out).map((ret) => ({ out, ret })));
}

// What changes the searched prices: an edit to any of these starts the alert's history afresh.
export const shapeOf = (s) => JSON.stringify([s.origin, s.destination, s.roundTrip, s.outboundDates, s.returnDates, s.adults, s.nonstop, s.carryOn]);

// The local date and time at an instant in a zone: "YYYY-MM-DD", "HH:MM", and both as one sortable stamp.
export function localAt(ms, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const date = `${p.year}-${p.month}-${p.day}`, time = `${p.hour}:${p.minute}`;
  return { date, time, stamp: `${date} ${time}` };
}

const dayBefore = (date) => new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
const dayAfter = (date) => new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

// The latest of the search's times at or before now, as a local stamp ("2026-12-21 09:00").
export function latestSlot(times, now, tz) {
  const { date, time } = localAt(now, tz);
  const today = times.filter((t) => t <= time);
  return today.length ? `${date} ${today.at(-1)}` : `${dayBefore(date)} ${times.at(-1)}`;
}

// The next of its times after now, as a local stamp.
export function nextSlot(times, now, tz) {
  const { date, time } = localAt(now, tz);
  const later = times.find((t) => t > time);
  return later ? `${date} ${later}` : `${dayAfter(date)} ${times[0]}`;
}

// Whether a search runs now: not paused or over, its latest time not yet fetched. A time of its own is always tried, once;
// after a failed try the next in between waits 1, 2, 4, 8 … hours (failures: how many in a row), so that a Google which
// blocks this computer is soon asked no more often than the search's own times.
export function isDue(s, now, tz) {
  if (s.paused || s.endedAt) return false;
  const slot = latestSlot(s.times, now, tz);
  if (s.lastOkAt && localAt(Date.parse(s.lastOkAt), tz).stamp >= slot) return false;
  if (!s.lastTryAt) return true;
  const tried = Date.parse(s.lastTryAt);
  return localAt(tried, tz).stamp < slot || now - tried >= RETRY_MS * 2 ** Math.max(0, s.failures - 1);
}

// Over once its last outbound date has passed.
export const hasEnded = (s, today) => s.outboundDates.at(-1) < today;

export function median(values) {
  const v = [...values].sort((a, b) => a - b), mid = v.length >> 1;
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

// Whether the deal told last is over: the price back at least halfway from the alert's line to the usual price. A little up
// and down around the line is still the same deal.
export function dealOver({ price, prior, percent }) {
  return prior.length >= MIN_POINTS && price > median(prior) * (1 - percent / 200);
}

// Whether a run's best price is worth telling: at least MIN_POINTS earlier prices of its own, the price `percent` below
// their median, and lower than the last price told while that deal lasts (one alert per new low; dealOver ends it).
export function cheapness({ price, prior, percent, alertedPrice }) {
  if (price === null || price === undefined || prior.length < MIN_POINTS) return { alert: false, median: null, below: null };
  const m = median(prior);
  const below = Math.round((1 - price / m) * 100);
  const alert = price <= m * (1 - percent / 100) && (alertedPrice === null || alertedPrice === undefined || price < alertedPrice);
  return { alert, median: m, below };
}
