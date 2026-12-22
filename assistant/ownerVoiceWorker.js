// The speaker model of assistant/ownerVoice.js in a thread of its own: { id, samples } (16 kHz) in, { id, vector } out.
import { parentPort, workerData } from "node:worker_threads";
import { loadSherpa } from "./sttLocal.js";

const { SpeakerEmbeddingExtractor } = loadSherpa("The voice filter");
const extractor = new SpeakerEmbeddingExtractor({ model: workerData.model, numThreads: 1, provider: "cpu", debug: false });

parentPort.on("message", ({ id, samples }) => {
  try {
    const stream = extractor.createStream();
    stream.acceptWaveform({ samples, sampleRate: 16000 });
    stream.inputFinished();
    parentPort.postMessage({ id, vector: extractor.compute(stream, false) });
  } catch (e) { parentPort.postMessage({ id, error: e.message }); }
});
