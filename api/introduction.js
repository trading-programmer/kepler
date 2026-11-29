// Getting to know the owner (assistant/introduction.js): whether it is due, the script the orbit speaks, the
// conversation, and the profile it leaves — read, changed, deleted.
import express from "express";
import {
  introductionDue, ownerProfile, voiceReady, introductionScript, skipIntroduction, startTalk, answerTalk, finishTalk, saveProfile,
  claimIntroduction, releaseIntroduction,
} from "../assistant/introduction.js";
import { assistantName, ownerFirstName, language } from "../core/identity.js";

const fail = (res, e) => {
  if (!e.status || e.status >= 500) console.error(`[introduction] ${e.stack ?? e.message}`);
  res.status(e.status ?? 500).json({ error: e.message });
};
const handle = (fn) => async (req, res) => { try { res.json(await fn(req)); } catch (e) { fail(res, e); } };

// ask: the model call (a test's own).
export default function createIntroductionRouter({ ask } = {}) {
  const router = express.Router();
  const opts = ask ? { ask } : {};

  router.get("/introduction", handle(async () => ({
    due: introductionDue(), profile: ownerProfile(), voice: await voiceReady(),
    assistant: assistantName(), owner: ownerFirstName(), language: language(), script: introductionScript(),
  })));
  router.post("/introduction/skip", handle(() => { skipIntroduction(); releaseIntroduction(); return { skipped: true }; }));
  // The introduction that comes by itself: one page takes it (claimIntroduction), and gives it back when it closes.
  router.post("/introduction/claim", handle(() => ({ ok: claimIntroduction() })));
  router.post("/introduction/release", handle(() => { releaseIntroduction(); return { released: true }; }));
  router.post("/introduction/talk", handle(() => startTalk(opts)));
  router.post("/introduction/talk/:id", handle((req) => answerTalk(req.params.id, req.body?.text, opts)));
  router.post("/introduction/talk/:id/profile", handle(async (req) => ({ profile: await finishTalk(req.params.id, opts) })));
  router.put("/introduction/profile", handle((req) => ({ profile: saveProfile(req.body?.text, "edited") })));
  // Deleted: back to the default, and the introduction does not come again by itself.
  router.delete("/introduction/profile", handle(() => { skipIntroduction(); return { profile: null }; }));

  return router;
}
