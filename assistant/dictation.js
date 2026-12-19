// assistant/dictation.js — the owner speaks instead of typing in a session tab. A VS Code webview may not open the
// microphone, so the server records (SoX, as the voice companion does) and streams the audio to OpenAI's realtime
// transcription (gpt-live-transcribe): the words come back about half a second behind and the tab writes them into its
// composer as they come. The stop commits the audio and returns the transcript the model settles on. One recording at a
// time; one left running stops recording after MAX_MS and holds the next start no longer.

import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { vocabularyPrompt, openaiKey } from "./stt.js";
import { language } from "../core/identity.js";

// SoX on Windows finds no default device without its waveaudio driver ("no default audio device configured"); the
// recorder passes no env of its own, so the process's, as in the voice companion.
if (process.platform === "win32" && !process.env.AUDIODRIVER) process.env.AUDIODRIVER = "waveaudio";

const REALTIME_URL = "wss://api.openai.com/v1/realtime?intent=transcription";
const MODEL = "gpt-live-transcribe";
const RATE = 24000; // the only rate the realtime API takes
const MAX_MS = 5 * 60_000;
const fail = (status, message) => Object.assign(new Error(message), { status });
// The recorder is an optional dependency (the PC's microphone): read when a dictation starts, not on import, so the server
// runs without it.
function loadRecorder() {
  try { return createRequire(import.meta.url)("node-record-lpcm16"); }
  catch (e) { throw fail(503, `dictation needs node-record-lpcm16 (npm install node-record-lpcm16) and SoX: ${e.message}`); }
}

// The microphone as 16-bit mono PCM at RATE: { stream, stop() }. The recorder listens on SoX's stream but not on its
// process, so a SoX that cannot start (spawn ENOENT) would throw past everything and end the server: it goes to the
// stream, where start() reports it. On Windows the stop ends SoX's whole tree: Chocolatey's sox on PATH is a shim that
// starts the real sox.exe, and the recorder's own stop ends the shim only — the real one would go on recording.
export function soxRecord(lib = loadRecorder(), { platform = process.platform, killTree = taskkillTree } = {}) {
  const rec = lib.record({ sampleRate: RATE, channels: 1, audioType: "raw", silence: "60.0", threshold: 0, recorder: "sox" });
  const stream = rec.stream();
  rec.process.on("error", (e) => stream.emit("error", e));
  return { stream, stop: () => (platform === "win32" && rec.process.pid ? killTree(rec.process.pid) : rec.stop()) };
}

function taskkillTree(pid) {
  execFile("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, (e) => {
    if (e) console.warn(`[dictation] SoX's tree (${pid}) did not end: ${e.message.split("\n")[0]}`);
  });
}

function openSocket() {
  let key;
  try { key = openaiKey(); } catch (e) { throw fail(500, e.message); }
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(REALTIME_URL, { headers: { Authorization: `Bearer ${key}` } });
    const timer = setTimeout(() => { ws.close(); reject(fail(504, "OpenAI's transcription did not answer within 10 s")); }, 10_000);
    ws.onopen = () => { clearTimeout(timer); resolve(ws); };
    ws.onerror = (e) => { clearTimeout(timer); reject(fail(502, `OpenAI's transcription: ${e?.message ?? "the connection failed"}`)); };
  });
}

// record, connect: the microphone and the socket (a test hands in fakes); maxMs: how long one may record.
export function createDictation({ record = soxRecord, connect = openSocket, maxMs = MAX_MS } = {}) {
  let current = null; // { rec, ws, text, final, error, stopped, ended, settled, timer }
  const clients = new Set();
  const sse = (res, event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const emit = (event, data) => { for (const res of clients) sse(res, event, data); };

  function onServer(c, m) {
    if (m.type === "conversation.item.input_audio_transcription.delta") { c.text += m.delta ?? ""; emit("text", { text: c.text.trim() }); }
    else if (m.type === "conversation.item.input_audio_transcription.completed") { c.final = (m.transcript ?? "").trim(); c.settle(); }
    else if (m.type === "error") {
      c.error = m.error?.message ?? "the transcription failed";
      emit("error", { error: c.error });
      c.settle();
    }
  }

  // Answers once the microphone is live: SoX takes most of a second to start, and words spoken before that are lost —
  // the tab shows "recording" only from here on. signal: the tab stopped waiting — it shows no recording, so there is
  // none: a start that goes live after the tab gave up would record unseen and block every next start.
  async function start({ signal } = {}) {
    if (current?.stopped) cancel(); // the time limit stopped it, and nobody came for its text
    if (current) throw fail(409, "A dictation is recording already");
    const c = { text: "", final: null, error: null, stopped: false };
    current = c;
    c.settled = new Promise((r) => { c.settle = r; });
    try {
      c.ws = await connect();
    } catch (e) {
      if (current === c) current = null;
      throw e;
    }
    // Stopped while the socket opened (a short F8 tap): no microphone opens for it — it recorded unseen till a restart.
    if (c.stopped) {
      c.ws.close();
      throw fail(409, "The dictation was stopped before the microphone started");
    }
    c.ws.onmessage = (e) => onServer(c, JSON.parse(e.data));
    c.ws.onclose = () => { if (!c.stopped) { c.error ??= "OpenAI closed the transcription"; emit("error", { error: c.error }); } c.settle(); };
    c.ws.send(JSON.stringify({
      type: "session.update",
      session: { type: "transcription", audio: { input: {
        format: { type: "audio/pcm", rate: RATE },
        transcription: { model: MODEL, languages: [language()], prompt: vocabularyPrompt() },
        turn_detection: null, // the model streams as audio comes; the stop commits it
      } } },
    }));
    // No recorder (the optional package missing, SoX's spawn refused): nothing is recording, so nothing may hold the next
    // start — the socket closed quietly, the dictation let go, the reason passed on.
    try {
      c.rec = record();
    } catch (e) {
      c.stopped = true;
      current = null;
      c.ws.close();
      throw e;
    }
    let live;
    const first = new Promise((r) => { live = r; });
    c.rec.stream.on("data", (d) => {
      if (c.ws.readyState === 1) c.ws.send(JSON.stringify({ type: "input_audio_buffer.append", audio: Buffer.from(d).toString("base64") }));
      c.audio = true;
      live();
    });
    // Stopping kills SoX, and the recorder reports that exit as an error: only one before the stop is one.
    c.rec.stream.on("error", (e) => {
      if (c.stopped) return;
      c.error = e?.code === "ENOENT" ? "SoX is not on PATH (choco install sox.portable)" : String(e?.message ?? e).split("\n")[0];
      live();
    });
    // The stream ends once SoX has exited: the last audio is sent then.
    c.ended = new Promise((r) => c.rec.stream.once("end", r));
    c.timer = setTimeout(() => halt(c), maxMs);
    await Promise.race([first, new Promise((r) => setTimeout(r, 5000))]);
    if (signal?.aborted) c.error ??= "the tab stopped waiting";
    if (c.error || !c.audio) {
      finish();
      c.ws.close();
      throw fail(500, `The microphone did not start: ${c.error ?? "no audio within 5 s"}`);
    }
    return { recording: true };
  }

  function halt(c) {
    if (c.stopped) return; // the time limit's: its SoX is gone
    c.stopped = true;
    try { c.rec?.stop(); } catch { /* stopped */ }
  }
  function finish() {
    const c = current;
    if (!c) throw fail(409, "No dictation is recording");
    current = null;
    clearTimeout(c.timer);
    halt(c);
    return c;
  }

  // The transcript: the audio committed, the model's settled text (what streamed in, if it settles on nothing).
  async function stop() {
    const c = finish();
    if (!c.ws) { emit("end", { text: "" }); return { text: "" }; } // its socket still opening: nothing was recorded
    await Promise.race([c.ended, new Promise((r) => setTimeout(r, 1500))]);
    if (c.ws.readyState === 1 && !c.error) {
      c.ws.send(JSON.stringify({ type: "input_audio_buffer.commit" }));
      await Promise.race([c.settled, new Promise((r) => setTimeout(r, 8000))]);
    }
    c.ws.close();
    const text = c.final || c.text.trim();
    emit("end", { text });
    if (!text && c.error) throw fail(502, c.error);
    return { text };
  }

  function cancel() {
    const c = finish();
    c.ws?.close();
    emit("end", { text: "" });
    return { ok: true };
  }

  // The tab's live text: what came so far, then each piece.
  function attach(res) {
    clients.add(res);
    sse(res, "text", { text: current?.text.trim() ?? "" });
    return () => clients.delete(res);
  }

  return { start, stop, cancel, attach, recording: () => !!current };
}

const dictation = createDictation();
export const { start: startDictation, stop: stopDictation, cancel: cancelDictation, attach: attachDictation } = dictation;
