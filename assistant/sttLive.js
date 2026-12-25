// Live dictation offline (voice.stt.provider "local"): the microphone's audio, as it comes, cut into speech segments by
// Silero VAD — at each pause of voice.stt.segmentPauseMs, or forcibly after MAX_SEGMENT_MS of speech — each segment
// decoded by the warm Parakeet (assistant/sttLocal.js), corrected, and joined onto the text so far. In the voice lab
// (2026-12) a short segment came back 0.2–0.6 s after its pause, a long one in about 1 s; a 300 ms pause cut words off
// their sentence (a lone "weil" became "While"), hence 500 ms by default.

import { getConfig } from "../core/config.js";
import { language } from "../core/identity.js";
import { offlineStt, VAD_FRAME } from "./sttLocal.js";
import { transcribeSegment } from "./stt.js";
import { joinSegment } from "./sttCorrect.js";

export const RATE = 16000;
const FRAME_MS = (VAD_FRAME * 1000) / RATE; // 32
const PRE_ROLL_FRAMES = 10;  // 320 ms before speech is detected: the VAD says so only after 100 ms, a soft onset later
const TAIL_FRAMES = 6;       // 192 ms after the last speech frame: a word's fading end
export const MIN_SPEECH_MS = 250;   // a click or a cough is no segment
export const MAX_SEGMENT_MS = 20_000;
const CUT_SEARCH_MS = 10_000; // a forced cut goes into the longest quiet of the last 10 s, a breath: in the middle of a sentence it made up words
export const DEFAULT_PAUSE_MS = 500;
export const MIN_PAUSE_MS = 300;

// The pause that ends a segment, read at each dictation's start.
export function segmentPauseMs(cfg = getConfig()) {
  const ms = cfg.voice?.stt?.segmentPauseMs ?? DEFAULT_PAUSE_MS;
  if (!Number.isFinite(ms) || ms < MIN_PAUSE_MS) throw new Error(`voice.stt.segmentPauseMs must be a number of at least ${MIN_PAUSE_MS} (ms), not ${ms}`);
  return ms;
}

// The middle of the longest stretch without speech from there on, the later of two as long; null: there is none.
function longestQuiet(speech, from) {
  let best = null, most = 0;
  for (let i = from, run = 0; i < speech.length; i++) {
    run = speech[i] ? 0 : run + 1;
    if (run && run >= most) { most = run; best = i - (run >> 1); }
  }
  return best;
}

/**
 * Cuts 16 kHz samples into speech segments. vad(frame) answers whether a frame of VAD_FRAME samples is speech;
 * onSegment({ samples, reason, speechMs }) gets each segment — reason "pause", "max" (MAX_SEGMENT_MS of speech without
 * a pause: cut, and the rest goes on as the next segment) or "stop" (flush()). minMs(): what is shorter is no segment.
 */
export function createSegmenter({ vad, onSegment, pauseMs = DEFAULT_PAUSE_MS, maxMs = MAX_SEGMENT_MS, minMs = () => MIN_SPEECH_MS }) {
  let carry = new Float32Array(0);
  let ring = [];  // outside speech: the last frames, the next segment's pre-roll
  let seg = null; // in speech: { frames, speech, lastSpeech, speechFrames, silentRun, continued }

  function open(frames, speech, continued) {
    const lastSpeech = speech.lastIndexOf(true);
    seg = { frames, speech, lastSpeech, speechFrames: speech.filter(Boolean).length, silentRun: speech.length - 1 - lastSpeech, continued };
  }

  function finish(last, reason) {
    const s = seg;
    seg = null;
    const rest = s.frames.slice(last + 1);
    if (reason === "max") open(rest, s.speech.slice(last + 1), true);
    else ring = rest.slice(-PRE_ROLL_FRAMES);
    // The tail of a forced cut is speech already judged so, however short — unless none of it is.
    if (!s.speechFrames || (!s.continued && reason !== "max" && s.speechFrames * FRAME_MS < minMs())) return;
    const frames = s.frames.slice(0, last + 1);
    const samples = new Float32Array(frames.length * VAD_FRAME);
    frames.forEach((f, i) => samples.set(f, i * VAD_FRAME));
    onSegment({ samples, reason, speechMs: s.speechFrames * FRAME_MS });
  }

  function step(frame, speech) {
    if (!seg) {
      ring.push(frame);
      if (ring.length > PRE_ROLL_FRAMES + 1) ring.shift();
      if (!speech) return;
      const frames = ring;
      ring = [];
      open(frames, frames.map((_, i) => i === frames.length - 1), false);
      return;
    }
    const s = seg;
    s.frames.push(frame);
    s.speech.push(speech);
    if (speech) { s.speechFrames++; s.lastSpeech = s.frames.length - 1; s.silentRun = 0; } else s.silentRun++;
    if (s.silentRun * FRAME_MS >= pauseMs) {
      finish(Math.min(s.frames.length - 1, s.lastSpeech + TAIL_FRAMES), "pause");
    } else if (s.frames.length * FRAME_MS >= maxMs) {
      const from = Math.max(0, s.frames.length - Math.round(CUT_SEARCH_MS / FRAME_MS));
      finish(longestQuiet(s.speech, from) ?? s.frames.length - 1, "max");
    }
  }

  return {
    push(samples) {
      const buf = new Float32Array(carry.length + samples.length);
      buf.set(carry);
      buf.set(samples, carry.length);
      let off = 0;
      for (; off + VAD_FRAME <= buf.length; off += VAD_FRAME) {
        const frame = buf.slice(off, off + VAD_FRAME);
        step(frame, vad(frame));
      }
      carry = buf.slice(off);
    },
    // The dictation stopped: a segment still open is cut where it is.
    flush() {
      if (seg) finish(seg.frames.length - 1, "stop");
      carry = new Float32Array(0);
    },
  };
}

/**
 * One live dictation, offline: { rate, audio(pcm16 Buffer), settle() → the text once the audio ended, close() }.
 * onText(text): the whole text so far, after each segment; onError(message): a segment that failed (the rest go on).
 * Rejects when offline recognition cannot run here (no model, no binding) — before the microphone opens.
 */
export async function openOfflineLive({ onText, onError, engine = offlineStt(), transcribe = transcribeSegment, pauseMs = segmentPauseMs(), lang = language(), maxMs } = {}) {
  await engine.warm();
  const vad = engine.vad();
  let text = "", closed = false, chain = Promise.resolve(), odd = null, n = 0;
  const segmenter = createSegmenter({
    vad: (frame) => vad.speech(frame), pauseMs, maxMs,
    onSegment({ samples, reason }) {
      const id = ++n, cutAt = performance.now(), audioMs = Math.round((samples.length / RATE) * 1000);
      const job = transcribe(samples);
      chain = chain.then(() => job).then((t) => {
        if (closed) return;
        console.log(`[stt] live segment ${id} (${audioMs} ms, ${reason}): text ${Math.round(performance.now() - cutAt)} ms after the cut`);
        const joined = joinSegment(text, t, lang);
        if (joined === text) return;
        text = joined;
        onText(text);
      }, (e) => {
        if (!closed) onError(`Offline speech recognition: ${e.message}`);
      });
    },
  });

  return {
    rate: RATE,
    // SoX's raw 16-bit little-endian samples; a chunk may end mid-sample.
    audio(chunk) {
      if (closed) return;
      let b = Buffer.from(chunk);
      if (odd) { b = Buffer.concat([odd, b]); odd = null; }
      if (b.length & 1) { odd = b.subarray(b.length - 1); b = b.subarray(0, b.length - 1); }
      const samples = new Float32Array(b.length / 2);
      for (let i = 0; i < samples.length; i++) samples[i] = b.readInt16LE(i * 2) / 32768;
      segmenter.push(samples);
    },
    async settle() {
      segmenter.flush();
      await chain;
      closed = true;
      return text;
    },
    close() { closed = true; },
  };
}
