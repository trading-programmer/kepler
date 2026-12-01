// core/loopWatch.js — who held the event loop. core/loopLag.js says how long, never what, and cannot tell Kepler's code
// from the machine. A worker thread (loopWatchWorker.js) watches
// a heartbeat the loop writes; when it stands still past holdMs, the worker pauses the main thread through the inspector,
// reads its stack and lets it go on. Its own timer late as well, the whole process stood (the machine paged, slept or
// stalled): then nothing is paused, and that is said instead.
import { Worker } from "node:worker_threads";
import { fileURLToPath } from "node:url";
import { SLEPT_MS } from "./loopLag.js";

const HOLD_MS = 3000;
const BEAT_MS = 250;
const ROOT = fileURLToPath(new URL("..", import.meta.url));

const secs = (ms) => `${(ms / 1000).toFixed(1)} s`;

// The top frame, then the app's: Node's own frames between them are folded into "…" — a write of a stream is eight of
// them before the line that wrote.
const APP_FRAMES = 6;
function condense(frames) {
  const out = [frames[0]];
  let kept = 0, folded = false;
  for (const f of frames.slice(1)) {
    if (f.includes("(node:internal/")) { folded = true; continue; }
    if (folded) { out.push("…"); folded = false; }
    out.push(f);
    if (++kept === APP_FRAMES) break;
  }
  return out.join(" ← ");
}

// A report of the worker as a log line. `native`: the pause landed late — a native call (a sync child process, file or
// SQLite read) or the paging held the thread, and the frames are what its JS ran after it (a sync child process's hold
// may show as a stream write), not the hold itself. A pause that landed past SLEPT_MS, or while the
// worker's own timer came that late, crossed a sleep of the machine — its frames are what ran after the wake.
export function logHold(m) {
  if (m.kind === "stalled") console.warn(`[loop] the whole process stood still ${secs(m.ms)}, its watch too — the machine (paging, sleep), not one piece of Kepler's code`);
  else if (m.kind === "held" && (m.landedMs >= SLEPT_MS || m.lateMs >= SLEPT_MS)) console.warn(`[loop] stood ${secs(m.heldMs)}, then the machine slept: the pause landed ${secs(m.landedMs)} later — a sleep, not a hold`);
  else if (m.kind === "held" && !m.native) console.warn(`[loop] held ${secs(m.heldMs)} at ${condense(m.frames)}`);
  else if (m.kind === "held") console.warn(`[loop] held ${secs(m.heldMs)} in a native call (a sync child process, file or SQLite read, or paging) — paused ${secs(m.landedMs)} later, at what ran next: ${condense(m.frames)}`);
  else if (m.kind === "failed") console.warn(`[loop] the held loop's stack was not read: ${m.error}`);
}

// `ready`: the worker is connected to the main thread (a test holds the loop only then). `stop`: ends the watch.
export function watchLoopHolds({ holdMs = HOLD_MS, beatMs = BEAT_MS, report = logHold } = {}) {
  const beat = new Float64Array(new SharedArrayBuffer(8));
  beat[0] = Date.now();
  const timer = setInterval(() => { beat[0] = Date.now(); }, beatMs);
  timer.unref();
  // execArgv []: the server's own flags (a test's --import of its setup) are nothing the watch needs.
  const worker = new Worker(new URL("./loopWatchWorker.js", import.meta.url), { workerData: { beat: beat.buffer, holdMs, beatMs, sleptMs: SLEPT_MS, root: ROOT }, execArgv: [] });
  let started;
  const ready = new Promise((resolve) => { started = resolve; });
  // Unref'd once ready (until then `ready` keeps the process up) and after the listeners: a "message" listener refs the
  // worker again — a watch never stopped held its process open.
  worker.on("message", (m) => {
    if (m.kind !== "ready") return report(m);
    worker.unref();
    started();
  });
  worker.on("error", (e) => console.warn(`[loop] the hold watch stopped: ${e.message}`));
  return { ready, stop: () => { clearInterval(timer); return worker.terminate(); } };
}
