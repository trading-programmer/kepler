// Kepler One from Kepler's own places (the orbit, the tray, the assistant's tool): its state, the screens, open and close.
import express from "express";
import { keplerOne } from "../assistant/one/index.js";

export default function createOneRouter({ one = keplerOne } = {}) {
  const router = express.Router();
  const handle = (fn) => async (req, res) => {
    try { res.json(await fn(req)); } catch (e) { res.status(e.status ?? 500).json({ error: e.message, ...(e.needs && { needs: e.needs }) }); }
  };
  router.get("/one", handle(() => one().view()));
  // Its screen, microphone and speaker: which there are and which hold; { screen?, mic?, speaker? } picks.
  router.get("/one/devices", handle(async () => ({ devices: await one().devices(), ...one().view() })));
  router.put("/one/devices", handle((req) => one().pickDevices(Object.fromEntries(["screen", "mic", "speaker"].filter((k) => typeof req.body?.[k] === "string").map((k) => [k, req.body[k]])))));
  router.post("/one/open", handle(() => one().open()));
  router.post("/one/close", handle(() => one().close()));
  return router;
}
