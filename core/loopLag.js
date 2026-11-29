// core/loopLag.js — a WARN when the event loop stood still. A synchronous read can hold it for seconds while everything
// waits: the HTTP log shows the requests after it as fast, and fetches under way as timeouts of the network — the block
// itself shows nowhere. A timer that comes late by `warnAt` is that block.
const EVERY_MS = 500;
const WARN_MS = 1000;
export const SLEPT_MS = 60_000; // later than this: the machine slept, nothing held the loop

// The time the machine slept (or stalled past sleptAt), all of it together: a background task's run leaves it out of
// its duration (background.js; a run across a standby counted the night as its own). Asked, it first looks
// at the gap since the watch's last tick — a run that ended at the wake ended before the watch's timer came.
let slept = 0, look = null;
export const sleptMs = () => { look?.(); return slept; };

export function watchLoopLag({ every = EVERY_MS, warnAt = WARN_MS, sleptAt = SLEPT_MS, warn = (m) => console.warn(m) } = {}) {
  let last = performance.now();
  const check = () => {
    const now = performance.now(), late = now - last - every;
    last = now;
    if (late >= sleptAt) { slept += late; warn(`[loop] back after ${Math.round(late / 60_000)} min (the machine slept or stalled)`); }
    else if (late >= warnAt) warn(`[loop] blocked ${(late / 1000).toFixed(1)} s`);
  };
  const timer = setInterval(check, every);
  timer.unref();
  look = check;
  return () => { clearInterval(timer); if (look === check) look = null; };
}
