// The timers' rules, pure (the plugin's server.js keeps them in the database and runs them): what a timer may be, when
// it runs next, and what a start does with one that came due while Kepler was down.

export const MINUTE = 60_000;
export const MIN_LEAD_MS = 30_000;          // a timer lies at least this far ahead
export const MIN_EVERY_MIN = 5;             // a repeating timer runs at most every 5 minutes
export const MAX_SPAN_MS = 7 * 24 * 60 * MINUTE; // nothing further ahead than a week, repetitions included
export const MAX_TIMES = 200;
export const MAX_ACTIVE = 20;
export const CATCH_UP_MS = 60 * MINUTE;     // a run missed while Kepler was down is made up within this, else skipped

// timerSet's arguments → { task, dueAt, everyMs, untilAt, runsLeft }, or throws why it is none.
export function timerOf({ at = null, inMinutes = null, every = null, until = null, times = null, task } = {}, now) {
  if (typeof task !== 'string' || task.trim().length < 3) throw new Error('a timer needs its task: what to do when it rings');
  if (task.length > 1000) throw new Error('a timer\'s task is at most 1000 characters');
  if (at !== null && inMinutes !== null) throw new Error('a timer rings at a time or in some minutes, not both');
  if (every !== null && (!Number.isFinite(every) || every < MIN_EVERY_MIN)) throw new Error(`a timer repeats at most every ${MIN_EVERY_MIN} minutes`);
  const everyMs = every === null ? null : Math.round(every * MINUTE);
  let dueAt;
  if (at !== null) {
    dueAt = Date.parse(at);
    if (!Number.isFinite(dueAt)) throw new Error(`not a time: ${at} (ISO 8601 with its offset)`);
  } else if (inMinutes !== null) {
    if (!Number.isFinite(inMinutes) || inMinutes <= 0) throw new Error('a timer rings in some minutes from now, above zero');
    dueAt = now + Math.round(inMinutes * MINUTE);
  } else if (everyMs !== null) dueAt = now + everyMs;
  else throw new Error('say when: at a time, in some minutes, or every some minutes');
  if (dueAt < now + MIN_LEAD_MS) throw new Error('a timer rings at least half a minute from now');
  if (dueAt > now + MAX_SPAN_MS) throw new Error('a timer rings within a week');
  let untilAt = null, runsLeft = null;
  if (everyMs !== null) {
    if (until === null && times === null) throw new Error('a repeating timer ends: give until (a time) or times');
    if (until !== null) {
      untilAt = Date.parse(until);
      if (!Number.isFinite(untilAt)) throw new Error(`not a time: ${until} (ISO 8601 with its offset)`);
      if (untilAt < dueAt) throw new Error('a repeating timer ends after its first ring');
      if (untilAt > now + MAX_SPAN_MS) throw new Error('a repeating timer ends within a week');
    }
    if (times !== null) {
      if (!Number.isInteger(times) || times < 1 || times > MAX_TIMES) throw new Error(`a repeating timer rings 1 to ${MAX_TIMES} times`);
      // The week holds the repetitions too: the last ring, not only the first, lies within it.
      if (dueAt + (times - 1) * everyMs > now + MAX_SPAN_MS) throw new Error('a repeating timer ends within a week');
      runsLeft = times;
    }
  } else if (until !== null || times !== null) throw new Error('until and times are for a repeating timer (every)');
  return { task: task.trim(), dueAt, everyMs, untilAt, runsLeft };
}

// After a run (or a skipped one): the timer with its next ring, or null when it is done.
export function nextOf(t, now) {
  if (t.everyMs === null) return null;
  const runsLeft = t.runsLeft === null ? null : t.runsLeft - 1;
  if (runsLeft !== null && runsLeft < 1) return null;
  let dueAt = t.dueAt + t.everyMs;
  while (dueAt <= now) dueAt += t.everyMs; // rings missed meanwhile are not made up one by one
  if (t.untilAt !== null && dueAt > t.untilAt) return null;
  return { ...t, dueAt, runsLeft };
}

// A timer that came due while Kepler was down: run it when it is no older than CATCH_UP_MS, else skip that ring.
export const missedTooLong = (t, now) => now - t.dueAt > CATCH_UP_MS;
