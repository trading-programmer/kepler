// api/keplers.js — Settings › Phone & remote › Other Keplers (assistant/keplers/): who is paired and there, a search in
// this network, a pairing confirmed on both sides, and what each other one may have done here. Never a key.
import express from "express";
import { getConfig } from "../core/config.js";
import { keplers as current } from "../assistant/keplers/current.js";
import { RIGHTS, noteStore } from "../core/db.js";

const refuse = (status, message) => Object.assign(new Error(message), { status });

export default function createKeplersRouter({ keplers = current } = {}) {
  const router = express.Router();
  const on = () => { const k = keplers(); if (!k) throw refuse(409, "Other Keplers is off: switch it on and restart"); return k; };
  const known = (id) => { const k = on(), x = k.all().find((y) => y.id === id); if (!x) throw refuse(404, "no such Kepler is paired"); return k; };
  const state = () => { const k = keplers(); return { on: !!k, enabled: !!getConfig().keplers?.enabled, me: k?.me() ?? null, keplers: k?.all() ?? [], pairing: k?.pairing() ?? null, notes: k ? noteStore().last(12) : [] }; };
  // Each answers with the whole state again; a refusal says why.
  const route = (fn) => async (req, res) => {
    try { await fn(req); res.json(state()); } catch (e) { res.status(e.status ?? 400).json({ error: e.message }); }
  };

  router.get("/keplers", route(() => keplers()?.openForPairing())); // the settings read it every few seconds while they are open
  router.post("/keplers/search", async (req, res) => {
    try { res.json({ found: await on().search() }); } catch (e) { res.status(e.status ?? 500).json({ error: e.message }); }
  });
  router.post("/keplers/pair", route((req) => on().pair(req.body?.address)));
  router.post("/keplers/pair/confirm", route(() => on().confirm()));
  router.delete("/keplers/pair", route(() => on().cancel()));
  router.patch("/keplers/:id", route((req) => {
    const may = req.body?.may;
    if (!may || typeof may !== "object" || !Object.keys(may).length || Object.entries(may).some(([k, v]) => !Object.hasOwn(RIGHTS, k) || typeof v !== "boolean")) throw refuse(400, `send { may: { ${Object.keys(RIGHTS).join(", ")}: true or false } }`);
    known(req.params.id).setMay(req.params.id, may);
  }));
  router.delete("/keplers/:id", route((req) => known(req.params.id).unpair(req.params.id)));
  return router;
}
