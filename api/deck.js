import express from "express";
import { ingest, deckState, attachClient, createCard, bindCard, answerCard, helpCard, waitCard } from "../assistant/deck.js";

// Session Deck: Claude Code hooks post here, the VS Code extension follows the
// stream, and handoff cards travel between the MCP tool, the Stop hook and the owner.
export default function createDeckRouter() {
  const router = express.Router();

  // Thrown errors become { error } responses with their status (400/404/409), else 500.
  const handle = (fn) => async (req, res) => {
    try {
      res.json(await fn(req, res));
    } catch (e) {
      res.status(e.status ?? 500).json({ error: e.message });
    }
  };

  router.post("/deck/events", handle((req) => { ingest(req.body); return { ok: true }; }));

  router.get("/deck/state", handle(() => ({ sessions: deckState() })));

  router.get("/deck/stream", (req, res) => {
    res.set({
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders?.();
    const detach = attachClient(res);
    req.on("close", detach);
  });

  router.post("/deck/cards", handle((req) => ({ id: createCard(req.body ?? {}) })));
  router.post("/deck/cards/:id/bind", handle((req) => { bindCard(req.params.id, String(req.body?.session ?? "")); return { ok: true }; }));
  router.post("/deck/cards/:id/answer", handle((req) => { answerCard(req.params.id, req.body?.text); return { ok: true }; }));
  // Help me: the owner starts its look into the question; what it finds reaches the card over the stream.
  router.post("/deck/cards/:id/help", handle(async (req) => { await helpCard(req.params.id); return { ok: true }; }));

  // Where the fact-check questions stand (assistant/factChecks.js).
  router.get("/fact-checks/overview", handle(async () => (await import("../assistant/factChecks.js")).questionsOverview()));
  // Later: the open fact question laid aside until the next day; Show brings it back (assistant/factChecks.js).
  const facts = () => import("../assistant/factChecks.js");
  router.post("/fact-checks/aside", handle(async () => ({ aside: (await facts()).factLater() })));
  router.delete("/fact-checks/aside", handle(async () => { await (await facts()).factShowAside(); return { ok: true }; }));
  // Long-poll for the Stop hook: returns when answered or dropped, or after ms (max 60 s).
  router.get("/deck/cards/:id/wait", handle((req) => waitCard(req.params.id, Math.min(Number(req.query.ms) || 25000, 60000))));

  return router;
}
