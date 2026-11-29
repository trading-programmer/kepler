// Speech to text over OpenAI Whisper, for the voice companion (push-to-talk) and the phone's /api/voice/ask. Config
// `voice.stt.provider`: "openai" (OPENAI_API_KEY) or "none". No side effects on import.

import axios from "axios";
import FormData from "form-data";
import { getConfig } from "../core/config.js";
import { workspaceSetting } from "../core/workspace.js";
import { assistantName, ownerName, language } from "../core/identity.js";
import { listRepos } from "../git/repoRegistry.js";

const WHISPER_URL = "https://api.openai.com/v1/audio/transcriptions";

// What Whisper "hears" in silence or noise: subtitle credits from its training data, per language. A whole transcript
// matching one of these is dropped.
const SILENCE_HALLUCINATIONS = {
  en: [
    /^thanks? for watching$/,
    /^(please )?subscribe( to (my|the) channel)?$/,
    /^subtitles by [\p{L} .-]+$/u,
  ],
  de: [
    /^untertitel(ung)? (der|von der|aufgrund der) amara\.org-community$/,
    /^untertitel (im auftrag des|von) (zdf|ard|wdr|swr|br|ndr|funk)\b.*$/,
    /^untertitel von [\p{L} .-]+$/u,
    /^(vielen dank|danke) (fürs|für's|für das) zu(schauen|hören)$/,
    /^(copyright )?(wdr|swr|zdf|ard|br|ndr) \d{4}$/,
  ],
};

export function sttProvider(cfg = getConfig()) {
  const provider = cfg.voice?.stt?.provider ?? "openai";
  if (provider !== "openai" && provider !== "none") throw new Error(`voice.stt.provider "${provider}" is unknown: use openai or none`);
  return provider;
}

export function openaiKey() {
  if (sttProvider() === "none") throw new Error("Speech input is off (voice.stt.provider is none)");
  const key = process.env.OPENAI_API_KEY?.trim();
  if (!key) throw new Error("OPENAI_API_KEY is not set: add it in Settings › Connections");
  return key;
}

// A spelling hint for the names Whisper otherwise mangles: the assistant's and the owner's, and the owner's repos.
// The workspace's `whisperVocabulary` setting replaces it. On near-silent clips Whisper echoes the prompt — guarded in
// transcribe().
export function vocabularyPrompt() {
  const own = workspaceSetting("whisperVocabulary", null);
  if (own) return own;
  let repos = [];
  try { repos = listRepos().map(r => r.name).slice(0, 40); } catch { /* no workspace yet */ }
  return [assistantName(), ownerName(), "Claude Code", "VS Code", "Git", ...repos].join(", ") + ".";
}

/**
 * Transcribe an audio buffer via OpenAI Whisper.
 *
 * @param {Buffer} audioBuffer
 * @param {object} [opts]
 * @param {string} [opts.filename="audio.wav"] — Whisper uses the extension to pick a decoder.
 * @param {string} [opts.contentType="audio/wav"]
 * @param {string} [opts.language] — default: the owner's language; auto-detect hallucinates on short clips.
 * @param {string} [opts.model="whisper-1"]
 * @returns {Promise<string>} transcript text (may be empty).
 */
export async function transcribe(audioBuffer, opts = {}) {
  const key = openaiKey();
  const {
    filename = "audio.wav",
    contentType = "audio/wav",
    language: lang = language(),
    model = "whisper-1",
  } = opts;
  const prompt = vocabularyPrompt();

  const fd = new FormData();
  fd.append("file", audioBuffer, { filename, contentType });
  fd.append("model", model);
  fd.append("language", lang);
  fd.append("prompt", prompt);

  const res = await axios.post(WHISPER_URL, fd, {
    headers: {
      ...fd.getHeaders(),
      Authorization: `Bearer ${key}`,
    },
    maxBodyLength: Infinity,
    timeout: 60_000,
  });
  const text = res.data.text || "";
  const bare = text.trim().replace(/[.!?]+$/, "").toLowerCase();
  if (bare.split(/\s+/).length >= 4 && prompt.toLowerCase().includes(bare)) return "";
  if (Object.values(SILENCE_HALLUCINATIONS).flat().some((re) => re.test(bare))) return "";
  return text;
}
