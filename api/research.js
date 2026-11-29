// The orbit's Research (assistant/research.js): a question started, read as it goes, the recent ones, a deeper run.
import express from "express";
import { startResearch, getResearch, recentResearch, digDeeper } from "../assistant/research.js";

export default function createResearchRouter() {
  const router = express.Router();
  const handle = (fn) => async (req, res) => {
    try { res.json(await fn(req)); } catch (e) { res.status(e.status ?? 500).json({ error: e.message }); }
  };
  router.post("/research", handle((req) => ({ id: startResearch(req.body?.q).id })));
  router.get("/research", handle(() => ({ items: recentResearch() })));
  router.get("/research/:id", handle((req) => getResearch(req.params.id)));
  router.post("/research/:id/deep", handle((req) => digDeeper(req.params.id)));
  return router;
}
