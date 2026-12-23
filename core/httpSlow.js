// core/httpSlow.js — when an API request is slow enough for a SLOW line in the log (app.js). Paths are the API's, under
// /api.

const SLOW_THRESHOLD_MS = 1000;
// Routes that wait on someone else (an external API, Claude, the speech service): their time is the other side's,
// and only past 5 s worth a line. Teams (Graph) and Spotify were ~60 SLOW lines a day at 1 s (2026-12-01).
const EXTERNAL_SLOW_MS = 5000;
const EXTERNAL_PATHS = /^\/(plugins\/|teams\/|spotify\/|dictation(\/|$)|keplers\/|sessions\/wake$)/;

export const slowAfterMs = (path) => (EXTERNAL_PATHS.test(path) ? EXTERNAL_SLOW_MS : SLOW_THRESHOLD_MS);
