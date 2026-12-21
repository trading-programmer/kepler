// The price source: Google Flights through fli (pip package "flights", github.com/punitarani/fli), run as
// `python -I lib/fli_fetch.py` with the search as JSON on stdin. The whole fetch lives in this module and the script:
// another source (SerpApi) replaces these two and nothing else.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

export const SCRIPT = fileURLToPath(new URL("./fli_fetch.py", import.meta.url));
const tail = (s) => s.trim().split(/\r?\n/).slice(-4).join(" · ").slice(-600);

// One run of the script: its exit code and what it wrote. A Python that is not there is an error that says so.
export function runScript({ python, args = [], input = "", timeoutMs }) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(python, ["-I", SCRIPT, ...args], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    } catch (e) {
      reject(new Error(`Python could not be started ("${python}"): ${e.message}`));
      return;
    }
    let stdout = "", stderr = "", done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      child.kill();
      reject(new Error(`the price fetch took longer than ${Math.round(timeoutMs / 1000)} s and was stopped`));
    }, timeoutMs);
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    child.on("error", (e) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      reject(new Error(e.code === "ENOENT"
        ? `Python was not found ("${python}"). Install Python 3.10 or newer with fli (README), or set the Python path in the plugin's settings.`
        : `Python could not be started ("${python}"): ${e.message}`));
    });
    child.on("close", (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
    child.stdin.on("error", () => {}); // a script that exits early closes its stdin; its own answer says why
    child.stdin.end(input);
  });
}

// The script's answer, or the error it reports — fli missing above all, with the command that installs it.
export function answerOf({ code, stdout, stderr }, python) {
  const line = stdout.trim().split(/\r?\n/).at(-1) ?? "";
  let data = null;
  try { data = line ? JSON.parse(line) : null; } catch { /* not the script's JSON: the exit code and stderr say why */ }
  if (data?.error === "fli-missing") throw new Error(`fli is not installed for this Python ("${python}"): run ${python} -m pip install flights`);
  if (data?.error) throw new Error(`the price fetch refused: ${data.error}`);
  if (code !== 0 || !data) throw new Error(`the price fetch failed (exit ${code})${stderr.trim() ? `: ${tail(stderr)}` : ""}`);
  return data;
}

// Whether the source works here: fli's and Python's versions.
export async function checkSource({ python }) {
  const a = answerOf(await runScript({ python, args: ["--check"], timeoutMs: 30_000 }), python);
  return { source: `fli ${a.fli}`, python: a.python };
}

// Prices for a search's date pairs. → { source, ignored: filters the source could not apply, results: one per pair }
export async function fetchQuotes({ python, search, combos, currency, country }) {
  const input = JSON.stringify({
    origin: search.origin, destination: search.destination, adults: search.adults, nonstop: search.nonstop,
    carryOn: search.carryOn, currency, country, combos,
  });
  const a = answerOf(await runScript({ python, input, timeoutMs: 60_000 + combos.length * 45_000 }), python);
  if (!Array.isArray(a.results) || a.results.length !== combos.length) throw new Error(`the price fetch answered ${a.results?.length ?? "no"} results for ${combos.length} date pairs`);
  return { source: `fli ${a.fli}`, ignored: a.ignored ?? [], results: a.results };
}
