import express from "express";
import { createRequire } from "module";
import { buildContext } from "../assistant/chatAgent.js";
import { embedHealth, embeddingsConfig, embeddingSpaceStatus } from "../core/embeddings.js";
import { reembedAll, reembedStatus } from "../assistant/reembed.js";
import { countMemories } from "../core/db.js";
import { bgHealth, stopBackgroundTask, restartBackgroundTask } from "../background.js";
import { getConfig, persistConfig } from "../core/config.js";

const featureToTask = {
  scanTeamsMessages: "teams-poll",
  scanGroupChats: "teams-poll",
  gitActivity: "git-activity",
  gitSync: "git-sync",
  // brainReflection: no task of its own — the brain cycle runs every module and each checks its own `enabled`;
  // mapped to the cycle, switching reflection off would stop every other brain module too.
  contactDigests: "teams:contact-digests",
};

// Switches inside a feature. Whole integrations are switched as plugins (the Marketplace).
export const FEATURES = ["scanTeamsMessages", "scanGroupChats", "gitActivity", "gitSync", "brainReflection", "contactDigests"];

// A feature's switch, from POST /feature and from Settings (api/settings.js) alike: saved, and its
// background task stopped or started again with it.
export function setFeature(feature, enabled) {
  if (!FEATURES.includes(feature)) throw new Error(`invalid feature: ${feature}`);
  const cfg = getConfig();
  cfg[feature] = cfg[feature] ?? {};
  cfg[feature].enabled = enabled;
  persistConfig(cfg);
  console.log(`🚀 Feature ${feature}: ${enabled ? "ON" : "OFF"}`);
  const taskName = featureToTask[feature];
  if (taskName && bgHealth[taskName]) {
    // Shared-task gate: brain-cycle drives multiple modules. Don't stop it
    // unless every contributing module is now off; do (re)start it whenever
    // any contributing module is on.
    const sharedFeatures = Object.entries(featureToTask)
      .filter(([, t]) => t === taskName)
      .map(([f]) => f);
    const anyEnabled = sharedFeatures.some(f => cfg[f]?.enabled);
    if (anyEnabled) {
      restartBackgroundTask(taskName);
    } else {
      stopBackgroundTask(taskName);
    }
  }
}

// Silent mode, from POST /silent and from Settings alike.
export function setSilentMode(enabled) {
  const cfg = getConfig();
  cfg.silentMode = enabled;
  persistConfig(cfg);
  console.log(`🔇 Silent mode: ${enabled ? "ON" : "OFF"}`);
  if (enabled) {
    // "Do not disturb" means now: clear the speaking state; the voice companion's watcher kills in-flight audio as
    // soon as the config flips.
    import("../core/keplerState.js").then(m => m.stopSpeaking()).catch(() => {});
  }
}

export default function createSystemRouter({ startedAt }) {
  const router = express.Router();

  // ######################## HEALTH CHECK ########################

  router.get("/health", async (req, res) => {
    const require = createRequire(import.meta.url);
    const pkg = require("../package.json");

    let dbOk = true;
    let memoryCount = 0;
    try {
      memoryCount = countMemories();
    } catch {
      dbOk = false;
    }

    const space = embeddingSpaceStatus();
    const embeddingsOk = embedHealth.consecutiveFailures < 5 && !space.mismatch;

    const allOk = dbOk && embeddingsOk;

    res.json({
      status: allOk ? "ok" : "degraded",
      uptimeSeconds: Math.floor((Date.now() - startedAt.getTime()) / 1000),
      version: pkg.version,
      startedAt: startedAt.toISOString(),
      subsystems: {
        db: { ok: dbOk },
        memory: { ok: dbOk, count: memoryCount },
        embeddings: {
          ok: embeddingsOk,
          provider: embeddingsConfig().provider,
          space: space.current,
          storedSpace: space.stored,
          consecutiveFailures: embedHealth.consecutiveFailures,
          lastFailureAt: embedHealth.lastFailureAt,
          lastError: embedHealth.lastError,
          callCount: embedHealth.callCount,
          avgLatencyMs: embedHealth.callCount ? Math.round(embedHealth.totalLatencyMs / embedHealth.callCount) : 0,
          maxLatencyMs: embedHealth.maxLatencyMs,
          fallbackUses: embedHealth.fallbackUses,
        },
      },
    });
  });

  router.get("/bg-health", (req, res) => {
    res.json(bgHealth);
  });

  // What the assistant is doing right now — idle / thinking / speaking (+ text). Polled by the orbit and the HUD.

  router.get("/state", async (req, res) => {
    const { getKeplerState } = await import("../core/keplerState.js");
    res.json(getKeplerState());
  });

  router.post("/bg/:name/stop", (req, res) => {
    const { name } = req.params;
    if (!bgHealth[name]) return res.status(404).json({ error: `unknown task: ${name}` });
    const stopped = stopBackgroundTask(name);
    res.json({ status: stopped ? "stopped" : "already stopped", task: name, enabled: bgHealth[name]?.enabled ?? false });
  });

  router.post("/bg/:name/restart", (req, res) => {
    const { name } = req.params;
    if (!bgHealth[name]) return res.status(404).json({ error: `unknown task: ${name}` });
    const restarted = restartBackgroundTask(name);
    res.json({ status: restarted ? "restarted" : "failed", task: name, enabled: bgHealth[name]?.enabled ?? false });
  });

  router.post("/feature", (req, res) => {
    const { feature, enabled } = req.body ?? {};
    if (typeof feature !== "string" || typeof enabled !== "boolean") {
      return res.status(400).json({ error: "feature (string) and enabled (boolean) required" });
    }
    if (!FEATURES.includes(feature)) {
      return res.status(400).json({ error: "invalid feature" });
    }
    setFeature(feature, enabled);
    res.json({ status: "ok", feature, enabled });
  });

  router.post("/silent", (req, res) => {
    const { enabled } = req.body ?? {};
    if (typeof enabled !== "boolean") {
      return res.status(400).json({ error: "enabled (boolean) required" });
    }
    setSilentMode(enabled);
    res.json({ status: "ok", silentMode: enabled });
  });

  // ######################## EMBEDDINGS ########################

  // The configured embedding space against the stored vectors', and the re-embed's progress.
  router.get("/embeddings", (req, res) => {
    res.json({ ...embeddingsConfig(), ...embeddingSpaceStatus(), reembed: reembedStatus() });
  });

  // Re-embeds every stored vector in the configured space (after a provider or model change). Answers at once; the run
  // goes on in the background (GET /embeddings for its progress).
  router.post("/embeddings/reembed", (req, res) => {
    try {
      reembedAll().catch(() => { /* the status keeps the error */ });
      res.status(202).json(reembedStatus());
    } catch (e) {
      res.status(409).json({ error: e.message });
    }
  });

  // ######################## DEBUG ########################

  router.get("/debug/context", async (req, res) => {
    try {
      const question = req.query.question || "(debug inspection)";
      const isDashboard = req.query.dashboard !== "false";
      const ctx = {
        chatId: req.query.chatId || (isDashboard ? "dashboard:debug" : "debug:teams-sim"),
        senderId: req.query.senderId || undefined,
        senderName: req.query.senderName || undefined,
        voice: req.query.voice === "true",
        skipMemory: req.query.skipMemory === "true",
      };
      const result = await buildContext(question, ctx);
      const { _templates, ...publicResult } = result;
      res.json(publicResult);
    } catch (err) {
      console.error("[debug/context]", err);
      res.status(500).json({ error: err.message });
    }
  });

  return router;
}
