// The line between two paired Keplers: one WebSocket, every message on it encrypted (crypt.js). Either side asks the
// other for something ({ t: "ask", does, input }) and gets it whole ("end") or in parts first ("part"), or why not ("err").
import { sealed } from "./crypt.js";

const PING_MS = 20_000, DEAD_MS = 50_000, MAX_SERVED = 20;
const FIRST_MS = 10_000; // the other side's first message, which proves it has the key

// me, other: the two ids; dialer: whichever of them opened this line; nonces: theirs for it, the dialer's first; serve(does, input, { signal, part }): what the
// other side asks for here; onUp(line) once it has proven itself, onMessage(m) for what is no asking, onDown(why).
export function createLine({ ws, me, other, dialer, key, nonces, serve, onUp, onMessage, onDown }) {
  const out = sealed(key, { dialer, nonces }, me), into = sealed(key, { dialer, nonces }, other);
  const waiting = new Map(), serving = new Map(); // what we asked for, what we are asked for: id → its box, its AbortController
  let last = 0, up = false, down = null, heard = Date.now();

  const send = (m) => { if (!down && ws.readyState === 1) ws.send(out.seal(JSON.stringify(m))); };
  function end(why) {
    if (down) return;
    down = why;
    clearInterval(pulse);
    clearTimeout(late);
    for (const s of serving.values()) s.abort();
    for (const take of waiting.values()) take({ t: "err", why });
    ws.terminate();
    onDown(why, up);
  }
  const late = setTimeout(() => end("it did not answer"), FIRST_MS);
  const pulse = setInterval(() => { if (Date.now() - heard > DEAD_MS) end("it went silent"); else if (ws.readyState === 1) ws.ping(); }, PING_MS);
  pulse.unref?.();
  ws.on("pong", () => { heard = Date.now(); });
  ws.on("ping", () => { heard = Date.now(); });
  ws.on("close", () => end("the line closed"));
  ws.on("error", (e) => end(e.message));
  ws.on("message", (raw, binary) => {
    heard = Date.now();
    let m;
    try { if (!binary) throw new Error("not encrypted"); m = JSON.parse(into.open(raw)); if (!m || typeof m !== "object") throw new Error("no message"); } catch { end(up ? "a message was not readable" : "it does not have this pair's key"); return; }
    // Whatever goes wrong with a message ends its line, never this process.
    try {
      if (!up) { up = true; clearTimeout(late); onUp(line); }
      if (m.t === "ask") answer(m);
      else if (m.t === "stop") serving.get(m.id)?.abort();
      else if (["part", "end", "err"].includes(m.t)) waiting.get(m.id)?.(m);
      else onMessage(m);
    } catch (e) { end(e.message); }
  });

  async function answer({ id, does, input }) {
    if (!Number.isInteger(id) || serving.has(id)) { end("it asked twice under one number"); return; }
    if (serving.size >= MAX_SERVED) { send({ t: "err", id, why: "too much at once" }); return; }
    const stop = new AbortController();
    serving.set(id, stop);
    try {
      const data = await serve(String(does), input ?? {}, { signal: stop.signal, part: (d) => send({ t: "part", id, data: d }) });
      send({ t: "end", id, data: data ?? null });
    } catch (e) { send({ t: "err", id, why: e.message }); } finally { serving.delete(id); }
  }

  // Its parts as they come, what it ends with as the generator's own result. firstMs, nextMs: how long the first part and
  // each further one may take. Left early, the other side is told to stop.
  // A generator's return() waits for the part it is awaiting, which may be long in coming: this one's does not.
  function stream(does, input, opts) {
    const left = { yes: false, wake: null }, s = parts(does, input, opts, left), back = s.return.bind(s);
    s.return = (v) => { left.yes = true; left.wake?.(); return back(v); };
    return s;
  }
  async function* parts(does, input, { firstMs = 15_000, nextMs = firstMs } = {}, left = {}) {
    if (down) throw new Error(down);
    const id = ++last, box = [];
    let over = false;
    waiting.set(id, (m) => { box.push(m); left.wake?.(); });
    send({ t: "ask", id, does, input });
    try {
      for (let ms = firstMs; ; ms = nextMs) {
        if (!box.length) {
          await new Promise((resolve, reject) => {
            const t = setTimeout(() => reject(new Error(`no answer within ${Math.round(ms / 1000)} s`)), ms);
            left.wake = () => { clearTimeout(t); left.wake = null; resolve(); };
          });
        }
        if (left.yes) return undefined;
        const m = box.shift();
        if (m.t === "part") { yield m.data; continue; }
        over = true;
        if (m.t === "end") return m.data;
        throw new Error(m.why);
      }
    } finally { waiting.delete(id); if (!over) send({ t: "stop", id }); }
  }
  // The same as one answer.
  async function call(does, input, opts) {
    const s = stream(does, input, opts);
    for (;;) { const r = await s.next(); if (r.done) return r.value; }
  }

  const line = { other, send, stream, call, close: (why = "closed here") => end(why) };
  return line;
}
