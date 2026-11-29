// core/daily.js — a job done once a day, when it is due. A machine that is off every night would never run a job at a
// fixed hour, and one at the start would run in the boot's storm. Due 20 h after its last run, it runs at the
// first tick that finds the owner away from the PC (15 min without input, core/atPc.js), two hours after it fell due at the
// latest — counted over restarts, as the atlas's run (background.js atlasTick). Never at a tick the machine just woke
// for: every timer that fell due in the standby fires then (background.js wakeDelay).
import { getMeta, setMeta, deleteMeta } from "./db.js";
import { getIdleSeconds } from "./atPc.js";
import { sleptMs } from "./loopLag.js";

const DAY_MS = 20 * 3600_000;
const WAIT_MS = 2 * 3600_000;
const AWAY_S = 15 * 60;
const awayNow = async () => ((await getIdleSeconds()) ?? 0) >= AWAY_S;

// The machine's sleep as each job's last tick found it (core/loopLag.js): moved since, this tick is the wake's.
const sleptAtStart = sleptMs();
const sleptSeen = new Map();

// `key`: the job's meta prefix (<key>:lastRunAt, <key>:dueAt). The job's own `false`: not done for the day (work left),
// again at the next tick that may run it. `away`, `slept`, `now`: a test's own.
export async function runDaily(key, job, { away = awayNow, slept = sleptMs, now = Date.now() } = {}) {
  const s = slept();
  const woke = s !== (sleptSeen.get(key) ?? sleptAtStart);
  sleptSeen.set(key, s);
  if (woke) return;
  const since = (k) => { const v = getMeta(`${key}:${k}`); return v ? now - Date.parse(v) : Infinity; };
  if (since("lastRunAt") < DAY_MS) return;
  if (!getMeta(`${key}:dueAt`)) setMeta(`${key}:dueAt`, new Date(now).toISOString());
  if (since("dueAt") < WAIT_MS && !(await away())) return;
  if ((await job()) === false) return;
  setMeta(`${key}:lastRunAt`, new Date(now).toISOString());
  deleteMeta(`${key}:dueAt`);
}
