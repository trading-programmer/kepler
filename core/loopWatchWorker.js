// The worker of core/loopWatch.js: reads the main thread's heartbeat and, when it stands still past holdMs, pauses the
// main thread through the inspector for its stack — once per hold. The debugger is on only for that moment: enabled, it
// would hand this thread every script the main thread loads.
import { workerData, parentPort } from "node:worker_threads";
import { Session } from "node:inspector";
import { fileURLToPath } from "node:url";
import path from "node:path";

const { beat: buffer, holdMs, beatMs, sleptMs, root } = workerData;
const beat = new Float64Array(buffer);
const FRAMES = 20; // core/loopWatch.js folds Node's own and keeps six of the app's
// A pause that lands later than this did not find JS running: a native call or the paging held the thread.
const NATIVE_MS = 250;

const session = new Session();
session.connectToMainThread();
const post = (method, params = {}) => new Promise((resolve, reject) => session.post(method, params, (e, r) => (e ? reject(e) : resolve(r))));

const place = (url) => (url.startsWith("file:") ? path.relative(root, fileURLToPath(url)).replaceAll("\\", "/") : url || "?");

async function stackOfMain(heldMs) {
  const urls = new Map();
  const parsed = ({ params }) => urls.set(params.scriptId, params.url);
  session.on("Debugger.scriptParsed", parsed);
  const asked = Date.now();
  lateMs = 0;
  const paused = new Promise((resolve) => session.once("Debugger.paused", resolve));
  try {
    await post("Debugger.enable");
    await post("Debugger.pause");
    const { params } = await paused;
    const landedMs = Date.now() - asked;
    const frames = params.callFrames.slice(0, FRAMES).map((f) =>
      `${f.functionName || "(anonymous)"} (${place(f.url || urls.get(f.location.scriptId) || "")}:${f.location.lineNumber + 1})`);
    await post("Debugger.resume");
    return { heldMs, landedMs, lateMs, native: landedMs >= NATIVE_MS, frames };
  } finally {
    session.off("Debugger.scriptParsed", parsed);
    await post("Debugger.disable");
  }
}

// The hold sampled last (the heartbeat it stood at): one stack per hold, and none for one the whole process stood in.
// A stand past sleptMs is a sleep, which core/loopLag.js says already. lateMs: this timer's longest lateness while a
// pause was on its way — past sleptMs the machine slept meanwhile (core/loopWatch.js logHold).
let sampled = 0, busy = false, last = Date.now(), lateMs = 0;
setInterval(async () => {
  const now = Date.now(), late = now - last - beatMs;
  last = now;
  lateMs = Math.max(lateMs, late);
  if (late >= holdMs) {
    sampled = beat[0];
    if (late < sleptMs) parentPort.postMessage({ kind: "stalled", ms: late });
    return;
  }
  const heldMs = now - beat[0];
  if (heldMs < holdMs || busy || beat[0] === sampled) return;
  sampled = beat[0];
  busy = true;
  try { parentPort.postMessage({ kind: "held", ...(await stackOfMain(heldMs)) }); }
  catch (e) { parentPort.postMessage({ kind: "failed", error: e.message }); }
  finally { busy = false; }
}, beatMs);

parentPort.postMessage({ kind: "ready" });
