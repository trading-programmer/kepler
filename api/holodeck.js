// The orbit's Holodeck (assistant/holodeck/): a hologram started, read as it streams (only the lines the reader lacks),
// the recent ones; and the builds as they start anywhere (the station, a voice or chat turn), so a shown orbit opens
// its station for them. The model and thinking its pickers set: read and saved here.
import express from "express";
import { copilotModelsHere } from "../assistant/agents/copilotModels.js";
import { startHologram, getHologram, recentHolograms, onHologramStarted, holodeckSettings, saveHolodeckSettings, removeHologram, changeHologram, markShown, shownHologramId, removeFromHologram } from "../assistant/holodeck/index.js";

export default function createHolodeckRouter() {
  const router = express.Router();
  const handle = (fn) => async (req, res) => {
    try { res.json(await fn(req)); } catch (e) { res.status(e.status ?? 500).json({ error: e.message }); }
  };
  router.post("/holodeck", handle((req) => ({
    id: startHologram(req.body?.subject, {
      lens: req.body?.lens ?? "auto", model: req.body?.model ?? undefined, thinking: req.body?.thinking ?? undefined, brief: req.body?.brief,
    }).id,
  })));
  router.get("/holodeck", handle(() => ({ items: recentHolograms() })));
  // Copilot's models read first (a few seconds the first time; within the host's 8 s), so the pickers offer them too.
  router.get("/holodeck/settings", handle(async () => { await copilotModelsHere({ waitMs: 5000 }); return holodeckSettings(); }));
  router.put("/holodeck/settings", handle((req) => saveHolodeckSettings({ model: req.body?.model, thinking: req.body?.thinking })));
  router.get("/holodeck/events", (req, res) => {
    res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive", "X-Accel-Buffering": "no" });
    res.flushHeaders?.();
    res.write(": open\n\n");
    const off = onHologramStarted((h) => res.write(`event: started\ndata: ${JSON.stringify(h)}\n\n`));
    const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
    req.on("close", () => { off(); clearInterval(ping); });
  });
  // What a session's holodeck_look reads when it names no hologram: the one a station shows, else the newest.
  router.get("/holodeck/shown", handle(() => {
    const id = shownHologramId();
    if (!id) throw Object.assign(new Error("There is no hologram yet."), { status: 404 });
    return getHologram(id);
  }));
  router.get("/holodeck/:id", handle((req) => getHologram(req.params.id, Number(req.query.since) || 0)));
  router.delete("/holodeck/:id", handle((req) => { removeHologram(req.params.id); return { ok: true }; }));
  // A change (parts to add, parts to connect) streams into the hologram from line `from` on; a station shows one.
  const changeOptions = (body) => ({ model: body?.model ?? undefined, thinking: body?.thinking ?? undefined, brief: body?.brief });
  router.post("/holodeck/:id/changes", handle((req) => changeHologram(req.params.id, req.body?.change, changeOptions(req.body))));
  router.post("/holodeck/changes", handle((req) => changeHologram(null, req.body?.change, changeOptions(req.body))));
  // Remove on a part's card: a del line at once (the part or group with all in it), no designer asked.
  router.post("/holodeck/:id/remove", handle((req) => removeFromHologram(req.params.id, req.body?.part)));
  router.post("/holodeck/:id/shown", handle((req) => { markShown(req.params.id); return { ok: true }; }));
  return router;
}
