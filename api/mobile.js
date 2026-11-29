// The phone app's routes (mobile/android): a connection test, the deck it shows, its taps, and the small status of its
// widget and ambient screen. Every call carries the bearer token (app.js).

import express from "express";
import { assistantName } from "../core/identity.js";
import { KEPLER_VERSION } from "../core/version.js";
import { deckSnapshot, executeDeckCommand, mobileStatus } from "../assistant/mobile.js";

export default function createMobileRouter() {
  const router = express.Router();

  router.get("/ping", (req, res) => res.json({ ok: true, name: assistantName(), version: KEPLER_VERSION }));

  router.get("/deck/snapshot", async (req, res) => {
    try { res.json(await deckSnapshot()); } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // One tap from the phone: { action, payload } → { ok } or { ok: false, error }.
  router.post("/deck/command", async (req, res) => {
    const { action, payload } = req.body ?? {};
    if (typeof action !== "string" || !action) return res.status(400).json({ ok: false, error: "an action, please" });
    try {
      await executeDeckCommand(action, payload ?? {});
      res.json({ ok: true });
    } catch (e) {
      res.json({ ok: false, error: e.message });
    }
  });

  router.get("/mobile/status", (req, res) => res.json(mobileStatus()));

  return router;
}
