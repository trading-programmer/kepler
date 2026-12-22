/**
 * Standalone voice companion process for Kepler — global F8 push-to-talk. Optional: it runs where SoX is installed.
 *
 * Pipeline:
 *   mic capture (SoX / node-record-lpcm16)
 *     → POST WAV multipart to /api/voice/ask-stream
 *     → server: speech to text → LLM streamed sentence-by-sentence → TTS per sentence
 *     → consume NDJSON, decode each {type:"audio"} chunk to a temp MP3
 *     → play each chunk through the persistent WPF MediaPlayer daemon in arrival order
 *
 *   - The first sentence plays as soon as ~10 chars are streamed
 *   - No local STT/TTS — the server does both
 *
 * Windows-specific: SoX must be on PATH (`choco install sox.portable`);
 * AUDIODRIVER=waveaudio is set automatically for win32 so SoX finds the
 * default recording device.
 *
 * Launched by runner.js as a child process alongside server.js.
 */

import "../core/logLevels.js"; // first: console.warn is a WARN line, not an ERR one
import { uIOhook, UiohookKey } from "uiohook-napi";
import recorder from "node-record-lpcm16";
import fs from "fs";
import path from "path";
import os from "os";
import axios from "axios";
import FormData from "form-data";
import { spawn, execSync } from "child_process";
import dotenv from "dotenv";
import { getConfig } from "../core/config.js";
import { ownerFirstName } from "../core/identity.js";
import { createConversation, cutIn } from "./fullDuplex.js";

dotenv.config();

if (process.platform === "win32" && !process.env.AUDIODRIVER) {
  process.env.AUDIODRIVER = "waveaudio";
}

// PID lockfile so runner.js can kill us cleanly
const PID_FILE = path.join(os.tmpdir(), "kepler-voice.pid");
try { fs.writeFileSync(PID_FILE, String(process.pid)); } catch {}
process.on("exit", () => {
  try { fs.unlinkSync(PID_FILE); } catch {}
  try { if (playerProc) playerProc.kill(); } catch {}
});

const KEPLER_URL = process.env.KEPLER_URL || `http://localhost:${process.env.PORT || 8081}`;
const HOTKEY = UiohookKey.F8;
const HOTKEY_NAME = "F8";
const CHAT_ID = "dashboard:owner";

// Full-duplex prototype (assistant/fullDuplex.js), behind voice.fullDuplex: F8 during thinking/speaking is a
// barge-in (stream aborted, playback cut, heard part kept as context), and speech is transcribed while it is
// spoken through the server's dictation route instead of after it. Off by default: the F8 flow below is the
// proven one, and mic-while-playing echo handling is not solved yet — barge-in is by key, not by voice.
const conversation = createConversation();
let turnAbort = null;        // AbortController of the answer stream under way
let pendingInterruption = null;
const fullDuplex = () => { try { return getConfig().voice?.fullDuplex === true; } catch { return false; } };

// Push-to-talk needs a finished setup and the server's speech to text (voice.stt — the server holds the keys and does
// the speech both ways). Until then it waits, quietly: exiting, the supervisor would start it again and again.
await (async function untilReady() {
  let said = false;
  for (;;) {
    const c = getConfig();
    if (c.setup?.completedAt && (c.voice?.stt?.provider ?? "openai") !== "none") return;
    if (!said) console.log("waiting: push-to-talk starts once the setup is finished and speech to text is on");
    said = true;
    await new Promise((r) => setTimeout(r, 30_000));
  }
})();

try {
  execSync("sox --version", { stdio: "ignore" });
} catch {
  console.error("✗ SoX not found on PATH.");
  console.error("  Install: choco install sox.portable");
  process.exit(1);
}

// Persistent PowerShell playback daemon, double-buffered. Paths arrive on
// stdin as soon as they are queued; while one file plays, the next is already
// opened on the second MediaPlayer, so sentences follow without the per-file
// Open/metadata pause (~20ms gap instead of a hitch between every sentence).
// Protocol on stdout: "START <ms>" when a file begins playing, "DONE" when it
// ends — one pair per path, in order. QUIT on stdin exits after the current file.
//
// [Console]::In.ReadLineAsync() is synchronous on PS 5.1 (it would block the
// loop) — a StreamReader over the raw stdin stream is truly async.
// Why we Play() even when NaturalDuration didn't resolve: WPF MediaPlayer's
// duration metadata can lag for rapid MP3 successions. After 2s we play
// anyway with the duration Node read from the MP3 frame header — each stdin
// line is "path|ms" (see mp3DurationMs).
const PLAYER_SCRIPT = String.raw`
Add-Type -AssemblyName presentationCore
$players = @((New-Object System.Windows.Media.MediaPlayer), (New-Object System.Windows.Media.MediaPlayer))
$pending = New-Object System.Collections.Queue
$stdin = New-Object System.IO.StreamReader([Console]::OpenStandardInput())
$readTask = $stdin.ReadLineAsync()
$quit = $false
$cur = $null
$next = $null
$slot = 0
function Out-Line($s) { [Console]::Out.WriteLine($s); [Console]::Out.Flush() }
while (-not $quit -or $cur -or $next -or $pending.Count) {
  if (-not $quit -and $readTask.IsCompleted) {
    $line = $readTask.Result
    if ($line -eq $null -or $line -eq 'QUIT') { $quit = $true; $pending.Clear() } else { $pending.Enqueue($line); $readTask = $stdin.ReadLineAsync() }
  }
  if ($quit -and -not $cur) { break }
  if (-not $next -and $pending.Count -gt 0) {
    $parts = $pending.Dequeue().Split('|')
    $path = $parts[0]
    $est = if ($parts.Count -gt 1) { [int]$parts[1] } else { 0 }
    $p = $players[$slot]; $slot = 1 - $slot
    try { $p.Open([uri]$path); $next = @{ p = $p; path = $path; est = $est; opened = Get-Date } }
    catch { [Console]::Error.WriteLine('open error: ' + $_.Exception.Message); Out-Line 'START'; Out-Line 'DONE' }
  }
  if (-not $cur -and $next) {
    $ready = $next.p.NaturalDuration.HasTimeSpan
    if ($ready -or ((Get-Date) - $next.opened).TotalMilliseconds -gt 2000) {
      if ($ready) { $ms = $next.p.NaturalDuration.TimeSpan.TotalMilliseconds }
      else {
        # The usual case for the first chunk — no log line.
        $ms = $next.est
        if ($ms -le 0) { throw ('no duration for ' + $next.path + ' and no frame header') }
      }
      $next.p.Play()
      $cur = @{ p = $next.p; endAt = (Get-Date).AddMilliseconds($ms + 30) }
      $next = $null
      Out-Line ('START ' + [int]$ms)
    }
  }
  if ($cur -and (Get-Date) -ge $cur.endAt) {
    $cur.p.Stop(); $cur.p.Close(); $cur = $null
    Out-Line 'DONE'
  }
  Start-Sleep -Milliseconds 15
}
`;

let playerProc = null;
let playerBuf = "";

function spawnPlayerDaemon() {
  const proc = spawn("powershell", ["-NoProfile", "-NonInteractive", "-Command", PLAYER_SCRIPT], {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  proc.stdout.on("data", (chunk) => {
    if (playerProc !== proc) return; // killed daemon: its trailing DONE is stale
    playerBuf += chunk.toString();
    let idx;
    while ((idx = playerBuf.indexOf("\n")) !== -1) {
      const line = playerBuf.slice(0, idx).trim();
      playerBuf = playerBuf.slice(idx + 1);
      if (line.startsWith("START")) onPlayStart(Number(line.split(" ")[1]) || 0);
      else if (line === "DONE") onPlayDone();
    }
  });
  proc.stderr.on("data", (d) => console.error("play stderr:", d.toString().trim()));
  proc.on("exit", (code) => {
    console.log(`🔊  player daemon exited (code=${code})`);
    if (playerProc === proc) {
      playerProc = null;
      // Whatever was still queued in the dead daemon will never play.
      dropQueue();
    }
  });
  return proc;
}

// --- Play queue ---
// Every chunk is handed to the daemon right away (it buffers the next one);
// playQueue is the FIFO of chunks sent but not yet DONE. START/DONE drive the
// HUD speaking state so the avatar moves with the audio, not with synthesis.
const playQueue = [];     // [{filePath, deleteAfter, text, proactive}]
let playerBusy = false;

// Layer III bitrates (kbps) by header index, MPEG-1 and MPEG-2/2.5.
const MP3_KBPS = { v1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0], v2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0] };

// Playback length of a CBR MP3 from its first frame header — what the player
// daemon uses when WPF's NaturalDuration hasn't resolved. OpenAI TTS writes
// 128 kbps / 24 kHz; the old size guess assumed 32 kbps, so a 4 s sentence
// held the next one back for 17 s. 0 when there is no frame header.
function mp3DurationMs(filePath) {
  const b = fs.readFileSync(filePath);
  let i = 0;
  if (b.subarray(0, 3).toString("latin1") === "ID3") i = 10 + (((b[6] & 127) << 21) | ((b[7] & 127) << 14) | ((b[8] & 127) << 7) | (b[9] & 127));
  while (i < b.length - 4 && !(b[i] === 0xff && (b[i + 1] & 0xe0) === 0xe0)) i++;
  if (i >= b.length - 4) return 0;
  const kbps = (((b[i + 1] >> 3) & 3) === 3 ? MP3_KBPS.v1 : MP3_KBPS.v2)[b[i + 2] >> 4];
  return kbps ? Math.round(((b.length - i) * 8) / kbps) : 0;
}

function enqueuePlay(filePath, { deleteAfter = false, text = "", proactive = false } = {}) {
  if (!playerProc) playerProc = spawnPlayerDaemon();
  const item = { filePath, deleteAfter, text, proactive };
  playQueue.push(item);
  playerBusy = true;
  try {
    playerProc.stdin.write(`${filePath}|${mp3DurationMs(filePath)}\n`);
  } catch (e) {
    console.error("✗ player stdin write failed:", e.message);
    playQueue.splice(playQueue.indexOf(item), 1);
    if (deleteAfter) fs.unlink(filePath, () => {});
    playerBusy = playQueue.length > 0;
  }
}

function onPlayStart(ms) {
  const item = playQueue[0];
  if (item?.text) reportPlayback({ text: item.text, ms });
  if (fullDuplex() && item && !item.proactive) { try { conversation.onPlayStart(ms); } catch { /* proactive or stale */ } }
}

function onPlayDone() {
  const item = playQueue.shift();
  if (item?.deleteAfter) fs.unlink(item.filePath, () => {});
  playerBusy = playQueue.length > 0;
  if (!playerBusy) reportPlayback({ done: true });
  if (fullDuplex() && item && !item.proactive) {
    try {
      conversation.onPlayDone();
      if (!playerBusy && !isProcessing) conversation.finish();
    } catch { /* already interrupted */ }
  }
}

function dropQueue() {
  while (playQueue.length) {
    const item = playQueue.shift();
    if (item.deleteAfter) fs.unlink(item.filePath, () => {});
  }
  if (playerBusy) reportPlayback({ done: true });
  playerBusy = false;
}

function killPlayback() {
  const proc = playerProc;
  playerProc = null;
  playerBuf = "";
  if (proc) { try { proc.kill(); } catch {} }
  dropQueue();
}

// Fire-and-forget: a missed HUD update must never stall playback.
function reportPlayback(body) {
  axios.post(`${KEPLER_URL}/api/voice/playing`, body, { timeout: 3000 }).catch(() => {});
}

// --- Recording ---
let recording = null;
let audioChunks = [];
let isRecording = false;
let isProcessing = false;

function startRecording() {
  if (isRecording || isProcessing) return;
  isRecording = true;
  audioChunks = [];
  // Barge-in: stop any ongoing playback so the owner can interrupt
  if (playerBusy || playQueue.length) {
    console.log("🛑  barge-in: cutting current playback");
    killPlayback();
  }
  console.log("🎙  recording...");
  recording = recorder.record({
    sampleRate: 16000,
    channels: 1,
    audioType: "wav",
    silence: "60.0",
    threshold: 0,
    recorder: "sox",
  });
  recording.stream().on("data", (chunk) => audioChunks.push(chunk));
  recording.stream().on("error", (err) => {
    if (!isRecording) return;
    console.error("recorder error:", err?.message || err?.code || err);
    if (err?.code === "ENOENT") {
      console.error("→ SoX is not on PATH. Install: choco install sox.portable");
    }
    isRecording = false;
  });
}

async function stopRecording() {
  if (!isRecording) return;
  isRecording = false;
  try { recording.stop(); } catch {}
  const audio = Buffer.concat(audioChunks);

  if (audio.length < 10_000) {
    console.log("⏭  too short, ignored");
    return;
  }

  isProcessing = true;
  try {
    await streamVoiceTurn(audio);
  } catch (e) {
    if (e.response) {
      let body = "";
      try { body = Buffer.isBuffer(e.response.data) ? e.response.data.toString("utf8") : JSON.stringify(e.response.data); } catch {}
      console.error(`✗ HTTP ${e.response.status} ${e.response.statusText || ""} — ${body.slice(0, 400)}`);
    } else if (e.request) {
      console.error("✗ no response (network/timeout):", e.code || e.message || "unknown");
    } else {
      console.error("✗ error:", e.stack || e.message || JSON.stringify(e));
    }
  } finally {
    isProcessing = false;
  }
}

function isSilent() {
  try {
    const config = getConfig();
    return !!config.silentMode;
  } catch { return false; }
}

// Stream the voice turn through /api/voice/ask-stream. The endpoint emits an
// NDJSON stream of {type:"transcript"|"audio"|"reply_text"|"tools"|"done"|"error"}
// events. We decode each audio chunk to a temp MP3 and enqueue it for the WPF
// daemon — sequential playback preserves arrival order naturally.
async function streamVoiceTurn(audioBuffer, { transcript = null, interruption = null } = {}) {
  const turnStart = Date.now();
  const tlog = (m) => console.log(`[voice] +${Date.now() - turnStart}ms  ${m}`);

  const form = new FormData();
  if (transcript != null) form.append("text", transcript); // streamed STT already settled it; no Whisper round
  else form.append("audio", audioBuffer, { filename: "audio.wav", contentType: "audio/wav" });
  form.append("chatId", CHAT_ID);
  form.append("senderName", ownerFirstName());
  if (interruption?.heard) form.append("heard", interruption.heard);
  if (interruption?.unheard) form.append("unheard", interruption.unheard);
  turnAbort = new AbortController();

  // a full-duplex turn sends its transcript, no audio: audioBuffer is null there
  tlog(`POST /api/voice/ask-stream (${transcript != null ? `${transcript.length} chars, streamed` : `${(audioBuffer.length / 1024).toFixed(0)}kb`})`);
  const res = await axios.post(`${KEPLER_URL}/api/voice/ask-stream`, form, {
    headers: form.getHeaders(),
    responseType: "stream",
    timeout: 120_000,
    maxBodyLength: Infinity,
    signal: turnAbort.signal,
  });

  let lineBuf = "";
  let chunkCounter = 0;

  await new Promise((resolve, reject) => {
    const handleLine = (line) => {
      if (!line) return;
      let event;
      try { event = JSON.parse(line); }
      catch (e) { console.warn("[voice] non-JSON line:", line.slice(0, 80)); return; }

      switch (event.type) {
        case "transcript":
          tlog(`📝  "${event.text}"`);
          break;
        case "audio": {
          if (isSilent()) { tlog(`🔇  silent — discarding chunk seq=${event.seq}`); return; }
          const file = path.join(os.tmpdir(), `kepler-stream-${turnStart}-${chunkCounter++}.mp3`);
          try {
            fs.writeFileSync(file, Buffer.from(event.base64, "base64"));
            if (fullDuplex()) { try { conversation.onChunk(event.text ?? ""); } catch { /* muted chunk */ } }
            enqueuePlay(file, { deleteAfter: true, text: event.text });
            tlog(`🔊  queued chunk seq=${event.seq} (${(event.base64.length * 0.75 / 1024).toFixed(0)}kb)`);
          } catch (e) {
            console.warn("[voice] write/queue failed:", e.message);
          }
          break;
        }
        case "latency":
          tlog(`⏱  ${event.stage} at +${event.ms}ms (server)`);
          break;
        case "reply_text":
          tlog(`🤖  ${event.text.length > 120 ? event.text.slice(0, 120) + "…" : event.text}`);
          break;
        case "tools":
          if (event.toolsUsed?.length) tlog(`🔧  tools: ${event.toolsUsed.join(",")}`);
          break;
        case "error":
          console.error("✗ stream error:", event.message);
          break;
        case "done":
          tlog(`✓ stream done`);
          if (fullDuplex()) {
            tlog(`⏱  latency ${JSON.stringify(conversation.latency())}`);
            if (!playQueue.length) { try { conversation.finish(); } catch { /* speaking: onPlayDone finishes */ } }
          }
          break;
        default:
          // ignore unknown event types for forward-compat
          break;
      }
    };

    // Decode as one UTF-8 stream — a per-chunk toString() garbles umlauts
    // whose bytes are split across two TCP chunks.
    res.data.setEncoding("utf8");
    res.data.on("data", (chunk) => {
      lineBuf += chunk;
      let idx;
      while ((idx = lineBuf.indexOf("\n")) !== -1) {
        const line = lineBuf.slice(0, idx).trim();
        lineBuf = lineBuf.slice(idx + 1);
        handleLine(line);
      }
    });
    res.data.on("end", () => {
      if (lineBuf.trim()) handleLine(lineBuf.trim());
      resolve();
    });
    res.data.on("error", reject);
  });
}

// --- Full-duplex turn (prototype) ---
// F8 down cuts in: the answer stream is aborted, playback killed, the heard part kept. Speech then streams
// through the server's dictation (OpenAI's realtime transcription, or offline a segment at each pause — either way the
// whole text so far as the partial, logged as it comes); F8 up is the endpoint.
let dictationStream = null;
let dictationGen = 0; // a key released while dictation is still starting must not leave the mic open behind it
let settling = null; // the last utterance's stop while it waits for its transcript
let keyHeld = false;
function silence() {
  const playing = playerBusy || playQueue.length > 0;
  const cut = cutIn(conversation, { playing, stopPlayback: killPlayback, abortTurn: () => turnAbort?.abort() });
  if (cut) {
    console.log(`🛑  barge-in: heard "${cut.heard.slice(0, 60)}", unheard dropped`);
    pendingInterruption = cut;
  } else if (playing) console.log("🛑  barge-in: announcement cut");
}
async function startFullDuplex() {
  if (isRecording) return;
  const gen = ++dictationGen;
  silence();
  // Pressed again before the last words' transcript was in: this press waits for it, still held — it was lost (17 times
  // on 2026-12-21).
  if (settling) {
    await settling;
    if (gen !== dictationGen || !keyHeld) return;
    silence();
  }
  conversation.press();
  isRecording = true;
  console.log("🎙  listening (streaming)...");
  try {
    await axios.post(`${KEPLER_URL}/api/dictation`, null, { timeout: 20_000 });
    if (gen !== dictationGen) { // released already: the stop raced ahead of this start, so stop again
      axios.post(`${KEPLER_URL}/api/dictation/stop`, null, { timeout: 30_000 }).catch(() => {});
      return;
    }
    const res = await axios.get(`${KEPLER_URL}/api/dictation/stream`, { responseType: "stream", timeout: 0 });
    if (gen !== dictationGen) { res.data.destroy(); return; }
    dictationStream = res.data;
    let buf = "";
    res.data.setEncoding("utf8");
    res.data.on("data", (chunk) => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf("\n\n")) !== -1) {
        const block = buf.slice(0, idx); buf = buf.slice(idx + 2);
        const data = /^data: (.*)$/m.exec(block)?.[1];
        if (!data) continue;
        try {
          const { text } = JSON.parse(data);
          if (text) { conversation.onPartial(text); console.log(`📝  …${text}`); }
        } catch { /* a partial line */ }
      }
    });
  } catch (e) {
    if (gen !== dictationGen) return; // released meanwhile; stopFullDuplex owns the state now
    console.error("✗ streaming dictation did not start:", e.response?.data?.error || e.message);
    isRecording = false;
    // listening ends only through release: a finish from there throws, the machine stayed in listening and the next
    // F8's press threw too
    conversation.release("");
    conversation.finish();
  }
}

async function stopFullDuplex() {
  if (!isRecording) return;
  dictationGen++; // any dictation start still in flight is stale now
  isRecording = false;
  dictationStream?.destroy();
  dictationStream = null;
  let text = "", settled;
  settling = new Promise((r) => { settled = r; });
  try {
    const res = await axios.post(`${KEPLER_URL}/api/dictation/stop`, null, { timeout: 30_000 });
    text = res.data?.text ?? "";
  } catch (e) {
    console.error("✗ streaming dictation did not settle:", e.response?.data?.error || e.message);
  }
  const transcript = conversation.release(text);
  settling = null;
  settled();
  if (!transcript) { console.log("⏭  nothing heard, ignored"); try { conversation.finish(); } catch {} return; }
  console.log(`📝  "${transcript}"`);
  isProcessing = true;
  // Taken here, not cleared at the end: a turn cut short ends after the cut, and cleared the note meant for the next.
  const interruption = pendingInterruption;
  pendingInterruption = null;
  try {
    await streamVoiceTurn(null, { transcript, interruption });
  } catch (e) {
    if (e.code !== "ERR_CANCELED") console.error("✗ error:", e.response?.status || e.message);
  } finally {
    isProcessing = false;
    // the last chunk may have ended while the stream was still open (onPlayDone waits for !isProcessing): left in
    // speaking, the next F8 read the whole answer as cut short
    if (!playerBusy && (conversation.state === "thinking" || conversation.state === "speaking")) conversation.finish();
  }
}

// --- Hotkey ---
let pressedAt = 0;
uIOhook.on("keydown", (e) => {
  if (e.keycode === HOTKEY) keyHeld = true;
  if (e.keycode === HOTKEY && !isRecording) {
    pressedAt = Date.now();
    console.log(`⌨  ${HOTKEY_NAME} down`);
    // an illegal transition throws (assistant/fullDuplex.js): said, not an unhandled rejection that ends the companion
    if (fullDuplex()) startFullDuplex().catch((e) => console.error("✗ full-duplex:", e.message)); else startRecording();
  }
});
uIOhook.on("keyup", (e) => {
  if (e.keycode === HOTKEY) {
    keyHeld = false;
    const held = Date.now() - pressedAt;
    console.log(`⌨  ${HOTKEY_NAME} up (held ${held}ms)`);
    if (fullDuplex()) stopFullDuplex().catch((e) => console.error("✗ full-duplex:", e.message)); else stopRecording();
  }
});

uIOhook.start();

console.log(`🎤  Kepler Voice Companion ready (streaming)`);
console.log(`    Hold ${HOTKEY_NAME} anywhere → speak → release`);
console.log(`    Kepler: ${KEPLER_URL}`);
console.log(`    Press Ctrl+C to quit`);

// --- Proactive long-poll loop ---
// Holds an open connection to /api/voice/proactive/next. Server resolves
// with audio when the brainProactive module decides to speak; 204 on
// 55s timeout. Reconnects forever; on connection errors, backs off.
let proactiveStopped = false;
async function proactivePollLoop() {
  // Brief startup grace so we don't race the server's first listen() — the
  // companion is launched as a child process by runner.js a moment before
  // the server's bind completes, so the very first poll otherwise eats an
  // ECONNREFUSED on every restart.
  await new Promise(r => setTimeout(r, 5000));

  let consecutiveFailures = 0;
  while (!proactiveStopped) {
    if (isSilent()) {
      // Silent toggle is hard mute — don't even pull pending audio. We sleep
      // briefly and re-check; turning silent off resumes within a second.
      await new Promise(r => setTimeout(r, 1000));
      continue;
    }
    try {
      const res = await axios.get(`${KEPLER_URL}/api/voice/proactive/next`, {
        timeout: 60_000,
        validateStatus: s => s === 200 || s === 204,
      });
      consecutiveFailures = 0;
      if (res.status !== 200 || !res.data?.audio) continue;

      // Barge-in: cut F8 reply playback if one is in flight. Proactive lines
      // are short and high-signal; don't queue them behind chatter — but do
      // queue them behind each other, or only the last of a burst is heard.
      if (playQueue.some(item => !item.proactive)) {
        console.log("🛑  proactive: cutting current playback");
        killPlayback();
      }

      const file = path.join(os.tmpdir(), `kepler-proactive-${res.data.id}.mp3`);
      try {
        fs.writeFileSync(file, Buffer.from(res.data.audio, "base64"));
        console.log(`📡  proactive [${res.data.severity}] "${res.data.message?.slice(0, 80) ?? ""}"`);
        enqueuePlay(file, { deleteAfter: true, text: res.data.message, proactive: true });
      } catch (e) {
        console.warn("[proactive] write/queue failed:", e.message);
      }
    } catch (e) {
      const code = e.response?.status || e.code || "unknown";
      consecutiveFailures++;
      // Stay silent on the well-known transient: server is restarting.
      // Log other codes immediately, and surface a stuck-disconnect after
      // ~30s of consecutive failures so we don't hide an actual outage.
      const isTransient = code === "ECONNREFUSED" || code === "ECONNRESET";
      if (!isTransient || consecutiveFailures === 10) {
        console.warn(`[proactive] poll error (${code}), retrying in 3s${consecutiveFailures > 1 ? ` (×${consecutiveFailures})` : ""}`);
      }
      await new Promise(r => setTimeout(r, 3000));
    }
  }
}
proactivePollLoop().catch(e => console.error("[proactive] fatal:", e.message));

// "Do not disturb" watcher: the poll loop only checks silentMode between
// requests, so a sentence already playing would finish. This cuts it off
// mid-word — the config is fs-watched, so the flip lands within ~300ms.
let dndWasOn = false;
setInterval(() => {
  const on = isSilent();
  if (on && (playerBusy || playQueue.length)) {
    console.log("🤫  do not disturb — cutting playback");
    killPlayback();
  }
  if (on !== dndWasOn) { console.log(on ? "🤫  do not disturb: ON" : "🔊  do not disturb: OFF"); dndWasOn = on; }
}, 250);

function shutdown() {
  console.log("\n👋  shutting down");
  proactiveStopped = true;
  try { uIOhook.stop(); } catch {}
  killPlayback();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
