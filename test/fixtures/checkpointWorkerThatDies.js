// A checkpoint worker (core/dbCheckpointWorker.js) that comes up and dies: test/core/dbCheckpoint.test.js.
import { parentPort } from "node:worker_threads";

parentPort.postMessage({ kind: "ready" });
setTimeout(() => process.exit(1), 100);
