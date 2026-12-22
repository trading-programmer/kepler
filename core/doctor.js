// Kepler Doctor: a read-only health check for an install, run as `npm run doctor` (scripts/doctor.mjs). It must
// still answer when dependencies are missing, so this module imports only Node builtins and the pure manifest
// validator — never Kepler's server, config or secrets modules (those watch files, load dotenv or need packages).
// It starts no server, writes nothing, and talks to nothing but 127.0.0.1 on Kepler's own port. Secret values are
// never kept in the report: only whether a name is set, in the environment, .env or data/secrets.env.

import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { validateManifest } from "./pluginManifest.js";

const CLOUD_ENV = {
  CLAUDE_CODE_USE_BEDROCK: "Amazon Bedrock",
  CLAUDE_CODE_USE_VERTEX: "Google Vertex AI",
  CLAUDE_CODE_USE_FOUNDRY: "Microsoft Foundry",
};
const EMBEDDING_KEYS = { voyage: "VOYAGE_API_KEY", openai: "OPENAI_API_KEY" };

export function parseDoctorArgs(argv) {
  const out = { json: false, help: false, port: null, root: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const [flag, inline] = arg.split(/=(.*)/s).filter((s, j) => j === 0 || s !== "");
    const value = () => {
      const v = inline ?? argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`${flag} needs a value`);
      return v;
    };
    if (flag === "--json" && inline === undefined) out.json = true;
    else if ((flag === "--help" || flag === "-h") && inline === undefined) out.help = true;
    else if (flag === "--port") {
      const v = value();
      if (!/^\d+$/.test(v) || Number(v) < 1 || Number(v) > 65535) throw new Error(`--port must be a number from 1 to 65535, not ${JSON.stringify(v)}`);
      out.port = Number(v);
    } else if (flag === "--root") out.root = value();
    else throw new Error(`unknown argument ${JSON.stringify(arg)} (try --help)`);
  }
  return out;
}

// The names set in a dotenv-style file, with their values only long enough to judge presence and the cloud flags:
// the report carries names, never values. An empty value counts as unset, as in core/secrets.js.
function envFileValues(file) {
  const values = {};
  let text;
  try { text = fs.readFileSync(file, "utf8"); } catch { return values; }
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2].trim();
    if (/^".*"$/.test(v)) v = v.slice(1, -1).replace(/\\n/g, "\n").replace(/\\(.)/g, "$1");
    else if (/^'.*'$/.test(v)) v = v.slice(1, -1);
    else v = v.replace(/\s+#.*$/, "").trim();
    if (v.trim()) values[m[1]] = v;
  }
  return values;
}

// Why a file could not be read, without its text: V8's JSON error quotes what stands near the fault (a token, a login),
// and the report is pasted into issues.
const unreadable = (e) => (e instanceof SyntaxError ? "not valid JSON" : e?.code ?? "unreadable");

function readJson(file) {
  try {
    return { value: JSON.parse(fs.readFileSync(file, "utf8")) };
  } catch (e) {
    return { error: e };
  }
}

const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };

function defaultRunner(file, args, { env = process.env, shell = false } = {}) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: 15_000, windowsHide: true, env, shell }, (err, stdout, stderr) => {
      if (err) {
        const said = String(stderr || "").trim().split(/\r?\n/)[0];
        resolve({ ok: false, error: err.code === "ENOENT" ? "not found" : err.killed ? "timed out" : said || err.message });
      } else resolve({ ok: true, out: String(stdout || stderr).trim().split(/\r?\n/)[0] });
    });
  });
}

// The Claude Code CLI the Agent SDK ships for this platform, looked up in the checked root (not wherever Doctor
// itself runs from, so --root judges that install). Mirrors agentSdkCli() in core/setup.js, which Doctor cannot
// import: it pulls in the Anthropic SDK, exactly what may be missing.
function agentSdkCliIn(root, platform, arch) {
  const sdkDir = path.join(root, "node_modules", "@anthropic-ai", "claude-agent-sdk");
  if (!isFile(path.join(sdkDir, "package.json"))) return null;
  const exe = platform === "win32" ? "claude.exe" : "claude";
  for (const variant of [`${platform}-${arch}`, `${platform}-${arch}-musl`]) {
    const file = path.join(root, "node_modules", "@anthropic-ai", `claude-agent-sdk-${variant}`, exe);
    if (isFile(file)) return { file, args: [] };
  }
  const cliJs = path.join(sdkDir, "cli.js");
  if (isFile(cliJs)) return { file: process.execPath, args: [cliJs] };
  return { missing: `the Agent SDK is installed, but no CLI for ${platform}-${arch} came with it` };
}

// Who is signed in to the Copilot CLI, by its own config; its tokens stay in the system keyring and are never read.
// The login itself stays out of the report, which people paste into issues.
function copilotSignedIn(env, homeDir) {
  const dir = env.COPILOT_HOME || path.join(homeDir, ".copilot");
  const file = path.join(dir, "config.json");
  if (!isFile(file)) return { signedIn: false };
  try {
    const c = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\s*\/\/.*$/gm, ""));
    const u = c.lastLoggedInUser ?? c.loggedInUsers?.[0];
    return { signedIn: Boolean(u?.login) };
  } catch (e) {
    return { signedIn: false, error: `its config (${file}) could not be read: ${unreadable(e)}` };
  }
}

function findBrowser({ env, platform, homeDir }) {
  if (env.BROWSER) return isFile(env.BROWSER) ? { file: env.BROWSER } : { missing: `BROWSER names ${env.BROWSER}, which does not exist` };
  const pf = env.ProgramFiles ?? "C:\\Program Files";
  const pf86 = env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";
  const local = env.LOCALAPPDATA ?? path.join(homeDir, "AppData", "Local");
  const fixed = platform === "win32" ? [
    path.join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"), path.join(pf, "Microsoft", "Edge", "Application", "msedge.exe"),
    path.join(pf, "Google", "Chrome", "Application", "chrome.exe"), path.join(pf86, "Google", "Chrome", "Application", "chrome.exe"),
    path.join(local, "Google", "Chrome", "Application", "chrome.exe"),
  ] : platform === "darwin" ? [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
  ] : [];
  const foundFixed = fixed.find(isFile);
  if (foundFixed) return { file: foundFixed };
  if (platform !== "win32" && platform !== "darwin") {
    // On Linux the browsers live on PATH; scan it directly instead of shelling out to `which`.
    for (const name of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge", "brave-browser"]) {
      for (const dir of (env.PATH ?? "").split(path.delimiter).filter(Boolean)) {
        const file = path.join(dir, name);
        try { fs.accessSync(file, fs.constants.X_OK); return { file }; } catch { /* not here */ }
      }
    }
  }
  return {};
}

// Is Kepler's port free, Kepler itself, or something else? Whatever answers on loopback holds it (Kepler's own health
// route says whether it is Kepler); else a bind the way Kepler binds — no host, both stacks. A bind to 127.0.0.1 alone
// is no test on Windows: it succeeds beside a running Kepler's dual-stack socket.
async function probePort(port, fetchImpl) {
  const answers = await new Promise((resolve) => {
    const s = net.connect({ port, host: "127.0.0.1" });
    s.setTimeout(1500, () => { s.destroy(); resolve(false); });
    s.once("connect", () => { s.destroy(); resolve(true); });
    s.once("error", () => resolve(false));
  });
  if (answers) {
    try {
      const res = await fetchImpl(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) });
      const body = res.ok ? await res.json().catch(() => null) : null;
      if (body && (body.status === "ok" || body.status === "degraded") && body.subsystems) {
        return { state: "kepler", version: body.version ?? null, health: body.status };
      }
    } catch { /* not Kepler, or not answering HTTP at all */ }
    return { state: "occupied" };
  }
  const code = await new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", (e) => resolve(e.code));
    server.listen(port, () => server.close(() => resolve(null)));
  });
  if (code === "EADDRINUSE") return { state: "occupied" };
  return code ? { state: "error", error: code } : { state: "free" };
}

// A read-only integrity check through Node's own SQLite, so Doctor never loads code from the install it checks;
// the header alone on a Node too old to have it. Opening read-only can still refuse while Kepler holds the WAL,
// which is a warning, not corruption.
async function checkDatabaseFile(dbFile) {
  let head;
  try {
    const fd = fs.openSync(dbFile, "r");
    head = Buffer.alloc(16);
    fs.readSync(fd, head, 0, 16, 0);
    fs.closeSync(fd);
  } catch (e) {
    return { status: "error", detail: `data/kepler.db exists but cannot be read (${e.code ?? e.message})`, hint: "Check the file's permissions; Kepler needs to read and write it." };
  }
  if (head.toString("latin1") !== "SQLite format 3\0") {
    return { status: "error", detail: "data/kepler.db is not a SQLite database (bad header)", hint: "Restore it from data/backups/, or move it aside and let Kepler start fresh." };
  }
  let DatabaseSync;
  try {
    ({ DatabaseSync } = await import("node:sqlite"));
  } catch {
    return { status: "ok", detail: "data/kepler.db is present (SQLite header; integrity check skipped, this Node has no built-in SQLite)" };
  }
  try {
    const db = new DatabaseSync(dbFile, { readOnly: true });
    try {
      const rows = db.prepare("PRAGMA quick_check").all().map((r) => Object.values(r)[0]);
      if (rows.length === 1 && rows[0] === "ok") return { status: "ok", detail: "data/kepler.db passes SQLite's quick integrity check" };
      return { status: "error", detail: `SQLite's quick integrity check reports: ${rows.slice(0, 3).join("; ")}`, hint: "Restore the database from data/backups/ before starting Kepler." };
    } finally { db.close(); }
  } catch (e) {
    return { status: "warn", detail: `data/kepler.db could not be opened read-only (${e.message.split("\n")[0]}); it may be in use by a running Kepler`, hint: "If Kepler is not running, check the file's permissions." };
  }
}

export async function buildDoctorReport({
  root = process.cwd(),
  port = null,
  env = process.env,
  platform = process.platform,
  arch = process.arch,
  nodeVersion = process.version,
  homeDir = os.homedir(),
  runner = defaultRunner,
  fetchImpl = globalThis.fetch,
  portProbe = null,
} = {}) {
  root = path.resolve(root);
  const checks = [];
  const add = (id, label, status, detail, hint = null) => checks.push({ id, label, status, detail, ...(hint ? { hint } : {}) });

  // Secrets by presence only. The environment wins over .env, which wins over data/secrets.env (core/secrets.js).
  const stored = envFileValues(path.join(root, "data", "secrets.env"));
  const dotEnv = envFileValues(path.join(root, ".env"));
  const valueOf = (name) => [env[name], dotEnv[name], stored[name]].find((v) => typeof v === "string" && v.trim());
  const isSet = (name) => valueOf(name) !== undefined;

  const pkgRead = readJson(path.join(root, "package.json"));
  const pkg = pkgRead.value && typeof pkgRead.value === "object" ? pkgRead.value : null;
  const keplerVersion = pkg?.version ?? null;

  const nodeMajor = Number(/^v?(\d+)/.exec(nodeVersion)?.[1] ?? NaN);
  if (nodeMajor >= 22) add("node", "Node.js", "ok", `${nodeVersion} on ${platform}/${arch}`);
  else add("node", "Node.js", "error", `${nodeVersion} on ${platform}/${arch}; Kepler needs Node.js 22 or newer`, "Install Node.js 22+ from nodejs.org, then run npm install again.");

  if (!pkg) {
    add("kepler", "Kepler install", "error", `no readable package.json in ${root}${pkgRead.error ? ` (${pkgRead.error.message})` : ""}`,
      "Run Doctor from Kepler's folder, or point it at one with --root <folder>.");
  } else if (pkg.name !== "kepler") {
    add("kepler", "Kepler install", "warn", `${root} holds "${pkg.name ?? "?"}" ${keplerVersion ?? ""}, not Kepler`, "Point Doctor at a Kepler checkout with --root <folder>.");
  } else {
    add("kepler", "Kepler install", "ok", `Kepler ${keplerVersion} in ${root}`);
  }

  const required = Object.keys(pkg?.dependencies ?? {});
  const optional = Object.keys(pkg?.optionalDependencies ?? {});
  const installed = (name) => isFile(path.join(root, "node_modules", ...name.split("/"), "package.json"));
  const missingRequired = required.filter((n) => !installed(n));
  const missingOptional = optional.filter((n) => !installed(n));
  const swarmPkg = readJson(path.join(root, "plugins", "swarm", "package.json")).value;
  const swarmMissing = Object.keys(swarmPkg?.dependencies ?? {})
    .filter((n) => !isFile(path.join(root, "plugins", "swarm", "node_modules", ...n.split("/"), "package.json")));
  if (!pkg) {
    add("dependencies", "Dependencies", "warn", "not checked: package.json could not be read");
  } else if (missingRequired.length) {
    add("dependencies", "Dependencies", "error",
      `${missingRequired.length} of ${required.length} packages missing from node_modules (${missingRequired.slice(0, 5).join(", ")}${missingRequired.length > 5 ? ", …" : ""})`,
      "Run npm install in Kepler's folder.");
  } else if (missingOptional.length || swarmMissing.length) {
    const parts = [
      ...(missingOptional.length ? [`optional packages missing (${missingOptional.join(", ")}); voice and hotkeys may not work`] : []),
      ...(swarmMissing.length ? [`the Swarm plugin's packages missing (${swarmMissing.join(", ")})`] : []),
    ];
    add("dependencies", "Dependencies", "warn", `all ${required.length} required packages installed; ${parts.join("; ")}`,
      swarmMissing.length ? "Run npm install --prefix plugins/swarm for the Swarm plugin." : "Run npm install without --omit=optional.");
  } else {
    add("dependencies", "Dependencies", "ok", `all ${required.length} required packages installed${swarmPkg ? ", the Swarm plugin's too" : ""}`);
  }
  const depsInstalled = pkg !== null && missingRequired.length === 0;

  const git = await runner("git", ["--version"], { env });
  if (git.ok) add("git", "git", "ok", git.out);
  else add("git", "git", "error", git.error === "not found" ? "git is not installed or not on PATH" : `git did not start: ${git.error}`,
    "Install git and make sure it is on PATH; Kepler reads your repositories with it.");

  // The config decides which providers must answer; read it before judging tools and keys.
  const dataDir = path.join(root, "data");
  const configFile = path.join(dataDir, "config.json");
  const configRead = isFile(configFile) ? readJson(configFile) : null;
  const cfg = configRead?.value && typeof configRead.value === "object" && !Array.isArray(configRead.value) ? configRead.value : null;
  const setupComplete = Boolean(cfg?.setup?.completedAt);

  if (!isDir(dataDir)) {
    add("data", "Data and setup", "warn", "data/ does not exist yet; nothing is set up",
      "Run npm start: the first start creates data/ and opens the setup wizard.");
  } else {
    let writable = true;
    try { fs.accessSync(dataDir, fs.constants.W_OK); } catch { writable = false; }
    if (!writable) {
      add("data", "Data and setup", "error", "data/ exists but is not writable", "Fix the folder's permissions; Kepler keeps its config, secrets and database there.");
    } else if (!configRead) {
      add("data", "Data and setup", "warn", "data/ exists but holds no config.json yet",
        "Run npm start: the first start writes the config and opens the setup wizard.");
    } else if (!cfg) {
      add("data", "Data and setup", "error", `data/config.json is not valid JSON${configRead.error instanceof SyntaxError ? "" : ` (${configRead.error ? unreadable(configRead.error) : "not an object"})`}`,
        "Fix the JSON by hand, or move the file aside and run the setup wizard again.");
    } else if (!setupComplete) {
      add("data", "Data and setup", "warn", "the setup wizard has not been finished (no setup.completedAt)",
        "Run npm start and finish the wizard at /setup on Kepler's port.");
    } else {
      add("data", "Data and setup", "ok", `setup completed ${String(cfg.setup.completedAt).slice(0, 10)}; data/ is writable`);
    }
  }

  const dbFile = path.join(dataDir, "kepler.db");
  if (!isFile(dbFile)) {
    add("database", "Database", "warn", "data/kepler.db does not exist yet; the first start creates it");
  } else {
    const r = await checkDatabaseFile(dbFile);
    add("database", "Database", r.status, r.detail, r.hint);
  }

  const chatProvider = cfg?.llm?.chatProvider ?? "claude";
  const backgroundProvider = cfg?.llm?.backgroundProvider ?? "claude";
  const providersValid = [chatProvider, backgroundProvider].every((p) => p === "claude" || p === "copilot");
  const usedProviders = new Set(providersValid ? [chatProvider, backgroundProvider] : []);
  if (!providersValid) {
    add("providers", "Model providers", "error",
      `llm.chatProvider/backgroundProvider must be "claude" or "copilot", not ${JSON.stringify(chatProvider)}/${JSON.stringify(backgroundProvider)}`,
      "Fix data/config.json, or pick the providers again in Settings.");
  } else {
    add("providers", "Model providers", "ok", `chat on ${chatProvider}, background work on ${backgroundProvider}`);
  }

  // Claude's CLI: required while Claude answers, a warning on a Copilot-only install.
  const claudeSeverity = usedProviders.has("claude") || !providersValid ? "error" : "warn";
  if (!depsInstalled) {
    add("claude-cli", "Claude Agent SDK CLI", "warn", "not checked: dependencies are not installed");
  } else {
    const cli = agentSdkCliIn(root, platform, arch);
    if (!cli) {
      add("claude-cli", "Claude Agent SDK CLI", claudeSeverity, "the Agent SDK package is missing from node_modules", "Run npm install in Kepler's folder.");
    } else if (cli.missing) {
      add("claude-cli", "Claude Agent SDK CLI", claudeSeverity, cli.missing,
        "Run npm install again without --omit=optional; the platform package is an optional dependency of the SDK.");
    } else {
      const run = await runner(cli.file, [...cli.args, "--version"], { env: { ...env, DISABLE_AUTOUPDATER: "1" } });
      if (run.ok) add("claude-cli", "Claude Agent SDK CLI", "ok", run.out);
      else add("claude-cli", "Claude Agent SDK CLI", claudeSeverity, `the SDK's CLI did not start: ${run.error}`, "Run npm install again; if it persists, check that this platform is supported by the Agent SDK.");
    }
  }

  if (usedProviders.has("claude")) {
    const cloudFlag = Object.entries(CLOUD_ENV).find(([name]) => /^(1|true)$/i.test(valueOf(name) ?? ""));
    const cloudStep = cfg?.setup?.steps?.models?.cloud === true || cfg?.setup?.steps?.claude?.cloud === true;
    if (isSet("ANTHROPIC_API_KEY")) {
      add("claude-auth", "Claude access", "ok", "ANTHROPIC_API_KEY is set (value not shown); Doctor does not test it against Anthropic");
    } else if (cloudFlag) {
      add("claude-auth", "Claude access", "ok", `Claude through ${cloudFlag[1]} (${cloudFlag[0]} is set); its own credentials are not checked`);
    } else if (cloudStep) {
      add("claude-auth", "Claude access", "warn", "the setup chose a cloud provider, but no CLAUDE_CODE_USE_* variable is set here",
        "Set CLAUDE_CODE_USE_BEDROCK, CLAUDE_CODE_USE_VERTEX or CLAUDE_CODE_USE_FOUNDRY (plus that cloud's credentials) where Kepler starts, e.g. in .env.");
    } else if (setupComplete) {
      add("claude-auth", "Claude access", "error", "Claude answers, but ANTHROPIC_API_KEY is not set and no cloud provider is configured",
        "Add the key in Settings › Connections, or switch both providers to Copilot.");
    } else {
      add("claude-auth", "Claude access", "warn", "no ANTHROPIC_API_KEY yet; the setup wizard asks for it (or pick Copilot there)");
    }
  }

  if (usedProviders.has("copilot")) {
    const version = await runner("copilot", ["--version"], { env, shell: platform === "win32" });
    const user = copilotSignedIn(env, homeDir);
    if (!version.ok) {
      add("copilot", "GitHub Copilot", "error", version.error === "not found" ? "the Copilot CLI is not installed or not on PATH" : `the Copilot CLI did not start: ${version.error}`,
        "Install the Copilot CLI, sign in with /login, then run Doctor again.");
    } else if (user.error) {
      add("copilot", "GitHub Copilot", "error", `Copilot CLI ${version.out}; ${user.error}`, "Run copilot in a terminal and sign in with /login.");
    } else if (!user.signedIn) {
      add("copilot", "GitHub Copilot", "error", `Copilot CLI ${version.out} is installed but nobody is signed in`, "Run copilot in a terminal and sign in with /login.");
    } else {
      add("copilot", "GitHub Copilot", "ok", `Copilot CLI ${version.out}, signed in (account not shown)`);
    }
  }

  const emb = cfg?.embeddings ?? {};
  const embProvider = emb.provider ?? null;
  if (embProvider === null && !setupComplete) {
    add("embeddings", "Embeddings", "warn", "not chosen yet; the setup wizard asks (Voyage, OpenAI, Ollama or local)");
  } else if (!["voyage", "openai", "ollama", "local"].includes(embProvider ?? "voyage")) {
    add("embeddings", "Embeddings", "error", `embeddings.provider ${JSON.stringify(embProvider)} is unknown`,
      "Set it to voyage, openai, ollama or local in Settings › Knowledge.");
  } else {
    const provider = embProvider ?? "voyage";
    const keyName = EMBEDDING_KEYS[provider];
    if (keyName && !isSet(keyName)) {
      add("embeddings", "Embeddings", setupComplete ? "error" : "warn",
        `${provider} embeddings need ${keyName}, which is not set`,
        setupComplete ? "Add the key in Settings › Connections, or switch embeddings in Settings › Knowledge." : "The setup wizard asks for it.");
    } else if (provider === "ollama") {
      const url = typeof emb.ollamaUrl === "string" && emb.ollamaUrl.trim() ? emb.ollamaUrl.trim() : "http://127.0.0.1:11434";
      let valid = false;
      try { valid = ["http:", "https:"].includes(new URL(url).protocol); } catch { valid = false; }
      if (!valid) add("embeddings", "Embeddings", "error", `embeddings.ollamaUrl ${JSON.stringify(url)} is not an http(s) URL`, "Fix it in Settings › Knowledge.");
      else add("embeddings", "Embeddings", "ok", `Ollama at ${url}, model ${emb.model?.trim() || "nomic-embed-text"} (not contacted)`);
    } else if (provider === "local") {
      add("embeddings", "Embeddings", "ok", "local embeddings; no account or key needed");
    } else {
      add("embeddings", "Embeddings", "ok", `${provider} embeddings; ${keyName} is set (value not shown)`);
    }
  }

  const tts = cfg?.voice?.tts?.provider ?? null;
  const stt = cfg?.voice?.stt?.provider ?? null;
  const voiceKeys = [
    ...((tts === "openai" || stt === "openai") && !isSet("OPENAI_API_KEY") ? ["OPENAI_API_KEY"] : []),
    ...(tts === "elevenlabs" && !isSet("ELEVENLABS_API_KEY") ? ["ELEVENLABS_API_KEY"] : []),
  ];
  if (tts || stt) {
    if (voiceKeys.length) {
      add("voice-keys", "Voice keys", "warn", `voice is configured (${[tts && `speech: ${tts}`, stt && `listening: ${stt}`].filter(Boolean).join(", ")}) but ${voiceKeys.join(" and ")} is not set`,
        "Add the key in Settings › Connections, or switch voice off there.");
    } else {
      add("voice-keys", "Voice keys", "ok", `voice configured (${[tts && `speech: ${tts}`, stt && `listening: ${stt}`].filter(Boolean).join(", ")})${tts === "openai" || stt === "openai" || tts === "elevenlabs" ? "; its key is set" : "; no key needed"}`);
    }
  }

  const repoRoots = cfg?.workspace?.repoRoots;
  const repoRoot = cfg?.workspace?.repoRoot ?? null;
  const rootsToCheck = [
    ...(Array.isArray(repoRoots) ? repoRoots : []),
    ...(repoRoot && !(Array.isArray(repoRoots) && repoRoots.includes(repoRoot)) ? [repoRoot] : []),
  ];
  if (repoRoots !== undefined && !Array.isArray(repoRoots)) {
    add("repo-roots", "Repository folders", "error", "workspace.repoRoots is not a list", "Fix data/config.json, or pick the folders again in Settings.");
  } else if (!rootsToCheck.length) {
    add("repo-roots", "Repository folders", "warn", setupComplete
      ? "none configured; the Git station, repo lookups and the atlas have nothing to read"
      : "none configured yet; the setup wizard asks where your repositories live");
  } else {
    const bad = rootsToCheck.filter((r) => typeof r !== "string" || !isDir(r));
    if (bad.length) {
      add("repo-roots", "Repository folders", "error", `${bad.length} configured folder(s) do not exist: ${bad.map(String).join(", ")}`,
        "Fix workspace.repoRoots in Settings, or recreate the folders.");
    } else {
      add("repo-roots", "Repository folders", "ok", `${rootsToCheck.length} configured folder(s), all present`);
    }
  }

  const manifestProblems = [];
  let manifestCount = 0;
  if (!isDir(path.join(root, "plugins"))) manifestProblems.push("the plugins/ folder is missing");
  for (const base of ["plugins", path.join("examples", "plugins")]) {
    const baseDir = path.join(root, base);
    if (!isDir(baseDir)) continue;
    for (const entry of fs.readdirSync(baseDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(baseDir, entry.name);
      try {
        const m = validateManifest(JSON.parse(fs.readFileSync(path.join(dir, "plugin.json"), "utf8")), dir);
        if (m.id !== entry.name) throw new Error(`folder "${entry.name}" holds plugin "${m.id}"`);
        for (const rel of [m.server, ...(m.ui?.scripts ?? []), ...(m.ui?.styles ?? [])].filter(Boolean)) {
          if (!isFile(path.join(dir, rel))) throw new Error(`${rel} is named in plugin.json but missing`);
        }
        manifestCount++;
      } catch (e) {
        manifestProblems.push(`${base}/${entry.name}: ${e.message}`);
      }
    }
  }
  if (manifestProblems.length) {
    add("plugins", "Plugin manifests", "error",
      `${manifestProblems.length} problem(s): ${manifestProblems.slice(0, 3).join("; ")}${manifestProblems.length > 3 ? "; …" : ""}`,
      "Run node scripts/check-plugins.mjs for the full list.");
  } else {
    add("plugins", "Plugin manifests", "ok", `${manifestCount} plugin manifest(s) valid`);
  }

  const rawPort = port ?? valueOf("PORT") ?? 8081;
  const chosenPort = Number(rawPort);
  const portValid = Number.isInteger(chosenPort) && chosenPort >= 1 && chosenPort <= 65535;
  const probe = !portValid ? null : portProbe ? await portProbe(chosenPort) : await probePort(chosenPort, fetchImpl);
  if (!portValid) {
    add("port", "Port", "error", `PORT is ${JSON.stringify(String(rawPort))}, not a port number from 1 to 65535`,
      "Fix PORT in the environment or .env, or pass --port <n>.");
  } else if (probe.state === "free") {
    add("port", "Port", "ok", `${chosenPort} is free on this machine`);
  } else if (probe.state === "kepler") {
    add("port", "Port", "ok", `Kepler${probe.version ? ` ${probe.version}` : ""} is already answering on ${chosenPort} (health: ${probe.health ?? "ok"})`);
  } else if (probe.state === "occupied") {
    add("port", "Port", "error", `${chosenPort} is taken by something that does not answer as Kepler`,
      `Stop that program, or start Kepler on another port: PORT=8099 npm start (Doctor: --port 8099).`);
  } else {
    add("port", "Port", "warn", `${chosenPort} could not be probed (${probe.error ?? "unknown error"})`);
  }

  const browser = findBrowser({ env, platform, homeDir });
  if (browser.file) {
    add("browser", "Browser (optional)", "ok", `${browser.file} for sketches and the app window`);
  } else {
    add("browser", "Browser (optional)", "warn", browser.missing ?? "no Chrome, Chromium, Edge or Brave found; Kepler itself works in any browser, sketches and the app window need one",
      "Install Chrome/Chromium/Edge, or set BROWSER to its executable.");
  }

  const sox = await runner("sox", ["--version"], { env });
  if (sox.ok) {
    add("sox", "SoX (optional)", "ok", sox.out.replace(/^.*?(SoX v)/, "$1"));
  } else {
    add("sox", "SoX (optional)", "warn", "SoX is not on PATH; dictation and push-to-talk need it, everything else works without",
      platform === "linux" ? "Install it with your package manager, e.g. sudo apt install sox."
        : platform === "darwin" ? "Install it with brew install sox."
        : "Install SoX from sourceforge.net/projects/sox and put it on PATH.");
  }

  const summary = { ok: 0, warn: 0, error: 0 };
  for (const c of checks) summary[c.status]++;
  return {
    ok: summary.error === 0,
    generatedAt: new Date().toISOString(),
    keplerVersion,
    root,
    platform,
    arch,
    nodeVersion,
    port: portValid ? chosenPort : null,
    summary,
    checks,
  };
}

export function formatDoctorReport(report) {
  const symbol = { ok: "✓", warn: "!", error: "✗" };
  const lines = [
    `Kepler Doctor — Kepler ${report.keplerVersion ?? "?"} on ${report.platform}/${report.arch} (Node ${report.nodeVersion})`,
    `Root: ${report.root}`,
    "",
  ];
  for (const c of report.checks) {
    lines.push(`${symbol[c.status]} ${c.label}: ${c.detail}`);
    if (c.hint) lines.push(`  Fix: ${c.hint}`);
  }
  const { ok, warn, error } = report.summary;
  lines.push("", `${ok} ok, ${warn} warning(s), ${error} error(s)`);
  if (error) lines.push("Fix the errors above, then run npm run doctor again.");
  else if (warn) lines.push("No errors: Kepler should start. The warnings are setup steps or optional features.");
  else lines.push("All good: Kepler should start with npm start.");
  return lines.join("\n");
}
