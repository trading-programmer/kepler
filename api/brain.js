// Brain API router: list runs, manually trigger evaluations.

import express from "express";
import {
  listBrainRuns, getBrainRun,
} from "../brain/store.js";
import { runBrainManual, getModules, moduleConfig } from "../brain/scheduler.js";

export default function createBrainRouter() {
  const router = express.Router();

  router.get("/brain/modules", async (req, res) => {
    try {
      const modules = await getModules();
      const list = Object.entries(modules).map(([name, { configKey }]) => ({ name, configKey }));
      res.json({ modules: list });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  // A module's own overview (its tab in the Kepler view): only of a module that runs here, else { running: false } —
  // an instance without its config block never loads it.
  router.get("/brain/modules/:name/overview", async (req, res) => {
    let entry;
    try { entry = (await getModules())[req.params.name]; } catch (e) { return res.status(500).json({ error: e.message }); }
    const config = entry && moduleConfig(entry);
    if (!entry?.impl.overview || !config) return res.json({ running: false });
    try { res.json(await entry.impl.overview({ config, brief: req.query.brief === "1" })); } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // A module's own action from its tab (the on-call tab's Unignore): only of a module that runs here.
  router.post("/brain/modules/:name/act/:action", async (req, res) => {
    let entry;
    try { entry = (await getModules())[req.params.name]; } catch (e) { return res.status(500).json({ error: e.message }); }
    const config = entry && moduleConfig(entry);
    if (!entry?.impl.act || !config) return res.status(404).json({ error: `${req.params.name} does not run here` });
    try { res.json(await entry.impl.act({ config, action: req.params.action, body: req.body ?? {} })); }
    catch (e) { res.status(e.status ?? 500).json({ error: e.message }); }
  });

  router.get("/brain/runs", (req, res) => {
    const { module, symbol, outcome } = req.query;
    const limit = Math.min(parseInt(req.query.limit, 10) || 100, 500);
    const runs = listBrainRuns({
      module: module || null,
      symbol: symbol || null,
      outcome: outcome || null,
      limit,
    });
    res.json({ runs });
  });

  router.post("/brain/trigger", async (req, res) => {
    const { module, symbol = null } = req.body || {};
    if (!module) return res.status(400).json({ error: "module required" });
    try {
      const runId = await runBrainManual({ module, symbol });
      const run = getBrainRun(runId);
      res.json({ ok: true, runId, run });
    } catch (e) {
      res.status(500).json({ error: e.message });
    }
  });

  return router;
}
