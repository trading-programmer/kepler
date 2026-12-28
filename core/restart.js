import { installsSettled } from "./pluginDeps.js";

const first = [];
// What has to be put in order before Kepler ends itself (a television it switched on): fn() → a promise, waited for briefly.
export const beforeRestart = (fn) => { first.push(fn); };
const WAIT_MS = 12_000;

// Kepler starts again: exit code 42 asks the runner or the supervisor for it — once no plugin installs its packages.
export function restartKepler(why) {
  console.log(`[kepler] restart requested${why ? `: ${why}` : ""}`);
  installsSettled()
    .then(() => Promise.race([Promise.allSettled(first.map(async (fn) => fn())), new Promise((resolve) => setTimeout(resolve, WAIT_MS))]))
    .then(() => setTimeout(() => process.exit(42), 300));
}
