// npm start: Kepler in this terminal, its output here. Started again when it asks for it (exit code 42: the setup's Start,
// the Marketplace's Restart); any other end is its end. Without a parent both only stopped Kepler, and somebody who had just
// clicked through the setup sat in front of a page that was gone. scripts/supervise.js does the same without a console.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const RESTART = 42;

export function keepRunning({ script = "server.js", cwd = path.join(path.dirname(fileURLToPath(import.meta.url)), ".."), stdio = "inherit", say = console.log } = {}) {
  let child, ending = false; // told to end between Kepler's wish to start again and its exit: that is the end
  // KEPLER_AGAIN: started again, not by the owner: no window opens for it (assistant/boot.js).
  const start = (again = {}) => { child = spawn(process.execPath, [script], { cwd, stdio, env: { ...process.env, KEPLER_SUPERVISED: "1", ...again } }); return child; };
  // Ctrl+C reaches both, the terminal sends it: Kepler ends its own way, and this with it. The others come only here.
  process.on("SIGINT", () => { ending = true; });
  for (const signal of ["SIGTERM", "SIGHUP"]) process.on(signal, () => { ending = true; child.kill(signal); });
  return new Promise((resolve, reject) => {
    const run = (again) => start(again).on("error", reject).on("exit", (code, signal) => {
      if (code !== RESTART || ending) { resolve(code === RESTART ? 0 : code ?? (signal ? 1 : 0)); return; }
      say("[kepler] starting again");
      run({ KEPLER_AGAIN: "1" });
    });
    run();
  });
}

// realpath: the checkout may be a link.
if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) process.exit(await keepRunning());
