// Speech to text for the voice companion (push-to-talk), the phone's /api/voice/ask and, offline, live dictation's
// segments (assistant/sttLive.js). Config `voice.stt.provider`:
// "openai" (Whisper, OPENAI_API_KEY), "local" (offline on this computer, assistant/sttLocal.js) or "none" — read at
// every call, so a switch in Settings holds from the next utterance on. No side effects on import.

import axios from "axios";
import FormData from "form-data";
import { getConfig, patchConfig } from "../core/config.js";
import { workspaceSetting } from "../core/workspace.js";
import { assistantName, ownerName, language } from "../core/identity.js";
import { listRepos } from "../git/repoRegistry.js";
import { offlineStt, wavFromPcm } from "./sttLocal.js";
import { vocabularyTerms as termsOf } from "./sttCorrect.js";

export const STT_PROVIDERS = ["openai", "local", "none"];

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
  if (!STT_PROVIDERS.includes(provider)) throw new Error(`voice.stt.provider "${provider}" is unknown: use ${STT_PROVIDERS.join(", ")}`);
  return provider;
}

// The OpenAI key for Whisper and for OpenAI's live dictation (assistant/dictation.js).
export function openaiKey() {
  if (sttProvider() === "none") throw new Error("Speech input is off (voice.stt.provider is none)");
  const key = process.env.OPENAI_API_KEY?.trim();
  if (!key) throw new Error("OPENAI_API_KEY is not set: add it in Settings › Connections");
  return key;
}

// The owner's own words to spell right (Settings › Voice), for either provider.
const ownWords = () => (getConfig().voice?.stt?.vocabulary ?? []).map((w) => String(w).trim()).filter(Boolean);

// A spelling hint for the names speech recognition otherwise mangles: the assistant's and the owner's, and the owner's
// repos. The workspace's `whisperVocabulary` setting replaces it.
function spellingHint() {
  const own = workspaceSetting("whisperVocabulary", null);
  if (own) return own;
  let repos = [];
  try { repos = listRepos().map(r => r.name).slice(0, 40); } catch { /* no workspace yet */ }
  return [assistantName(), ownerName(), "Claude Code", "VS Code", "Git", ...repos].join(", ") + ".";
}

// Whisper's prompt: the hint and the owner's own words. On near-silent clips Whisper echoes the prompt — guarded in
// transcribeWhisper().
export function vocabularyPrompt() {
  const words = ownWords();
  return words.length ? `${spellingHint()} ${words.join(", ")}.` : spellingHint();
}

// What offline recognition corrects near misses to: the hint's names and the owner's own words.
export const vocabularyTerms = () => termsOf(spellingHint(), ownWords());

/**
 * Transcribe an audio buffer with the configured provider.
 *
 * @param {Buffer} audioBuffer
 * @param {object} [opts]
 * @param {string} [opts.filename="audio.wav"] — Whisper uses the extension to pick a decoder.
 * @param {string} [opts.contentType="audio/wav"]
 * @param {string} [opts.language] — default: the owner's language; auto-detect hallucinates on short clips.
 * @param {string} [opts.model="whisper-1"] — Whisper's.
 * @returns {Promise<string>} transcript text (may be empty).
 */
export async function transcribe(audioBuffer, opts = {}) {
  if (sttProvider() === "local") return transcribeOffline(audioBuffer, opts);
  return transcribeWhisper(audioBuffer, opts, openaiKey());
}

// On this computer. A transcript in another script the guard cannot read as a command goes to Whisper after all when an
// OpenAI key is there (assistant/sttLocal.js says so in the log); without one it stays transliterated.
function transcribeOffline(audioBuffer, opts) {
  const { filename = "audio.wav", contentType = "audio/wav", language: lang = language() } = opts;
  const key = process.env.OPENAI_API_KEY?.trim();
  return offlineStt().transcribe(audioBuffer, {
    filename, contentType, language: lang, terms: vocabularyTerms(),
    fallback: key ? () => transcribeWhisper(audioBuffer, opts, key) : null,
  });
}

// A live dictation's segment (assistant/sttLive.js): 16 kHz samples, offline, with transcribeOffline's fallback.
export function transcribeSegment(samples) {
  const key = process.env.OPENAI_API_KEY?.trim();
  return offlineStt().transcribePcm({ samples, sampleRate: 16000 }, {
    language: language(), terms: vocabularyTerms(),
    fallback: key ? () => transcribeWhisper(wavFromPcm(samples, 16000), {}, key) : null,
  });
}

// Settings' switch (api/settings.js, via "/stt"): saved, then the offline recognizer loaded at once when it is the
// choice — the next utterance finds it warm — and let go when it is not (it holds about 800 MB).
export function setSttProvider(provider) {
  patchConfig({ voice: { stt: { provider } } });
  if (provider === "local") warmOffline("Settings");
  else offlineStt().release();
}

// At start (app.js): offline recognition warmed when it is the choice. A model downloaded before this Kepler added a
// small file to it (the VAD) gets that file first: without it the model is not whole, and listening would stop until
// the owner downloaded again.
export function prewarmStt() {
  if (getConfig().voice?.stt?.provider !== "local") return;
  const { model } = offlineStt();
  const missing = model.missingBytes();
  if (missing > 0 && missing < SMALL_MISSING_BYTES) {
    console.log(`[stt] the offline speech model lacks ${Math.round(missing / 1e5) / 10} MB of files this Kepler needs: fetching them`);
    model.download().then(() => warmOffline("start"), () => {}); // download() logs its failure
    return;
  }
  warmOffline("start");
}
const SMALL_MISSING_BYTES = 50e6;

function warmOffline(why) {
  offlineStt().warm().catch((e) => console.warn(`[stt] the offline recognizer did not load (${why}): ${e.message}`));
}

async function transcribeWhisper(audioBuffer, opts, key) {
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
