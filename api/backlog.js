import express from "express";
import {
  DEFAULT_BOARD, backlogEnabled, board, addEpic, addItem, editItem, removeItem, editEpic, removeEpic,
} from "../assistant/localBacklog.js";

// Kepler's own backlog (assistant/localBacklog.js): the owner's view in the VS Code extension — the board with every
// field, and editing.
export default function createBacklogRouter() {
  const router = express.Router();

  const handle = (fn, ok = 200) => async (req, res) => {
    try {
      res.status(ok).json(await fn(req));
    } catch (e) {
      res.status(e.status ?? 500).json({ error: e.message });
    }
  };

  // What the extension needs to show the view at all.
  router.get("/backlog-admin", handle(() => ({ enabled: backlogEnabled(), boards: [DEFAULT_BOARD] })));
  router.get("/backlog-admin/:board", handle((req) => board(req.params.board)));
  router.post("/backlog-admin/:board/epics", handle((req) => addEpic(req.params.board, req.body ?? {}), 201));
  router.patch("/backlog-admin/:board/epics/:key", handle((req) => editEpic(req.params.board, req.params.key, req.body ?? {})));
  router.delete("/backlog-admin/:board/epics/:key", handle((req) => removeEpic(req.params.board, req.params.key)));
  router.post("/backlog-admin/:board/items", handle((req) => addItem(req.params.board, req.body ?? {}), 201));
  router.patch("/backlog-admin/:board/items/:id", handle((req) => editItem(req.params.board, req.params.id, req.body ?? {})));
  router.delete("/backlog-admin/:board/items/:id", handle((req) => removeItem(req.params.board, req.params.id)));

  return router;
}
