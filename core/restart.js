import { installsSettled } from "./pluginDeps.js";

// Kepler starts again: exit code 42 asks the runner or the supervisor for it — once no plugin installs its packages.
export function restartKepler(why) {
  console.log(`[kepler] restart requested${why ? `: ${why}` : ""}`);
  installsSettled().then(() => setTimeout(() => process.exit(42), 300));
}
