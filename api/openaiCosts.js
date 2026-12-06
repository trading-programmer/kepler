// What OpenAI has cost this month (core/openaiCosts.js), for the phone app's settings. A refusal from OpenAI answers 502:
// its own status (401, 403) would read as Kepler refusing the phone's token.

import express from "express";
import { openaiCosts } from "../core/openaiCosts.js";

export default function createOpenAICostsRouter({ fetch = globalThis.fetch } = {}) {
  const router = express.Router();

  router.get("/openai/costs", async (req, res) => {
    try { res.json(await openaiCosts({ fetch })); } catch (e) { res.status(502).json({ error: e.message }); }
  });

  return router;
}
