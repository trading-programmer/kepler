// Kepler starts again: exit code 42 asks the runner or the supervisor for it.
export function restartKepler(why) {
  console.log(`[kepler] restart requested${why ? `: ${why}` : ""}`);
  setTimeout(() => process.exit(42), 300);
}
