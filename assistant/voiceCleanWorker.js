// The denoiser of assistant/voiceClean.js in a thread of its own: { id, samples, sampleRate } in, { id, samples } out.
import { parentPort, workerData } from "node:worker_threads";
import { loadSherpa } from "./sttLocal.js";
import { cleaned } from "./voiceClean.js";

const { OfflineSpeechDenoiser } = loadSherpa("A cleaned voice");
const denoiser = new OfflineSpeechDenoiser({ model: { dpdfnet: { model: workerData.model }, numThreads: 1, provider: "cpu", debug: false } });
if (denoiser.sampleRate !== 16000) throw new Error(`the denoiser works at ${denoiser.sampleRate} Hz instead of 16000`);

const denoise = (samples) => denoiser.run({ samples, sampleRate: 16000, enableExternalBuffer: false }).samples;

parentPort.on("message", ({ id, samples, sampleRate }) => {
  try { parentPort.postMessage({ id, samples: cleaned(samples, sampleRate, denoise) }); }
  catch (e) { parentPort.postMessage({ id, error: e.message }); }
});
