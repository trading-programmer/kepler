// The live transcript of a recording: every couple of seconds the new audio of both tracks is read from the growing WAVs,
// each track cut into pieces at its own speech pauses (lib/cutter.js), and the pieces go to whisper one batch at a time —
// a batch waits for the one before, never for the analysis of what it heard.
import fs from "node:fs";
import path from "node:path";
import { RATE, CUT, readPcm, samplesIn, writeWav, findCut, dropOverlap } from "./cutter.js";

const GAP_MS = 2500;              // one track's segments this close together are one line (as lib/notes.js timeline)
const WHO = { mic: "You", system: "Others" };

// A piece's segments ([{ from, to, text }], ms of the piece) → its lines in the meeting's time.
function linesOf(segments, startMs, track) {
  const out = [];
  for (const s of segments) {
    const last = out.at(-1), at = startMs + s.from, to = startMs + s.to;
    if (last && at - last.to <= GAP_MS) { last.text += ` ${s.text}`; last.to = to; continue; }
    out.push({ at, to, who: WHO[track], text: s.text, track });
  }
  return out;
}

// dir: the recording's folder (mic.wav, system.wav); work: where the pieces are written; transcribe(files) → { [file]:
// { segments } } (lib/whisper.js); onLines(lines) per piece, in order per track; onError(e) for a batch or a read that
// failed. lookbackMs: switched on mid-meeting, it starts this far back.
export function createLiveTranscriber({ dir, work, transcribe, onLines, onError, lookbackMs = 60_000, tickMs = 2000, cut = {} }) {
  const tracks = Object.fromEntries(["mic", "system"].map((t) => [t, { file: path.join(dir, `${t}.wav`), next: 0, started: false, lastText: "", overlapNext: false }]));
  const queue = [];
  let timer = null, busy = null, seq = 0;
  const maxRead = Math.round(((cut.maxMs ?? CUT.maxMs) + 1000) * RATE / 1000);

  function tick({ final = false } = {}) {
    try {
      for (const [name, t] of Object.entries(tracks)) {
        for (let guard = 0; guard < 1000; guard++) {
          const samples = readPcm(t.file, t.next, maxRead);
          const c = findCut(samples, { ...cut, final });
          if (!c) break;
          if (c.silent) t.lastText = "";
          else {
            fs.mkdirSync(work, { recursive: true });
            const file = path.join(work, `${name}-${++seq}.wav`);
            writeWav(file, samples.subarray(0, c.end));
            queue.push({ track: name, file, startMs: Math.round((t.next * 1000) / RATE), overlap: t.overlapNext });
          }
          t.overlapNext = c.overlap;
          t.next += c.next;
        }
      }
    } catch (e) {
      onError(e);
    }
    pump();
  }

  function pump() {
    if (busy || !queue.length) return;
    const batch = queue.splice(0);
    busy = (async () => {
      try {
        const out = await transcribe(batch.map((p) => p.file));
        for (const p of batch) {
          const r = out[p.file];
          if (!r) throw new Error(`whisper gave nothing for ${path.basename(p.file)}`);
          const t = tracks[p.track], lines = linesOf(r.segments, p.startMs, p.track);
          if (p.overlap && lines.length) {
            lines[0].text = dropOverlap(t.lastText, lines[0].text);
            if (!lines[0].text) lines.shift();
          }
          t.lastText = lines.map((l) => l.text).join(" ");
          if (lines.length) onLines(lines);
        }
      } catch (e) {
        for (const p of batch) tracks[p.track].lastText = "";
        onError(e);
      } finally {
        for (const p of batch) for (const f of [p.file, `${p.file}.json`]) fs.rmSync(f, { force: true });
        busy = null;
        pump();
      }
    })();
  }

  return {
    // From where the tracks are now (less the lookback), never before what an earlier run already took.
    start() {
      for (const t of Object.values(tracks)) {
        const back = Math.max(0, samplesIn(t.file) - Math.round((lookbackMs * RATE) / 1000));
        if (!t.started || back > t.next) { t.next = Math.max(t.next, back); t.lastText = ""; t.overlapNext = false; }
        t.started = true;
      }
      if (!timer) { timer = setInterval(tick, tickMs); timer.unref?.(); }
      tick();
    },
    stop() { clearInterval(timer); timer = null; },
    // Live off: no next batch — the pieces waiting are dropped — and the one under way runs out, so whisper-server is
    // closed after it, not under it (a closed server failed it, and its end started a new one for the waiting pieces).
    async drain() {
      clearInterval(timer);
      timer = null;
      for (const p of queue.splice(0)) for (const f of [p.file, `${p.file}.json`]) fs.rmSync(f, { force: true });
      while (busy) await busy;
    },
    get running() { return !!timer; },
    // The recording ended: the rest of each track as its last pieces, and every batch through whisper.
    async finish() {
      const was = !!timer;
      clearInterval(timer);
      timer = null;
      if (was) tick({ final: true });
      while (busy) await busy;
    },
    tick,
  };
}
