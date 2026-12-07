// A temp file renamed over the kept one — how Kepler writes a file whole. On Windows a virus scanner or the indexer
// holds a fresh file for a moment (EPERM, EBUSY, EACCES; the tests in the temp folder met it about every other run):
// the rename is tried again for up to a second before it counts as failed. Any other failure throws at once.
import fs from "node:fs";

const HELD = new Set(["EPERM", "EBUSY", "EACCES"]);
const TRIES = 20, WAIT_MS = 50;

export function renameOver(from, to) {
  for (let i = 0; ; i++) {
    try { return fs.renameSync(from, to); } catch (e) {
      if (i >= TRIES || !HELD.has(e.code)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, WAIT_MS);
    }
  }
}

// The same where it is awaited: the waits leave the event loop free.
export async function renameOverAsync(from, to) {
  for (let i = 0; ; i++) {
    try { return await fs.promises.rename(from, to); } catch (e) {
      if (i >= TRIES || !HELD.has(e.code)) throw e;
      await new Promise((resolve) => setTimeout(resolve, WAIT_MS));
    }
  }
}
