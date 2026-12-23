// Text to speech: config `voice.tts` { provider: "openai" | "elevenlabs" | "local" | "none", voice, model, localVoice }.
// Secrets OPENAI_API_KEY, ELEVENLABS_API_KEY. The two services answer MP3; "local" (offline on this computer,
// assistant/ttsLocal.js) a WAV, which every player here tells by its first bytes, whatever the file is called.

import axios from "axios";
import fs from "fs";
import os from "os";
import path from "path";
import { getConfig, patchConfig } from "../core/config.js";
import { localTts, pronounced } from "./ttsLocal.js";

const DEFAULTS = {
  openai: { voice: "fable", model: "gpt-4o-mini-tts" },
  elevenlabs: { voice: null, model: "eleven_flash_v2_5" },
};

// The configured speech output. The keys before `voice.tts` (tts.defaultVoiceId, tts.modelId) are still read.
export function ttsConfig(cfg = getConfig()) {
  const v = cfg.voice?.tts ?? {};
  const provider = v.provider ?? "openai";
  if (provider === "none") return { provider };
  // Its own key: the other providers' voice (a name, an id) stays for the switch back.
  if (provider === "local") return { provider, voice: v.localVoice || null, model: null, instructions: null };
  if (!Object.hasOwn(DEFAULTS, provider)) throw new Error(`voice.tts.provider "${provider}" is unknown: use openai, elevenlabs, local or none`);
  return {
    provider,
    voice: v.voice || cfg.tts?.defaultVoiceId || DEFAULTS[provider].voice,
    model: v.model || cfg.tts?.modelId || DEFAULTS[provider].model,
    // gpt-4o-mini-tts speaks as told: voice.tts.instructions (how it should sound), sent only to that model.
    instructions: v.instructions?.trim() || null,
  };
}

export const ttsEnabled = (cfg = getConfig()) => ttsConfig(cfg).provider !== "none";

// The provider picked in Settings: the offline voice loads as it is picked, and is let go when another is.
export function setTtsProvider(provider) {
  patchConfig({ voice: { tts: { provider } } });
  if (provider === "local") warmOffline("Settings");
  else localTts().release();
}

// At start (app.js): the offline voice warmed when it is the choice.
export function prewarmTts() {
  if (getConfig().voice?.tts?.provider === "local") warmOffline("start");
}

// Whether what speaks now is heard while it still speaks (a program that is there).
export const speaksInPieces = (speaker) => { const c = confOf(speaker); return c.provider === "local" && localTts().inPieces(c.voice); };

// A session's voice was switched on: it is about to speak.
export function warmTts(speaker) {
  if (getConfig().voice?.tts?.provider === "local") warmOffline("a session's voice", { soon: true }, confOf(speaker).voice);
}

// The voices a session can have of its own (assistant/sessionHost.js setSpeaker): the offline ones that work, while this
// computer speaks; standard: the name of the one in the settings.
export function speakers() {
  const conf = ttsConfig(), voices = conf.provider === "local" ? localTts().choices(conf.voice).map(({ id, label, language }) => ({ id, label, language })) : [];
  return { voices, standard: voices.find((v) => v.id === conf.voice)?.label ?? conf.voice ?? null };
}
// The configuration with a session's own voice in it; one that is gone, or another provider now: as in the settings.
function confOf(speaker) {
  const conf = ttsConfig();
  if (!speaker || conf.provider !== "local") return conf;
  if (!localTts().problem(speaker)) return { ...conf, voice: speaker };
  console.warn(`[tts] this session's voice "${speaker}" cannot speak: the one of the settings does (${localTts().problem(speaker)})`);
  return conf;
}

function warmOffline(why, opts, voice = ttsConfig().voice) {
  localTts().warm(voice, opts).catch((e) => console.warn(`[tts] the offline voice did not load (${why}): ${e.message}`));
}

function secret(name) {
  const k = process.env[name]?.trim();
  if (!k) throw new Error(`${name} is not set: add it in Settings › Connections`);
  return k;
}

// One request for `text`; responseType "arraybuffer" or "stream". voiceId/modelId override the config's.
function request({ text, voiceId, modelId, responseType }) {
  const conf = ttsConfig();
  if (conf.provider === "none") throw new Error("Speech output is off (voice.tts.provider is none)");
  if (conf.provider === "local") throw new Error("Offline speech has no stream: use synthesize()");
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

const offline = (text, conf) => ({ text, as: pronounced(text, getConfig().voice?.tts?.pronunciations ?? []), voice: conf.voice });

// The same piece by piece, as an offline voice speaks it (assistant/voiceProgram.js); any other provider's in one.
export async function* synthesizeParts({ text, voiceId, modelId, turn, speaker }) {
  const conf = confOf(speaker);
  if (conf.provider !== "local") { yield await synthesize({ text, voiceId, modelId }); return; }
  let marked = false;
  for await (const audio of localTts().parts({ ...offline(text, conf), turn })) {
    if (!marked) { marked = true; import("../core/keplerState.js").then(m => m.markSpeaking(text)).catch(() => {}); }
    yield audio;
  }
}

// Synthesize speech. Returns a Buffer: MP3, or a WAV from an offline voice.
// markState=false for audio the voice companion plays: it reports the real playback start itself, so the HUD avatar
// moves with the sound.
export async function synthesize({ text, voiceId, modelId, markState = true }) {
  const conf = ttsConfig();
  const audio = conf.provider === "local"
    ? await localTts().synthesize(offline(text, conf))
    : Buffer.from((await request({ text, voiceId, modelId, responseType: "arraybuffer" })).data);
  if (markState) import("../core/keplerState.js").then(m => m.markSpeaking(text)).catch(() => {});
  return audio;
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
