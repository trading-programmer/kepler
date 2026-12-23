// The process that speaks with the live voices (assistant/liveVoice.js, assistant/voiceEngine/engine.py): Kepler starts it
// and tells it what to say. One JSON object per line on its stdin — { id, text, turn, voice } speaks, the same turn for the
// texts of one answer (it goes on in the same tone), voice as the engine needs it; { stop: id } leaves the rest unsaid; { stay: true } keeps it
// from ending itself for a while, on mains. Its
// stdin ends with Kepler, and it ends then too. On its stdout { ready: true } once it can speak; for a text its pieces as they
// are spoken, each { id, bytes } and right after the line that many bytes of WAV, then { id, end: true }, or { id, error };
// { away: "why" } while it would rather not (on battery), { away: null } after. It may end itself when nothing is said for
// a while: it is started again with the next text. Its stderr goes to Kepler's log.
import { spawn } from "node:child_process";

const FIRST_PIECE_MS = 45_000; // no sound by then: it hangs (a voice's first text waits for its example to be read)

// command: [program, ...arguments]; cwd: where it runs.
export function createVoiceProgram({ name, command, cwd, spawnImpl = spawn, firstPieceMs = FIRST_PIECE_MS }) {
  let run = null; // { child, ready: Promise, isReady, away, jobs: Map id → { pieces, wake, ended, error } }
  let nextId = 1;

  function start() {
    const child = spawnImpl(command[0], command.slice(1), { cwd, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    const me = { child, isReady: false, away: null, jobs: new Map() }, t0 = Date.now();
    me.ready = new Promise((resolve, reject) => { me.resolve = resolve; me.reject = reject; });
    me.ready.catch(() => {}); // whoever waits for it hears of it
    const over = (why) => {
      if (run === me) run = null;
      me.reject(new Error(why));
      for (const j of me.jobs.values()) { j.error ??= new Error(why); j.wake?.(); }
      me.jobs.clear();
    };
    child.on("error", (e) => over(`${name} did not start: ${e.message}`));
    child.on("exit", (code, signal) => { console.log(`[tts] ${name} ended (${signal ?? code})`); over(`${name} ended (${signal ?? code})`); });
    child.stdin.on("error", () => {}); // it ended: said by exit
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (d) => { for (const l of d.split(/\r?\n/)) if (l.trim()) console.log(`[tts] ${name}: ${l.trim().slice(0, 300)}`); });
    let buf = Buffer.alloc(0), piece = null;
    child.stdout.on("data", (d) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        if (piece) {
          if (buf.length < piece.bytes) return;
          const j = me.jobs.get(piece.id);
          if (j) { j.pieces.push(Buffer.from(buf.subarray(0, piece.bytes))); j.wake?.(); }
          buf = buf.subarray(piece.bytes);
          piece = null;
          continue;
        }
        const nl = buf.indexOf(10);
        if (nl < 0) return;
        let m;
        try { m = JSON.parse(buf.subarray(0, nl).toString("utf8")); } catch { child.kill(); over(`${name} wrote no JSON line: ${buf.subarray(0, Math.min(nl, 80)).toString("utf8")}`); return; }
        buf = buf.subarray(nl + 1);
        if (m.ready) { me.isReady = true; me.resolve(); console.log(`[tts] ${name} is ready (${((Date.now() - t0) / 1000).toFixed(1)} s)`); }
        else if ("away" in m) { me.away = m.away; console.log(`[tts] ${name} ${m.away ? `is away: ${m.away}` : "is back"}`); }
        else if (m.bytes > 0) piece = m;
        else { const j = me.jobs.get(m.id); if (j) { if (m.error) j.error = new Error(`${name}: ${m.error}`); j.ended = true; j.wake?.(); } }
      }
    });
    return me;
  }

  // Started, if it does not run; resolves once it can speak.
  const warm = () => (run ??= start()).ready;
  // Why it cannot speak at this moment, or null.
  const absent = () => (!run ? "not running" : !run.isReady ? "still loading" : run.away);
  const stay = () => { if (run?.isReady) run.child.stdin.write(`${JSON.stringify({ stay: true })}\n`); };
  const stop = () => { const r = run; run = null; r?.child.stdin.end(); };

  // The pieces of a text, each a WAV, as they are spoken; a caller that leaves early stops the rest.
  // Away or not: that is only a wish, and whoever asks has nobody else.
  async function* parts(text, turn, voice) {
    if (!run?.isReady) throw new Error(`${name} is ${absent()}`);
    const me = run, id = String(nextId++), j = { pieces: [], wake: null, ended: false, error: null };
    me.jobs.set(id, j);
    me.child.stdin.write(`${JSON.stringify({ id, text, turn, voice })}\n`);
    const late = setTimeout(() => { j.error = new Error(`${name} said nothing within ${firstPieceMs / 1000} s`); me.child.kill(); j.wake?.(); }, firstPieceMs);
    try {
      for (;;) {
        if (j.pieces.length) { clearTimeout(late); yield j.pieces.shift(); } else if (j.error) throw j.error; else if (j.ended) return;
        else await new Promise((r) => { j.wake = r; });
      }
    } finally {
      clearTimeout(late);
      me.jobs.delete(id);
      if (!j.ended && !j.error) me.child.stdin.write(`${JSON.stringify({ stop: id })}\n`);
    }
  }
  return { warm, absent, parts, stay, stop };
}
