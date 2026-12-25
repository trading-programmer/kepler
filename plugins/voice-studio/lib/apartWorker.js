// lib/apart.js in a thread of its own: { id, samples, rate } in, { id, voice } out, at the same rate.
import os from "node:os";
import { parentPort, workerData } from "node:worker_threads";
import { loadSherpa } from "../../../assistant/sttLocal.js";

const { OfflineSourceSeparation } = loadSherpa("Taking music out");
const model = new OfflineSourceSeparation({ model: { uvr: { model: workerData.model }, numThreads: Math.min(12, os.availableParallelism()), provider: "cpu", debug: false } });

parentPort.on("message", ({ id, samples, rate }) => {
  try {
    const { stems: [channels], sampleRate } = model.process({ samples: [samples], sampleRate: rate, enableExternalBuffer: false });
    const voice = new Float32Array(samples.length), step = sampleRate / rate;
    for (let i = 0; i < voice.length; i++) {
      const at = i * step, j = Math.floor(at), t = at - j;
      let sum = 0;
      for (const c of channels) sum += (c[j] ?? 0) * (1 - t) + (c[j + 1] ?? 0) * t;
      voice[i] = sum / channels.length;
    }
    parentPort.postMessage({ id, voice });
  } catch (e) { parentPort.postMessage({ id, error: e.message }); }
});
