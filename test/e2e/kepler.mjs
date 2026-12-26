// A fresh Kepler of its own for the walk: this checkout with an empty data/ and an empty home folder, nothing of this
// computer's user in it — no keys, no logins, no settings. Started the way the README says, with what npm start runs.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url)), HERE = path.dirname(fileURLToPath(import.meta.url));
const KEEP = /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|PROGRAMFILES.*|PROGRAMW6432|PROGRAMDATA|COMMONPROGRAM.*|NUMBER_OF_PROCESSORS|PROCESSOR_.*|OS|SYSTEMDRIVE|LANG|LC_.*|SHELL|DISPLAY)$/i;

export async function startKepler({ port, claude, out, copilot = false, allow = [] }) {
  const data = path.join(ROOT, "data");
  if (fs.existsSync(data) && fs.readdirSync(data).length && !fs.existsSync(path.join(data, ".e2e"))) throw new Error(`${data} belongs to a real Kepler: the walk needs a checkout of its own`);
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 5 });
  // As after a clone: the plugins' own packages come when they are switched on.
  for (const p of fs.readdirSync(path.join(ROOT, "plugins"))) fs.rmSync(path.join(ROOT, "plugins", p, "node_modules"), { recursive: true, force: true, maxRetries: 5 });
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(path.join(data, ".e2e"), "made and thrown away by test/e2e\n");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "kepler-e2e-home-"));
  for (const d of ["AppData/Roaming", "AppData/Local", "code/hello"]) fs.mkdirSync(path.join(home, d), { recursive: true });
  // Copilot's CLI as npm would put it into the PATH, signed in as its config says; its own words are fakeCopilot.mjs.
  const bin = path.join(home, "bin"), fake = path.join(HERE, "fakeCopilot.mjs");
  if (copilot) {
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, "copilot"), `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, "copilot.cmd"), `@echo off\r\n"${process.execPath}" "${fake}" %*\r\n`);
    fs.mkdirSync(path.join(home, ".copilot"));
    fs.writeFileSync(path.join(home, ".copilot", "config.json"), JSON.stringify({ lastLoggedInUser: { login: "sam-rivera", host: "https://github.com" } }));
  }
  const outside = path.join(out, "outside.txt"), logFile = path.join(out, "server.log");
  fs.mkdirSync(out, { recursive: true });
  for (const f of [outside, logFile]) fs.writeFileSync(f, "");
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => KEEP.test(k)));
  Object.assign(env, {
    PORT: String(port), KEPLER_NO_BROWSER: "1", HOME: home, USERPROFILE: home, APPDATA: path.join(home, "AppData", "Roaming"), LOCALAPPDATA: path.join(home, "AppData", "Local"), USERNAME: "sam", USER: "sam",
    ANTHROPIC_BASE_URL: claude, E2E_CLAUDE: claude, E2E_OUTSIDE: outside, E2E_ALLOW: allow.join(","), NODE_OPTIONS: `--import=${pathToFileURL(path.join(HERE, "outside.mjs")).href}`,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", GIT_CONFIG_NOSYSTEM: "1",
  });
  if (copilot) { const key = Object.keys(env).find((x) => /^path$/i.test(x)); env[key] = `${bin}${path.delimiter}${env[key]}`; }
  let child = null, ending = false, exits = [];
  const starts = () => fs.readFileSync(logFile, "utf8").split("[kepler] starting again").length;
  const base = `http://127.0.0.1:${port}`;
  const begin = () => {
    const log = fs.openSync(logFile, "a");
    child = spawn(process.execPath, ["scripts/start.mjs"], { cwd: ROOT, env, stdio: ["ignore", log, log], windowsHide: true });
    child.on("exit", (code) => { fs.closeSync(log); if (!ending) exits.push(code); });
  };
  const up = async (n = 1, ms = 60_000) => {
    for (const end = Date.now() + ms; ;) {
      if (starts() >= n) try { if ((await (await fetch(`${base}/api/ping`, { signal: AbortSignal.timeout(2000) })).json()).ok) return; } catch { /* not up yet */ }
      if (Date.now() > end) throw new Error(`Kepler did not come up (start ${n}); its exits: ${exits.join(", ") || "none"}`);
      await new Promise((r) => setTimeout(r, 250));
    }
  };
  begin();
  await up();
  return {
    base, home, get starts() { return starts(); }, get exits() { return exits; }, up,
    log: () => fs.readFileSync(logFile, "utf8"), outside: () => [...new Set(fs.readFileSync(outside, "utf8").split("\n").filter(Boolean))],
    // Everything it started ends with it (the CLIs of its chats); what a program just ended still holds is left to the
    // computer's own cleaning of the temp folder.
    async stop() {
      ending = true;
      if (process.platform === "win32" && child?.pid) spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }); else child?.kill();
      await new Promise((r) => setTimeout(r, 1200));
      try { fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (e) { console.warn(`the walk's home folder stays: ${e.code}`); }
    },
  };
}
