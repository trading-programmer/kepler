// The voice without the music under it: UVR's MDX-Net model Voc FT through sherpa-onnx, in a worker — it takes about as long
// as the sound lasts, on many cores. A clean voice stays nearly as it was.
import { Worker } from "node:worker_threads";

export function createApart({ model, start = (workerData) => new Worker(new URL("./apartWorker.js", import.meta.url), { workerData, execArgv: [] }) }) {
  let worker = null, n = 0;
  const waiting = new Map();
  function running() {
    if (worker) return worker;
    const me = start({ model: model() });
    const over = (why) => {
      if (worker === me) worker = null;
      for (const { reject } of waiting.values()) reject(new Error(`the music was not taken out: ${why}`));
      waiting.clear();
    };
    me.unref();
    me.on("message", ({ id, voice, error }) => {
      const job = waiting.get(id);
      waiting.delete(id);
      if (error) job?.reject(new Error(error)); else job?.resolve(voice);
    });
    me.on("error", (e) => over(e.message));
    me.on("exit", (code) => over(`code ${code}`));
    return (worker = me);
  }
  return {
    voiceOnly: (samples, rate) => new Promise((resolve, reject) => { const w = running(); waiting.set(++n, { resolve, reject }); w.postMessage({ id: n, samples, rate }); }),
    release() { worker?.terminate(); },
  };
}
