// Text to speech: config `voice.tts` { provider: "openai" | "elevenlabs" | "none", voice, model }. Secrets
// OPENAI_API_KEY, ELEVENLABS_API_KEY. Every provider answers MP3.

import axios from "axios";
import fs from "fs";
import os from "os";
import path from "path";
import { getConfig } from "../core/config.js";

const DEFAULTS = {
  openai: { voice: "fable", model: "gpt-4o-mini-tts" },
  elevenlabs: { voice: null, model: "eleven_flash_v2_5" },
};

// The configured speech output. The keys before `voice.tts` (tts.defaultVoiceId, tts.modelId) are still read.
export function ttsConfig(cfg = getConfig()) {
  const v = cfg.voice?.tts ?? {};
  const provider = v.provider ?? "openai";
  if (provider === "none") return { provider };
  if (!Object.hasOwn(DEFAULTS, provider)) throw new Error(`voice.tts.provider "${provider}" is unknown: use openai, elevenlabs or none`);
  return {
    provider,
    voice: v.voice || cfg.tts?.defaultVoiceId || DEFAULTS[provider].voice,
    model: v.model || cfg.tts?.modelId || DEFAULTS[provider].model,
    // gpt-4o-mini-tts speaks as told: voice.tts.instructions (how it should sound), sent only to that model.
    instructions: v.instructions?.trim() || null,
  };
}

export const ttsEnabled = (cfg = getConfig()) => ttsConfig(cfg).provider !== "none";

function secret(name) {
  const k = process.env[name]?.trim();
  if (!k) throw new Error(`${name} is not set: add it in Settings › Connections`);
  return k;
}

// One request for `text`; responseType "arraybuffer" or "stream". voiceId/modelId override the config's.
function request({ text, voiceId, modelId, responseType }) {
  const conf = ttsConfig();
  if (conf.provider === "none") throw new Error("Speech output is off (voice.tts.provider is none)");
  const voice = voiceId || conf.voice;
  const model = modelId || conf.model;
  if (conf.provider === "elevenlabs") {
    if (!voice) throw new Error("voice.tts.voice is not set: pick an ElevenLabs voice in Settings");
    const url = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voice)}${responseType === "stream" ? "/stream" : ""}?output_format=mp3_44100_128`;
    return axios.post(url, { text, model_id: model }, {
      headers: { "xi-api-key": secret("ELEVENLABS_API_KEY"), "Content-Type": "application/json", Accept: "audio/mpeg" },
      responseType,
      timeout: 60_000,
    });
  }
  const style = model === "gpt-4o-mini-tts" && conf.instructions ? { instructions: conf.instructions } : {};
  return axios.post("https://api.openai.com/v1/audio/speech", { model, voice, input: text, response_format: "mp3", ...style }, {
    headers: { Authorization: `Bearer ${secret("OPENAI_API_KEY")}`, "Content-Type": "application/json" },
    responseType,
    timeout: 60_000,
  });
}

// Synthesize speech. Returns a Buffer of audio/mpeg.
// markState=false for audio the voice companion plays: it reports the real playback start itself, so the HUD avatar
// moves with the sound.
export async function synthesize({ text, voiceId, modelId, markState = true }) {
  const res = await request({ text, voiceId, modelId, responseType: "arraybuffer" });
  if (markState) import("../core/keplerState.js").then(m => m.markSpeaking(text)).catch(() => {});
  return Buffer.from(res.data);
}

// Stream TTS audio directly to a temp file. Resolves with { filePath, done } as
// soon as the first bytes are flushed to disk — callers can start playback
// immediately without waiting for the full download. `done` is a Promise that
// resolves when the stream finishes (or rejects on mid-stream error).
export async function synthesizeToFile({ text, voiceId, modelId }) {
  const res = await request({ text, voiceId, modelId, responseType: "stream" });
  import("../core/keplerState.js").then(m => m.markSpeaking(text)).catch(() => {});
  const filePath = path.join(os.tmpdir(), `kepler-${Date.now()}.mp3`);

  const writeStream = fs.createWriteStream(filePath);

  // done resolves when all bytes are written; rejects on any stream error.
  const done = new Promise((resolve, reject) => {
    res.data.on("error", (err) => { writeStream.destroy(); reject(err); });
    writeStream.on("error", reject);
    writeStream.on("finish", resolve);
  });

  // Wait for the first chunk before returning so the file is non-empty when the
  // MediaPlayer daemon opens it. After this point, pipe the rest in the background.
  await new Promise((resolve, reject) => {
    let settled = false;
    const once = (fn) => (...args) => { if (!settled) { settled = true; fn(...args); } };
    res.data.once("data", once(resolve));
    res.data.once("error", once(reject));
    writeStream.once("error", once(reject));
  });

  res.data.pipe(writeStream);

  return { filePath, done };
}

export async function cleanupOrphanedTtsFiles() {
  try {
    const tmpDir = os.tmpdir();
    const files = await fs.promises.readdir(tmpDir);
    const candidates = files.filter(
      (name) => name.startsWith("kepler-") && name.endsWith(".mp3")
    );

    let cleaned = 0;
    for (const name of candidates) {
      try {
        const filePath = path.join(tmpDir, name);
        const stat = await fs.promises.stat(filePath);
        if (Date.now() - stat.mtimeMs > 3_600_000) {
          await fs.promises.unlink(filePath);
          cleaned++;
        }
      } catch {
        // file may have vanished between readdir and stat/unlink — skip silently
      }
    }

    if (cleaned > 0) {
      console.log(`[tts] Cleaned up ${cleaned} orphaned temp file(s)`);
    }
  } catch (err) {
    console.error("[tts] Temp cleanup error:", err);
  }
}
