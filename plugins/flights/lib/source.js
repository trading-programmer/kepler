// The price source: Google Flights through fli (pip package "flights", github.com/punitarani/fli), run as
// `python -I lib/fli_fetch.py` with the search as JSON on stdin. The whole fetch lives in this module and the script:
// another source (SerpApi) replaces these two and nothing else.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

export const SCRIPT = fileURLToPath(new URL("./fli_fetch.py", import.meta.url));
export const MIN_PYTHON = "3.10"; // fli's own floor (its Requires-Python)
export const MIN_FLI = "0.11"; // the search-page transport the script uses (fli.search._tfs)
const tail = (s) => s.trim().split(/\r?\n/).slice(-4).join(" · ").slice(-600);

// The interpreter Kepler starts: the plugin's Python setting, or by default the name Python has on this system's PATH.
export const interpreterOf = (setting, platform = process.platform) => String(setting ?? "").trim() || (platform === "win32" ? "python" : "python3");
// The interpreter as a command to type: quoted when its path has a space.
export const commandOf = (python) => (/\s/.test(python) ? `"${python}"` : python);
const pipOf = (python, upgrade = false) => `${commandOf(python)} -m pip install ${upgrade ? "-U " : ""}flights`;

// What the owner must set up (Python, fli) rather than a fetch that failed: the station shows its install guide.
const setupError = (message) => Object.assign(new Error(message), { setup: true });
const NEEDS = `Flights needs Python ${MIN_PYTHON} or newer with fli installed`;

// One run of the script: its exit code and what it wrote. A Python that is not there is an error that says so.
export function runScript({ python, args = [], input = "", timeoutMs }) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(python, ["-I", SCRIPT, ...args], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    } catch (e) {
      reject(setupError(`Python could not be started ("${python}"): ${e.message}. ${NEEDS}; give its command or full path in the plugin's Python setting.`));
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
      reject(setupError(e.code === "ENOENT"
        ? `Python was not found: "${python}" is no program on this computer's PATH. ${NEEDS}: install Python, run ${pipOf(python)}, or give the interpreter's command or full path in the plugin's Python setting.`
        : `Python could not be started ("${python}"): ${e.message}. ${NEEDS}; give its command or full path in the plugin's Python setting.`));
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

// The script's answer, or what it reports missing — each with what fixes it.
export function answerOf({ code, stdout, stderr }, python) {
  const line = stdout.trim().split(/\r?\n/).at(-1) ?? "";
  let data = null;
  try { data = line ? JSON.parse(line) : null; } catch { /* not the script's JSON: the exit code and stderr say why */ }
  // Windows' "python" without a Python installed: the Microsoft Store's placeholder, which exits 9009.
  if (!data && (code === 9009 || /Microsoft Store/i.test(stderr))) {
    throw setupError(`"${python}" is only Windows' placeholder for the Microsoft Store, not an installed Python. ${NEEDS}: install Python (python.org), run python -m pip install flights, or give an installed interpreter's full path in the plugin's Python setting.`);
  }
  // Python 2, or 3 below 3.6, cannot even parse the script.
  if (!data && /SyntaxError/.test(stderr)) throw setupError(`"${python}" is too old a Python to run Flights' script. ${NEEDS}: give a newer one in the plugin's Python setting.`);
  if (data?.error === "python-too-old") throw setupError(`"${python}" is Python ${data.python}. ${NEEDS} (fli's minimum): install a newer Python and give it in the plugin's Python setting.`);
  if (data?.error === "fli-missing") throw setupError(`fli is not installed in "${python}" (Python ${data.python}). Run ${pipOf(python)} — not with --user: Kepler runs Python isolated (-I), which leaves the user site-packages out.`);
  if (data?.error === "fli-too-old") throw setupError(`fli ${data.fli} in "${python}" is too old: Flights needs fli ${MIN_FLI} or newer. Run ${pipOf(python, true)}.`);
  if (data?.error) throw new Error(`the price fetch refused: ${data.error}`);
  if (code !== 0 || !data) throw new Error(`the price fetch failed (exit ${code})${stderr.trim() ? `: ${tail(stderr)}` : ""}`);
  return data;
}

// Whether the source works here: Python and fli there, new enough, with their versions. Throws what is missing.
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
