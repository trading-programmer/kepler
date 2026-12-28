// The HTTP app: access control, the API, the plugins' routes, the orbit pages and the setup wizard, then the
// background tasks and the listener. Imported by server.js once the secrets are loaded and the plugins activated.

import express from "express";
import { spawn } from "node:child_process";
import { getConfig } from "./core/config.js";
import { createAccessGuard, createOriginGuard } from "./core/access.js";
import { insertAudit } from "./core/db.js";
import { activePlugins, contributions } from "./core/plugins.js";
import { isSetUp } from "./core/setupState.js";
import createApiRouter from "./api/index.js";
import { createOrbitPages } from "./api/orbit.js";
import createSetupRouter from "./api/setup.js";
import { startBackgroundTasks, stopBackgroundTasks } from "./background.js";
import { cleanupOrphanedTtsFiles, prewarmTts } from "./assistant/tts.js";
import { openOrbitSoon } from "./assistant/boot.js";
import { prewarmChat } from "./assistant/chatAgent.js";
import { prewarmStt } from "./assistant/stt.js";
import { serveToolsMcp } from "./assistant/toolsMcp.js";
import { watchLoopLag } from "./core/loopLag.js";
import { watchLoopHolds } from "./core/loopWatch.js";
import { slowAfterMs } from "./core/httpSlow.js";
import { watchCheckpoints } from "./core/dbCheckpoint.js";
import { maintainDb } from "./core/dbMaintenance.js";
import { bootMcpHub } from "./assistant/mcpHub.js";
import { startKeplers } from "./assistant/keplers/index.js";
import { keplers } from "./assistant/keplers/current.js";
import { createOnePages } from "./assistant/one/pages.js";
import { keplerOne } from "./assistant/one/index.js";
import { beforeRestart } from "./core/restart.js";
import { takeUpgrades } from "./assistant/keplers/net.js";

process.on('unhandledRejection', (reason) => {
  console.error('[FATAL] Unhandled rejection:', reason);
  insertAudit({ action: 'unhandledRejection', details: String(reason?.stack || reason) });
});

process.on('uncaughtException', (err) => {
  console.error('[FATAL] Uncaught exception:', err);
  insertAudit({ action: 'uncaughtException', details: String(err?.stack || err) });
  process.exit(1);
});

const app = express();
const PORT = Number(process.env.PORT || 8081);

// Kepler One's page, for the one screen it is open on (a television has no login): its own key, before the guard.
app.use(createOnePages());
beforeRestart(() => keplerOne().close());

// Access (core/access.js): loopback free, anyone else with the remote-access token; then the cross-site guard.
app.use(createAccessGuard({ port: PORT }));
app.use(createOriginGuard({ port: PORT }));

// Kepler's chat tools over HTTP MCP, for a chat turn on Copilot (assistant/toolsMcp.js); its own body parser.
serveToolsMcp(app, PORT);

// Deck hook payloads carry the whole tool response (a Read returns the file).
app.use("/api/deck/events", express.json({ limit: '32mb' }));
// A session's message carries its pasted screenshots (base64).
app.use("/api/sessions", express.json({ limit: '32mb' }));
// The orbit's channel carries a chat's pasted pictures too (api/orbit.js).
app.use("/api/orbit", express.json({ limit: '32mb' }));
// The orbit's chat asks with its pasted screenshots (api/chat.js /ask-deep).
app.use("/api/ask-deep", express.json({ limit: '32mb' }));
app.use(express.json({ limit: '256kb' }));

const cfg = getConfig();
const startedAt = new Date();

const LONG_POLL_PATHS = new Set(['/voice/proactive/next', '/deck/stream', '/dictation/stream', '/orbit/channel', '/holodeck/events']);
// Hook traffic (one POST per Claude tool call) is logged only when it fails; so is what an orbit page sends up its
// channel, and a hands-free microphone's audio.
const QUIET_PATHS = new Set(['/deck/events']);
const QUIET_PATTERN = /^\/(orbit\/channel|sessions\/[^/]+\/listen|dictation\/page)\/[^/]+$/;

app.use('/api', (req, res, next) => {
  if (LONG_POLL_PATHS.has(req.path) || /^\/deck\/(cards|inbox)\/[^/]+\/wait$/.test(req.path) || /^\/sessions\/[^/]+\/stream$/.test(req.path)) return next();

  const start = process.hrtime.bigint();
  res.on('finish', () => {
    const durationMs = Number(process.hrtime.bigint() - start) / 1e6;
    const rounded = Math.round(durationMs);
    const line = `${req.method} ${req.originalUrl} ${res.statusCode} ${rounded}ms`;

    if (res.statusCode >= 500) {
      console.error(`[http] ERROR ${line}`);
      insertAudit({ action: 'httpError', details: JSON.stringify({ method: req.method, url: req.originalUrl, status: res.statusCode, durationMs: rounded }) });
    } else if (durationMs > slowAfterMs(req.path)) {
      console.warn(`[http] SLOW ${line}`);
      insertAudit({ action: 'httpSlow', details: JSON.stringify({ method: req.method, url: req.originalUrl, status: res.statusCode, durationMs: rounded }) });
    } else if ((req.method !== 'GET' && !QUIET_PATHS.has(req.path) && !QUIET_PATTERN.test(req.path)) || res.statusCode >= 400) {
      // Successful GETs are the pages' polls (several per second): noise.
      console.log(`[http] ${line}`);
    }
  });
  next();
});

// The setup wizard first: before the setup is done, every page leads there.
app.use(createSetupRouter());
app.get("/", (req, res) => res.redirect(302, isSetUp() ? "/orbit" : "/setup"));

app.use("/api", createApiRouter({ cfg, startedAt, port: PORT }));

// The plugins' routes: their own under /api/plugins/<id>/, a built-in plugin's established ones under /api/.
for (const r of contributions("apiRoutes")) {
  const router = express.Router();
  r.fn(router);
  app.use("/api", router);
}
for (const r of contributions("routes")) {
  const router = express.Router();
  r.fn(router);
  app.use(`/api/plugins/${r.plugin}`, router);
}

app.use(createOrbitPages()); // /orbit, /session and their /media: the orbit in a browser and on the phone

app.use((err, req, res, next) => {
  console.error('[express] Unhandled route error:', err);
  insertAudit({ action: 'expressError', details: String(err?.stack || err), route: `${req.method} ${req.originalUrl}` });
  res.status(500).json({ error: err.message || 'Internal server error' });
});

// The database compact and its statistics fresh before anything uses it (core/dbMaintenance.js).
maintainDb();

// Before the setup is done only the wizard runs: no background work on an identity, a model or keys not yet given.
if (isSetUp()) {
  startBackgroundTasks({ cfg });
  cleanupOrphanedTtsFiles(); // fire-and-forget, no await
}

const server = app.listen(PORT, () => {
  const plugins = activePlugins().map((p) => p.manifest.id);
  console.log(`Kepler is running on http://localhost:${PORT} (started ${startedAt.toISOString()})`);
  console.log(`[plugins] active: ${plugins.length ? plugins.join(", ") : "none"}`);
  if (!isSetUp()) {
    console.log(`\n  First start: open http://localhost:${PORT}/setup to set Kepler up.\n`);
    // Only when started from a terminal: not under a supervisor or a test harness.
    if (process.stdout.isTTY && !process.env.KEPLER_NO_BROWSER) openBrowser(`http://localhost:${PORT}/setup`);
    return;
  }
  // Only now, with the port ours: a second start beside a running Kepler ends before this, and leaves its runs alone.
  import("./assistant/runs.js").then(m => m.reconcileOrphanedRuns()).catch(e => console.warn("[runs] reconcile skipped:", e.message));
  watchLoopLag();
  watchLoopHolds();
  watchCheckpoints();
  // the shared MCP servers (the active plugins' and config mcpHub.servers), registered in Claude Code
  bootMcpHub().catch((e) => console.error(`[mcp] the hub did not start: ${e.stack ?? e.message}`));
  startKeplers({ port: PORT });
  for (const s of contributions("onStart")) {
    Promise.resolve().then(() => s.fn()).catch((e) => console.error(`[plugins] ${s.plugin}: onStart failed: ${e.stack ?? e.message}`));
  }
  prewarmChat().catch(e => console.warn("[kepler] chat prewarm failed:", e.message));
  prewarmStt(); // the offline recognizer, when it is the choice: its failure is logged, the server runs on
  prewarmTts(); // the offline voice, the same way
  openOrbitSoon({ port: PORT })?.then((opened) => { if (opened) console.log("[kepler] the orbit is opened"); }).catch((e) => console.warn("[kepler] the orbit was not opened:", e.message));
});

// The line to the owner's other Keplers (assistant/keplers/) is the one WebSocket here. It has its own proof of who
// comes in — a pair's key —, so it is outside the access guard.
server.on("upgrade", takeUpgrades(keplers));

// The setup in the default browser on a first start (KEPLER_NO_BROWSER=1 keeps it closed, e.g. on a server).
function openBrowser(url) {
  const [cmd, args] = process.platform === "win32" ? ["cmd", ["/c", "start", "", url]]
    : process.platform === "darwin" ? ["open", [url]] : ["xdg-open", [url]];
  const child = spawn(cmd, args, { stdio: "ignore", detached: true, windowsHide: true });
  child.on("error", () => console.log(`[kepler] could not open a browser: open ${url} yourself`));
  child.unref();
}

let shuttingDown = false;
function gracefulShutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[shutdown] ${signal} received — draining connections...`);
  insertAudit({ action: 'shutdown', details: signal });
  stopBackgroundTasks();
  keplers()?.stop();
  const waits = keplerOne().view().state === "off" ? 5000 : 12_000, put = keplerOne().close(); // the television as it was
  for (const s of contributions("onStop")) {
    try { s.fn(); } catch (e) { console.warn(`[plugins] ${s.plugin}: onStop failed: ${e.message}`); }
  }
  server.close(async () => {
    await put;
    console.log('[shutdown] all connections drained — exiting');
    process.exit(0);
  });
  // Hard timeout: force exit after 5s if connections won't drain; a television takes longer to be put out
  setTimeout(() => {
    console.error('[shutdown] timeout — forcing exit');
    process.exit(1);
  }, waits).unref();
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
