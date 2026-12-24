// The denoiser of assistant/voiceClean.js in a thread of its own: { id, wav } in, { id, wav } out.
import { parentPort, workerData } from "node:worker_threads";
import { loadSherpa, pcmFromWav, wavFromPcm } from "./sttLocal.js";
import { cleaned } from "./voiceClean.js";

const { OfflineSpeechDenoiser } = loadSherpa("A cleaned voice");
const denoiser = new OfflineSpeechDenoiser({ model: { dpdfnet: { model: workerData.model }, numThreads: 1, provider: "cpu", debug: false } });
if (denoiser.sampleRate !== 16000) throw new Error(`the denoiser works at ${denoiser.sampleRate} Hz instead of 16000`);
// It gives back a few samples less than it got.
const denoise = (samples) => { const out = new Float32Array(samples.length); out.set(denoiser.run({ samples, sampleRate: 16000, enableExternalBuffer: false }).samples.subarray(0, samples.length)); return out; };

parentPort.on("message", ({ id, wav }) => {
  try {
    const { samples, sampleRate } = pcmFromWav(Buffer.from(wav));
    parentPort.postMessage({ id, wav: wavFromPcm(cleaned(samples, sampleRate, denoise), sampleRate) });
  } catch (e) { parentPort.postMessage({ id, error: e.message }); }
});
