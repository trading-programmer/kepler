// assistant/dictation.js — the owner speaks instead of typing in a session tab, the intro and the bar, and the voice
// companion's full-duplex turn. A VS Code webview may not open the microphone, so the server records (SoX, as the voice
// companion does) and streams the audio to a live transcription — voice.stt.provider's, read at each start: OpenAI's
// realtime transcription (gpt-live-transcribe), the words about half a second behind; or, with "local", this computer
// (assistant/sttLive.js), a segment at each pause. The clients write the text into their field as it comes. The stop
// returns the settled transcript. One recording at a time; one left running stops recording after MAX_MS and holds the
// next start no longer.

import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { getConfig } from "../core/config.js";
import { vocabularyPrompt, openaiKey, sttProvider } from "./stt.js";
import { openOfflineLive } from "./sttLive.js";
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
export function soxRecord(lib = loadRecorder(), { platform = process.platform, killTree = taskkillTree, rate = RATE } = {}) {
  const rec = lib.record({ sampleRate: rate, channels: 1, audioType: "raw", silence: "60.0", threshold: 0, recorder: "sox" });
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

// OpenAI's realtime transcription on its socket, as a live transcription: { rate, audio, settle, close } as
// assistant/sttLive.js's. stopped(): the dictation ended, so a closing socket is no error.
function realtimeTranscription(ws, { onText, onError, stopped }) {
  let text = "", final = null, error = null, settle;
  const settled = new Promise((r) => { settle = r; });
  const failed = (message) => { error = message; onError(message); settle(); };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === "conversation.item.input_audio_transcription.delta") { text += m.delta ?? ""; onText(text.trim()); }
    else if (m.type === "conversation.item.input_audio_transcription.completed") { final = (m.transcript ?? "").trim(); settle(); }
    else if (m.type === "error") failed(m.error?.message ?? "the transcription failed");
  };
  ws.onclose = () => { if (!stopped()) failed(error ?? "OpenAI closed the transcription"); settle(); };
  ws.send(JSON.stringify({
    type: "session.update",
    session: { type: "transcription", audio: { input: {
      format: { type: "audio/pcm", rate: RATE },
      transcription: { model: MODEL, languages: [language()], prompt: vocabularyPrompt() },
      turn_detection: null, // the model streams as audio comes; the stop commits it
    } } },
  }));
  return {
    rate: RATE,
    audio(d) { if (ws.readyState === 1) ws.send(JSON.stringify({ type: "input_audio_buffer.append", audio: Buffer.from(d).toString("base64") })); },
    // The audio committed, the model's settled text (what streamed in, if it settles on nothing).
    async settle() {
      if (ws.readyState === 1 && !error) {
        ws.send(JSON.stringify({ type: "input_audio_buffer.commit" }));
        await Promise.race([settled, new Promise((r) => setTimeout(r, 8000))]);
      }
      ws.close();
      return final || text.trim();
    },
    close: () => ws.close(),
  };
}

// Offline: no model or binding here is the start's error, said as it is.
const openOffline = (handlers) => openOfflineLive(handlers).catch((e) => { throw fail(500, e.message); });

// record, connect: the microphone and OpenAI's socket; offline: the offline live transcription; provider: the choice
// (a test hands in fakes); maxMs: how long one may record; liveWithinMs: how long a start waits for the first audio.
export function createDictation({ record = ({ rate }) => soxRecord(undefined, { rate }), connect = openSocket, offline = openOffline, provider = sttProvider, maxMs = MAX_MS, liveWithinMs = 5000 } = {}) {
  let current = null; // { rec, live, text, error, stopped, ended, timer }
  const clients = new Set();
  const sse = (res, event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const emit = (event, data) => { for (const res of clients) sse(res, event, data); };

  // Answers once the microphone is live: SoX takes most of a second to start, and words spoken before that are lost —
  // the tab shows "recording" only from here on. signal: the tab stopped waiting — it shows no recording, so there is
  // none: a start that goes live after the tab gave up would record unseen and block every next start.
  async function start({ signal } = {}) {
    if (current?.stopped) cancel(); // the time limit stopped it, and nobody came for its text
    if (current) throw fail(409, "A dictation is recording already");
    const c = { text: "", error: null, stopped: false };
    current = c;
    const handlers = {
      onText: (text) => { c.text = text; emit("text", { text }); },
      onError: (error) => { c.error = error; emit("error", { error }); },
      stopped: () => c.stopped,
    };
    try {
      c.live = provider() === "local" ? await offline(handlers) : realtimeTranscription(await connect(), handlers);
    } catch (e) {
      if (current === c) current = null;
      throw e;
    }
    // Stopped while the transcription opened (a short F8 tap), or the tab gave up waiting (a cold offline model took
    // longer): no microphone opens for it — it recorded unseen till a restart.
    if (c.stopped || signal?.aborted) {
      if (current === c) current = null;
      c.live.close();
      throw fail(409, "The dictation was stopped before the microphone started");
    }
    // No recorder (the optional package missing, SoX's spawn refused): nothing is recording, so nothing may hold the next
    // start — the transcription closed quietly, the dictation let go, the reason passed on.
    try {
      c.rec = record({ rate: c.live.rate });
    } catch (e) {
      c.stopped = true;
      current = null;
      c.live.close();
      throw e;
    }
    let live;
    const first = new Promise((r) => { live = r; });
    c.rec.stream.on("data", (d) => {
      c.live.audio(d);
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
    await Promise.race([first, new Promise((r) => setTimeout(r, liveWithinMs))]);
    // Stopped meanwhile (a stop or cancel while SoX started): this start lets go of its own only — the current one may be
    // a new dictation (2026-12-21: a stale start's finish() came 0.26 s from stopping a new one's microphone).
    if (current !== c) {
      halt(c);
      clearTimeout(c.timer);
      c.live.close();
      throw fail(409, "The dictation was stopped before the microphone was live");
    }
    if (signal?.aborted) c.error ??= "the tab stopped waiting";
    if (c.error || !c.audio) {
      finish();
      c.live.close();
      throw fail(500, `The microphone did not start: ${c.error ?? `no audio within ${Math.round(liveWithinMs / 1000)} s`}`);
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

  // The transcript, settled once the last audio is in.
  async function stop() {
    const c = finish();
    if (!c.live) { emit("end", { text: "" }); return { text: "" }; } // its transcription still opening: nothing was recorded
    await Promise.race([c.ended, new Promise((r) => setTimeout(r, 1500))]);
    const text = await c.live.settle();
    emit("end", { text });
    if (!text && c.error) throw fail(502, c.error);
    return { text };
  }

  function cancel() {
    const c = finish();
    c.live?.close();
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

// Dictation in the phone app: the page sends its microphone's sound piece by piece (media/host-client.js) and takes the text
// so far from each answer; the stop returns all of it. Offline only — or { device: true }: the phone recognizes by itself, as
// the settings say (voice.stt.phone). A page that sends nothing more is gone.
// by, offline, goneMs: a test's own.
export function createPageDictation({ by = () => getConfig().voice?.stt?.phone ?? "device", offline = openOffline, goneMs = 10_000 } = {}) {
  const open = new Map(); // id → { live, text, error, timer }
  const get = (id) => { const d = open.get(id); if (!d) throw fail(410, "This dictation is over"); return d; };
  const end = (id) => { const d = get(id); clearTimeout(d.timer); open.delete(id); return d; };
  const alive = (id, d) => { clearTimeout(d.timer); d.timer = setTimeout(() => end(id).live.close(), goneMs); d.timer.unref?.(); };
  return {
    async start() {
      if (by() === "device") return { device: true };
      const id = randomUUID(), d = { text: "", error: null };
      d.live = await offline({ onText: (text) => { d.text = text; }, onError: (error) => { d.error = error; } });
      open.set(id, d);
      alive(id, d);
      return { id };
    },
    // 16 kHz 16-bit mono.
    audio(id, pcm) {
      const d = get(id);
      alive(id, d);
      d.live.audio(pcm);
      const { text, error } = d;
      d.error = null; // said once: the next piece may do
      return { text, ...(error && { error }) };
    },
    async stop(id) {
      const d = end(id), text = await d.live.settle();
      if (!text && d.error) throw fail(502, d.error);
      return { text };
    },
    cancel(id) { end(id).live.close(); return { ok: true }; },
  };
}
export const pageDictation = createPageDictation();

const dictation = createDictation();
export const { start: startDictation, stop: stopDictation, cancel: cancelDictation, attach: attachDictation } = dictation;
